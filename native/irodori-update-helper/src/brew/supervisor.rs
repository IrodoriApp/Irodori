//! The offline owner verifies releases and is the only caller of Homebrew.
//! This peer holds the OS lease, watches the actual process, journals both
//! trees and grants data access. No command, key or path comes from stdin.
use crate::lifecycle::{self, Phase, Ticket};
use crate::tree::{self, Snapshot};
use crate::{control, mac};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{File, symlink_metadata};
use std::io::{BufRead, BufReader, Write, stdin, stdout};
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const JOURNAL: &str = "transaction";
const COMPLETED: &str = "transaction.completed";
const SOCKET: &str = "admission.sock";
const LIMIT: Duration = Duration::from_secs(90);
const LOCK: &str = "homebrew-install.lock";
const MARKER: &str = "homebrew-enrollment.json";
const WRITER: &str = "cask.running";

pub struct Paths {
    pub root: PathBuf,
    profile: PathBuf,
    app: PathBuf,
    receipt: PathBuf,
    executable: PathBuf,
    cask_lock: PathBuf,
}

impl Paths {
    pub fn new(home: PathBuf, prefix: PathBuf) -> Self {
        let profile = home.join("Library/Application Support/Irodori");
        let app = home.join("Applications/Irodori (Homebrew)/Irodori.app");
        Self {
            root: profile.join("homebrew-supervisor"),
            executable: app.join("Contents/MacOS/Irodori"),
            receipt: prefix.join("Caskroom/irodori"),
            cask_lock: prefix.join("var/homebrew/locks/irodori.cask.lock"),
            profile,
            app,
        }
    }

    fn active(&self) -> [&Path; 2] {
        [&self.app, &self.receipt]
    }

    fn backup(&self) -> [PathBuf; 2] {
        [
            self.root.join("previous.app"),
            self.root.join("previous.receipt"),
        ]
    }

    fn profile_id(&self) -> Result<String> {
        let meta = tree::directory(&self.profile)?.metadata()?;
        Ok(format!(
            "{}:{}:{}",
            meta.dev(),
            meta.ino(),
            self.profile.display()
        ))
    }

    fn private(&self, name: &str) -> Result<String> {
        let root = tree::directory(&self.profile)?;
        let bytes = control::read_at(&root, name, 0o600)?;
        ensure!(bytes.len() <= 512, "oversize control");
        Ok(hex::encode(Sha256::digest(bytes)))
    }

    fn lock_id(&self) -> Result<String> {
        let path = self.profile.join(LOCK);
        let before = symlink_metadata(&path)?;
        let digest = self.private(LOCK)?;
        let after = symlink_metadata(path)?;
        ensure!(before.ino() == after.ino(), "changed installation lock");
        Ok(format!("{}:{}:{digest}", after.dev(), after.ino()))
    }

    fn idle(&self) -> Result<()> {
        mac::unused(&self.executable)?;
        let frameworks = self.app.join("Contents/Frameworks");
        if frameworks.try_exists()? {
            tree::directory(&frameworks)?;
            for entry in std::fs::read_dir(frameworks)? {
                let path = entry?.path();
                if path.extension().is_some_and(|ext| ext == "app") {
                    let name = path.file_stem().context("missing helper name")?;
                    mac::unused(&path.join("Contents/MacOS").join(name))?;
                }
            }
        }
        Ok(())
    }

    // Respect a competing advisory lock too. This is not proof of a
    // completed cask transaction: reconcile both trees independently.
    fn cask_lease(&self) -> Result<File> {
        let parent = self.cask_lock.parent().unwrap();
        ensure!(parent.canonicalize()? == parent, "linked lock directory");
        let flags = rustix::fs::OFlags::CREATE
            | rustix::fs::OFlags::RDWR
            | rustix::fs::OFlags::NOFOLLOW
            | rustix::fs::OFlags::NONBLOCK
            | rustix::fs::OFlags::CLOEXEC;
        let file = File::from(rustix::fs::open(
            &self.cask_lock,
            flags,
            rustix::fs::Mode::RUSR | rustix::fs::Mode::WUSR,
        )?);
        file.try_lock().context("cask busy")?;
        let m = file.metadata()?;
        ensure!(
            m.is_file()
                && m.nlink() == 1
                && m.uid() == rustix::process::geteuid().as_raw()
                && m.ino() == symlink_metadata(&self.cask_lock)?.ino(),
            "wrong cask lock"
        );
        Ok(file)
    }
}

fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

fn receive<T: DeserializeOwned>(input: impl BufRead) -> Result<T> {
    let mut bytes = vec![];
    input.take(4096).read_until(b'\n', &mut bytes)?;
    ensure!(bytes.last() == Some(&b'\n'), "missing or oversized message");
    Ok(serde_json::from_slice(&bytes)?)
}

fn send(event: Value) -> Result<()> {
    let mut output = stdout().lock();
    writeln!(output, "{event}")?;
    output.flush()?;
    Ok(())
}

fn step(expected: &str) -> Result<()> {
    ensure!(
        receive::<String>(stdin().lock())? == expected,
        "unexpected transition"
    );
    Ok(())
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Plan {
    pid: i32,
    attempt: String,
    id: String,
    source: String,
    version: String,
    cdhash: String,
    digest: String,
    revision: u64,
    issued_at: u64,
    expires_at: u64,
    upgrade_from: String,
    size: u64,
    archive_id: String,
    directory_id: String,
    receipt_id: String,
    deadline: u64,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Record {
    plan: Plan,
    ticket: Ticket,
    phase: Phase,
    original: [Snapshot; 2],
    retained: [Snapshot; 2],
    installed: Option<[Snapshot; 2]>,
    marker: String,
}

impl Record {
    fn load(paths: &Paths) -> Result<Self> {
        let state = Self::read(paths, JOURNAL)?;
        ensure!(state.ticket.installation == paths.lock_id()?, "wrong lock");
        Ok(state)
    }

    fn read(paths: &Paths, name: &str) -> Result<Self> {
        let state: Self = lifecycle::decode(&control::read(name)?)?;
        let ticket = match &state.phase {
            Phase::Switching(t)
            | Phase::Launching(t)
            | Phase::Restoring(t)
            | Phase::Guarded(t)
            | Phase::Healthy(t) => t,
            Phase::Removing => &state.ticket,
            Phase::Ready => bail!("wrong transaction"),
        };
        ensure!(
            ticket == &state.ticket
                && ticket.profile == paths.profile_id()?
                && ticket.offer == state.plan.id
                && ticket.attempt == state.plan.attempt,
            "wrong installation"
        );
        state.phase.check_guard()?;
        Ok(state)
    }

    fn unchanged(&self, paths: &Paths) -> Result<()> {
        ensure!(Self::load(paths)? == *self, "changed journal");
        Ok(())
    }

    fn transition(&mut self, phase: Phase) -> Result<()> {
        self.phase = phase;
        control::replace(JOURNAL, &lifecycle::encode(self)?)
    }

    fn terminal(&self) -> bool {
        matches!(self.phase, Phase::Healthy(_) | Phase::Removing)
    }

    fn retain(paths: &Paths, plan: Plan, ticket: Ticket) -> Result<Self> {
        let _lease = paths.cask_lease()?;
        paths.idle()?;
        let [app, room] = paths.backup();
        let (source_app, app_backup) = tree::backup(&paths.app, &app)?;
        let (source_room, room_backup) = tree::backup(&paths.receipt, &room)?;
        let state = Self {
            phase: Phase::Switching(ticket.clone()),
            plan,
            ticket,
            original: [source_app, source_room],
            retained: [app_backup, room_backup],
            installed: None,
            marker: paths.private(MARKER)?,
        };
        let root = control::directory(".")?;
        control::create(&root, JOURNAL, 0o600, &lifecycle::encode(&state)?)?;
        root.sync_all()?;
        Ok(state)
    }

    fn check(&self, paths: &Paths, active: &[Snapshot; 2]) -> Result<()> {
        self.unchanged(paths)?;
        ensure!(
            paths.private(MARKER)? == self.marker,
            "registration changed"
        );
        for i in 0..2 {
            ensure!(
                tree::measure(paths.active()[i])? == active[i]
                    && tree::measure(&paths.backup()[i])? == self.retained[i],
                "tree changed"
            );
        }
        Ok(())
    }

    fn finish(&self, paths: &Paths, peer: Option<&mut UnixStream>) -> Result<()> {
        self.unchanged(paths)?;
        let restored = self.phase == Phase::Removing;
        let (active, retired) = match (&self.phase, &self.installed) {
            (Phase::Removing, None) => (&self.original, &self.retained),
            (Phase::Removing, Some(replaced)) => (&self.retained, replaced),
            (Phase::Healthy(_), Some(installed)) => (installed, &self.retained),
            _ => bail!("not a terminal phase"),
        };
        for (path, expected) in paths.active().into_iter().zip(active) {
            ensure!(
                tree::measure(path)? == *expected,
                "active installation changed"
            );
        }
        send(
            json!({"event":"finalize","restored":restored, "marker":self.marker,
            "version":if restored {&self.plan.source} else {&self.plan.version},
            "target":self.plan.version,"id":self.plan.id,"archiveId":self.plan.archive_id,
            "directoryId":self.plan.directory_id,"receiptId":self.plan.receipt_id}),
        )?;
        step("committed")?;
        self.unchanged(paths)?;
        for (i, path) in paths.backup().iter().enumerate() {
            tree::retire(path, &retired[i], &format!("cleanup-{i}"))?;
        }
        if control::exists(control::GUARD)? {
            control::remove_control(control::GUARD)?;
        }
        // Keep proof of terminal cleanup until the matching profile lock
        // removal is durable. A bare lock is never permission to unlock.
        self.unchanged(paths)?;
        let root = control::directory(".")?;
        rustix::fs::renameat_with(
            &root,
            JOURNAL,
            &root,
            COMPLETED,
            rustix::fs::RenameFlags::NOREPLACE,
        )?;
        root.sync_all()?;
        retire_completed(paths)?;
        send(json!({"event":if restored {"restored"} else {"healthy"}}))?;
        if let Some(stream) = peer {
            writeln!(stream, "\"accepted\"")?;
        }
        Ok(())
    }

    fn restore(&mut self, paths: &Paths) -> Result<()> {
        self.unchanged(paths)?;
        if matches!(self.phase, Phase::Launching(_)) {
            self.transition(self.phase.restoring()?)?;
        }
        ensure!(matches!(self.phase, Phase::Restoring(_)), "unsafe restore");
        let _lease = paths.cask_lease()?;
        paths.idle()?;
        let installed = self.installed.as_ref().context("missing changed trees")?;
        // Do not exchange the first half if the second half is ambiguous.
        // Each atomic exchange also rechecks its pair and is idempotent.
        ensure!(
            paths.private(MARKER)? == self.marker,
            "registration changed"
        );
        for (i, path) in paths.backup().iter().enumerate() {
            tree::needs_exchange(paths.active()[i], path, &self.retained[i], &installed[i])?;
        }
        for (i, path) in paths.backup().iter().enumerate() {
            self.unchanged(paths)?;
            tree::exchange(paths.active()[i], path, &self.retained[i], &installed[i])?;
        }
        self.transition(Phase::Removing)?;
        self.finish(paths, None)
    }

    fn launch(&mut self, paths: &Paths, open: impl FnOnce(&Path) -> Result<i32>) -> Result<()> {
        ensure!(
            matches!(self.phase, Phase::Switching(_)),
            "no launch intent"
        );
        self.unchanged(paths)?;
        ensure!(!control::exists(WRITER)?, "cask operation uncertain");
        paths.idle()?;
        let installed = [tree::measure(&paths.app)?, tree::measure(&paths.receipt)?];
        ensure!(
            installed[0] != self.original[0] && installed[1] != self.original[1],
            "upgrade did not replace app and receipt"
        );
        // Reauthenticate the transition and the installed pair between
        // measurements, including on independent recovery.
        send(json!({"event":"inspect","plan":self.plan}))?;
        step("verified")?;
        self.check(paths, &installed)?;
        ensure!(
            (self.plan.issued_at..self.plan.expires_at).contains(&now()?),
            "expired transition"
        );
        self.installed = Some(installed);
        let listener = Listener::bind()?;
        self.transition(Phase::Launching(self.ticket.clone()))?;
        let pid = open(&paths.app)?;
        if pid == -1 {
            drop(listener);
            return self.restore(paths);
        }
        ensure!(pid > 1, "ambiguous launch");
        let process = mac::Process::watch(pid, &paths.executable)?;
        let Some(mut peer) = listener.accept(&process)? else {
            drop(listener);
            return self.restore(paths);
        };
        send(
            json!({"event":"hello","pid":pid,"version":self.plan.version,"cdhash":self.plan.cdhash}),
        )?;
        step("grant")?;
        self.check(paths, self.installed.as_ref().unwrap())?;
        ensure!(
            mac::identity(pid, &paths.executable)?.0 == process.birth && !process.exited(0)?,
            "lost candidate"
        );
        self.transition(Phase::Guarded(self.ticket.clone()))?;
        let grant = self.phase.grant()?;
        writeln!(peer, "\"{grant}\"")?;
        let response: String = receive(BufReader::new(&peer))?;
        drop(listener);
        self.check(paths, self.installed.as_ref().unwrap())?;
        ensure!(
            mac::identity(pid, &paths.executable)?.0 == process.birth && !process.exited(0)?,
            "lost candidate"
        );
        self.transition(self.phase.healthy(&grant, &response)?)?;
        self.finish(paths, Some(&mut peer))
    }
}

fn require_clear_slot() -> Result<()> {
    for path in [
        JOURNAL,
        "transaction.next",
        WRITER,
        control::GUARD,
        "previous.app",
        "previous.receipt",
        "cleanup-0",
        "cleanup-1",
        SOCKET,
    ] {
        ensure!(!control::exists(path)?, "unexpected recovery state");
    }
    Ok(())
}

// Called only under owner.lock. This last step never launches an editor,
// restores a tree or needs an online offer. It can resume on either side
// of the profile unlink, even if the Node owner has already disappeared.
fn retire_completed(paths: &Paths) -> Result<()> {
    let completed = Record::read(paths, COMPLETED)?;
    ensure!(completed.terminal(), "not a completed transaction");
    require_clear_slot()?;
    let profile = tree::directory(&paths.profile)?;
    if control::exists("../homebrew-install.lock")? {
        ensure!(
            completed.ticket.installation == paths.lock_id()?,
            "replaced installation lock"
        );
        rustix::fs::unlinkat(&profile, LOCK, rustix::fs::AtFlags::empty())?;
    }
    profile.sync_all()?;
    control::remove_control(COMPLETED)
}

struct Listener(UnixListener, u64);

impl Listener {
    fn bind() -> Result<Self> {
        let socket = UnixListener::bind(SOCKET)?;
        socket.set_nonblocking(true)?;
        Ok(Self(socket, symlink_metadata(SOCKET)?.ino()))
    }

    fn accept(&self, process: &mac::Process) -> Result<Option<UnixStream>> {
        let start = Instant::now();
        while start.elapsed() < LIMIT {
            if process.exited(20)? {
                return Ok(None);
            }
            match self.0.accept() {
                Ok((stream, _)) => {
                    let peer = mac::peer(&stream);
                    ensure!(
                        mac::identity(peer, &std::env::current_exe()?)?.1 == process.pid,
                        "wrong admission peer"
                    );
                    stream.set_nonblocking(false)?;
                    stream.set_read_timeout(Some(LIMIT))?;
                    stream.set_write_timeout(Some(LIMIT))?;
                    return Ok(Some(stream));
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => (),
                Err(e) => return Err(e.into()),
            }
        }
        bail!("candidate timeout")
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        if symlink_metadata(SOCKET).is_ok_and(|m| m.ino() == self.1) {
            let _ = control::remove_control(SOCKET);
        }
    }
}

fn admit(paths: &Paths) -> Result<()> {
    let pid = parent()?;
    let editor = mac::Process::watch(pid, &paths.executable)?;
    if let Ok(_lock) = control::lock("owner.lock") {
        if control::exists(COMPLETED)? {
            retire_completed(paths)?;
        }
        if control::exists(JOURNAL)? {
            ensure!(
                Record::load(paths)?.terminal(),
                "independent recovery required"
            );
            drop(_lock);
            return send(json!({"event":"cleanup"}));
        }
        require_clear_slot()?;
        ensure!(!control::exists("../homebrew-install.lock")?, "locked");
        return send(json!({"event":"normal"}));
    }
    // A missing, replaced or malformed lock isn't evidence of a supervisor.
    ensure!(
        control::read("owner.lock")?.is_empty(),
        "invalid owner lease"
    );
    let state = Record::load(paths)?;
    ensure!(
        matches!(state.phase, Phase::Launching(_)),
        "busy installation"
    );
    let mut peer = UnixStream::connect(SOCKET)?;
    mac::identity(mac::peer(&peer), &std::env::current_exe()?)?;
    peer.set_read_timeout(Some(LIMIT))?;
    let mut reader = BufReader::new(peer.try_clone()?);
    let grant: String = receive(&mut reader)?;
    let guarded = Record::load(paths)?;
    ensure!(
        grant.len() == 32 && guarded.phase == Phase::Guarded(state.ticket) && !editor.exited(0)?,
        "not admitted"
    );
    send(json!({"event":"allowed","version":guarded.plan.version,"grant":grant}))?;
    let health: Value = receive(stdin().lock())?;
    ensure!(
        health
            == json!({"event":"healthy","grant":grant,"library":true,"workspace":true,"helpers":true}),
        "unconfirmed editor health"
    );
    ensure!(!editor.exited(0)? && parent()? == pid, "lost editor");
    writeln!(peer, "\"{grant}\"")?;
    ensure!(
        receive::<String>(&mut reader)? == "accepted",
        "health not confirmed"
    );
    send(json!({"event":"healthy"}))
}

fn parent() -> Result<i32> {
    Ok(rustix::process::getppid()
        .context("missing parent")?
        .as_raw_nonzero()
        .get())
}

pub fn run(paths: Paths, open: impl FnOnce(&Path) -> Result<i32>) -> Result<()> {
    ensure!(
        mac::local() && std::env::current_dir()? == paths.root,
        "wrong private APFS root"
    );
    control::directory(".")?;
    let args: Vec<_> = std::env::args().skip(1).collect();
    ensure!(args.len() == 1, "unexpected arguments");
    if args[0] == "admit" {
        return admit(&paths);
    }
    let _lease = control::lock("owner.lock")?;
    ensure!(!control::exists(WRITER)?, "cask operation uncertain");
    if matches!(args[0].as_str(), "recover" | "cleanup") {
        if control::exists(COMPLETED)? {
            retire_completed(&paths)?;
            return send(json!({"event":"retired"}));
        }
        let mut state = Record::load(&paths)?;
        ensure!(
            args[0] == "recover" || state.terminal(),
            "not a cleanup request"
        );
        return match &state.phase {
            Phase::Switching(_) => {
                // Recovery can verify and launch a completed switch, never run
                // the upgrade again. Uncertain or partial pairs require review.
                let _lease = paths.cask_lease()?;
                paths.idle()?;
                if state.check(&paths, &state.original).is_ok() {
                    state.transition(Phase::Removing)?;
                    return state.finish(&paths, None);
                }
                drop(_lease);
                state.launch(&paths, open)
            }
            Phase::Restoring(_) => state.restore(&paths),
            Phase::Removing | Phase::Healthy(_) => state.finish(&paths, None),
            _ => bail!("ambiguous launch or writable data: manual recovery"),
        };
    }
    ensure!(args[0] == "watch", "unknown operation");
    require_clear_slot()?;
    ensure!(!control::exists(COMPLETED)?, "unfinished cleanup");
    let plan: Plan = receive(stdin().lock())?;
    let process = mac::Process::watch(plan.pid, &paths.executable)?;
    let ticket = Ticket {
        installation: paths.lock_id()?,
        profile: paths.profile_id()?,
        offer: plan.id.clone(),
        process: process.birth,
        attempt: plan.attempt.clone(),
    };
    let ms = plan.deadline.saturating_sub(now()?);
    ensure!(
        (1..=120_000).contains(&ms) && plan.attempt.len() == 36 && plan.id.len() == 64,
        "invalid ticket"
    );
    let start = Instant::now();
    send(json!({"event":"armed"}))?;
    step(&plan.attempt)?;
    ensure!(
        now()? < plan.deadline && !process.exited(0)? && paths.lock_id()? == ticket.installation,
        "lost handoff"
    );
    send(json!({"event":"accepted"}))?;
    let remaining = plan.deadline.saturating_sub(now()?).min(ms);
    ensure!(
        process.exited(remaining as i32)?
            && start.elapsed().as_millis() < ms as u128
            && now()? < plan.deadline,
        "no independent exit"
    );
    send(json!({"event":"exited"}))?;
    step("retain")?;
    let mut state = Record::retain(&paths, plan, ticket)?;
    send(json!({"event":"retained"}))?;
    // Re-enter after toolchain preflight. A process that only received
    // "retained" must not proceed if we lost the lease or the old pair.
    step("switch")?;
    ensure!(
        control::read(WRITER)? == state.plan.attempt.as_bytes(),
        "wrong cask writer"
    );
    paths.idle()?;
    state.check(&paths, &state.original)?;
    ensure!(
        now()? < state.plan.deadline.min(state.plan.expires_at)
            && start.elapsed().as_millis() < ms as u128,
        "expired before switch"
    );
    send(json!({"event":"permitted"}))?;
    step("installed")?;
    state.launch(&paths, open)
}
