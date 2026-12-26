//! Static contracts for the Tauri desktop shell and its packaged frontend.

use std::fs;
use std::path::Path;

use vein_desktop::args::CliArgs;
use vein_desktop::{APP_IDENTIFIER, APP_NAME, app_info_from};

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn app_info_matches_shell_identity() {
    let info = app_info_from(&CliArgs {
        vault: "/vault-placeholder".into(),
        cache_dir: None,
        config_dir: None,
        hidden: false,
    });
    assert_eq!(info.name, APP_NAME);
    assert_eq!(info.name, "知脉");
    assert_eq!(info.identifier, APP_IDENTIFIER);
    assert_eq!(info.shell, "tauri");
    assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
    assert_eq!(info.version, vein_desktop::APP_VERSION);
    assert_eq!(info.channel, "development");
    assert!(!info.hidden);
    assert_eq!(info.vault, "/vault-placeholder");
}

#[test]
fn manifest_configures_a_frameless_desktop_window() {
    let raw = fs::read_to_string(manifest_dir().join("tauri.conf.json")).unwrap();
    let config: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(config["productName"], "知脉");
    let window = &config["app"]["windows"][0];
    assert_eq!(window["label"], "main");
    assert_eq!(window["width"], 1440);
    assert_eq!(window["height"], 900);
    assert_eq!(window["decorations"], false);
    assert_eq!(window["resizable"], true);
    assert_eq!(
        window["visible"], false,
        "the window must stay hidden until the backend and tray are ready"
    );
    assert_eq!(config["build"]["frontendDist"], "../dist");
    assert_eq!(config["build"]["beforeDevCommand"], "pnpm dev");
    assert_eq!(config["build"]["beforeBuildCommand"], "pnpm build");
    assert_eq!(config["app"]["withGlobalTauri"], false);
    let csp = config["app"]["security"]["csp"]
        .as_str()
        .expect("production CSP must be an explicit string");
    assert!(csp.contains("default-src 'self'"));
    assert!(csp.contains("script-src 'self'"));
    assert!(csp.contains("object-src 'none'"));
    assert!(csp.contains("connect-src 'self' ipc: http://ipc.localhost"));
    let dev_csp = config["app"]["security"]["devCsp"]
        .as_str()
        .expect("development CSP must allow the local Vite origin");
    assert!(dev_csp.contains("http://127.0.0.1:1420"));
}

#[test]
fn react_frontend_uses_design_styles_and_typed_components() {
    let frontend = manifest_dir().join("..");
    for name in [
        "index.html",
        "package.json",
        "pnpm-lock.yaml",
        "tsconfig.json",
        "vite.config.ts",
        "src/main.tsx",
        "src/App.tsx",
        "src/components/TitleBar.tsx",
        "src/components/PaperEditor.tsx",
        "src/lib/desktop.ts",
        "src/styles/tokens.css",
        "src/styles/app.css",
        "src/styles/pages.css",
        "src/styles/states.css",
        "src/styles/desktop.css",
        "src/styles/dsh-fonts/noto-serif-sc.woff2",
        "public/icons.svg",
    ] {
        assert!(
            frontend.join(name).is_file(),
            "missing frontend asset: {name}"
        );
    }
    let package: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(frontend.join("package.json")).unwrap()).unwrap();
    assert!(package["dependencies"]["react"].is_string());
    assert!(package["dependencies"]["react-dom"].is_string());
    assert!(package["devDependencies"]["typescript"].is_string());
    assert!(package["devDependencies"]["vite"].is_string());
    let title_bar = fs::read_to_string(frontend.join("src/components/TitleBar.tsx")).unwrap();
    for token in [
        "data-tauri-drag-region",
        "最小化窗口",
        "最大化窗口",
        "关闭窗口",
    ] {
        assert!(title_bar.contains(token), "missing desktop chrome: {token}");
    }
    let desktop = fs::read_to_string(frontend.join("src/lib/desktop.ts")).unwrap();
    for command in [
        "window_minimize",
        "window_toggle_maximize",
        "window_is_maximized",
        "destroy",
        "app_info",
        "open_settings_preview",
    ] {
        assert!(desktop.contains(command), "missing invoke: {command}");
    }
    let native = fs::read_to_string(manifest_dir().join("src/lib.rs")).unwrap();
    for command in [
        "fn app_info",
        "fn window_minimize",
        "fn window_toggle_maximize",
        "fn window_is_maximized",
        "fn open_settings_preview",
    ] {
        assert!(native.contains(command), "missing Rust command: {command}");
    }
}

#[test]
fn egui_removed_from_the_desktop_manifest_and_workspace() {
    let desktop = fs::read_to_string(manifest_dir().join("Cargo.toml")).unwrap();
    assert!(!desktop.to_ascii_lowercase().contains("egui"));
    assert!(!desktop.contains("eframe"));
    let workspace = fs::read_to_string(manifest_dir().join("../../../Cargo.toml")).unwrap();
    assert!(!workspace.contains("eframe"));
    assert!(!workspace.contains("egui"));
    assert_eq!(
        workspace.matches("crates/vein-desktop/src-tauri").count(),
        1
    );
}

#[test]
fn repeated_launch_is_guarded_before_window_and_tray_setup() {
    let desktop = fs::read_to_string(manifest_dir().join("Cargo.toml")).unwrap();
    assert!(
        desktop.contains("tauri-plugin-single-instance"),
        "the desktop shell must depend on the single-instance plugin"
    );
    let native = fs::read_to_string(manifest_dir().join("src/lib.rs")).unwrap();
    let plugin = native
        .find(".plugin(tauri_plugin_single_instance::init(")
        .expect("the shell must register the single-instance plugin");
    let setup = native
        .find(".setup(move |app| {")
        .expect("the shell must keep its tray/window setup hook");
    assert!(
        plugin < setup,
        "single-instance registration must run before tray and window setup"
    );
    assert!(
        !native[..setup].contains("AppState::open("),
        "the backend must not open before single-instance registration/setup"
    );
    assert!(
        native[setup..].contains("AppState::open(cli, default_vault)"),
        "the shell must open its backend during app setup"
    );
    assert!(
        native.contains("show_main_window(app);"),
        "a repeated launch must reactivate the existing window"
    );
}

#[test]
fn toast_feedback_uses_the_design_visible_state() {
    let frontend = manifest_dir().join("..");
    let dialogs = fs::read_to_string(frontend.join("src/components/Dialogs.tsx")).unwrap();
    assert!(
        dialogs.contains(
            r#"<div className="toast is-visible" id="toast" role="status" aria-live="polite">{message}</div>"#
        ),
        "rendered toast messages must include the CSS visible state and a polite status role"
    );
    let styles = fs::read_to_string(frontend.join("src/styles/app.css")).unwrap();
    assert!(
        styles.contains(".toast.is-visible {"),
        "the visible toast style must remain part of the design contract"
    );
    let settings = fs::read_to_string(frontend.join("src/components/SettingsModal.tsx")).unwrap();
    for expected in [
        "const copyStdioConfig = async () =>",
        "已复制 stdio 客户端配置",
        "复制失败，请检查系统剪贴板权限",
    ] {
        assert!(
            settings.contains(expected),
            "copying the stdio client config must surface feedback: {expected}"
        );
    }
}
