//! Private, one-shot Apple Silicon companion. Never link the selector fixture,
//! simulated launch outcomes or the rehearsal adapter into this executable.
#[path = "../control.rs"]
mod control;
#[path = "../lifecycle.rs"]
mod lifecycle;
mod mac;
mod supervisor;
mod tree;

use anyhow::{Result, ensure};
use std::path::PathBuf;
use supervisor::{Paths, run};

fn main() -> Result<()> {
    let paths = Paths::new(mac::home()?, PathBuf::from("/opt/homebrew"));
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
