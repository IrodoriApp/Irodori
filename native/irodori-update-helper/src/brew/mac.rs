//! All unsafe calls are confined to this bridge. Inputs are live file
//! descriptors or NUL-terminated paths derived from the fixed installation.
use anyhow::{Result, bail, ensure};
use std::ffi::{CStr, CString};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    fn iro_home() -> *const i8;
    fn iro_local() -> bool;
    fn iro_identity(pid: i32, path: *const i8, parent: *mut i32) -> u64;
    fn iro_watch(pid: i32) -> i32;
    fn iro_exit(fd: i32, pid: i32, milliseconds: i32) -> i32;
    fn iro_unused(path: *const i8) -> bool;
    fn iro_peer(socket: i32) -> i32;
    fn iro_clone(src: *const i8, dst: *const i8) -> i32;
    fn iro_open(path: *const i8) -> i32;
}

pub fn home() -> Result<PathBuf> {
    // SAFETY: copy the system account's string before any other passwd lookup.
    let path = unsafe { iro_home() };
    ensure!(!path.is_null(), "no account");
    Ok(PathBuf::from(unsafe { CStr::from_ptr(path) }.to_str()?))
}

pub fn local() -> bool {
    unsafe { iro_local() }
}

fn name(path: &Path) -> Result<CString> {
    Ok(CString::new(path.as_os_str().as_encoded_bytes())?)
}

pub fn clone(src: &Path, dst: &Path) -> Result<()> {
    let (a, b) = (name(src)?, name(dst)?);
    if unsafe { iro_clone(a.as_ptr(), b.as_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

pub fn unused(path: &Path) -> Result<()> {
    ensure!(unsafe { iro_unused(name(path)?.as_ptr()) }, "copy in use");
    Ok(())
}

#[allow(dead_code)] // Not used by the non-launching rehearsal entry.
pub fn open(path: &Path) -> Result<i32> {
    // SAFETY: NSWorkspace runs on this process's main thread only.
    Ok(unsafe { iro_open(name(path)?.as_ptr()) })
}

pub fn peer(socket: &UnixStream) -> i32 {
    unsafe { iro_peer(socket.as_raw_fd()) }
}

pub fn identity(pid: i32, expected: &Path) -> Result<(u64, i32)> {
    let mut parent = 0;
    let birth = unsafe { iro_identity(pid, name(expected)?.as_ptr(), &mut parent) };
    ensure!(birth != 0, "wrong executable or user");
    Ok((birth, parent))
}

pub struct Process {
    pub pid: i32,
    pub birth: u64,
    events: OwnedFd,
}

impl Process {
    pub fn watch(pid: i32, path: &Path) -> Result<Self> {
        let (birth, _) = identity(pid, path)?;
        let fd = unsafe { iro_watch(pid) };
        ensure!(fd >= 0, "cannot observe process");
        // SAFETY: iro_watch returned a fresh, owned kqueue.
        let events = unsafe { OwnedFd::from_raw_fd(fd) };
        ensure!(identity(pid, path)?.0 == birth, "process changed");
        Ok(Self { pid, birth, events })
    }

    pub fn exited(&self, ms: i32) -> Result<bool> {
        match unsafe { iro_exit(self.events.as_raw_fd(), self.pid, ms) } {
            1 => Ok(true),
            0 => Ok(false),
            _ => bail!("lost process observation"),
        }
    }
}
