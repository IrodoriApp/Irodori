use std::{env, path::PathBuf, process::Command};

fn main() {
    let mut cc = Command::new(env::var_os("CC").unwrap_or_else(|| "cc".into()));
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = output.join("system.o");
    let source = match env::var("CARGO_CFG_TARGET_OS").unwrap().as_str() {
        "macos" => {
            cc.args(["-fobjc-arc", "-mmacosx-version-min=26.0"]);
            for name in ["Foundation", "ImageIO", "CoreImage", "CoreGraphics"] {
                println!("cargo:rustc-link-lib=framework={name}");
            }
            "macos.m"
        }
        "linux" => {
            cc.arg("-fPIC");
            "linux.c"
        }
        _ => panic!("HEIC requires macOS or Linux"),
    };
    println!("cargo:rerun-if-changed={source}");
    println!("cargo:rerun-if-changed=system.h");
    println!("cargo:rerun-if-env-changed=CC");
    let status = cc
        .args(["-std=c11", "-O2", "-Wall", "-Wextra", "-c", source, "-o"])
        .arg(&object)
        .status()
        .expect("C compiler is required for the system HEIC adapter");
    assert!(status.success(), "Cannot build the system HEIC adapter");
    if source == "linux.c" {
        // A trailing object (rustc-link-arg) arrives after libc on GNU ld,
        // too late for atexit. Link our adapter before its system libraries.
        println!("cargo:rerun-if-env-changed=AR");
        let status = Command::new(env::var_os("AR").unwrap_or_else(|| "ar".into()))
            .arg("crs")
            .arg(output.join("libirodori_heic_system.a"))
            .arg(&object)
            .status()
            .expect("An archiver is required for the Linux HEIC adapter");
        assert!(status.success(), "Cannot archive the Linux HEIC adapter");
        println!("cargo:rustc-link-search=native={}", output.display());
        println!("cargo:rustc-link-lib=static=irodori_heic_system");
        // Match the exact system SONAME, never a static HEVC library.
        println!("cargo:rustc-link-lib=dylib:+verbatim=libheif.so.1");
    } else {
        println!("cargo:rustc-link-arg={}", object.display());
    }
}
