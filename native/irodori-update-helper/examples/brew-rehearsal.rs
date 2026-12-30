//! Isolated process test entry. No NSWorkspace, real prefix or runtime input
//! overrides in the installed binary. The parent test controls launch only.
#[path = "../src/control.rs"]
mod control;
#[path = "../src/lifecycle.rs"]
mod lifecycle;
#[path = "../src/brew/mac.rs"]
mod mac;
#[path = "../src/brew/supervisor.rs"]
mod supervisor;
#[path = "../src/brew/tree.rs"]
mod tree;

use anyhow::{Context, Result, ensure};
use std::io::{BufRead, Read};
use std::process::{Command, Stdio};

// This same test binary, copied into a disposable signed bundle, stands in
// for Electron main. It never opens a window, photo, settings or catalog.
fn editor() -> Result<()> {
    let mut gate = Command::new(std::env::current_dir()?.join("irodori-brew"))
        .arg("admit")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = gate.stdin.take().unwrap();
    let mut output = std::io::BufReader::new(gate.stdout.take().unwrap());
    let mut reply = String::new();
    ensure!(
        output.read_line(&mut reply)? > 0,
        "missing grant: {:?}",
        gate.wait()?
    );
    println!("{}", reply.trim());
    reply.clear();
    std::io::stdin().lock().take(512).read_line(&mut reply)?;
    use std::io::Write;
    input.write_all(reply.as_bytes())?;
    drop(input);
    reply.clear();
    if output.read_line(&mut reply)? > 0 {
        println!("{}", reply.trim());
    }
    ensure!(gate.wait()?.success(), "health refused");
    Ok(())
}

fn main() -> Result<()> {
    let cwd = std::env::current_dir()?;
    let root = cwd.ancestors().nth(5).context("missing test root")?;
    ensure!(
        root.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("irodori-supervisor-")
    );
    let paths = supervisor::Paths::new(root.join("home"), root.join("prefix"));
    ensure!(paths.root == cwd && !root.starts_with(mac::home()?.join("Applications")));
    if std::env::args().nth(1).as_deref() == Some("early-exit") {
        println!("{{\"event\":\"started\"}}");
        std::io::stdin().read_line(&mut String::new())?;
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("editor") {
        return editor();
    }
    if std::env::args().nth(1).as_deref() == Some("watch")
        && std::path::Path::new("interrupt").exists()
    {
        let stop = std::os::unix::net::UnixListener::bind("interrupt.sock")?;
        std::thread::spawn(move || {
            if stop.accept().is_ok() {
                std::process::exit(86);
            }
        });
    }
    supervisor::run(paths, |bundle| {
        ensure!(bundle == root.join("home/Applications/Irodori (Homebrew)/Irodori.app"));
        // The harness, never the helper, starts a local test process. A
        // relative Unix socket avoids macOS's short sun_path limit.
        let mut dispatch = std::os::unix::net::UnixStream::connect("dispatch.sock")?;
        dispatch.set_read_timeout(Some(std::time::Duration::from_secs(10)))?;
        let mut reply = String::new();
        dispatch.read_to_string(&mut reply)?;
        Ok(serde_json::from_str(&reply)?)
    })
}
