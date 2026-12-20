//! Private, one-shot Apple Silicon companion. Never link the selector fixture,
//! simulated launch outcomes or the rehearsal adapter into this executable.
#[path = "../control.rs"]
mod control;
#[path = "../lifecycle.rs"]
mod lifecycle;
mod mac;
mod supervisor;
mod tree;

use anyhow::{Context, Result, ensure};
use std::path::PathBuf;
use supervisor::{Paths, run};

fn main() -> Result<()> {
    let account = mac::home()?;
    let paths = if cfg!(feature = "mac-trial") {
        let home = account.join("IrodoriTrial");
        control::directory(home.to_str().context("invalid trial root")?)?;
        Paths::new(home.clone(), home.join("prefix"))
    } else {
        Paths::new(account, PathBuf::from("/opt/homebrew"))
    };
    ensure!(
        std::env::current_exe()? == paths.root.join("irodori-brew"),
        "wrong supervisor"
    );
    if std::env::args().nth(1).as_deref() != Some("admit") {
        let owner = rustix::process::getppid().ok_or_else(|| anyhow::anyhow!("no owner"))?;
        mac::identity(owner.as_raw_nonzero().get(), &paths.root.join("node"))?;
    }
    run(paths, mac::open)
}
