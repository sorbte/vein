fn main() {
    // Release channels inject their independently maintained version at build
    // time. Plain `cargo build` / `cargo test` falls back to the package
    // version and marks the binary as a development build.
    println!("cargo:rerun-if-env-changed=VEIN_APP_VERSION");
    println!("cargo:rerun-if-env-changed=VEIN_RELEASE_CHANNEL");
    // Tauri embeds these files into the Windows executable resource. Declare
    // them explicitly so replacing supplied logo artwork always refreshes
    // the executable icon, even when no Rust source changed.
    for icon in [
        "icons/32x32.png",
        "icons/128x128.png",
        "icons/128x128@2x.png",
        "icons/icon.ico",
        "icons/icon.icns",
    ] {
        println!("cargo:rerun-if-changed={icon}");
    }
    let package_version =
        std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.0.0".to_string());
    let version = std::env::var("VEIN_APP_VERSION")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(package_version);
    let channel = std::env::var("VEIN_RELEASE_CHANNEL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "development".to_string());
    println!("cargo:rustc-env=VEIN_APP_VERSION={version}");
    println!("cargo:rustc-env=VEIN_RELEASE_CHANNEL={channel}");
    tauri_build::build();
}
