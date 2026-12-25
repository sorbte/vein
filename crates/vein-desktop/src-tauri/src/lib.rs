//! Tauri desktop shell for 知脉 (Vein).
//!
//! The visible UI lives in `../frontend` and follows the repository's
//! `design/vein-editor` prototype. This crate owns the native window commands
//! and keeps the UI-independent domain logic (browse, editing blocks, session
//! safety, runtime forms and exports) available for the next integration step.

pub mod args;
pub mod desktop_backend;
pub mod diff;
pub mod editor;
pub mod embed;
pub mod graph;
pub mod markdown_blocks;
pub mod metadata_form;
pub mod runtime_glue;
pub mod security;
pub mod session;

// The browse read model is UI-independent and lives in vein-core so non-GUI
// consumers (notably vein-bench) do not have to link Tauri/WebView2.
pub use vein_core::browse;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, Runtime, State, WebviewWindow};

use args::CliArgs;
use desktop_backend::{
    Bootstrap, DeleteNoteRequest, DeletedNote, DesktopBackend, RenameNoteRequest, RuntimeSnapshot,
    SaveNoteRequest, SeedNote, StatusRequest, TrustReviewRequest, VerifyPersonalRequest, WireNote,
};

pub const APP_NAME: &str = "知脉";
pub const APP_IDENTIFIER: &str = "com.vein.knowledge";
/// Version of the active package: a release channel version when packaged,
/// otherwise the Cargo development version.
pub const APP_VERSION: &str = env!("VEIN_APP_VERSION");
/// `preview`, `production` in packaged release builds; `development` for
/// ordinary `cargo build` / `cargo test`.
pub const RELEASE_CHANNEL: &str = env!("VEIN_RELEASE_CHANNEL");

/// Launch context and the single real local backend managed by the shell.
/// Startup failures are retained as data so the UI can show its recoverable
/// load-error state with the actual message instead of a fake demo error.
pub struct AppState {
    args: CliArgs,
    backend: Mutex<Option<DesktopBackend>>,
    startup_error: Option<String>,
    default_vault: bool,
    tray_available: AtomicBool,
}

impl AppState {
    pub fn open(args: CliArgs, default_vault: bool) -> Self {
        let config_dir = args
            .config_dir
            .clone()
            .unwrap_or_else(|| vein_runtime::RuntimePaths::platform_default().config_dir);
        match DesktopBackend::open(&args.vault, args.cache_dir.clone(), config_dir) {
            Ok(backend) => Self {
                args,
                backend: Mutex::new(Some(backend)),
                startup_error: None,
                default_vault,
                tray_available: AtomicBool::new(false),
            },
            Err(message) => Self {
                args,
                backend: Mutex::new(None),
                startup_error: Some(message),
                default_vault,
                tray_available: AtomicBool::new(false),
            },
        }
    }
}

/// Non-sensitive shell metadata exposed to the local frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub identifier: &'static str,
    pub version: &'static str,
    pub channel: &'static str,
    pub shell: &'static str,
    pub vault: String,
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellCapabilities {
    pub tray_available: bool,
}

#[tauri::command]
fn shell_capabilities(state: State<'_, AppState>) -> ShellCapabilities {
    ShellCapabilities {
        tray_available: state.tray_available.load(Ordering::SeqCst),
    }
}

pub fn app_info_from(args: &CliArgs) -> AppInfo {
    AppInfo {
        name: APP_NAME,
        identifier: APP_IDENTIFIER,
        version: APP_VERSION,
        channel: RELEASE_CHANNEL,
        shell: "tauri",
        vault: PathBuf::from(&args.vault).to_string_lossy().into_owned(),
        hidden: args.hidden,
    }
}

#[tauri::command]
fn app_info(state: State<'_, AppState>) -> AppInfo {
    app_info_from(&state.args)
}

fn with_backend<T>(
    state: &AppState,
    action: impl FnOnce(&mut DesktopBackend) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = state
        .backend
        .lock()
        .map_err(|_| "本地数据后端锁已损坏，请重启应用".to_string())?;
    let backend = guard.as_mut().ok_or_else(|| {
        state
            .startup_error
            .clone()
            .unwrap_or_else(|| "本地数据后端尚未启动".to_string())
    })?;
    action(backend)
}

#[tauri::command]
async fn workspace_bootstrap(state: State<'_, AppState>) -> Result<Bootstrap, String> {
    with_backend(&state, |backend| backend.bootstrap(state.default_vault))
}

#[tauri::command]
async fn vein_create(state: State<'_, AppState>, seed: SeedNote) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.create_note(seed))
}

#[tauri::command]
async fn vein_save(
    state: State<'_, AppState>,
    request: SaveNoteRequest,
) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.save_note(request))
}

#[tauri::command]
async fn vein_verify_personal(
    state: State<'_, AppState>,
    request: VerifyPersonalRequest,
) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.verify_personal(request))
}

#[tauri::command]
async fn vein_trust_review(
    state: State<'_, AppState>,
    request: TrustReviewRequest,
) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.trust_review(request))
}

#[tauri::command]
async fn vein_set_status(
    state: State<'_, AppState>,
    request: StatusRequest,
) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.set_status(request))
}

#[tauri::command]
async fn vein_delete(
    state: State<'_, AppState>,
    request: DeleteNoteRequest,
) -> Result<DeletedNote, String> {
    with_backend(&state, |backend| backend.delete_note(request))
}

#[tauri::command]
async fn vein_read(state: State<'_, AppState>, id: String) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.read_note(&id))
}

#[tauri::command]
async fn vein_take_over_lease(state: State<'_, AppState>, id: String) -> Result<String, String> {
    with_backend(&state, |backend| backend.take_over_lease(&id))
}

#[tauri::command]
async fn vein_rename(
    state: State<'_, AppState>,
    request: RenameNoteRequest,
) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.rename_note(request))
}

#[tauri::command]
async fn runtime_snapshot(state: State<'_, AppState>) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| Ok(backend.runtime_snapshot()))
}

#[tauri::command]
async fn runtime_save_settings(
    state: State<'_, AppState>,
    settings: vein_runtime::settings::DesktopSettings,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.runtime_save_settings(settings))
}

#[tauri::command]
async fn runtime_run_patrol(state: State<'_, AppState>) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.run_patrol_now())
}

#[tauri::command]
async fn runtime_mark_notification_read(
    state: State<'_, AppState>,
    id: String,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.mark_notification_read(&id))
}

#[tauri::command]
async fn runtime_mark_all_notifications_read(
    state: State<'_, AppState>,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.mark_all_notifications_read())
}

#[tauri::command]
async fn runtime_clear_read_notifications(
    state: State<'_, AppState>,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.clear_read_notifications())
}

#[tauri::command]
async fn runtime_rebuild_index(state: State<'_, AppState>) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.rebuild_index())
}

#[tauri::command]
async fn runtime_set_stdio(
    state: State<'_, AppState>,
    enabled: bool,
    mode: Option<String>,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| {
        backend.set_stdio(enabled, mode.as_deref())
    })
}

#[tauri::command]
fn window_minimize(window: WebviewWindow) -> Result<(), String> {
    window
        .minimize()
        .map_err(|error| format!("最小化窗口失败：{error}"))
}

#[tauri::command]
fn window_toggle_maximize(window: WebviewWindow) -> Result<bool, String> {
    let maximized = window
        .is_maximized()
        .map_err(|error| format!("读取窗口最大化状态失败：{error}"))?;
    if maximized {
        window
            .unmaximize()
            .map_err(|error| format!("还原窗口失败：{error}"))?;
    } else {
        window
            .maximize()
            .map_err(|error| format!("最大化窗口失败：{error}"))?;
    }
    Ok(!maximized)
}

#[tauri::command]
fn window_is_maximized(window: WebviewWindow) -> Result<bool, String> {
    window
        .is_maximized()
        .map_err(|error| format!("读取窗口最大化状态失败：{error}"))
}

#[tauri::command]
fn hide_main_window(window: WebviewWindow) -> Result<(), String> {
    window
        .hide()
        .map_err(|error| format!("隐藏主窗口到系统托盘失败：{error}"))
}

#[tauri::command]
fn quit_application(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.backend.lock()
        && let Some(backend) = guard.as_mut()
    {
        backend.shutdown();
    }
    app.exit(0);
    Ok(())
}

fn show_main_window<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn setup_tray<R: Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "显示知脉", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出知脉", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    let mut builder = TrayIconBuilder::with_id("vein-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(APP_NAME);
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quit" => {
                show_main_window(app);
                let _ = app.emit("tray-quit-requested", ());
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Open a local, clearly-marked UI-settings preview. The vault and the
/// runtime-owned configuration are deliberately untouched.
#[tauri::command]
fn open_settings_preview(app: tauri::AppHandle, content: String) -> Result<String, String> {
    if content.len() > 131_072 {
        return Err("设置预览内容过大".to_string());
    }
    serde_json::from_str::<serde_json::Value>(&content)
        .map_err(|error| format!("设置预览不是有效 JSON：{error}"))?;
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("无法定位本机配置目录：{error}"))?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("无法创建本机配置目录：{error}"))?;
    let path = directory.join("desktop-settings.preview.json");
    std::fs::write(&path, content).map_err(|error| format!("无法写入设置预览：{error}"))?;
    let shown = path.to_string_lossy().into_owned();
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("notepad.exe")
            .arg(&path)
            .spawn()
            .map_err(|error| format!("无法打开设置预览文件：{error}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-e")
            .arg(&path)
            .spawn()
            .map_err(|error| format!("无法打开设置预览文件：{error}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|error| format!("无法打开设置预览文件：{error}"))?;
    }
    Ok(shown)
}

fn open_in_system_editor(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("notepad.exe")
            .arg(path)
            .spawn()
            .map_err(|error| format!("无法打开本机文件：{error}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-e")
            .arg(path)
            .spawn()
            .map_err(|error| format!("无法打开本机文件：{error}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|error| format!("无法打开本机文件：{error}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn open_runtime_config(state: State<'_, AppState>) -> Result<String, String> {
    let path = with_backend(&state, |backend| {
        let snapshot = backend.runtime_snapshot();
        let path = PathBuf::from(&snapshot.config_file);
        if !path.exists() {
            backend.runtime_save_settings(snapshot.settings.clone())?;
        }
        Ok(path)
    })?;
    open_in_system_editor(&path)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Start the Tauri runtime. Keeping this separate from `main` makes argument
/// handling testable without creating a native window.
pub fn run(cli: CliArgs, default_vault: bool) -> Result<(), String> {
    let state = AppState::open(cli, default_vault);
    let app = tauri::Builder::default()
        .manage(state)
        .setup(|app| {
            let tray_ok = match setup_tray(app.handle()) {
                Ok(()) => true,
                Err(error) => {
                    eprintln!("vein-desktop: 无法创建系统托盘图标：{error}");
                    false
                }
            };
            if let Some(state) = app.try_state::<AppState>() {
                state.tray_available.store(tray_ok, Ordering::SeqCst);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title(APP_NAME);
                if app.state::<AppState>().args.hidden && tray_ok {
                    let _ = window.hide();
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            shell_capabilities,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            hide_main_window,
            quit_application,
            open_settings_preview,
            open_runtime_config,
            workspace_bootstrap,
            vein_create,
            vein_save,
            vein_verify_personal,
            vein_trust_review,
            vein_set_status,
            vein_delete,
            vein_read,
            vein_take_over_lease,
            vein_rename,
            runtime_snapshot,
            runtime_save_settings,
            runtime_run_patrol,
            runtime_mark_notification_read,
            runtime_mark_all_notifications_read,
            runtime_clear_read_notifications,
            runtime_rebuild_index,
            runtime_set_stdio
        ])
        .build(tauri::generate_context!())
        .map_err(|error| format!("启动知脉桌面窗口失败：{error}"))?;
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit)
            && let Some(state) = handle.try_state::<AppState>()
            && let Ok(mut guard) = state.backend.lock()
            && let Some(backend) = guard.as_mut()
        {
            backend.shutdown();
        }
    });
    Ok(())
}
