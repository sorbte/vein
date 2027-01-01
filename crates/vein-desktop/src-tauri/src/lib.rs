//! Tauri desktop shell for 知脉 (Vein).
//!
//! The visible UI lives in `../frontend`. This crate owns the native window commands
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
pub mod updater;
pub mod vault_location;

// The browse read model is UI-independent and lives in vein-core so non-GUI
// consumers do not have to link Tauri/WebView2.
pub use vein_core::browse;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, Runtime, State, WebviewWindow, WebviewWindowBuilder};
use vein_core::config::{McpPermission, McpPermissions};
use vein_core::secret::{KeyStoreStatus, SecretBlock};

use args::CliArgs;
use desktop_backend::{
    Bootstrap, DeleteNoteRequest, DeletedNote, DesktopBackend, FoldersSnapshot, RenameNoteRequest,
    RuntimeSnapshot, SaveNoteRequest, SeedNote, StatusRequest, TrustReviewRequest,
    VerifyPersonalRequest, WireFolder, WireNote, WireSearchSnapshot,
};
use vault_location::{OnboardingContext, OnboardingMode, VaultProbe, VaultProbeKind};

pub const APP_NAME: &str = "知脉";
pub const APP_IDENTIFIER: &str = "com.vein.knowledge";
/// Version of the active package: a release channel version when packaged,
/// otherwise the Cargo development version.
pub const APP_VERSION: &str = env!("VEIN_APP_VERSION");
/// `preview`, `production` in packaged release builds; `development` for
/// ordinary `cargo build` / `cargo test`.
pub const RELEASE_CHANNEL: &str = env!("VEIN_RELEASE_CHANNEL");

/// Interface-language copy for native surfaces that live outside the React
/// tree (window title, tray tooltip and tray menu).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellLanguage {
    Chinese,
    English,
}

impl ShellLanguage {
    pub fn from_setting(value: &str) -> Self {
        if value == "en" {
            Self::English
        } else {
            Self::Chinese
        }
    }

    pub fn app_name(self) -> &'static str {
        match self {
            Self::Chinese => "知脉",
            Self::English => "Vein",
        }
    }

    pub fn window_title(self) -> &'static str {
        self.app_name()
    }

    pub fn tray_show(self) -> &'static str {
        match self {
            Self::Chinese => "显示知脉",
            Self::English => "Show Vein",
        }
    }

    pub fn tray_quit(self) -> &'static str {
        match self {
            Self::Chinese => "退出知脉",
            Self::English => "Quit Vein",
        }
    }
}

/// Startup handshake between the single-instance callback and app setup.
///
/// The window is created hidden and the backend opens during setup. A second
/// launch can arrive before setup finishes; it records the reveal request so
/// setup can honor it once the backend and tray are ready.
#[derive(Default)]
struct StartupVisibility {
    ready: AtomicBool,
    show_requested: AtomicBool,
}

fn should_show_initial_window(hidden: bool, tray_ok: bool, show_requested: bool) -> bool {
    !(hidden && tray_ok) || show_requested
}

/// Launch context and the single real local backend managed by the shell.
/// Startup failures are retained as data so the UI can show its recoverable
/// load-error state with the actual message instead of a fake demo error.
pub struct AppState {
    args: CliArgs,
    backend: Mutex<Option<DesktopBackend>>,
    startup_error: Option<String>,
    default_vault: bool,
    config_dir: PathBuf,
    vault_display: Mutex<String>,
    onboarding: Mutex<Option<OnboardingContext>>,
    tray_available: AtomicBool,
    updates: Arc<updater::UpdateManager>,
    /// Persisted interface language read at startup for native chrome.
    language: ShellLanguage,
}

impl AppState {
    pub fn open(args: CliArgs, default_vault: bool) -> Self {
        let config_dir = args
            .config_dir
            .clone()
            .unwrap_or_else(|| vein_runtime::RuntimePaths::platform_default().config_dir);
        let updates = Arc::new(updater::UpdateManager::new(
            config_dir.clone(),
            APP_VERSION,
            RELEASE_CHANNEL,
        ));
        let language =
            ShellLanguage::from_setting(&vein_runtime::settings::saved_ui_language(&config_dir));
        let mut backend = None;
        let mut startup_error = None;
        let mut onboarding = None;
        let mut vault_display = vault_location::display_path(Path::new(&args.vault));

        if !default_vault {
            // An explicit --vault / VEIN_VAULT is an intentional override for
            // scripts and development. Keep its previous behaviour: attempt to
            // open it directly and show the load-error view when it fails.
            match DesktopBackend::open(&args.vault, args.cache_dir.clone(), config_dir.clone()) {
                Ok(opened) => {
                    vault_display = vault_location::display_path(opened.vault_root());
                    backend = Some(opened);
                }
                Err(message) => startup_error = Some(message),
            }
        } else if let Some(saved) = vault_location::load_saved_vault(&config_dir) {
            let probe = vault_location::probe_vault(&saved);
            if probe.kind == VaultProbeKind::Existing {
                match DesktopBackend::open(&saved, args.cache_dir.clone(), config_dir.clone()) {
                    Ok(opened) => {
                        vault_display = vault_location::display_path(opened.vault_root());
                        backend = Some(opened);
                    }
                    Err(message) => {
                        onboarding = Some(OnboardingContext {
                            mode: OnboardingMode::Recovery,
                            path: probe.path.clone(),
                            probe,
                            message: Some(message),
                        });
                    }
                }
            } else {
                let message = match probe.kind {
                    VaultProbeKind::New => "记住的笔记库位置已不存在或无法访问。".to_string(),
                    _ => vault_location::refusal_message(&probe),
                };
                onboarding = Some(OnboardingContext {
                    mode: OnboardingMode::Recovery,
                    path: probe.path.clone(),
                    probe,
                    message: if message.is_empty() {
                        None
                    } else {
                        Some(message)
                    },
                });
            }
        } else {
            // First launch: wait for an explicit choice instead of opening or
            // creating anything automatically.
            let probe = vault_location::probe_vault(Path::new(&args.vault));
            onboarding = Some(OnboardingContext {
                mode: OnboardingMode::Choose,
                path: probe.path.clone(),
                probe,
                message: None,
            });
        }

        Self {
            args,
            backend: Mutex::new(backend),
            startup_error,
            default_vault,
            config_dir,
            vault_display: Mutex::new(vault_display),
            onboarding: Mutex::new(onboarding),
            tray_available: AtomicBool::new(false),
            updates,
            language,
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
    let mut info = app_info_from(&state.args);
    if let Ok(display) = state.vault_display.lock() {
        info.vault = display.clone();
    }
    info
}

fn nearest_existing_dir(path: &Path) -> Option<PathBuf> {
    let mut cursor = Some(path);
    while let Some(current) = cursor {
        if current.is_dir() {
            return Some(current.to_path_buf());
        }
        cursor = current.parent();
    }
    None
}

fn build_window_from_config(app: &tauri::AppHandle, label: &str) -> Result<WebviewWindow, String> {
    let window_config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == label)
        .cloned()
        .ok_or_else(|| format!("缺少窗口配置：{label}"))?;
    WebviewWindowBuilder::from_config(app, &window_config)
        .map_err(|error| format!("无法创建窗口 {label}：{error}"))?
        .build()
        .map_err(|error| format!("无法创建窗口 {label}：{error}"))
}

fn show_main_after_onboarding(app: &tauri::AppHandle) -> Result<(), String> {
    let main = app
        .get_webview_window("main")
        .ok_or_else(|| "无法找到主窗口".to_string())?;
    main.show()
        .map_err(|error| format!("无法显示主窗口：{error}"))?;
    let _ = main.set_focus();
    if let Some(onboarding) = app.get_webview_window("onboarding") {
        let _ = onboarding.close();
    }
    Ok(())
}

fn rollback_opening_backend(state: &AppState) {
    if let Ok(mut guard) = state.backend.lock()
        && let Some(mut backend) = guard.take()
    {
        backend.shutdown();
    }
}

/// Shared first-run finish path. For a new vault this is the only place that
/// creates files; retry-from-recovery passes `allow_create = false` so a
/// missing remembered folder is never turned into an empty vault by accident.
fn finish_onboarding_open(
    app: &tauri::AppHandle,
    state: &AppState,
    raw_path: &str,
    allow_create: bool,
) -> Result<(), String> {
    let path = vault_location::absolute_input(raw_path)?;
    let probe = vault_location::probe_vault(&path);
    match probe.kind {
        VaultProbeKind::Existing => {}
        VaultProbeKind::New if allow_create => {}
        VaultProbeKind::New => {
            return Err("仍然找不到笔记库。原位置不会自动新建空库。".to_string());
        }
        _ => return Err(vault_location::refusal_message(&probe)),
    }
    {
        let guard = state
            .backend
            .lock()
            .map_err(|_| "本地数据后端锁已损坏，请重启应用".to_string())?;
        if guard.is_some() {
            return Err("笔记库已经打开，无需重复初始化".to_string());
        }
    }

    let main_already_existed = app.get_webview_window("main").is_some();
    let opened = DesktopBackend::open(
        &path,
        state.args.cache_dir.clone(),
        state.config_dir.clone(),
    )?;
    let opened_root = opened.vault_root().to_path_buf();
    let display = vault_location::display_path(&opened_root);
    {
        let mut guard = state
            .backend
            .lock()
            .map_err(|_| "本地数据后端锁已损坏，请重启应用".to_string())?;
        *guard = Some(opened);
    }

    if !main_already_existed {
        match build_window_from_config(app, "main") {
            Ok(window) => {
                let _ = window.set_title(state.language.window_title());
            }
            Err(error) => {
                rollback_opening_backend(state);
                return Err(error);
            }
        }
    }
    if let Err(error) = vault_location::save_saved_vault(&state.config_dir, &opened_root) {
        if !main_already_existed && let Some(main) = app.get_webview_window("main") {
            let _ = main.close();
        }
        rollback_opening_backend(state);
        return Err(error);
    }
    if let Ok(mut display_guard) = state.vault_display.lock() {
        *display_guard = display;
    }
    if let Err(error) = show_main_after_onboarding(app) {
        // Keep the onboarding context so the user can see the failure and
        // retry instead of being left with no visible window.
        if let Ok(mut guard) = state.backend.lock()
            && let Some(mut backend) = guard.take()
        {
            backend.shutdown();
        }
        if !main_already_existed && let Some(main) = app.get_webview_window("main") {
            let _ = main.close();
        }
        return Err(error);
    }
    if let Ok(mut onboarding) = state.onboarding.lock() {
        *onboarding = None;
    }
    Ok(())
}

#[tauri::command]
fn onboarding_context(state: State<'_, AppState>) -> Result<OnboardingContext, String> {
    let guard = state
        .onboarding
        .lock()
        .map_err(|_| "首次设置状态锁已损坏，请重启应用".to_string())?;
    guard
        .clone()
        .ok_or_else(|| "当前不需要首次设置".to_string())
}

#[tauri::command]
fn vault_probe(path: String) -> Result<VaultProbe, String> {
    let path = vault_location::absolute_input(&path)?;
    Ok(vault_location::probe_vault(&path))
}

#[tauri::command]
async fn vault_pick_folder(start: Option<String>) -> Result<Option<String>, String> {
    let start_dir = start.as_deref().and_then(|raw| {
        let path = vault_location::absolute_input(raw).ok()?;
        nearest_existing_dir(&path)
    });
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("选择笔记库位置");
        if let Some(dir) = start_dir {
            dialog = dialog.set_directory(dir);
        }
        dialog.pick_folder()
    })
    .await
    .map_err(|error| format!("文件夹选择器失败：{error}"))?;
    Ok(picked.map(|path| vault_location::display_path(&path)))
}

#[tauri::command]
async fn onboarding_open_vault(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    finish_onboarding_open(&app, &state, &path, true)
}

#[tauri::command]
async fn onboarding_retry_vault(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    finish_onboarding_open(&app, &state, &path, false)
}

fn reopen_previous_backend(state: &AppState, root: &Path) -> Result<DesktopBackend, String> {
    DesktopBackend::open(root, state.args.cache_dir.clone(), state.config_dir.clone())
}

fn rollback_location_switch(
    guard: &mut Option<DesktopBackend>,
    state: &AppState,
    old_root: &Path,
    cleanup_target: Option<(&Path, bool)>,
    primary_error: impl Into<String>,
) -> String {
    let mut message = primary_error.into();
    if let Some((target, existed)) = cleanup_target
        && let Err(cleanup) = vault_location::cleanup_failed_copy(target, existed)
    {
        message.push_str(&format!("；清理未完成的目标位置失败：{cleanup}"));
    }
    match reopen_previous_backend(state, old_root) {
        Ok(backend) => *guard = Some(backend),
        Err(error) => message.push_str(&format!("；重新打开原笔记库失败：{error}")),
    }
    message
}

/// Switch the active vault. For an empty/non-existent target the current
/// vault is copied first (old location kept as backup); for an existing vein
/// vault it is opened directly (current location kept untouched). All work is
/// serialized under the backend lock; callers must have already flushed the
/// UI's pending edits before invoking this command.
#[tauri::command]
fn vault_change_location(state: State<'_, AppState>, target: String) -> Result<String, String> {
    let target_path = vault_location::absolute_input(&target)?;
    let mut guard = state
        .backend
        .lock()
        .map_err(|_| "本地数据后端锁已损坏，请重启应用".to_string())?;
    let mut old = guard
        .take()
        .ok_or_else(|| "当前没有已打开的笔记库".to_string())?;
    let old_root = old.vault_root().to_path_buf();
    let probe = vault_location::probe_vault(&target_path);
    if vault_location::same_path(&old_root, &target_path) {
        *guard = Some(old);
        return Err("目标位置就是当前笔记库，无需切换".to_string());
    }
    let copying = probe.kind == VaultProbeKind::New;
    if !copying && probe.kind != VaultProbeKind::Existing {
        *guard = Some(old);
        return Err(vault_location::refusal_message(&probe));
    }
    let target_existed = target_path.exists();
    old.shutdown();
    drop(old);

    if copying && let Err(error) = vault_location::copy_vault_tree(&old_root, &target_path) {
        let message = rollback_location_switch(
            &mut guard,
            &state,
            &old_root,
            None,
            format!("复制笔记库失败：{error}"),
        );
        return Err(message);
    }
    let opened = match DesktopBackend::open(
        &target_path,
        state.args.cache_dir.clone(),
        state.config_dir.clone(),
    ) {
        Ok(opened) => opened,
        Err(error) => {
            let cleanup = copying.then_some((target_path.as_path(), target_existed));
            let message = rollback_location_switch(
                &mut guard,
                &state,
                &old_root,
                cleanup,
                format!("无法打开新位置的笔记库：{error}"),
            );
            return Err(message);
        }
    };
    if let Err(error) = vault_location::save_saved_vault(&state.config_dir, opened.vault_root()) {
        let mut opened = opened;
        opened.shutdown();
        let cleanup = copying.then_some((target_path.as_path(), target_existed));
        let message = rollback_location_switch(&mut guard, &state, &old_root, cleanup, error);
        return Err(message);
    }
    let display = vault_location::display_path(opened.vault_root());
    *guard = Some(opened);
    drop(guard);
    if let Ok(mut current) = state.vault_display.lock() {
        *current = display.clone();
    }
    Ok(display)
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
async fn vein_read(
    state: State<'_, AppState>,
    id: String,
    path: Option<String>,
) -> Result<WireNote, String> {
    with_backend(&state, |backend| backend.read_note_at(&id, path.as_deref()))
}

/// Read-only, on-demand link graph derived from the core index. The frontend
/// uses it lazily for backlinks, review link counts and the graph view instead
/// of requiring every note body in memory after the metadata-first bootstrap.
#[tauri::command]
async fn vein_graph(state: State<'_, AppState>) -> Result<vein_core::links::LinkGraph, String> {
    with_backend(&state, |backend| backend.graph())
}

/// On-demand full-text quick search (title, tags, summary and body) backed by
/// the core index; returns only the fields the desktop overlay renders.
#[tauri::command]
async fn vein_search(
    state: State<'_, AppState>,
    query: String,
) -> Result<WireSearchSnapshot, String> {
    with_backend(&state, |backend| backend.search_notes(&query))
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
async fn vein_folders(state: State<'_, AppState>) -> Result<FoldersSnapshot, String> {
    with_backend(&state, |backend| backend.folders())
}

#[tauri::command]
async fn vein_create_folder(
    state: State<'_, AppState>,
    name: String,
) -> Result<WireFolder, String> {
    with_backend(&state, |backend| backend.create_folder(&name))
}

#[tauri::command]
async fn vein_delete_folder(state: State<'_, AppState>, name: String) -> Result<(), String> {
    with_backend(&state, |backend| backend.delete_folder(&name))
}

/// Ensure the current vault's keystore exists and return its status. Secret
/// commands below only ever return ciphertext or non-sensitive metadata; the
/// single plaintext-returning command (`secret_decrypt`) exists for the
/// trusted in-app editor and must never be logged or persisted to Markdown.
#[tauri::command]
async fn secret_key_status(state: State<'_, AppState>) -> Result<KeyStoreStatus, String> {
    with_backend(&state, |backend| backend.secret_key_status())
}

#[tauri::command]
async fn secret_key_rotate(state: State<'_, AppState>) -> Result<KeyStoreStatus, String> {
    with_backend(&state, |backend| backend.secret_key_rotate())
}

#[tauri::command]
async fn secret_key_export(
    state: State<'_, AppState>,
    passphrase: String,
) -> Result<String, String> {
    with_backend(&state, |backend| backend.secret_key_export(&passphrase))
}

#[tauri::command]
async fn secret_key_import(
    state: State<'_, AppState>,
    backup: String,
    passphrase: String,
) -> Result<KeyStoreStatus, String> {
    with_backend(&state, |backend| {
        backend.secret_key_import(&backup, &passphrase)
    })
}

#[tauri::command]
async fn secret_create(
    state: State<'_, AppState>,
    display: String,
    plaintext: String,
) -> Result<SecretBlock, String> {
    with_backend(&state, |backend| {
        backend.secret_create(&display, &plaintext)
    })
}

#[tauri::command]
async fn secret_decrypt(state: State<'_, AppState>, block: SecretBlock) -> Result<String, String> {
    with_backend(&state, |backend| backend.secret_decrypt(&block))
}

#[tauri::command]
async fn secret_update(
    state: State<'_, AppState>,
    block: SecretBlock,
    plaintext: String,
) -> Result<SecretBlock, String> {
    with_backend(&state, |backend| backend.secret_update(&block, &plaintext))
}

#[tauri::command]
async fn secret_remove(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_backend(&state, |backend| backend.secret_remove(&id))
}

#[tauri::command]
async fn secret_prune(state: State<'_, AppState>, ids: Vec<String>) -> Result<Vec<String>, String> {
    with_backend(&state, |backend| backend.secret_prune(ids))
}

#[tauri::command]
async fn runtime_snapshot(
    state: State<'_, AppState>,
    include_index: Option<bool>,
) -> Result<RuntimeSnapshot, String> {
    // The periodic 5s poll and bootstrap snapshot pass false so a large vault
    // is not indexed (all bodies read) just to refresh notification badges.
    // Opening settings/the data page requests the full snapshot explicitly.
    with_backend(&state, |backend| {
        Ok(backend.runtime_snapshot_with_index(include_index.unwrap_or(true)))
    })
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
async fn runtime_clear_all_notifications(
    state: State<'_, AppState>,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.clear_all_notifications())
}

#[tauri::command]
async fn runtime_rebuild_index(state: State<'_, AppState>) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| backend.rebuild_index())
}

#[tauri::command]
async fn runtime_set_stdio(
    state: State<'_, AppState>,
    enabled: bool,
    permissions: Vec<McpPermission>,
) -> Result<RuntimeSnapshot, String> {
    with_backend(&state, |backend| {
        backend.set_stdio(enabled, McpPermissions::from_list(&permissions))
    })
}

#[tauri::command]
fn update_status(state: State<'_, AppState>) -> updater::UpdateStateDto {
    state.updates.status()
}

#[tauri::command]
async fn update_check(state: State<'_, AppState>) -> Result<updater::UpdateStateDto, String> {
    let manager = Arc::clone(&state.updates);
    tauri::async_runtime::spawn_blocking(move || manager.check())
        .await
        .map_err(|error| format!("更新检查任务失败：{error}"))
}

#[tauri::command]
fn update_set_auto_update(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<updater::UpdateStateDto, String> {
    state.updates.set_auto_update(enabled)
}

#[tauri::command]
fn update_start_download(state: State<'_, AppState>) -> Result<updater::UpdateStateDto, String> {
    state.updates.start_download()
}

#[tauri::command]
fn update_cancel_download(state: State<'_, AppState>) -> updater::UpdateStateDto {
    state.updates.cancel_download()
}

#[tauri::command]
fn update_install(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.updates.launch_installer()?;
    app.exit(0);
    Ok(())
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
fn window_set_fullscreen(window: WebviewWindow, fullscreen: bool) -> Result<(), String> {
    window
        .set_fullscreen(fullscreen)
        .map_err(|error| format!("切换窗口全屏失败：{error}"))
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
    if let Some(window) = app
        .get_webview_window("main")
        .or_else(|| app.get_webview_window("onboarding"))
    {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn tray_menu<R: Runtime>(
    app: &tauri::AppHandle<R>,
    language: ShellLanguage,
) -> tauri::Result<Menu<R>> {
    let show_item = MenuItem::with_id(app, "show", language.tray_show(), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", language.tray_quit(), true, None::<&str>)?;
    Menu::with_items(app, &[&show_item, &quit_item])
}

fn setup_tray<R: Runtime>(app: &tauri::AppHandle<R>, language: ShellLanguage) -> tauri::Result<()> {
    let menu = tray_menu(app, language)?;
    let mut builder = TrayIconBuilder::with_id("vein-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(language.app_name());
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

/// Re-label native chrome after the in-app language setting changes. The
/// persisted runtime setting is the source of truth; this only mirrors it to
/// the tray menu, tray tooltip and window titles that the webview cannot edit.
fn apply_shell_language<R: Runtime>(
    app: &tauri::AppHandle<R>,
    language: ShellLanguage,
) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("vein-tray") {
        let menu = tray_menu(app, language).map_err(|error| error.to_string())?;
        tray.set_menu(Some(menu))
            .map_err(|error| error.to_string())?;
        tray.set_tooltip(Some(language.app_name()))
            .map_err(|error| error.to_string())?;
    }
    for label in ["main", "onboarding"] {
        if let Some(window) = app.get_webview_window(label) {
            window
                .set_title(language.window_title())
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn shell_set_language(app: tauri::AppHandle, language: String) -> Result<(), String> {
    apply_shell_language(&app, ShellLanguage::from_setting(&language))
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
    let app = tauri::Builder::default()
        // Register first so a repeated launch is stopped before app setup can
        // open a backend or create a webview/tray icon. The running instance
        // brings its existing main window back to the user instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let startup = app.state::<StartupVisibility>();
            startup.show_requested.store(true, Ordering::SeqCst);
            if startup.ready.load(Ordering::SeqCst) {
                show_main_window(app);
            }
        }))
        .manage(StartupVisibility::default())
        .setup(move |app| {
            // Plugin setup runs before this hook, so a secondary launch exits
            // without starting HTTP/patrol/watchers or touching vault state.
            let state = AppState::open(cli, default_vault);
            let shell_language = state.language;
            let hidden_start = state.args.hidden;
            let onboarding_pending = state
                .onboarding
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(false);
            app.manage(state);
            let tray_ok = match setup_tray(app.handle(), shell_language) {
                Ok(()) => true,
                Err(error) => {
                    eprintln!("vein-desktop: 无法创建系统托盘图标：{error}");
                    false
                }
            };
            if let Some(state) = app.try_state::<AppState>() {
                state.tray_available.store(tray_ok, Ordering::SeqCst);
            }
            let window_label = if onboarding_pending {
                "onboarding"
            } else {
                "main"
            };
            let window = build_window_from_config(app.handle(), window_label)
                .map_err(std::io::Error::other)?;
            let _ = window.set_title(shell_language.window_title());
            if onboarding_pending {
                let _ = window.set_fullscreen(false);
            }
            let startup = app.state::<StartupVisibility>();
            // Publish readiness before reading the flag: a request arriving
            // after this point shows the window from the callback directly,
            // while an earlier one is consumed here.
            startup.ready.store(true, Ordering::SeqCst);
            if should_show_initial_window(
                hidden_start,
                tray_ok,
                startup.show_requested.load(Ordering::SeqCst),
            ) {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            onboarding_context,
            vault_probe,
            vault_pick_folder,
            onboarding_open_vault,
            onboarding_retry_vault,
            vault_change_location,
            shell_capabilities,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_set_fullscreen,
            shell_set_language,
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
            vein_graph,
            vein_search,
            vein_take_over_lease,
            vein_rename,
            vein_folders,
            vein_create_folder,
            vein_delete_folder,
            secret_key_status,
            secret_key_rotate,
            secret_key_export,
            secret_key_import,
            secret_create,
            secret_decrypt,
            secret_update,
            secret_remove,
            secret_prune,
            runtime_snapshot,
            runtime_save_settings,
            runtime_run_patrol,
            runtime_mark_notification_read,
            runtime_mark_all_notifications_read,
            runtime_clear_read_notifications,
            runtime_clear_all_notifications,
            runtime_rebuild_index,
            runtime_set_stdio,
            update_status,
            update_check,
            update_set_auto_update,
            update_start_download,
            update_cancel_download,
            update_install
        ])
        .build(tauri::generate_context!())
        .map_err(|error| format!("启动知脉桌面窗口失败：{error}"))?;
    app.run(|handle, event| {
        if let tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } = &event
            && label == "onboarding"
            && handle.get_webview_window("main").is_none()
        {
            // Closing the first-run window without completing setup exits the
            // app; the tray must not keep an inaccessible hidden process alive.
            handle.exit(0);
        }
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

#[cfg(test)]
mod tests {
    use super::{ShellLanguage, should_show_initial_window};

    #[test]
    fn normal_launch_always_shows_the_window_after_setup() {
        assert!(should_show_initial_window(false, true, false));
        assert!(should_show_initial_window(false, false, false));
    }

    #[test]
    fn hidden_autostart_stays_in_tray_unless_a_launch_requested_it() {
        assert!(!should_show_initial_window(true, true, false));
        assert!(should_show_initial_window(true, true, true));
        assert!(should_show_initial_window(true, false, false));
    }

    #[test]
    fn native_chrome_labels_follow_the_setting_language() {
        let chinese = ShellLanguage::from_setting("zh-CN");
        assert_eq!(chinese, ShellLanguage::Chinese);
        assert_eq!(chinese.window_title(), "知脉");
        assert_eq!(chinese.tray_show(), "显示知脉");
        assert_eq!(chinese.tray_quit(), "退出知脉");

        let english = ShellLanguage::from_setting("en");
        assert_eq!(english, ShellLanguage::English);
        assert_eq!(english.window_title(), "Vein");
        assert_eq!(english.tray_show(), "Show Vein");
        assert_eq!(english.tray_quit(), "Quit Vein");

        // Unknown or missing values keep the default Chinese chrome.
        assert_eq!(ShellLanguage::from_setting("fr"), ShellLanguage::Chinese);
        assert_eq!(ShellLanguage::from_setting(""), ShellLanguage::Chinese);
    }
}
