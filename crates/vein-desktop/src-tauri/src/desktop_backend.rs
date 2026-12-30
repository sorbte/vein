//! Real local workspace and runtime backend for the Tauri desktop shell.
//!
//! The UI remains a thin React projection over `vein-core`:
//! Markdown frontmatter is authoritative, every content write carries the
//! loaded revision, and the local desktop runtime owns HTTP MCP, patrol,
//! autostart and notification state. This module deliberately exposes small,
//! testable methods so integration tests can exercise the exact command layer
//! without opening a native window.

use std::path::{Path, PathBuf};

use chrono::{DateTime, Local, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use vein_core::config::{McpPermission, McpPermissions};
use vein_core::folders::{FolderInfo, FoldersResult};
use vein_core::model::{
    Actor, CreateInput, NoteKind, NoteMetadata, NoteStatus, Patch, TrustInput, TrustInvalidReason,
    TrustState, UpdateInput, VerifyInput, WriteContext, assess_trust,
};
use vein_core::secret::{KeyStoreStatus, SecretBlock, SecretStore, default_keystore_path};
use vein_core::service::{NoteService, ReadResult};
use vein_core::store::{enumerate_note_paths, load_note_by_rel};
use vein_runtime::settings::{DesktopSettings, NavigationTarget, RuntimePaths};
use vein_runtime::{DesktopRuntime, HttpRuntimeStatus, InAppNotification, PatrolRun};

use crate::session::format_core_error;

const FALLBACK_TITLE: &str = "未命名笔记";
const WELCOME_TITLE: &str = "入门笔记";
const WELCOME_TAG: &str = "入门";
const WELCOME_MARKDOWN: &str = "欢迎来到知脉。这是一篇真正属于你的笔记。\n\n- [ ] 把这一条改成你今天想记下的事\n- [ ] 新建一篇笔记，再用 `[[入门笔记]]` 链接回来\n- [ ] 不需要时，从「⋯」里归档，再到「归档」里永久删除\n\n知脉把这些文字保存在本机，其余空间留给你自己写。";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WireMetadata {
    pub summary: String,
    pub kind: String,
    pub status: String,
    /// Explicit library folder; `None` means the field was omitted (legacy
    /// clients preserve the current folder) while `Some("")` clears it.
    #[serde(default)]
    pub folder: Option<String>,
    pub tags: Vec<String>,
    pub applies_to: Vec<String>,
    pub sources: Vec<String>,
    pub review_after: String,
    pub expires_at: String,
    pub superseded_by: String,
}

impl Default for WireMetadata {
    fn default() -> Self {
        Self {
            summary: String::new(),
            kind: "knowledge".to_string(),
            status: "active".to_string(),
            folder: None,
            tags: Vec::new(),
            applies_to: Vec::new(),
            sources: Vec::new(),
            review_after: String::new(),
            expires_at: String::new(),
            superseded_by: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WireVerification {
    pub trust: String,
    pub review_required: bool,
    pub verified_by: String,
    pub verified_at: String,
    pub verification_basis: String,
    pub next_review: String,
    pub reviewed_by: String,
    pub reviewed_at: String,
    pub review_basis: String,
    pub body_changed: bool,
    pub stale_reason: String,
}

impl Default for WireVerification {
    fn default() -> Self {
        Self {
            trust: "untrusted".to_string(),
            review_required: true,
            verified_by: "none".to_string(),
            verified_at: String::new(),
            verification_basis: String::new(),
            next_review: String::new(),
            reviewed_by: "none".to_string(),
            reviewed_at: String::new(),
            review_basis: String::new(),
            body_changed: false,
            stale_reason: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WireNote {
    pub id: String,
    pub path: String,
    pub revision: String,
    pub title: String,
    /// Frontmatter aliases, exposed separately so the desktop link panel can
    /// resolve `[[alias]]` and file-stem links with the same rules as core.
    #[serde(default)]
    pub aliases: Vec<String>,
    pub markdown: String,
    pub metadata: WireMetadata,
    pub verification: WireVerification,
    pub updated_at: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub vault: String,
    pub config_dir: String,
    pub default_vault: bool,
    pub seed_available: bool,
    pub notes: Vec<WireNote>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeNotification {
    pub id: String,
    pub group: String,
    pub kind: String,
    pub time: String,
    pub title: String,
    pub body: String,
    pub action: String,
    pub target: String,
    pub unread: bool,
    #[serde(default)]
    pub patrol_run: Option<PatrolRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSnapshot {
    pub vault: String,
    pub config_dir: String,
    pub config_file: String,
    pub cache_dir: String,
    pub settings: DesktopSettings,
    pub stdio_enabled: bool,
    pub stdio_mode: String,
    pub stdio_allow_delete: bool,
    pub stdio_permissions: Vec<McpPermission>,
    pub http_status: HttpRuntimeStatus,
    pub recent_patrol: Option<PatrolRun>,
    pub notifications: Vec<RuntimeNotification>,
    pub index_documents: usize,
    pub index_generation: String,
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub workspace: WorkspaceSnapshot,
    pub runtime: RuntimeSnapshot,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNoteRequest {
    pub id: String,
    pub expected_revision: String,
    pub title: String,
    /// None preserves the existing Markdown body byte-for-byte in vein-core.
    #[serde(default)]
    pub markdown: Option<String>,
    #[serde(default)]
    pub metadata: WireMetadata,
    #[serde(default)]
    pub verification: WireVerification,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedNote {
    pub title: String,
    pub markdown: String,
    #[serde(default)]
    pub metadata: WireMetadata,
    #[serde(default)]
    pub verification: WireVerification,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyPersonalRequest {
    pub id: String,
    pub expected_revision: String,
    pub basis: String,
    #[serde(default)]
    pub review_after: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustReviewRequest {
    pub id: String,
    pub expected_revision: String,
    pub trusted: bool,
    #[serde(default)]
    pub basis: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusRequest {
    pub id: String,
    pub expected_revision: String,
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteNoteRequest {
    pub id: String,
    pub expected_revision: String,
    pub idempotency_key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameNoteRequest {
    pub id: String,
    pub expected_revision: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedNote {
    pub id: String,
    pub already_deleted: bool,
    pub warnings: Vec<String>,
}

/// One folder from the desktop folder listing (`vein_folders`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WireFolder {
    pub name: String,
    /// Non-archived notes currently grouped into this folder.
    pub note_count: usize,
    /// Built-in folders are always listed, even when they have no notes.
    pub built_in: bool,
}

/// Folder listing mirroring `vein_core::folders::FoldersResult` on the wire.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FoldersSnapshot {
    pub default_folder: String,
    pub folders: Vec<WireFolder>,
    /// Non-fatal persisted-list problems; empty for a healthy vault.
    #[serde(default)]
    pub warnings: Vec<String>,
}

impl From<FolderInfo> for WireFolder {
    fn from(info: FolderInfo) -> Self {
        Self {
            name: info.name,
            note_count: info.note_count,
            built_in: info.built_in,
        }
    }
}

impl From<FoldersResult> for FoldersSnapshot {
    fn from(result: FoldersResult) -> Self {
        Self {
            default_folder: result.default_folder,
            folders: result.folders.into_iter().map(WireFolder::from).collect(),
            warnings: result.warnings,
        }
    }
}

fn local_time(value: DateTime<Utc>) -> String {
    value
        .with_timezone(&Local)
        .format("%Y-%m-%d %H:%M")
        .to_string()
}

fn actor_label(actor: Option<Actor>) -> String {
    actor
        .map(|value| value.as_str().to_string())
        .unwrap_or_else(|| "none".to_string())
}

fn parse_kind(value: &str) -> Result<NoteKind, String> {
    value
        .parse::<NoteKind>()
        .map_err(|_| format!("无效的笔记类型：{value}"))
}

fn parse_status(value: &str) -> Result<NoteStatus, String> {
    value
        .parse::<NoteStatus>()
        .map_err(|_| format!("无效的笔记状态：{value}"))
}

fn parse_date(value: &str, label: &str) -> Result<Patch<NaiveDate>, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(Patch::Null);
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .map(Patch::Value)
        .map_err(|_| format!("{label}格式无效：{trimmed}（应为 YYYY-MM-DD）"))
}

fn wire_metadata(meta: &NoteMetadata) -> WireMetadata {
    WireMetadata {
        summary: meta.summary.clone().unwrap_or_default(),
        kind: meta.kind.as_str().to_string(),
        status: meta.status.as_str().to_string(),
        folder: meta.folder.clone(),
        tags: meta.tags.clone(),
        applies_to: meta.applies_to.clone(),
        sources: meta.sources.clone(),
        review_after: meta
            .review_after
            .map(|date| date.to_string())
            .unwrap_or_default(),
        expires_at: meta
            .expires_at
            .map(|date| date.to_string())
            .unwrap_or_default(),
        superseded_by: meta.superseded_by.clone().unwrap_or_default(),
    }
}

fn wire_verification(meta: &NoteMetadata, body: &str) -> WireVerification {
    let trust = assess_trust(meta, body);
    let state = if trust.effective == TrustState::Trusted {
        "trusted"
    } else if meta.trust == TrustState::Trusted {
        "review"
    } else {
        "untrusted"
    };
    let body_changed = trust.invalid_reason == Some(TrustInvalidReason::BodyChanged);
    let stale_reason = if body_changed {
        "正文在上次评审后发生变化，旧评审已失效，需要重新确认依据。"
    } else if trust.invalid_reason == Some(TrustInvalidReason::ReviewFieldsMissing) {
        "旧的信任评审字段不完整，需要重新评审。"
    } else {
        ""
    };
    WireVerification {
        trust: state.to_string(),
        review_required: state != "trusted",
        verified_by: actor_label(meta.verified_by),
        verified_at: meta
            .verified_at
            .map(|value| value.to_string())
            .unwrap_or_default(),
        verification_basis: meta.verification_basis.clone().unwrap_or_default(),
        next_review: meta
            .review_after
            .map(|value| value.to_string())
            .unwrap_or_default(),
        reviewed_by: actor_label(meta.trust_reviewed_by),
        reviewed_at: meta.trust_reviewed_at.map(local_time).unwrap_or_default(),
        review_basis: meta.trust_review_basis.clone().unwrap_or_default(),
        body_changed,
        stale_reason: stale_reason.to_string(),
    }
}

fn wire_from_parts(
    meta: &NoteMetadata,
    body: &str,
    path: &str,
    revision: &str,
    warnings: Vec<String>,
) -> WireNote {
    WireNote {
        id: meta.id.clone(),
        path: path.to_string(),
        revision: revision.to_string(),
        title: meta.title.clone(),
        aliases: meta.aliases.clone(),
        markdown: body.to_string(),
        metadata: wire_metadata(meta),
        verification: wire_verification(meta, body),
        updated_at: local_time(meta.updated_at),
        warnings,
    }
}

fn wire_from_read(read: &ReadResult) -> Result<WireNote, String> {
    let metadata = read
        .metadata
        .as_ref()
        .ok_or_else(|| format!("笔记 {} 尚未纳管，无法作为受管笔记读取", read.path))?;
    Ok(wire_from_parts(
        metadata,
        &read.body,
        &read.path,
        &read.revision,
        read.warnings.clone(),
    ))
}

fn ui_target(target: NavigationTarget) -> String {
    match target {
        // Runtime patrol notifications always open the secondary patrol detail
        // dialog over the notification center. Keep the specific target so the
        // single "笔记筛选" action selects the matching review category instead
        // of a broad review-only view that can look unchanged.
        NavigationTarget::ReviewDue => "patrol:review".to_string(),
        NavigationTarget::Expired => "patrol:expired".to_string(),
        NavigationTarget::BrokenLink => "patrol:link".to_string(),
        NavigationTarget::IndexIssue | NavigationTarget::Other => "patrol:inspect".to_string(),
    }
}

fn wire_notification(item: &InAppNotification) -> RuntimeNotification {
    RuntimeNotification {
        id: item.id.clone(),
        group: if Local::now().date_naive() == item.created_at.with_timezone(&Local).date_naive() {
            "今天".to_string()
        } else {
            "更早".to_string()
        },
        kind: "巡检".to_string(),
        time: local_time(item.created_at),
        title: item.title.clone(),
        body: item.body.clone(),
        action: "查看".to_string(),
        target: ui_target(item.target),
        unread: !item.read,
        patrol_run: item.run.clone(),
    }
}

fn require_title(title: &str) -> Result<String, String> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        Ok(FALLBACK_TITLE.to_string())
    } else if trimmed.chars().any(char::is_control) {
        Err("标题不能包含控制字符".to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn date_from_input(value: &str, label: &str) -> Result<Patch<NaiveDate>, String> {
    parse_date(value, label)
}

pub struct DesktopBackend {
    runtime: DesktopRuntime,
    logs: Vec<String>,
    /// Whether the vault had already been initialized before this open. Only a
    /// genuinely new vault receives the one-time welcome note; older empty
    /// vaults (for example after a user deleted everything) are left untouched.
    vault_was_initialized: bool,
}

impl DesktopBackend {
    /// Initialize (when needed), open and run a local vault.
    pub fn open(
        vault: &Path,
        cache_root: Option<PathBuf>,
        config_dir: PathBuf,
    ) -> Result<Self, String> {
        let vault_was_initialized = vault.join(".vein").join("config.toml").exists();
        NoteService::init(vault, None, cache_root.clone()).map_err(|err| {
            format!(
                "无法初始化知识库 {}：{}",
                vault.display(),
                format_core_error(&err)
            )
        })?;
        let note = NoteService::open_system(vault, cache_root).map_err(|err| {
            format!(
                "无法打开知识库 {}：{}",
                vault.display(),
                format_core_error(&err)
            )
        })?;
        let paths = RuntimePaths::custom(config_dir);
        let runtime = DesktopRuntime::new(note, paths)
            .map_err(|err| format!("无法启动知脉本地运行时：{err}"))?;
        let mut backend = Self {
            runtime,
            logs: Vec::new(),
            vault_was_initialized,
        };
        backend.poll_runtime_events();
        Ok(backend)
    }

    pub fn vault_root(&self) -> &Path {
        &self.runtime.note().vault_root
    }

    pub fn config_dir(&self) -> &Path {
        &self.runtime.paths().config_dir
    }

    fn seed_marker_path(&self) -> PathBuf {
        self.runtime
            .paths()
            .config_dir
            .join("desktop-dev-seed.done")
    }

    fn mark_seed_consumed(&self) -> Result<(), String> {
        let marker = self.seed_marker_path();
        if let Some(parent) = marker.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建本机配置目录：{error}"))?;
        }
        std::fs::write(&marker, b"seeded\n").map_err(|error| format!("无法写入种子标记：{error}"))
    }

    fn welcome_marker_path(&self) -> PathBuf {
        self.runtime
            .note()
            .vault_root
            .join(".vein")
            .join("desktop-welcome.done")
    }

    fn mark_welcome_consumed(&self) -> Result<(), String> {
        let marker = self.welcome_marker_path();
        if let Some(parent) = marker.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建 vault 元数据目录：{error}"))?;
        }
        std::fs::write(&marker, b"welcome\n")
            .map_err(|error| format!("无法写入首次启动标记：{error}"))
    }

    fn welcome_seed_note() -> SeedNote {
        SeedNote {
            title: WELCOME_TITLE.to_string(),
            markdown: WELCOME_MARKDOWN.to_string(),
            metadata: WireMetadata {
                kind: "knowledge".to_string(),
                status: "active".to_string(),
                tags: vec![WELCOME_TAG.to_string()],
                ..WireMetadata::default()
            },
            verification: WireVerification {
                trust: "trusted".to_string(),
                verified_by: "human".to_string(),
                ..WireVerification::default()
            },
        }
    }

    /// Persist the marker before writing the note so deleting the note later can
    /// never cause it to be recreated. If creating the note fails, roll the
    /// marker back so a corrected launch can still deliver the first-run note.
    fn seed_welcome_note(&mut self) -> Result<(), String> {
        self.mark_welcome_consumed()?;
        if let Err(error) = self.create_note(Self::welcome_seed_note()) {
            let _ = std::fs::remove_file(self.welcome_marker_path());
            return Err(format!("无法创建默认入门笔记：{error}"));
        }
        Ok(())
    }

    fn persist_archived_origins(
        &mut self,
        origins: std::collections::BTreeMap<String, String>,
    ) -> Result<(), String> {
        if self.runtime.settings().ui.archived_origin == origins {
            return Ok(());
        }
        let mut settings = self.runtime.settings().clone();
        settings.ui.archived_origin = origins;
        self.runtime
            .update_settings(settings)
            .map(|_| ())
            .map_err(|err| format!("无法保存归档来源状态：{err}"))
    }

    fn poll_runtime_events(&mut self) {
        for event in self.runtime.poll_events() {
            if let vein_runtime::RuntimeEvent::Error { source, message } = event {
                self.logs.push(format!("{source}: {message}"));
                if self.logs.len() > 100 {
                    let overflow = self.logs.len() - 100;
                    self.logs.drain(0..overflow);
                }
            }
        }
    }

    fn workspace_snapshot(&self, default_vault: bool) -> Result<WorkspaceSnapshot, String> {
        let note = self.runtime.note();
        let paths = enumerate_note_paths(&note.vault_root, &note.config)
            .map_err(|err| format!("无法扫描知识库：{}", format_core_error(&err)))?;
        let mut notes: Vec<(DateTime<Utc>, WireNote)> = Vec::new();
        let mut warnings = Vec::new();
        for path in paths {
            match load_note_by_rel(&note.vault_root, &path) {
                Ok(loaded) => {
                    if let Some(parsed) = loaded.parsed.note.as_ref() {
                        let wire = wire_from_parts(
                            &parsed.metadata,
                            &parsed.body,
                            &loaded.rel,
                            &loaded.revision,
                            Vec::new(),
                        );
                        notes.push((parsed.metadata.created_at, wire));
                    } else {
                        warnings.push(format!("跳过未纳管的 Markdown 文件：{}", loaded.rel));
                    }
                }
                Err(err) => warnings.push(format!("读取 {path} 失败：{}", format_core_error(&err))),
            }
        }
        notes.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.id.cmp(&b.1.id)));
        Ok(WorkspaceSnapshot {
            vault: crate::vault_location::display_path(&note.vault_root),
            config_dir: self
                .runtime
                .paths()
                .config_dir
                .to_string_lossy()
                .into_owned(),
            default_vault,
            seed_available: !self.seed_marker_path().exists(),
            notes: notes.into_iter().map(|(_, note)| note).collect(),
            warnings,
        })
    }

    pub fn bootstrap(&mut self, default_vault: bool) -> Result<Bootstrap, String> {
        self.poll_runtime_events();
        let mut workspace = self.workspace_snapshot(default_vault)?;
        if workspace.notes.is_empty() && !self.welcome_marker_path().exists() {
            let can_seed = !self.vault_was_initialized && workspace.warnings.is_empty();
            if can_seed {
                self.seed_welcome_note()?;
                workspace = self.workspace_snapshot(default_vault)?;
            } else {
                // Existing empty vaults and folders with unmanaged Markdown
                // content are past their first launch; never inject a note there.
                let _ = self.mark_welcome_consumed();
            }
        }
        if default_vault && !workspace.notes.is_empty() && workspace.seed_available {
            self.mark_seed_consumed()?;
        }
        let runtime = self.runtime_snapshot_inner();
        Ok(Bootstrap { workspace, runtime })
    }

    pub fn workspace_load(&mut self, default_vault: bool) -> Result<WorkspaceSnapshot, String> {
        self.poll_runtime_events();
        let snapshot = self.workspace_snapshot(default_vault)?;
        if default_vault && !snapshot.notes.is_empty() && snapshot.seed_available {
            self.mark_seed_consumed()?;
        }
        Ok(snapshot)
    }

    pub fn runtime_snapshot(&mut self) -> RuntimeSnapshot {
        self.poll_runtime_events();
        self.runtime_snapshot_inner()
    }

    fn runtime_snapshot_inner(&self) -> RuntimeSnapshot {
        let note = self.runtime.note();
        let index_status = note.index_status().ok();
        let vault_config = vein_core::config::load_config(&note.vault_root).ok();
        let (stdio_enabled, stdio_permissions) = match vault_config.map(|config| config.mcp.stdio) {
            Some(stdio) => (stdio.enabled, stdio.effective_permissions()),
            None => (false, McpPermissions::new(true, true, false)),
        };
        let (stdio_mode, stdio_allow_delete) = stdio_permissions.legacy_mirror();
        let stdio_mode = match stdio_mode {
            vein_core::config::McpWriteMode::ReadOnly => "read-only",
            vein_core::config::McpWriteMode::CreateOnly => "create-only",
            vein_core::config::McpWriteMode::ReadWrite => "read-write",
        }
        .to_string();
        let config_file = self.runtime.paths().settings_path();
        RuntimeSnapshot {
            vault: crate::vault_location::display_path(&note.vault_root),
            config_dir: self
                .runtime
                .paths()
                .config_dir
                .to_string_lossy()
                .into_owned(),
            config_file: config_file.to_string_lossy().into_owned(),
            cache_dir: note.cache_dir.to_string_lossy().into_owned(),
            settings: self.runtime.settings().clone(),
            stdio_enabled,
            stdio_mode,
            stdio_allow_delete,
            stdio_permissions: stdio_permissions.to_vec(),
            http_status: self.runtime.http_status(),
            recent_patrol: self.runtime.recent_patrol().cloned(),
            notifications: self
                .runtime
                .notifications()
                .iter()
                .map(wire_notification)
                .collect(),
            index_documents: index_status
                .as_ref()
                .map(|status| status.documents)
                .unwrap_or(0),
            index_generation: index_status
                .as_ref()
                .map(|status| status.generation.clone())
                .unwrap_or_default(),
            logs: self.logs.clone(),
        }
    }

    fn save_existing(&mut self, req: &SaveNoteRequest) -> Result<WireNote, String> {
        let note = self.runtime.note().clone();
        let title = require_title(&req.title)?;
        let before = note
            .read_by_id(&req.id)
            .map_err(|err| format_core_error(&err))?;
        let previous_title = before
            .metadata
            .as_ref()
            .map(|metadata| metadata.title.clone())
            .unwrap_or_default();
        let previous_status = before
            .metadata
            .as_ref()
            .map(|metadata| metadata.status)
            .unwrap_or(NoteStatus::Active);
        let body_after = req.markdown.clone().unwrap_or_else(|| before.body.clone());
        let kind = parse_kind(&req.metadata.kind)?;
        let status = parse_status(&req.metadata.status)?;
        let review_after = date_from_input(&req.metadata.review_after, "复核日期")?;
        let expires_at = date_from_input(&req.metadata.expires_at, "失效日期")?;
        let superseded_by = {
            let trimmed = req.metadata.superseded_by.trim();
            if trimmed.is_empty() {
                Patch::Null
            } else {
                Patch::Value(trimmed.to_string())
            }
        };
        let input = UpdateInput {
            title: Some(title),
            body: req.markdown.clone(),
            summary: Some(req.metadata.summary.trim().to_string()),
            kind: Some(kind),
            folder: match &req.metadata.folder {
                Some(folder) => Patch::Value(folder.clone()),
                None => Patch::Missing,
            },
            tags: Some(req.metadata.tags.clone()),
            applies_to: Some(req.metadata.applies_to.clone()),
            sources: Some(req.metadata.sources.clone()),
            review_after,
            expires_at,
            status: Some(status),
            superseded_by,
            ..UpdateInput::default()
        };
        let saved = note
            .update(
                &req.id,
                &req.expected_revision,
                input,
                &WriteContext::human(),
            )
            .map_err(|err| format_core_error(&err))?;
        // Content/metadata saves never grant or revoke trust implicitly.
        // Trust transitions are only performed by verify/trust commands (or
        // by the explicit seed workflow through those same core transitions).
        let mut revision = saved.revision.clone();
        let mut final_path = saved.path.clone();
        let mut warnings = saved.warnings.clone();
        let title_changed = saved.metadata.title != previous_title;
        let slug = vein_core::path_safety::slugify_title(&saved.metadata.title);
        let parent = final_path
            .rsplit_once('/')
            .map(|(directory, _)| directory)
            .unwrap_or("");
        let candidate_path = |suffix: u32| {
            let file_name = if suffix == 1 {
                format!("{slug}.md")
            } else {
                format!("{slug}-{suffix}.md")
            };
            if parent.is_empty() {
                file_name
            } else {
                format!("{parent}/{file_name}")
            }
        };
        let desired_path = candidate_path(1);
        if title_changed && !slug.is_empty() && final_path != desired_path {
            for suffix in 1..=1000u32 {
                let candidate = candidate_path(suffix);
                if candidate == final_path {
                    break;
                }
                if note.vault_root.join(&candidate).exists() {
                    continue;
                }
                match note.move_note(
                    vein_core::model::MoveInput {
                        id: req.id.clone(),
                        expected_revision: revision.clone(),
                        new_path: candidate,
                        update_backlinks: true,
                    },
                    &WriteContext::human(),
                ) {
                    Ok(moved) => {
                        final_path = moved.new_path;
                        revision = moved.revision;
                        warnings.extend(moved.warnings);
                    }
                    Err(err) => {
                        warnings.push(format!(
                            "正文已保存，但文件名同步失败：{}",
                            format_core_error(&err)
                        ));
                    }
                }
                break;
            }
        }
        let mut wire = WireNote {
            id: saved.id.clone(),
            path: final_path,
            revision,
            title: saved.title.clone(),
            aliases: saved.metadata.aliases.clone(),
            markdown: body_after.clone(),
            metadata: wire_metadata(&saved.metadata),
            verification: wire_verification(&saved.metadata, &body_after),
            updated_at: local_time(saved.metadata.updated_at),
            warnings,
        };
        if status == NoteStatus::Archived && previous_status != NoteStatus::Archived {
            let mut origins = self.runtime.settings().ui.archived_origin.clone();
            origins.insert(req.id.clone(), previous_status.as_str().to_string());
            if let Err(error) = self.persist_archived_origins(origins) {
                wire.warnings.push(error);
            }
        }
        Ok(wire)
    }

    pub fn create_note(&mut self, seed: SeedNote) -> Result<WireNote, String> {
        let note = self.runtime.note().clone();
        let title = require_title(&seed.title)?;
        let kind = parse_kind(&seed.metadata.kind)?;
        let basis = seed.verification.verification_basis.trim();
        let desired_trust = seed.verification.trust.trim();
        let trusted = desired_trust == "trusted";
        let _ = parse_date(&seed.metadata.review_after, "复核日期")?;
        let _ = parse_date(&seed.metadata.expires_at, "失效日期")?;
        let tags = seed.metadata.tags.clone();
        let summary = {
            let trimmed = seed.metadata.summary.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        };
        let created = note
            .create(
                CreateInput {
                    title,
                    body: String::new(),
                    summary,
                    kind: Some(kind),
                    folder: seed.metadata.folder.clone(),
                    tags,
                    applies_to: seed.metadata.applies_to.clone(),
                    sources: seed.metadata.sources.clone(),
                    ..CreateInput::default()
                },
                Actor::Human,
            )
            .map_err(|err| format_core_error(&err))?;
        let saved = self
            .save_existing(&SaveNoteRequest {
                id: created.note.id.clone(),
                expected_revision: created.note.revision.clone(),
                title: created.note.title.clone(),
                markdown: Some(seed.markdown.clone()),
                metadata: seed.metadata.clone(),
                verification: seed.verification.clone(),
            })
            .map_err(|err| format!("笔记已创建，但初始内容保存失败：{err}"))?;
        let mut warnings = saved.warnings;

        // Seed notes carry factual verification fields rather than a trust
        // shortcut. Apply those through the same core transitions a user does.
        // A new human-created note is trusted by origin; explicit non-trusted
        // seed verification revokes that default so sample/review states and
        // deliberately untrusted notes stay untrusted.
        let has_verification = seed.verification.verified_by != "none" && !basis.is_empty();
        let mut revision = saved.revision;
        if has_verification {
            let verified = note
                .verify(
                    &saved.id,
                    &revision,
                    VerifyInput {
                        verification_basis: Some(basis.to_string()),
                        review_policy: None,
                        review_after: parse_date(&seed.metadata.review_after, "复核日期")?,
                        expires_at: parse_date(&seed.metadata.expires_at, "失效日期")?,
                    },
                    &WriteContext::human(),
                )
                .map_err(|err| {
                    format!(
                        "笔记正文已保存，但初始核实记录写入失败：{}",
                        format_core_error(&err)
                    )
                })?;
            revision = verified.revision;
        }
        if trusted {
            let trusted_view = note
                .trust(
                    &saved.id,
                    &revision,
                    TrustInput {
                        trusted: true,
                        basis: if basis.is_empty() {
                            None
                        } else {
                            Some(basis.to_string())
                        },
                    },
                    &WriteContext::human(),
                )
                .map_err(|err| {
                    format!(
                        "笔记已核实，但初始信任评审写入失败：{}",
                        format_core_error(&err)
                    )
                })?;
            let _ = trusted_view;
        } else {
            note.trust(
                &saved.id,
                &revision,
                TrustInput {
                    trusted: false,
                    basis: None,
                },
                &WriteContext::human(),
            )
            .map_err(|err| {
                format!(
                    "笔记已保存，但初始信任状态写入失败：{}",
                    format_core_error(&err)
                )
            })?;
        }
        let read = note
            .read_by_id(&saved.id)
            .map_err(|err| format_core_error(&err))?;
        let mut wire = wire_from_read(&read)?;
        wire.warnings.append(&mut warnings);
        Ok(wire)
    }

    pub fn seed_workspace(&mut self, seeds: Vec<SeedNote>) -> Result<WorkspaceSnapshot, String> {
        let current = self.workspace_snapshot(false)?;
        if !current.notes.is_empty()
            || current
                .warnings
                .iter()
                .any(|line| !line.starts_with("跳过未纳管"))
        {
            return Err("知识库中已存在受管笔记，拒绝重复写入示例内容".to_string());
        }
        for seed in seeds {
            self.create_note(seed)?;
        }
        self.mark_seed_consumed()?;
        self.workspace_snapshot(false)
    }

    pub fn save_note(&mut self, req: SaveNoteRequest) -> Result<WireNote, String> {
        self.save_existing(&req)
    }

    pub fn verify_personal(&self, req: VerifyPersonalRequest) -> Result<WireNote, String> {
        let note = self.runtime.note();
        let basis = req.basis.trim();
        if basis.is_empty() {
            return Err("个人核实必须填写核实依据".to_string());
        }
        let review_after = date_from_input(&req.review_after, "复核日期")?;
        let verified = note
            .verify(
                &req.id,
                &req.expected_revision,
                VerifyInput {
                    verification_basis: Some(basis.to_string()),
                    review_policy: None,
                    review_after,
                    expires_at: Patch::Missing,
                },
                &WriteContext::human(),
            )
            .map_err(|err| format_core_error(&err))?;
        let _ = verified;
        let read = note
            .read_by_id(&req.id)
            .map_err(|err| format_core_error(&err))?;
        wire_from_read(&read)
    }

    pub fn trust_review(&self, req: TrustReviewRequest) -> Result<WireNote, String> {
        let note = self.runtime.note();
        let basis = req.basis.trim();
        note.trust(
            &req.id,
            &req.expected_revision,
            TrustInput {
                trusted: req.trusted,
                basis: if basis.is_empty() {
                    None
                } else {
                    Some(basis.to_string())
                },
            },
            &WriteContext::human(),
        )
        .map_err(|err| format_core_error(&err))?;
        let read = note
            .read_by_id(&req.id)
            .map_err(|err| format_core_error(&err))?;
        wire_from_read(&read)
    }

    pub fn set_status(&mut self, req: StatusRequest) -> Result<WireNote, String> {
        let note = self.runtime.note().clone();
        let requested = parse_status(&req.status)?;
        let before = note
            .read_by_id(&req.id)
            .map_err(|err| format_core_error(&err))?;
        let previous_status = before
            .metadata
            .as_ref()
            .map(|metadata| metadata.status)
            .ok_or_else(|| "只能切换受管笔记的状态".to_string())?;
        let mut origins = self.runtime.settings().ui.archived_origin.clone();
        let target = if requested == NoteStatus::Active && previous_status == NoteStatus::Archived {
            let restored = origins.remove(&req.id);
            if restored.as_deref() == Some("deprecated") {
                NoteStatus::Deprecated
            } else {
                NoteStatus::Active
            }
        } else {
            requested
        };
        if target == NoteStatus::Archived && previous_status != NoteStatus::Archived {
            origins.insert(req.id.clone(), previous_status.as_str().to_string());
        } else if target != NoteStatus::Archived {
            origins.remove(&req.id);
        }
        note.update(
            &req.id,
            &req.expected_revision,
            UpdateInput {
                status: Some(target),
                ..UpdateInput::default()
            },
            &WriteContext::human(),
        )
        .map_err(|err| format_core_error(&err))?;
        let origin_warning = self.persist_archived_origins(origins).err();
        let read = note
            .read_by_id(&req.id)
            .map_err(|err| format_core_error(&err))?;
        let mut wire = wire_from_read(&read)?;
        if let Some(warning) = origin_warning {
            wire.warnings.push(warning);
        }
        Ok(wire)
    }

    pub fn delete_note(&mut self, req: DeleteNoteRequest) -> Result<DeletedNote, String> {
        let note = self.runtime.note().clone();
        let result = note
            .delete(
                &req.id,
                &req.expected_revision,
                &req.idempotency_key,
                &WriteContext::human(),
            )
            .map_err(|err| format_core_error(&err))?;
        let mut origins = self.runtime.settings().ui.archived_origin.clone();
        let mut warnings = result.warnings;
        if origins.remove(&req.id).is_some()
            && let Err(error) = self.persist_archived_origins(origins)
        {
            warnings.push(error);
        }
        Ok(DeletedNote {
            id: result.id,
            already_deleted: result.already_deleted,
            warnings,
        })
    }

    pub fn read_note(&self, id: &str) -> Result<WireNote, String> {
        let note = self.runtime.note();
        let read = note.read_by_id(id).map_err(|err| format_core_error(&err))?;
        wire_from_read(&read)
    }

    pub fn take_over_lease(&self, id: &str) -> Result<String, String> {
        let note = self.runtime.note();
        let lease = note
            .lease_status(id)
            .map_err(|err| format_core_error(&err))?;
        if lease.is_none() {
            return Ok("当前笔记没有 AI 任务租约".to_string());
        }
        let result = note
            .lease_takeover(id)
            .map_err(|err| format_core_error(&err))?;
        if result.invalidated {
            Ok(if result.marker_used {
                "已接管 AI 任务租约；旧租约标记为失效（fail-closed revocation marker）".to_string()
            } else {
                "已接管 AI 任务租约；旧 AI 写入令牌已失效".to_string()
            })
        } else {
            Ok("当前笔记没有需要接管的 AI 任务租约".to_string())
        }
    }

    pub fn rename_note(&self, req: RenameNoteRequest) -> Result<WireNote, String> {
        let note = self.runtime.note();
        let title = require_title(&req.title)?;
        let updated = note
            .update(
                &req.id,
                &req.expected_revision,
                UpdateInput {
                    title: Some(title.clone()),
                    ..UpdateInput::default()
                },
                &WriteContext::human(),
            )
            .map_err(|err| format_core_error(&err))?;
        let mut current = updated;
        let slug = vein_core::path_safety::slugify_title(&title);
        let parent = current
            .path
            .rsplit_once('/')
            .map(|(directory, _)| directory)
            .unwrap_or("");
        let candidate_path = |suffix: u32| {
            let file_name = if suffix == 1 {
                format!("{slug}.md")
            } else {
                format!("{slug}-{suffix}.md")
            };
            if parent.is_empty() {
                file_name
            } else {
                format!("{parent}/{file_name}")
            }
        };
        let extension = candidate_path(1);
        if !slug.is_empty() && current.path != extension {
            for suffix in 1..=1000u32 {
                let candidate = candidate_path(suffix);
                if note.vault_root.join(&candidate).exists() {
                    continue;
                }
                let moved = note
                    .move_note(
                        vein_core::model::MoveInput {
                            id: req.id.clone(),
                            expected_revision: current.revision.clone(),
                            new_path: candidate,
                            update_backlinks: true,
                        },
                        &WriteContext::human(),
                    )
                    .map_err(|err| {
                        format!("标题已更新，但文件重命名失败：{}", format_core_error(&err))
                    })?;
                current.path = moved.new_path;
                current.revision = moved.revision;
                break;
            }
        }
        let read = note
            .read_by_id(&req.id)
            .map_err(|err| format_core_error(&err))?;
        let mut wire = wire_from_read(&read)?;
        wire.warnings.extend(current.warnings);
        Ok(wire)
    }

    /// List library folders from the same core computation as MCP `vein_folders`:
    /// built-in folders, folders used by non-archived notes, and persisted
    /// custom folders (including empty ones from `.vein/folders.toml`).
    pub fn folders(&self) -> Result<FoldersSnapshot, String> {
        let listing = self
            .runtime
            .note()
            .folders()
            .map_err(|err| format_core_error(&err))?;
        Ok(FoldersSnapshot::from(listing))
    }

    /// Create and persist an empty custom folder (display grouping only;
    /// nothing is created on disk outside `.vein/folders.toml`).
    pub fn create_folder(&self, name: &str) -> Result<WireFolder, String> {
        let created = self
            .runtime
            .note()
            .create_folder(name)
            .map_err(|err| format_core_error(&err))?;
        Ok(WireFolder::from(created))
    }

    /// Remove a persisted custom folder name from `.vein/folders.toml`. Note
    /// metadata is untouched; built-in folders and names that are not
    /// persisted are rejected by the core with a clear error code.
    pub fn delete_folder(&self, name: &str) -> Result<(), String> {
        self.runtime
            .note()
            .delete_folder(name)
            .map_err(|err| format_core_error(&err))
    }

    pub fn runtime_save_settings(
        &mut self,
        settings: DesktopSettings,
    ) -> Result<RuntimeSnapshot, String> {
        self.runtime
            .update_settings(settings)
            .map_err(|err| err.to_string())?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn run_patrol_now(&mut self) -> Result<RuntimeSnapshot, String> {
        self.runtime
            .run_patrol_now()
            .map_err(|err| err.to_string())?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn mark_notification_read(&mut self, id: &str) -> Result<RuntimeSnapshot, String> {
        self.runtime
            .mark_notification_read(id)
            .map_err(|err| err.to_string())?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn mark_all_notifications_read(&mut self) -> Result<RuntimeSnapshot, String> {
        let ids: Vec<String> = self
            .runtime
            .notifications()
            .iter()
            .filter(|item| !item.read)
            .map(|item| item.id.clone())
            .collect();
        for id in ids {
            self.runtime
                .mark_notification_read(&id)
                .map_err(|err| err.to_string())?;
        }
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn clear_read_notifications(&mut self) -> Result<RuntimeSnapshot, String> {
        self.runtime
            .clear_read_notifications()
            .map_err(|err| err.to_string())?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn clear_all_notifications(&mut self) -> Result<RuntimeSnapshot, String> {
        self.runtime
            .clear_all_notifications()
            .map_err(|err| err.to_string())?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn rebuild_index(&mut self) -> Result<RuntimeSnapshot, String> {
        self.runtime
            .note()
            .reindex()
            .map_err(|err| format_core_error(&err))?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    pub fn set_stdio(
        &mut self,
        enabled: bool,
        permissions: McpPermissions,
    ) -> Result<RuntimeSnapshot, String> {
        let note = self.runtime.note();
        let _guard = note.lock().map_err(|err| {
            format!(
                "无法锁定知识库来保存 stdio 配置：{}",
                format_core_error(&err)
            )
        })?;
        let mut config = vein_core::config::load_config(&note.vault_root)
            .map_err(|err| format!("无法读取知识库配置：{}", format_core_error(&err)))?;
        config.mcp.stdio.enabled = enabled;
        config.mcp.stdio.set_permissions(permissions);
        vein_core::config::save_config(&note.vault_root, &config)
            .map_err(|err| format!("无法保存 stdio 配置：{}", format_core_error(&err)))?;
        self.poll_runtime_events();
        Ok(self.runtime_snapshot_inner())
    }

    /// Location of this vault's program-side JSON keystore. It always lives in
    /// the user's Vein config directory, never in the vault or in Markdown.
    fn secret_keystore_path(&self) -> PathBuf {
        default_keystore_path(self.config_dir(), self.vault_root())
    }

    /// Ensure the current vault's keystore exists (auto-generating the system
    /// master key on first use) and return its non-sensitive status.
    pub fn secret_key_status(&self) -> Result<KeyStoreStatus, String> {
        let path = self.secret_keystore_path();
        let store = SecretStore::init_or_open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        Ok(store.status())
    }

    pub fn secret_key_rotate(&self) -> Result<KeyStoreStatus, String> {
        let path = self.secret_keystore_path();
        let mut store = SecretStore::open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        store
            .rotate_master_key()
            .map_err(|err| format!("无法更换主密钥：{}", format_core_error(&err)))
    }

    /// Return the passphrase-encrypted `.veinkey` backup text without writing
    /// it to disk; the trusted frontend owns the download destination.
    pub fn secret_key_export(&self, passphrase: &str) -> Result<String, String> {
        let path = self.secret_keystore_path();
        let store = SecretStore::init_or_open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        store
            .export_backup(passphrase)
            .map_err(|err| format!("无法导出恢复备份：{}", format_core_error(&err)))
    }

    /// Validate the backup and passphrase, then atomically replace this vault's
    /// keystore with freshly protected keys. Notes are never touched here.
    pub fn secret_key_import(
        &self,
        backup: &str,
        passphrase: &str,
    ) -> Result<KeyStoreStatus, String> {
        let path = self.secret_keystore_path();
        SecretStore::import_backup(&path, self.vault_root(), backup, passphrase)
            .map_err(|err| format!("无法导入恢复备份：{}", format_core_error(&err)))
    }

    /// Encrypt a value into a fresh secret block registered in this vault's
    /// keystore; only the ciphertext reference is returned to the caller.
    pub fn secret_create(&self, display: &str, plaintext: &str) -> Result<SecretBlock, String> {
        let path = self.secret_keystore_path();
        let mut store = SecretStore::init_or_open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        let (block, _summary) = store
            .add_inline_secret(display, plaintext)
            .map_err(|err| format!("无法加密秘密内容：{}", format_core_error(&err)))?;
        Ok(block)
    }

    /// Decrypt for the trusted in-app editor popup. The plaintext must never be
    /// written into Markdown, logs, or MCP output by this layer.
    pub fn secret_decrypt(&self, block: &SecretBlock) -> Result<String, String> {
        let path = self.secret_keystore_path();
        let store = SecretStore::open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        let plaintext = store
            .decrypt_block(block)
            .map_err(|err| format!("无法解密秘密内容：{}", format_core_error(&err)))?;
        Ok(plaintext.as_str().to_string())
    }

    pub fn secret_update(
        &self,
        block: &SecretBlock,
        plaintext: &str,
    ) -> Result<SecretBlock, String> {
        let path = self.secret_keystore_path();
        let mut store = SecretStore::open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        store
            .update_secret(&block.id, plaintext)
            .map_err(|err| format!("无法更新秘密内容：{}", format_core_error(&err)))
    }

    /// Remove an entry when the user unencrypts a field. A missing keystore
    /// means there is nothing to discard; a corrupt existing keystore reports
    /// its error instead of being treated as empty.
    pub fn secret_remove(&self, id: &str) -> Result<(), String> {
        let path = self.secret_keystore_path();
        if !path.exists() {
            return Ok(());
        }
        let mut store = SecretStore::open(&path, self.vault_root())
            .map_err(|err| format!("无法打开密钥库：{}", format_core_error(&err)))?;
        store
            .discard_secret(id)
            .map_err(|err| format!("无法移除秘密内容：{}", format_core_error(&err)))
    }

    /// Remove keystore entries that are no longer referenced by any note on
    /// disk. Cleanup is delegated to core's atomic prune helper, which trims
    /// and deduplicates `ids`, returns early without touching the vault for an
    /// empty request, and holds the vault lock across the whole note scan,
    /// keystore validation and single atomic save. That prevents a concurrent
    /// writer from inserting a new reference between scan and delete; a
    /// missing keystore is never created and any scan/read or keystore-unlock
    /// failure surfaces before a single key is removed.
    pub fn secret_prune(&self, ids: Vec<String>) -> Result<Vec<String>, String> {
        vein_core::secret::prune_unreferenced_secrets(self.runtime.note(), self.config_dir(), &ids)
            .map_err(|err| format!("无法清理密钥库条目：{}", format_core_error(&err)))
    }

    pub fn shutdown(&mut self) {
        self.runtime.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_secret_backend(root: &Path) -> DesktopBackend {
        DesktopBackend::open(
            &root.join("vault"),
            Some(root.join("cache")),
            root.join("config"),
        )
        .expect("backend opens")
    }

    #[test]
    fn runtime_patrol_targets_use_secondary_detail_prefix() {
        assert_eq!(ui_target(NavigationTarget::ReviewDue), "patrol:review");
        assert_eq!(ui_target(NavigationTarget::Expired), "patrol:expired");
        assert_eq!(ui_target(NavigationTarget::BrokenLink), "patrol:link");
        assert_eq!(ui_target(NavigationTarget::IndexIssue), "patrol:inspect");
        assert_eq!(ui_target(NavigationTarget::Other), "patrol:inspect");
    }

    #[test]
    fn runtime_notification_keeps_its_own_patrol_run_snapshot() {
        let now = Utc::now();
        let run = PatrolRun {
            id: "run-older".to_string(),
            started_at: now,
            finished_at: now,
            findings: Vec::new(),
            new_findings: 0,
            total_findings: 0,
            summary: "巡检完成：未发现问题。".to_string(),
            notified_system: false,
            system_notification_error: None,
        };
        let item = InAppNotification {
            id: "notice-1".to_string(),
            created_at: now,
            title: "巡检发现 1 个新问题".to_string(),
            body: "summary".to_string(),
            read: false,
            target: NavigationTarget::ReviewDue,
            run: Some(run),
        };
        let wire = wire_notification(&item);
        assert_eq!(wire.target, "patrol:review");
        assert_eq!(wire.action, "查看");
        assert_eq!(wire.patrol_run.unwrap().id, "run-older");
    }

    #[test]
    fn secret_key_status_initializes_and_rotation_rewraps_without_losing_blocks() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let initial = backend
            .secret_key_status()
            .expect("status initializes keystore");
        assert!(initial.initialized);
        assert_eq!(initial.secrets_count, Some(0));
        assert!(initial.rotated_at.is_none());
        let fingerprint = initial.fingerprint.clone().expect("fingerprint");
        let keystore = default_keystore_path(backend.config_dir(), backend.vault_root());
        assert!(keystore.is_file());
        assert!(!keystore.starts_with(backend.vault_root()));

        let block = backend
            .secret_create("测试凭据", "test-secret-value")
            .expect("secret create");
        assert_eq!(block.v, 1);
        assert_eq!(backend.secret_decrypt(&block).unwrap(), "test-secret-value");
        assert_eq!(backend.secret_key_status().unwrap().secrets_count, Some(1));

        let rotated = backend.secret_key_rotate().expect("rotate master key");
        assert_eq!(rotated.secrets_count, Some(1));
        assert_ne!(rotated.fingerprint.as_deref(), Some(fingerprint.as_str()));
        assert!(rotated.rotated_at.is_some());
        assert_eq!(backend.secret_decrypt(&block).unwrap(), "test-secret-value");
        backend.shutdown();
    }

    #[test]
    fn secret_update_and_remove_keep_the_keystore_in_sync() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let block = backend
            .secret_create("测试凭据", "first-value")
            .expect("secret create");
        let updated = backend
            .secret_update(&block, "second-value")
            .expect("secret update");
        assert_eq!(updated.id, block.id);
        assert_ne!(updated.ciphertext, block.ciphertext);
        assert_eq!(backend.secret_decrypt(&updated).unwrap(), "second-value");
        assert_eq!(backend.secret_key_status().unwrap().secrets_count, Some(1));
        backend.secret_remove(&updated.id).expect("secret remove");
        assert_eq!(backend.secret_key_status().unwrap().secrets_count, Some(0));
        assert!(backend.secret_decrypt(&updated).is_err());
        // Removing an already-discarded id is harmless.
        backend
            .secret_remove(&updated.id)
            .expect("idempotent remove");
        backend.shutdown();
    }

    #[test]
    fn secret_backup_roundtrip_validates_before_replacing_the_keystore() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let passphrase = "test-passphrase-2026";
        let block = backend
            .secret_create("测试凭据", "backup-value")
            .expect("secret create");
        let exported = backend
            .secret_key_export(passphrase)
            .expect("export backup");
        assert!(!exported.is_empty());
        assert!(!exported.contains("backup-value"));
        let before = backend.secret_key_status().unwrap();

        // A wrong passphrase must not replace the live keystore.
        let wrong = backend
            .secret_key_import(&exported, "wrong-passphrase-2026")
            .expect_err("wrong passphrase is rejected");
        assert!(!wrong.contains("backup-value"));
        assert!(!wrong.contains(passphrase));
        assert_eq!(
            backend.secret_key_status().unwrap().fingerprint,
            before.fingerprint
        );
        assert_eq!(backend.secret_decrypt(&block).unwrap(), "backup-value");

        // Importing replaces the keystore, so a later secret disappears while
        // the backed-up secret and its block keep working.
        let extra = backend
            .secret_create("另一条", "extra-value")
            .expect("second secret");
        assert_eq!(backend.secret_key_status().unwrap().secrets_count, Some(2));
        let restored = backend
            .secret_key_import(&exported, passphrase)
            .expect("import backup");
        assert_eq!(restored.secrets_count, Some(1));
        assert_eq!(restored.fingerprint, before.fingerprint);
        assert_eq!(backend.secret_decrypt(&block).unwrap(), "backup-value");
        assert!(backend.secret_decrypt(&extra).is_err());
        backend.shutdown();
    }

    #[test]
    fn secret_prune_keeps_referenced_inline_and_fenced_blocks_and_removes_orphans() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let inline_block = backend
            .secret_create("行内字段", "inline-value")
            .expect("inline secret");
        let fence_block = backend
            .secret_create("旧围栏", "fence-value")
            .expect("fenced secret");
        let orphan_block = backend
            .secret_create("孤立条目", "orphan-value")
            .expect("orphan secret");
        let inline_note = format!(
            "# 引用\n\n字段：{}\n",
            vein_core::secret::render_inline_secret("行内字段", &inline_block)
        );
        let fence_note = format!(
            "# 旧格式\n\n{}",
            vein_core::secret::render_secret_block(&fence_block)
        );
        std::fs::write(backend.vault_root().join("inline-secret.md"), inline_note).unwrap();
        std::fs::write(backend.vault_root().join("legacy-secret.md"), fence_note).unwrap();

        let removed = backend
            .secret_prune(vec![
                inline_block.id.clone(),
                fence_block.id.clone(),
                orphan_block.id.clone(),
                orphan_block.id.clone(),
                "sec_already_missing".to_string(),
            ])
            .expect("prune unreferenced secrets");
        assert_eq!(
            removed,
            vec![orphan_block.id.clone(), "sec_already_missing".to_string()]
        );
        assert_eq!(
            backend.secret_decrypt(&inline_block).unwrap(),
            "inline-value"
        );
        assert_eq!(backend.secret_decrypt(&fence_block).unwrap(), "fence-value");
        assert!(backend.secret_decrypt(&orphan_block).is_err());
        assert_eq!(backend.secret_key_status().unwrap().secrets_count, Some(2));
        backend.shutdown();
    }

    #[test]
    fn secret_prune_without_a_keystore_returns_cleared_ids_without_creating_one() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let keystore = default_keystore_path(backend.config_dir(), backend.vault_root());
        assert!(!keystore.exists());
        assert!(backend.secret_prune(Vec::new()).unwrap().is_empty());
        assert!(
            !keystore.exists(),
            "empty cleanup must not initialize the keystore"
        );
        let cleared = backend
            .secret_prune(vec!["sec_not_here".to_string()])
            .expect("missing keystore entries are already cleared");
        assert_eq!(cleared, vec!["sec_not_here".to_string()]);
        assert!(
            !keystore.exists(),
            "cleanup must never create a missing keystore"
        );
        backend.shutdown();
    }

    #[test]
    fn secret_prune_refuses_corrupt_keystore_and_leaves_it_untouched() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let orphan = backend
            .secret_create("孤立条目", "orphan-secret-value")
            .expect("orphan secret");
        let keystore = default_keystore_path(backend.config_dir(), backend.vault_root());
        let corrupted = b"{\"corrupted\": \"not-a-keystore-marker\"}";
        std::fs::write(&keystore, corrupted).unwrap();
        let error = backend
            .secret_prune(vec![orphan.id.clone()])
            .expect_err("corrupt keystore must fail cleanup");
        assert!(!error.contains("orphan-secret-value"));
        assert!(!error.contains("not-a-keystore-marker"));
        assert_eq!(
            std::fs::read(&keystore).unwrap(),
            corrupted,
            "no deletion or rewrite may occur when the keystore cannot be opened"
        );
        backend.shutdown();
    }

    #[test]
    fn secret_prune_waits_for_a_held_vault_lock_and_respects_a_new_reference() {
        let root = tempfile::tempdir().unwrap();
        let mut backend = open_secret_backend(root.path());
        let block = backend
            .secret_create("并发引用", "concurrent-value")
            .expect("concurrent secret");
        let vault_root = backend.vault_root().to_path_buf();
        let note_body = format!(
            "# 并发保存\n\n字段：{}\n",
            vein_core::secret::render_inline_secret("并发引用", &block)
        );
        let (locked_tx, locked_rx) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            let _guard = vein_core::lock::VaultLock::acquire(&vault_root, 2_000)
                .expect("writer acquires the vault lock");
            std::fs::write(vault_root.join("concurrent-secret.md"), note_body)
                .expect("writer saves a referencing note");
            locked_tx.send(()).expect("notify writer lock held");
            std::thread::sleep(std::time::Duration::from_millis(150));
            // Dropping the guard lets cleanup acquire the lock and scan the
            // reference that was written while cleanup was still waiting.
        });
        locked_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("writer held the vault lock before cleanup starts");
        let removed = backend
            .secret_prune(vec![block.id.clone()])
            .expect("cleanup waits for the writer lock before scanning");
        writer.join().expect("writer finishes");
        assert!(
            removed.is_empty(),
            "a reference saved under the lock before cleanup scans must be preserved"
        );
        assert_eq!(backend.secret_decrypt(&block).unwrap(), "concurrent-value");
        assert_eq!(backend.secret_key_status().unwrap().secrets_count, Some(1));
        backend.shutdown();
    }
}
