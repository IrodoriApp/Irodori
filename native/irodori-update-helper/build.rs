use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=src/brew/mac.m");
    if env::var_os("CARGO_FEATURE_MAC_SUPERVISOR").is_none() {
        return;
    }
    assert_eq!(env::var("TARGET").unwrap(), "aarch64-apple-darwin");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("mac.o");
    let mut clang = Command::new("/usr/bin/clang");
    if env::var_os("CARGO_FEATURE_MAC_TRIAL").is_some() {
        clang.arg("-DIRODORI_BREW_TRIAL");
    }
    let status = clang
        .args([
            "-fobjc-arc",
            "-fblocks",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-mmacosx-version-min=26.0",
            "-c",
            "src/brew/mac.m",
            "-o",
        ])
        .arg(&output)
        .status()
        .unwrap();
    assert!(status.success());
    println!("cargo:rustc-link-arg-bin=irodori-brew={}", output.display());
    println!("cargo:rustc-link-arg-examples={}", output.display());
}
