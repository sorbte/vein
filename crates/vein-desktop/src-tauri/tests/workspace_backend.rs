use std::fs;
use std::net::TcpListener;
use std::time::{SystemTime, UNIX_EPOCH};

use vein_core::config::{McpPermission, McpPermissions, McpWriteMode, load_config};
use vein_core::model::body_digest;
use vein_desktop::desktop_backend::{
    DeleteNoteRequest, DesktopBackend, RenameNoteRequest, SaveNoteRequest, SeedNote, StatusRequest,
    TrustReviewRequest, VerifyPersonalRequest, WireMetadata, WireVerification,
};
use vein_runtime::settings::DesktopSettings;

fn seed(title: &str, body: &str, trusted: bool) -> SeedNote {
    SeedNote {
        title: title.to_string(),
        markdown: body.to_string(),
        metadata: WireMetadata {
            summary: "真实后端测试笔记".to_string(),
            kind: "knowledge".to_string(),
            status: "active".to_string(),
            tags: vec!["测试".to_string()],
            ..WireMetadata::default()
        },
        verification: WireVerification {
            trust: if trusted {
                "trusted".to_string()
            } else {
                "untrusted".to_string()
            },
            verified_by: if trusted {
                "human".to_string()
            } else {
                "none".to_string()
            },
            verification_basis: if trusted {
                "测试核实依据".to_string()
            } else {
                String::new()
            },
            review_basis: if trusted {
                "测试评审依据".to_string()
            } else {
                String::new()
            },
            ..WireVerification::default()
        },
    }
}

fn open_backend(root: &std::path::Path) -> DesktopBackend {
    DesktopBackend::open(
        &root.join("vault"),
        Some(root.join("cache")),
        root.join("config"),
    )
    .expect("backend opens")
}

fn ulid_for(index: u128) -> String {
    const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut value = index;
    let mut out = [b'0'; 26];
    for slot in out.iter_mut().rev() {
        *slot = ALPHABET[(value & 31) as usize];
        value >>= 5;
    }
    String::from_utf8(out.to_vec()).unwrap()
}

fn trusted_ai_markdown(id: &str, title: &str, body: &str, digest_source: &str) -> String {
    format!(
        "---\nschema: 1\nid: {id}\ntitle: {title}\nsummary: 可信绑定测试\nkind: knowledge\nstatus: active\ntags:\n  - 测试\ncreated_at: 2026-01-01T00:00:00Z\nupdated_at: 2026-01-01T00:00:00Z\ntrust: trusted\norigin: ai\ntrust_reviewed_by: ai\ntrust_reviewed_at: 2026-01-01T00:00:00Z\ntrust_review_basis: 合成评审依据\ntrust_body_digest: {}\n---\n{body}",
        body_digest(digest_source)
    )
}

#[test]
fn explicit_folder_roundtrips_and_omitted_metadata_preserves_it() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let mut custom = seed("文件夹笔记", "## 正文\n\n内容", false);
    custom.metadata.folder = Some("Rust 异步".to_string());
    let created = backend
        .create_note(custom)
        .expect("create note with folder");
    assert_eq!(created.metadata.folder.as_deref(), Some("Rust 异步"));
    let disk_path = backend.vault_root().join(&created.path);
    assert!(
        fs::read_to_string(&disk_path)
            .unwrap()
            .contains("folder: Rust 异步")
    );

    // Legacy/older metadata payloads omit `folder`: saving other fields must
    // preserve the stored folder instead of clearing it.
    let saved = backend
        .save_note(SaveNoteRequest {
            id: created.id.clone(),
            expected_revision: created.revision.clone(),
            title: "文件夹笔记".to_string(),
            markdown: None,
            metadata: WireMetadata {
                summary: "更新摘要".to_string(),
                kind: "knowledge".to_string(),
                status: "active".to_string(),
                tags: vec!["rust".to_string()],
                ..WireMetadata::default()
            },
            verification: created.verification.clone(),
        })
        .expect("save legacy metadata");
    assert_eq!(saved.metadata.folder.as_deref(), Some("Rust 异步"));
    assert!(
        fs::read_to_string(&disk_path)
            .unwrap()
            .contains("folder: Rust 异步")
    );

    // New frontends send an empty string to clear the explicit folder.
    let mut cleared_meta = saved.metadata.clone();
    cleared_meta.folder = Some(String::new());
    let cleared = backend
        .save_note(SaveNoteRequest {
            id: created.id.clone(),
            expected_revision: saved.revision.clone(),
            title: "文件夹笔记".to_string(),
            markdown: None,
            metadata: cleared_meta,
            verification: saved.verification.clone(),
        })
        .expect("clear folder");
    assert_eq!(cleared.metadata.folder, None);
    assert!(
        !fs::read_to_string(&disk_path)
            .unwrap()
            .contains("folder: Rust 异步")
    );
    let snapshot = backend.workspace_load(false).unwrap();
    let wire = snapshot
        .notes
        .iter()
        .find(|note| note.id == created.id)
        .unwrap();
    assert_eq!(wire.metadata.folder, None);

    // Older clients omitting the field entirely deserialize as `None`.
    let parsed: WireMetadata = serde_json::from_value(serde_json::json!({
        "summary": "",
        "kind": "knowledge",
        "status": "active",
        "tags": [],
        "appliesTo": [],
        "sources": [],
        "reviewAfter": "",
        "expiresAt": "",
        "supersededBy": ""
    }))
    .unwrap();
    assert!(parsed.folder.is_none());
}

#[test]
fn folder_commands_persist_empty_custom_folders_and_track_note_moves() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());

    let initial = backend.folders().expect("list initial folders");
    assert_eq!(initial.default_folder, "草稿");
    assert_eq!(
        initial
            .folders
            .iter()
            .map(|folder| folder.name.as_str())
            .collect::<Vec<_>>(),
        vec!["原则", "工作方式", "项目", "草稿"]
    );
    assert!(initial.folders.iter().all(|folder| folder.built_in));
    assert!(initial.warnings.is_empty());

    let created = backend
        .create_folder(" 读书笔记 ")
        .expect("create custom folder");
    assert_eq!(created.name, "读书笔记");
    assert_eq!(created.note_count, 0);
    assert!(!created.built_in);
    backend
        .create_folder("空文件夹")
        .expect("create second custom folder");
    let persisted = fs::read_to_string(backend.vault_root().join(".vein/folders.toml"))
        .expect("folders.toml is written");
    assert!(persisted.contains("读书笔记"), "{persisted}");
    assert!(persisted.contains("空文件夹"), "{persisted}");
    // Creating a folder never creates a filesystem directory or note.
    assert!(!backend.vault_root().join("读书笔记").exists());

    let listed = backend.folders().unwrap();
    assert!(
        listed
            .folders
            .iter()
            .any(|folder| folder.name == "读书笔记" && folder.note_count == 0 && !folder.built_in)
    );

    // Duplicate persisted names, built-ins and invalid names map to core error codes.
    assert!(
        backend
            .create_folder("读书笔记")
            .unwrap_err()
            .contains("TARGET_EXISTS")
    );
    assert!(
        backend
            .create_folder("项目")
            .unwrap_err()
            .contains("TARGET_EXISTS")
    );
    assert!(
        backend
            .create_folder("a/b")
            .unwrap_err()
            .contains("INVALID_INPUT")
    );

    // A note starting in a built-in folder can be moved to a custom folder by
    // saving its metadata, mirroring the library drag/drop path.
    let mut note = seed("可移动笔记", "## 正文\n\n内容", false);
    note.metadata.folder = Some("项目".to_string());
    let created_note = backend.create_note(note).expect("create note with folder");
    let listed = backend.folders().unwrap();
    assert_eq!(
        listed
            .folders
            .iter()
            .find(|folder| folder.name == "项目")
            .unwrap()
            .note_count,
        1
    );
    let moved = backend
        .save_note(SaveNoteRequest {
            id: created_note.id.clone(),
            expected_revision: created_note.revision.clone(),
            title: created_note.title.clone(),
            markdown: None,
            metadata: WireMetadata {
                folder: Some("读书笔记".to_string()),
                ..created_note.metadata.clone()
            },
            verification: created_note.verification.clone(),
        })
        .expect("move note into custom folder");
    assert_eq!(moved.metadata.folder.as_deref(), Some("读书笔记"));
    let listed = backend.folders().unwrap();
    assert_eq!(
        listed
            .folders
            .iter()
            .find(|folder| folder.name == "读书笔记")
            .unwrap()
            .note_count,
        1
    );
    assert_eq!(
        listed
            .folders
            .iter()
            .find(|folder| folder.name == "项目")
            .unwrap()
            .note_count,
        0
    );

    // Restart/reopen: the empty persisted folder and the custom folder with a
    // note are both listed again from disk.
    drop(backend);
    let mut reopened = open_backend(root.path());
    let listed = reopened.folders().expect("list folders after reopen");
    assert!(
        listed
            .folders
            .iter()
            .any(|folder| folder.name == "空文件夹" && folder.note_count == 0)
    );
    assert!(
        listed
            .folders
            .iter()
            .any(|folder| folder.name == "读书笔记" && folder.note_count == 1)
    );

    // Deleting a persisted empty folder removes it from disk and from listings.
    reopened
        .delete_folder(" 空文件夹 ")
        .expect("delete persisted empty folder");
    let persisted = fs::read_to_string(reopened.vault_root().join(".vein/folders.toml")).unwrap();
    assert!(!persisted.contains("空文件夹"), "{persisted}");
    let listed = reopened.folders().unwrap();
    assert!(
        listed
            .folders
            .iter()
            .all(|folder| folder.name != "空文件夹")
    );
    // Built-in and no-longer-persisted names keep their core error codes.
    assert!(
        reopened
            .delete_folder("项目")
            .unwrap_err()
            .contains("INVALID_INPUT")
    );
    assert!(
        reopened
            .delete_folder("空文件夹")
            .unwrap_err()
            .contains("NOT_FOUND")
    );

    // Deleting the persisted name of a folder still used by a note only clears
    // configuration; the note keeps its assignment and the folder stays listed.
    reopened
        .delete_folder("读书笔记")
        .expect("delete persisted name used by a note");
    let listed = reopened.folders().unwrap();
    assert!(
        listed
            .folders
            .iter()
            .any(|folder| folder.name == "读书笔记" && !folder.built_in)
    );
    let snapshot = reopened.workspace_load(false).unwrap();
    let stored = snapshot
        .notes
        .iter()
        .find(|wire| wire.id == created_note.id)
        .unwrap();
    assert_eq!(stored.metadata.folder.as_deref(), Some("读书笔记"));
}

#[test]
fn save_reload_conflict_verify_trust_rename_archive_delete_are_real() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    assert!(backend.workspace_load(true).unwrap().notes.is_empty());

    let created = backend
        .create_note(seed("落盘测试", "", false))
        .expect("create note");
    let id = created.id.clone();
    assert!(created.revision.starts_with("blake3:"));
    assert_eq!(created.markdown, "");

    let saved = backend
        .save_note(SaveNoteRequest {
            id: id.clone(),
            expected_revision: created.revision.clone(),
            title: "落盘测试".to_string(),
            markdown: Some("## 真实写入\n\n第一段 **粗体**。\n\n- [ ] 待办\n".to_string()),
            metadata: created.metadata.clone(),
            verification: created.verification.clone(),
        })
        .expect("save note");
    assert_ne!(saved.revision, created.revision);
    assert!(saved.markdown.contains("第一段"));

    // The core owns the real Markdown file and YAML frontmatter.
    let disk_path = backend.vault_root().join(&saved.path);
    let disk = fs::read_to_string(&disk_path).expect("markdown must exist on disk");
    assert!(disk.contains("title: 落盘测试"));
    assert!(disk.contains("第一段 **粗体**"));
    assert!(disk.contains("id: "));

    // A stale revision is rejected and must not overwrite newer disk bytes.
    let stale = backend.save_note(SaveNoteRequest {
        id: id.clone(),
        expected_revision: created.revision.clone(),
        title: "过期写入".to_string(),
        markdown: Some("不应落盘".to_string()),
        metadata: created.metadata.clone(),
        verification: created.verification.clone(),
    });
    assert!(stale.is_err());
    assert_eq!(fs::read_to_string(&disk_path).unwrap(), disk);

    // A fresh backend instance is equivalent to relaunching the desktop app.
    let mut reopened = open_backend(root.path());
    let loaded = reopened.workspace_load(true).unwrap();
    assert_eq!(loaded.notes.len(), 1);
    let note = &loaded.notes[0];
    assert_eq!(note.id, id);
    assert_eq!(note.title, "落盘测试");
    // Bootstrap/workspace load is metadata-only: no body bytes, no revision
    // hash and no body-derived trust state are sent for every note.
    assert!(!note.content_loaded);
    assert_eq!(note.markdown, "");
    assert_eq!(note.revision, "");
    assert_eq!(note.metadata.tags, vec!["测试".to_string()]);
    // Opening the note reads exactly one file and returns the full wire note.
    let full = reopened
        .read_note_at(&id, Some(&note.path))
        .expect("read full note on demand");
    assert!(full.content_loaded);
    assert_eq!(full.markdown, saved.markdown);
    assert_eq!(full.metadata.tags, vec!["测试".to_string()]);
    assert_eq!(full.verification.trust, "untrusted");
    assert!(full.verification.review_required);
    assert!(!full.verification.provisional);
    assert!(!full.revision.is_empty());

    // Personal verification records the check/date but never changes trust.
    let verified = backend
        .verify_personal(VerifyPersonalRequest {
            id: id.clone(),
            expected_revision: full.revision.clone(),
            basis: "逐字核对原始资料".to_string(),
            review_after: "2027-06-30".to_string(),
        })
        .expect("personal verify");
    assert_eq!(verified.verification.trust, "untrusted");
    assert_eq!(verified.verification.verified_by, "human");
    assert_eq!(verified.verification.next_review, "2027-06-30");
    assert_eq!(verified.metadata.status, "active");

    // Trust is a separate one-click state: no textual review basis is needed
    // from the human UI, and a human-origin note keeps trust across body edits.
    let promoted = backend
        .trust_review(TrustReviewRequest {
            id: id.clone(),
            expected_revision: verified.revision.clone(),
            trusted: true,
            basis: String::new(),
        })
        .expect("promote trust without a text basis");
    assert_eq!(promoted.verification.trust, "trusted");

    let edited = backend
        .save_note(SaveNoteRequest {
            id: id.clone(),
            expected_revision: promoted.revision.clone(),
            title: "落盘测试".to_string(),
            markdown: Some("## 修改后的正文\n\n正文已变化。\n".to_string()),
            metadata: promoted.metadata.clone(),
            verification: promoted.verification.clone(),
        })
        .expect("edit human-authored body");
    assert_eq!(edited.verification.trust, "trusted");
    assert!(!edited.verification.review_required);

    let downgraded = backend
        .trust_review(TrustReviewRequest {
            id: id.clone(),
            expected_revision: edited.revision.clone(),
            trusted: false,
            basis: String::new(),
        })
        .expect("downgrade trust");
    assert_eq!(downgraded.verification.trust, "untrusted");
    let restored = backend
        .trust_review(TrustReviewRequest {
            id: id.clone(),
            expected_revision: downgraded.revision.clone(),
            trusted: true,
            basis: String::new(),
        })
        .expect("promote trust again");
    assert_eq!(restored.verification.trust, "trusted");

    // Explicit rename changes both frontmatter title and the Markdown filename.
    let renamed = backend
        .rename_note(RenameNoteRequest {
            id: id.clone(),
            expected_revision: restored.revision.clone(),
            title: "新的文件名".to_string(),
        })
        .expect("rename note");
    assert_eq!(renamed.title, "新的文件名");
    assert_ne!(renamed.path, edited.path);
    assert!(!backend.vault_root().join(&edited.path).exists());
    assert!(backend.vault_root().join(&renamed.path).exists());
    let renamed_disk = fs::read_to_string(backend.vault_root().join(&renamed.path)).unwrap();
    assert!(renamed_disk.contains("title: 新的文件名"));

    // Archive persists as a real status and remains enumerable.
    let archived = backend
        .set_status(StatusRequest {
            id: id.clone(),
            expected_revision: renamed.revision.clone(),
            status: "archived".to_string(),
        })
        .expect("archive");
    assert_eq!(archived.metadata.status, "archived");
    assert_eq!(backend.workspace_load(true).unwrap().notes.len(), 1);

    let restored = backend
        .set_status(StatusRequest {
            id: id.clone(),
            expected_revision: archived.revision.clone(),
            status: "active".to_string(),
        })
        .expect("unarchive");
    assert_eq!(restored.metadata.status, "active");

    // Delete is real, removes the Markdown file, and is idempotent.
    let key = format!(
        "desktop-test-delete-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let deleted = backend
        .delete_note(DeleteNoteRequest {
            id: id.clone(),
            expected_revision: restored.revision.clone(),
            idempotency_key: key.clone(),
        })
        .expect("delete");
    assert!(!deleted.already_deleted);
    assert!(!backend.vault_root().join(&restored.path).exists());
    assert!(backend.workspace_load(true).unwrap().notes.is_empty());

    let replay = backend
        .delete_note(DeleteNoteRequest {
            id: id.clone(),
            expected_revision: restored.revision,
            idempotency_key: key,
        })
        .expect("idempotent replay");
    assert!(replay.already_deleted);

    backend.shutdown();
    reopened.shutdown();
}

#[test]
fn seed_workspace_is_one_time_and_keeps_archived_notes() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let mut archived = seed("归档样例", "归档正文", true);
    archived.metadata.status = "archived".to_string();
    let seeded = backend
        .seed_workspace(vec![seed("示例一", "正文一", true), archived])
        .expect("seed");
    assert_eq!(seeded.notes.len(), 2);
    assert!(
        backend
            .seed_workspace(vec![seed("重复写入", "不应写入", false)])
            .is_err()
    );
    let snapshot = backend.workspace_load(true).unwrap();
    let archived_view = snapshot
        .notes
        .iter()
        .find(|note| note.title == "归档样例")
        .unwrap();
    assert_eq!(archived_view.metadata.status, "archived");
    assert_eq!(archived_view.verification.trust, "trusted");
    assert_eq!(archived_view.verification.verified_by, "human");
    assert_eq!(
        archived_view.verification.verification_basis,
        "测试核实依据"
    );
    assert!(!archived_view.verification.verified_at.is_empty());
    backend.shutdown();
}

#[test]
fn fresh_vault_bootstrap_seeds_welcome_note_once_and_never_reseeds_after_delete() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let first = backend.bootstrap(false).expect("bootstrap fresh vault");
    assert_eq!(first.workspace.notes.len(), 1);
    let welcome = &first.workspace.notes[0];
    assert_eq!(welcome.title, "入门笔记");
    assert_eq!(welcome.metadata.status, "active");
    assert_eq!(welcome.metadata.kind, "knowledge");
    assert_eq!(welcome.metadata.tags, vec!["入门".to_string()]);
    assert_eq!(welcome.verification.trust, "trusted");
    assert!(!welcome.verification.review_required);
    // Like any newly created human note: trusted by origin, not yet verified
    // with a factual verification basis, and reviewed by its human creator.
    assert_eq!(welcome.verification.verified_by, "none");
    assert_eq!(welcome.verification.reviewed_by, "human");
    assert!(!welcome.content_loaded);
    assert_eq!(welcome.markdown, "");
    assert_eq!(welcome.revision, "");
    let welcome_id = welcome.id.clone();
    let welcome_path = welcome.path.clone();
    let full_welcome = backend
        .read_note_at(&welcome_id, Some(&welcome_path))
        .expect("read the welcome note on demand");
    assert!(full_welcome.content_loaded);
    assert_eq!(full_welcome.verification.trust, "trusted");
    assert!(
        full_welcome
            .markdown
            .contains("欢迎来到知脉。这是一篇真正属于你的笔记。")
    );
    assert!(
        full_welcome
            .markdown
            .contains("- [ ] 把这一条改成你今天想记下的事")
    );
    assert!(
        full_welcome
            .markdown
            .contains("- [ ] 新建一篇笔记，再用 `[[入门笔记]]` 链接回来")
    );
    assert!(
        full_welcome
            .markdown
            .contains("- [ ] 不需要时，从「⋯」里归档，再到「归档」里永久删除")
    );
    assert!(
        full_welcome
            .markdown
            .contains("知脉把这些文字保存在本机，其余空间留给你自己写。")
    );
    let disk_path = backend.vault_root().join(&welcome.path);
    let disk = fs::read_to_string(&disk_path).expect("welcome note is persisted");
    assert!(disk.contains("title: 入门笔记"));
    assert!(disk.contains("欢迎来到知脉"));
    let marker = backend
        .vault_root()
        .join(".vein")
        .join("desktop-welcome.done");
    assert!(marker.exists());

    // A later bootstrap (with the default-vault flag as well) must not duplicate it.
    let second = backend.bootstrap(true).expect("second bootstrap");
    assert_eq!(second.workspace.notes.len(), 1);

    let id = welcome_id;
    let archived = backend
        .set_status(StatusRequest {
            id: id.clone(),
            expected_revision: full_welcome.revision.clone(),
            status: "archived".to_string(),
        })
        .expect("archive welcome note");
    backend.shutdown();

    // The archived note remains on disk, so relaunching still must not add another.
    let mut reopened = open_backend(root.path());
    let after_archive = reopened.bootstrap(false).expect("bootstrap archived vault");
    assert_eq!(after_archive.workspace.notes.len(), 1);
    assert_eq!(after_archive.workspace.notes[0].id, id);
    assert_eq!(after_archive.workspace.notes[0].metadata.status, "archived");

    let deleted = reopened
        .delete_note(DeleteNoteRequest {
            id: id.clone(),
            expected_revision: archived.revision,
            idempotency_key: "welcome-delete-test".to_string(),
        })
        .expect("permanently delete welcome note");
    assert!(!deleted.already_deleted);
    reopened.shutdown();

    // Deleting the welcome note is a valid choice: relaunch gives a real empty vault.
    let mut reopened_after_delete = open_backend(root.path());
    let empty = reopened_after_delete
        .bootstrap(false)
        .expect("bootstrap after delete");
    assert!(empty.workspace.notes.is_empty());
    assert!(empty.workspace.warnings.is_empty());
    assert!(!disk_path.exists());
    assert!(marker.exists());
    reopened_after_delete.shutdown();
}

#[test]
fn existing_initialized_empty_vault_is_not_given_a_welcome_note() {
    let root = tempfile::tempdir().unwrap();
    // Simulate a vault initialized by an older launch (or previous use) with no notes.
    let mut first = open_backend(root.path());
    first.shutdown();

    let mut upgraded = open_backend(root.path());
    let boot = upgraded
        .bootstrap(false)
        .expect("bootstrap existing empty vault");
    assert!(boot.workspace.notes.is_empty());
    assert!(
        root.path()
            .join("vault")
            .join(".vein")
            .join("desktop-welcome.done")
            .exists()
    );
    upgraded.shutdown();
}

#[test]
fn fresh_folder_with_unmanaged_markdown_is_not_treated_as_empty_for_welcome() {
    let root = tempfile::tempdir().unwrap();
    let vault = root.path().join("vault");
    fs::create_dir_all(&vault).unwrap();
    let user_file = vault.join("我的旧笔记.md");
    fs::write(&user_file, "旧内容，不属于默认种子\n").unwrap();

    let mut backend = open_backend(root.path());
    let boot = backend.bootstrap(false).expect("bootstrap user folder");
    assert!(boot.workspace.notes.is_empty());
    assert!(!boot.workspace.warnings.is_empty());
    assert_eq!(
        fs::read_to_string(&user_file).unwrap(),
        "旧内容，不属于默认种子\n"
    );
    assert!(vault.join(".vein").join("desktop-welcome.done").exists());
    backend.shutdown();
}

#[test]
fn autosave_title_change_keeps_markdown_filename_in_sync() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let created = backend
        .create_note(seed("未命名笔记", "初始正文", false))
        .unwrap();
    assert!(created.path.ends_with("未命名笔记.md"));
    let saved = backend
        .save_note(SaveNoteRequest {
            id: created.id.clone(),
            expected_revision: created.revision.clone(),
            title: "自动同步文件名".to_string(),
            markdown: None,
            metadata: created.metadata.clone(),
            verification: created.verification.clone(),
        })
        .unwrap();
    assert!(
        saved.path.ends_with("自动同步文件名.md"),
        "path={}",
        saved.path
    );
    assert!(!backend.vault_root().join(&created.path).exists());
    let mut reopened = open_backend(root.path());
    let loaded = reopened.workspace_load(true).unwrap();
    assert_eq!(loaded.notes.len(), 1);
    assert_eq!(loaded.notes[0].title, "自动同步文件名");
    assert_eq!(loaded.notes[0].path, saved.path);
    assert!(!loaded.notes[0].content_loaded);
    assert_eq!(loaded.notes[0].revision, "");
    let full = reopened
        .read_note_at(&saved.id, Some(&loaded.notes[0].path))
        .expect("read renamed note");
    assert_eq!(full.revision, saved.revision);
    assert_eq!(full.markdown, "初始正文");
    reopened.shutdown();
    backend.shutdown();
}

#[test]
fn trusted_seed_without_basis_is_allowed_and_save_cannot_escalate_trust() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let trusted_seed = backend
        .create_note(SeedNote {
            title: "无依据可信种子".to_string(),
            markdown: "人建的笔记默认可信".to_string(),
            metadata: WireMetadata::default(),
            verification: WireVerification {
                trust: "trusted".to_string(),
                ..WireVerification::default()
            },
        })
        .expect("human-created trusted seed does not require a text basis");
    assert_eq!(trusted_seed.verification.trust, "trusted");
    assert!(trusted_seed.verification.review_basis.is_empty());
    let edited_human = backend
        .save_note(SaveNoteRequest {
            id: trusted_seed.id.clone(),
            expected_revision: trusted_seed.revision.clone(),
            title: "无依据可信种子".to_string(),
            markdown: Some("人建的笔记修改正文后仍可信".to_string()),
            metadata: trusted_seed.metadata.clone(),
            verification: trusted_seed.verification.clone(),
        })
        .expect("human-origin default trust survives body save");
    assert_eq!(edited_human.verification.trust, "trusted");
    assert!(!edited_human.verification.review_required);
    let raw = "> [!WARNING]\n> 保留提示语义\n\n3. 第三项\n4. 第四项\n\n- 父项\n  - 嵌套子项\n";
    let created = backend
        .create_note(SeedNote {
            title: "原始 Markdown".to_string(),
            markdown: raw.to_string(),
            metadata: WireMetadata::default(),
            verification: WireVerification::default(),
        })
        .unwrap();
    // A forged trusted flag in a normal content save must not grant trust.
    let forged = backend
        .save_note(SaveNoteRequest {
            id: created.id.clone(),
            expected_revision: created.revision.clone(),
            title: "只改标题并暂不同步路径".to_string(),
            markdown: None,
            metadata: created.metadata.clone(),
            verification: WireVerification {
                trust: "trusted".to_string(),
                verification_basis: "伪造的保存字段".to_string(),
                ..created.verification.clone()
            },
        })
        .unwrap();
    assert_eq!(forged.verification.trust, "untrusted");
    let disk = fs::read_to_string(backend.vault_root().join(&forged.path)).unwrap();
    assert!(
        disk.ends_with(raw),
        "raw markdown must stay byte-identical: {disk}"
    );
    assert!(disk.contains("> [!WARNING]"));
    assert!(disk.contains("3. 第三项\n4. 第四项"));
    backend.shutdown();
}

#[test]
fn archived_origin_restores_deprecated_and_delete_clears_it() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let created = backend
        .create_note(seed("保留归档来源", "正文", false))
        .unwrap();
    let deprecated = backend
        .set_status(StatusRequest {
            id: created.id.clone(),
            expected_revision: created.revision,
            status: "deprecated".to_string(),
        })
        .unwrap();
    assert_eq!(deprecated.metadata.status, "deprecated");
    let archived = backend
        .set_status(StatusRequest {
            id: created.id.clone(),
            expected_revision: deprecated.revision,
            status: "archived".to_string(),
        })
        .unwrap();
    assert_eq!(archived.metadata.status, "archived");
    assert_eq!(
        backend
            .runtime_snapshot()
            .settings
            .ui
            .archived_origin
            .get(&created.id)
            .map(String::as_str),
        Some("deprecated")
    );
    let restored = backend
        .set_status(StatusRequest {
            id: created.id.clone(),
            expected_revision: archived.revision,
            status: "active".to_string(),
        })
        .unwrap();
    assert_eq!(restored.metadata.status, "deprecated");
    let deleted = backend
        .delete_note(DeleteNoteRequest {
            id: created.id.clone(),
            expected_revision: restored.revision,
            idempotency_key: "desktop-test-delete-origin".to_string(),
        })
        .unwrap();
    assert!(!deleted.already_deleted);
    assert!(
        !backend
            .runtime_snapshot()
            .settings
            .ui
            .archived_origin
            .contains_key(&created.id)
    );
    backend.shutdown();
}

#[test]
fn runtime_http_patrol_index_stdio_and_config_are_real() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    backend.create_note(seed("巡检样例", "正文", true)).unwrap();

    let status = backend.rebuild_index().unwrap();
    assert_eq!(status.index_documents, 1);
    assert!(!status.index_generation.is_empty());
    assert!(root.path().join("cache").exists());

    let patrol = backend.run_patrol_now().unwrap();
    assert!(patrol.recent_patrol.is_some());

    let stdio = backend.set_stdio(true, McpPermissions::NONE).unwrap();
    assert!(stdio.config_file.ends_with("desktop-settings.toml"));
    assert!(stdio.stdio_enabled);
    assert!(
        stdio.stdio_permissions.is_empty(),
        "enabling stdio must not grant any write capability"
    );
    assert_eq!(stdio.stdio_mode, "read-only");
    assert!(!stdio.stdio_allow_delete);
    let vault_config =
        fs::read_to_string(backend.vault_root().join(".vein").join("config.toml")).unwrap();
    assert!(vault_config.contains("enabled = true"));
    assert!(vault_config.contains("permissions = []"), "{vault_config}");
    assert!(vault_config.contains("read-only"));
    assert!(
        vault_config.contains("allow_delete = false"),
        "{vault_config}"
    );
    assert_eq!(
        load_config(backend.vault_root())
            .unwrap()
            .mcp
            .stdio
            .effective_permissions(),
        McpPermissions::NONE
    );

    // Pick an unused loopback port, then let the real runtime bind it.
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let mut settings = DesktopSettings::default();
    settings.http.enabled = true;
    settings.http.port = port;
    settings.http.bearer_token = Some("vein_runtime_test_token_only".to_string());
    settings.ui.theme = "dark".to_string();
    let running = backend.runtime_save_settings(settings.clone()).unwrap();
    assert!(
        running.http_status.running,
        "status: {:?}",
        running.http_status
    );
    assert_eq!(
        running.http_status.bound_addr.as_deref(),
        Some(format!("127.0.0.1:{port}").as_str())
    );
    assert_eq!(running.settings.ui.theme, "dark");
    assert!(
        root.path()
            .join("config")
            .join("desktop-settings.toml")
            .exists()
    );

    let disabled = backend
        .runtime_save_settings(DesktopSettings::default())
        .unwrap();
    assert!(!disabled.http_status.running);
    // Port is released after stopping.
    let rebound = TcpListener::bind(("127.0.0.1", port));
    assert!(rebound.is_ok());
    backend.shutdown();
}

#[test]
fn runtime_http_endpoints_serialize_snapshot_and_persist_split_toml() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let http_port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let https_port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let mut settings = DesktopSettings::default();
    settings.http.enabled = true;
    settings.http.port = http_port;
    settings.http.bearer_token = Some("vein_http_endpoint_token".to_string());
    // Create + delete without modify: every capability is independent, and
    // deletion does not depend on the legacy tier or allow_delete field.
    settings
        .http
        .set_permissions(McpPermissions::new(true, false, true));
    settings.https.enabled = true;
    settings.https.port = https_port;
    settings.https.bearer_token = Some("vein_https_endpoint_token".to_string());
    settings
        .https
        .set_permissions(McpPermissions::new(true, true, true));

    let saved = backend.runtime_save_settings(settings).unwrap();
    assert!(saved.http_status.running, "status: {:?}", saved.http_status);
    assert!(saved.http_status.http_running);
    assert!(saved.http_status.https_running);
    assert_eq!(
        saved.settings.http.effective_permissions(),
        McpPermissions::new(true, false, true)
    );
    assert_eq!(
        saved.settings.http.permissions,
        Some(vec![McpPermission::Create, McpPermission::Delete])
    );
    assert_eq!(
        saved.settings.http.write_mode,
        McpWriteMode::ReadOnly,
        "legacy mirror must stay conservative for a partial permission set"
    );
    assert!(!saved.settings.http.write_enabled);
    assert!(
        !saved.settings.http.allow_delete,
        "the legacy mirror must not claim delete while advertising read-only"
    );
    assert_eq!(
        saved.settings.https.effective_permissions(),
        McpPermissions::new(true, true, true)
    );
    assert_eq!(
        saved.settings.https.permissions,
        Some(vec![
            McpPermission::Create,
            McpPermission::Modify,
            McpPermission::Delete,
        ])
    );
    assert_eq!(saved.settings.https.write_mode, McpWriteMode::ReadWrite);
    assert!(saved.settings.https.write_enabled);
    assert!(saved.settings.https.allow_delete);
    assert!(saved.settings.https.tls_auto_generated);
    assert!(saved.settings.https.tls_cert_pem.is_some());
    assert!(saved.settings.https.tls_key_pem.is_some());
    assert_eq!(
        saved.settings.http.bearer_token.as_deref(),
        Some("vein_http_endpoint_token")
    );
    assert_eq!(
        saved.settings.https.bearer_token.as_deref(),
        Some("vein_https_endpoint_token")
    );

    // Runtime snapshot serializes two independent endpoint sections.
    let snapshot = serde_json::to_value(&saved).unwrap();
    let http = &snapshot["settings"]["http"];
    let https = &snapshot["settings"]["https"];
    assert_eq!(http["enabled"], true);
    assert_eq!(http["port"], http_port);
    assert_eq!(http["permissions"], serde_json::json!(["create", "delete"]));
    assert_eq!(http["write_mode"], "read-only");
    assert_eq!(http["write_enabled"], false);
    assert_eq!(http["allow_delete"], false);
    assert_eq!(http["bearer_token"], "vein_http_endpoint_token");
    assert!(http.get("http_enabled").is_none());
    assert!(http.get("https_enabled").is_none());
    assert!(http.get("tls_cert_pem").is_none());
    assert_eq!(https["enabled"], true);
    assert_eq!(https["port"], https_port);
    assert_eq!(
        https["permissions"],
        serde_json::json!(["create", "modify", "delete"])
    );
    assert_eq!(https["write_mode"], "read-write");
    assert_eq!(https["write_enabled"], true);
    assert_eq!(https["allow_delete"], true);
    assert_eq!(https["bearer_token"], "vein_https_endpoint_token");
    assert_eq!(https["tls_auto_generated"], true);
    assert!(
        https["tls_cert_pem"]
            .as_str()
            .is_some_and(|text| text.contains("BEGIN CERTIFICATE"))
    );

    // The persisted file uses two independent tables and drops legacy keys.
    let disk =
        fs::read_to_string(root.path().join("config").join("desktop-settings.toml")).unwrap();
    let on_disk: toml::Table = toml::from_str(&disk).unwrap();
    assert_eq!(on_disk["http"]["enabled"].as_bool(), Some(true));
    assert_eq!(
        on_disk["http"]["port"].as_integer(),
        Some(i64::from(http_port))
    );
    assert_eq!(
        on_disk["http"]["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["create", "delete"]
    );
    assert_eq!(on_disk["http"]["write_mode"].as_str(), Some("read-only"));
    assert_eq!(on_disk["http"]["write_enabled"].as_bool(), Some(false));
    assert_eq!(on_disk["http"]["allow_delete"].as_bool(), Some(false));
    assert_eq!(on_disk["https"]["enabled"].as_bool(), Some(true));
    assert_eq!(
        on_disk["https"]["port"].as_integer(),
        Some(i64::from(https_port))
    );
    assert_eq!(
        on_disk["https"]["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["create", "modify", "delete"]
    );
    assert_eq!(on_disk["https"]["write_mode"].as_str(), Some("read-write"));
    assert_eq!(on_disk["https"]["write_enabled"].as_bool(), Some(true));
    assert_eq!(on_disk["https"]["allow_delete"].as_bool(), Some(true));
    assert!(on_disk["https"].get("tls_cert_pem").is_some());
    for legacy in [
        "http_enabled",
        "https_enabled",
        "https_bind_addr",
        "https_port",
        "tls_cert_pem",
        "tls_key_pem",
        "tls_auto_generated",
        "tls_cert_path",
        "tls_key_path",
        "allow_remote_without_tls",
    ] {
        assert!(
            on_disk["http"].get(legacy).is_none(),
            "legacy key {legacy} left in [http]"
        );
    }
    assert!(disk.contains("[https]"), "{disk}");

    let disabled = backend
        .runtime_save_settings(DesktopSettings::default())
        .unwrap();
    assert!(!disabled.http_status.running);
    let http_probe = TcpListener::bind(("127.0.0.1", http_port));
    assert!(http_probe.is_ok(), "HTTP port released: {http_probe:?}");
    let https_probe = TcpListener::bind(("127.0.0.1", https_port));
    assert!(https_probe.is_ok(), "HTTPS port released: {https_probe:?}");
    backend.shutdown();
}

#[test]
fn stdio_permissions_are_independent_serialized_and_migrated_fail_closed() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let config_path = backend.vault_root().join(".vein").join("config.toml");

    // Disabled by default. The default write set keeps the historical
    // create+modify capabilities but never grants delete.
    let initial = backend.runtime_snapshot();
    assert!(!initial.stdio_enabled, "stdio is disabled by default");
    assert_eq!(
        initial.stdio_permissions,
        vec![McpPermission::Create, McpPermission::Modify]
    );
    assert!(!initial.stdio_permissions.contains(&McpPermission::Delete));
    assert!(!initial.stdio_allow_delete);
    let json = serde_json::to_value(&initial).unwrap();
    assert_eq!(json["stdioEnabled"], false);
    assert_eq!(
        json["stdioPermissions"],
        serde_json::json!(["create", "modify"])
    );
    assert_eq!(json["stdioAllowDelete"], false);
    assert_eq!(json["stdioMode"], "read-write");

    // Every subset of create/modify/delete/encrypt is stored, serialized and
    // enforced independently. The legacy mode / allow_delete fields are only
    // mirrors, and encrypt never expands them.
    for bits in 0..16u8 {
        let permissions = McpPermissions::new(bits & 1 != 0, bits & 2 != 0, bits & 4 != 0)
            .with_encrypt(bits & 8 != 0);
        let snapshot = backend.set_stdio(true, permissions).unwrap();
        assert!(snapshot.stdio_enabled);
        assert_eq!(snapshot.stdio_permissions, permissions.to_vec());
        let (mode, allow_delete) = permissions.legacy_mirror();
        let legacy_mode = match mode {
            McpWriteMode::ReadOnly => "read-only",
            McpWriteMode::CreateOnly => "create-only",
            McpWriteMode::ReadWrite => "read-write",
        };
        assert_eq!(snapshot.stdio_mode, legacy_mode, "case {bits}");
        assert_eq!(snapshot.stdio_allow_delete, allow_delete, "case {bits}");
        let json = serde_json::to_value(&snapshot).unwrap();
        let names: Vec<&str> = permissions
            .to_vec()
            .into_iter()
            .map(McpPermission::as_str)
            .collect();
        assert_eq!(
            json["stdioPermissions"],
            serde_json::json!(names),
            "case {bits}"
        );
        assert_eq!(json["stdioEnabled"], true);

        let vault_config = fs::read_to_string(&config_path).unwrap();
        let raw: toml::Table = toml::from_str(&vault_config).unwrap();
        let saved_permissions: Vec<&str> = raw["mcp"]["stdio"]["permissions"]
            .as_array()
            .unwrap_or_else(|| panic!("case {bits}: permissions array missing: {vault_config}"))
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(saved_permissions, names, "case {bits}");
        let persisted = load_config(backend.vault_root()).unwrap();
        assert!(persisted.mcp.stdio.enabled);
        assert_eq!(
            persisted.mcp.stdio.effective_permissions(),
            permissions,
            "case {bits}"
        );
        assert_eq!(
            persisted.mcp.stdio.permissions,
            Some(permissions.to_vec()),
            "case {bits}"
        );
        for permission in McpPermission::ALL {
            assert_eq!(
                persisted
                    .mcp
                    .stdio
                    .effective_permissions()
                    .allows(permission),
                permissions.allows(permission),
                "case {bits} permission {permission:?}"
            );
        }
    }

    // Disabling stdio keeps the explicitly selected capabilities instead of
    // silently clearing or expanding them.
    let disabled = backend
        .set_stdio(false, McpPermissions::new(true, false, true))
        .unwrap();
    assert!(!disabled.stdio_enabled);
    assert_eq!(
        disabled.stdio_permissions,
        vec![McpPermission::Create, McpPermission::Delete]
    );
    assert_eq!(disabled.stdio_mode, "read-only");
    assert!(!disabled.stdio_allow_delete);
    let persisted = load_config(backend.vault_root()).unwrap();
    assert!(!persisted.mcp.stdio.enabled);
    assert_eq!(
        persisted.mcp.stdio.effective_permissions(),
        McpPermissions::new(true, false, true)
    );

    // An explicit permission list is authoritative over stale legacy mirrors.
    fs::write(
        &config_path,
        "schema = 1\ntimezone = \"UTC\"\n[mcp.stdio]\nenabled = true\nmode = \"read-write\"\nallow_delete = true\npermissions = [\"delete\"]\n",
    )
    .unwrap();
    let snapshot = backend.runtime_snapshot();
    assert!(snapshot.stdio_enabled);
    assert_eq!(snapshot.stdio_permissions, vec![McpPermission::Delete]);
    assert_eq!(
        snapshot.stdio_mode, "read-only",
        "legacy mode must be recomputed from the authoritative permissions"
    );
    assert!(
        !snapshot.stdio_allow_delete,
        "stale allow_delete=true must not survive an explicit delete-only list"
    );
    let persisted = load_config(backend.vault_root()).unwrap();
    assert_eq!(
        persisted.mcp.stdio.effective_permissions(),
        McpPermissions::new(false, false, true)
    );
    assert_eq!(persisted.mcp.stdio.mode, McpWriteMode::ReadOnly);
    assert!(!persisted.mcp.stdio.allow_delete);

    // Old configs without an explicit list migrate from their tier. A stale
    // delete opt-in that the old tier never granted is dropped (fail closed).
    for (legacy_stdio, expected) in [
        (
            "enabled = true\nmode = \"read-only\"\nallow_delete = true\n",
            McpPermissions::NONE,
        ),
        (
            "enabled = true\nmode = \"create-only\"\nallow_delete = true\n",
            McpPermissions::new(true, false, false),
        ),
        (
            "enabled = true\nmode = \"read-write\"\nallow_delete = false\n",
            McpPermissions::new(true, true, false),
        ),
        (
            "enabled = true\nmode = \"read-write\"\nallow_delete = true\n",
            McpPermissions::new(true, true, true),
        ),
    ] {
        let legacy_config = format!(
            "schema = 1\ntimezone = \"UTC\"\ndefault_review_policy = \"normal\"\nignored_paths = []\nlock_timeout_ms = 5000\nlease_default_ttl_seconds = 600\n\n[mcp.stdio]\n{legacy_stdio}"
        );
        fs::write(&config_path, &legacy_config).unwrap();
        // Loading normalizes in memory; the raw file keeps its old shape until
        // the next save.
        let snapshot = backend.runtime_snapshot();
        assert_eq!(
            snapshot.stdio_permissions,
            expected.to_vec(),
            "{legacy_stdio}"
        );
        let (mode, allow_delete) = expected.legacy_mirror();
        let legacy_mode = match mode {
            McpWriteMode::ReadOnly => "read-only",
            McpWriteMode::CreateOnly => "create-only",
            McpWriteMode::ReadWrite => "read-write",
        };
        assert_eq!(snapshot.stdio_mode, legacy_mode, "{legacy_stdio}");
        assert_eq!(snapshot.stdio_allow_delete, allow_delete, "{legacy_stdio}");
        if legacy_stdio.contains("allow_delete = true") {
            assert!(
                fs::read_to_string(&config_path)
                    .unwrap()
                    .contains("allow_delete = true"),
                "loading must not rewrite the legacy file"
            );
        }
        let loaded = load_config(backend.vault_root()).unwrap();
        assert_eq!(
            loaded.mcp.stdio.effective_permissions(),
            expected,
            "{legacy_stdio}"
        );
        assert_eq!(
            loaded.mcp.stdio.permissions,
            Some(expected.to_vec()),
            "{legacy_stdio}"
        );
        assert_eq!(
            loaded.mcp.stdio.delete_allowed(),
            expected.delete,
            "{legacy_stdio}"
        );

        // The next explicit save normalizes the on-disk mirrors and writes the
        // canonical permission list instead of trusting stale flags.
        let normalized = backend.set_stdio(true, expected).unwrap();
        assert_eq!(normalized.stdio_permissions, expected.to_vec());
        let saved_text = fs::read_to_string(&config_path).unwrap();
        assert!(
            saved_text.contains("permissions = ["),
            "{legacy_stdio}: {saved_text}"
        );
        if !expected.delete {
            assert!(
                !saved_text.contains("allow_delete = true"),
                "stale delete opt-in survived normalization: {saved_text}"
            );
        }
    }

    // Unreadable/missing config falls back to the no-delete defaults instead of
    // leaking a previously granted permission.
    fs::remove_file(&config_path).unwrap();
    let missing = backend.runtime_snapshot();
    assert!(!missing.stdio_enabled);
    assert_eq!(
        missing.stdio_permissions,
        vec![McpPermission::Create, McpPermission::Modify]
    );
    assert!(!missing.stdio_permissions.contains(&McpPermission::Delete));
    assert!(!missing.stdio_allow_delete);
    backend.shutdown();
}

#[test]
fn bootstrap_is_metadata_only_and_reads_full_body_and_revision_on_demand() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let marker = "仅磁盘正文标记：按需读取不应在启动时出现。";
    let long_body = format!("## 唯一正文\n\n{}\n", marker.repeat(400));
    let created = backend
        .create_note(seed("按需读取", &long_body, true))
        .expect("create note with a long body");
    assert!(created.content_loaded);
    assert_eq!(created.markdown, long_body);

    let boot = backend.bootstrap(false).expect("bootstrap");
    let wire = boot
        .workspace
        .notes
        .iter()
        .find(|note| note.id == created.id)
        .expect("note metadata is listed");
    assert!(!wire.content_loaded);
    assert!(wire.markdown.is_empty());
    assert_eq!(wire.revision, "");
    assert_eq!(wire.title, "按需读取");
    assert!(!wire.verification.provisional);
    // Bootstrap must not compute index_status: a missing cache would otherwise
    // rebuild the search index and read every note body during startup.
    assert_eq!(boot.runtime.index_documents, 0);
    assert_eq!(boot.runtime.index_generation, "");
    // The serialized bootstrap payload must not contain any body bytes.
    let payload = serde_json::to_string(&boot).unwrap();
    assert!(!payload.contains(marker));
    assert!(!payload.contains("唯一正文"));

    // A full runtime snapshot explicitly asks for the on-demand index status,
    // and later light snapshots reuse that cached count.
    let full_runtime = backend.runtime_snapshot();
    assert!(full_runtime.index_documents >= 1);
    assert!(!full_runtime.index_generation.is_empty());
    let light_runtime = backend.runtime_snapshot_with_index(false);
    assert_eq!(light_runtime.index_documents, full_runtime.index_documents);
    assert_eq!(
        light_runtime.index_generation,
        full_runtime.index_generation
    );

    // Folder listing is metadata-only and still counts the note.
    let folders = backend.folders().expect("metadata-only folder listing");
    assert!(
        folders
            .folders
            .iter()
            .any(|folder| folder.name == "工作方式" || folder.note_count == 1)
    );

    // Opening the note with the bootstrap path reads exactly that note and
    // returns its complete body + revision + exact verification state.
    let full = backend
        .read_note_at(&created.id, Some(&wire.path))
        .expect("read full note on demand");
    assert!(full.content_loaded);
    assert_eq!(full.markdown, long_body);
    assert_eq!(full.revision, created.revision);
    assert_eq!(full.verification.trust, "trusted");
    assert!(!full.verification.review_required);
    assert!(!full.verification.provisional);

    // A stale path hint falls back to the id lookup and returns the same note.
    let fallback = backend
        .read_note_at(&created.id, Some("不存在/旧路径.md"))
        .expect("stale path falls back to id");
    assert_eq!(fallback.id, created.id);
    assert_eq!(fallback.markdown, long_body);

    // A metadata save with markdown omitted and the loaded revision preserves
    // the body byte-for-byte on disk.
    let saved = backend
        .save_note(SaveNoteRequest {
            id: created.id.clone(),
            expected_revision: full.revision.clone(),
            title: "按需读取改名".to_string(),
            markdown: None,
            metadata: full.metadata.clone(),
            verification: full.verification.clone(),
        })
        .expect("metadata-only save after lazy load");
    assert!(saved.content_loaded);
    assert_eq!(saved.markdown, long_body);
    let disk_path = backend.vault_root().join(&saved.path);
    let disk = fs::read_to_string(&disk_path).expect("saved note exists");
    assert!(disk.contains(marker));
    assert!(disk.contains("title: 按需读取改名"));

    // The previous revision is now stale: the conflict is rejected and the
    // on-disk file is left byte-identical.
    let stale = backend.save_note(SaveNoteRequest {
        id: created.id.clone(),
        expected_revision: full.revision.clone(),
        title: "过期覆盖".to_string(),
        markdown: Some("不应落盘".to_string()),
        metadata: full.metadata.clone(),
        verification: full.verification.clone(),
    });
    assert!(stale.is_err());
    assert!(
        stale.unwrap_err().contains("REVISION_CONFLICT"),
        "stale save must report a revision conflict"
    );
    assert_eq!(fs::read_to_string(&disk_path).unwrap(), disk);
    backend.shutdown();
}

#[test]
fn digest_bound_trust_is_provisional_at_bootstrap_and_exact_after_body_load() {
    let root = tempfile::tempdir().unwrap();
    let vault = root.path().join("vault");
    let mut backend = open_backend(root.path());
    let notes_dir = vault.join("notes");
    fs::create_dir_all(&notes_dir).unwrap();
    let id = ulid_for(7);
    let body = "AI 评审过的正文，只有摘要匹配时才可信。\n";
    let path = notes_dir.join("ai-trusted.md");
    fs::write(&path, trusted_ai_markdown(&id, "AI 可信笔记", body, body)).unwrap();

    let boot = backend.bootstrap(false).expect("bootstrap");
    assert!(
        boot.workspace.warnings.is_empty(),
        "{:?}",
        boot.workspace.warnings
    );
    let wire = boot
        .workspace
        .notes
        .iter()
        .find(|note| note.id == id)
        .expect("AI-trusted note metadata is listed");
    assert!(!wire.content_loaded);
    // Without reading the body the digest cannot be checked: never trusted,
    // and explicitly marked provisional / review-required until loaded.
    assert_eq!(wire.verification.trust, "review");
    assert!(wire.verification.review_required);
    assert!(wire.verification.provisional);
    assert!(!wire.verification.body_changed);

    let full = backend
        .read_note_at(&id, Some("notes/ai-trusted.md"))
        .expect("read AI-trusted note");
    assert!(full.content_loaded);
    assert_eq!(full.verification.trust, "trusted");
    assert!(!full.verification.review_required);
    assert!(!full.verification.body_changed);
    assert!(!full.verification.provisional);

    // Same-size/different body edit without a new digest: bootstrap stays
    // conservatively provisional, and loading the body invalidates the old
    // review (no longer trusted, stale reason present).
    let tampered = "AI 评审过的正文，但已被改写成别的句子。\n";
    assert_eq!(
        tampered.len(),
        body.len(),
        "same-size edit keeps the test sharp"
    );
    fs::write(
        &path,
        trusted_ai_markdown(&id, "AI 可信笔记", tampered, body),
    )
    .unwrap();
    let boot_after = backend.bootstrap(false).expect("bootstrap after body edit");
    let wire_after = boot_after
        .workspace
        .notes
        .iter()
        .find(|note| note.id == id)
        .unwrap();
    assert_eq!(wire_after.verification.trust, "review");
    assert!(wire_after.verification.provisional);
    let full_after = backend
        .read_note_at(&id, Some("notes/ai-trusted.md"))
        .expect("read edited AI-trusted note");
    assert_eq!(full_after.verification.trust, "review");
    assert!(full_after.verification.review_required);
    assert!(full_after.verification.body_changed);
    assert!(!full_after.verification.stale_reason.is_empty());
    assert!(!full_after.verification.provisional);

    // Untrusted and human-origin trusted notes are decided without the body
    // digest, so their metadata-first wire state is already exact.
    let human = backend
        .create_note(seed("人工可信笔记", "人工正文", true))
        .unwrap();
    let untrusted = backend
        .create_note(seed("未信任笔记", "未信任正文", false))
        .unwrap();
    let boot_human = backend.bootstrap(false).unwrap();
    let human_wire = boot_human
        .workspace
        .notes
        .iter()
        .find(|note| note.id == human.id)
        .unwrap();
    assert_eq!(human_wire.verification.trust, "trusted");
    assert!(!human_wire.verification.review_required);
    assert!(!human_wire.verification.provisional);
    let untrusted_wire = boot_human
        .workspace
        .notes
        .iter()
        .find(|note| note.id == untrusted.id)
        .unwrap();
    assert_eq!(untrusted_wire.verification.trust, "untrusted");
    assert!(untrusted_wire.verification.review_required);
    assert!(!untrusted_wire.verification.provisional);
    backend.shutdown();
}

#[test]
fn link_graph_and_full_text_search_work_without_frontend_body_cache() {
    let root = tempfile::tempdir().unwrap();
    let mut backend = open_backend(root.path());
    let target = backend
        .create_note(seed("链接目标", "目标正文", false))
        .unwrap();
    let source_body = "关联 [[链接目标]]，并保有一个只存在于正文里的检索词：独角兽检索标记。\n";
    let source = backend
        .create_note(seed("链接来源", source_body, false))
        .unwrap();

    let boot = backend.bootstrap(false).expect("bootstrap");
    assert!(
        boot.workspace
            .notes
            .iter()
            .all(|note| !note.content_loaded && note.markdown.is_empty())
    );
    let payload = serde_json::to_string(&boot).unwrap();
    assert!(!payload.contains("独角兽检索标记"));

    let graph = backend.graph().expect("on-demand link graph");
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(&source.id))
    );
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(&target.id))
    );
    let link = graph
        .links
        .iter()
        .find(|link| {
            link.source_path == source.path && link.target_path.as_deref() == Some(&target.path)
        })
        .expect("wikilink edge is derived from the body by the core index");
    assert_eq!(link.kind.as_str(), "wikilink");
    assert!(link.resolved);
    assert_eq!(link.target_note, "链接目标");

    // Untrusted/expired notes stay searchable like the previous in-memory
    // overlay; archived notes stay excluded.
    let found = backend
        .search_notes("独角兽检索标记")
        .expect("on-demand full-text search");
    assert!(
        found
            .results
            .iter()
            .any(|hit| hit.id == source.id && hit.title == "链接来源"),
        "{:?}",
        found.results
    );
    let missing = backend.search_notes("zzznotfoundquery9f3a").unwrap();
    assert!(missing.results.is_empty());

    let archived = backend
        .set_status(StatusRequest {
            id: source.id.clone(),
            expected_revision: source.revision.clone(),
            status: "archived".to_string(),
        })
        .unwrap();
    assert_eq!(archived.metadata.status, "archived");
    let after_archive = backend.search_notes("独角兽检索标记").unwrap();
    assert!(
        after_archive.results.iter().all(|hit| hit.id != source.id),
        "archived notes stay out of the desktop quick-search list"
    );
    backend.shutdown();
}

#[test]
fn bootstrap_head_reader_accepts_bom_and_crlf_frontmatter_without_reading_body() {
    let root = tempfile::tempdir().unwrap();
    let vault = root.path().join("vault");
    fs::create_dir_all(&vault).unwrap();
    let id = ulid_for(99);
    let body = "BOM 与 CRLF 正文不应在启动时读取。\n";
    let text = format!(
        "\u{feff}---\r\nschema: 1\r\nid: {id}\r\ntitle: BOM CRLF 笔记\r\nsummary: 合成测试\r\nkind: knowledge\r\nstatus: active\r\ntags:\r\n  - 测试\r\ncreated_at: 2026-01-01T00:00:00Z\r\nupdated_at: 2026-01-01T00:00:00Z\r\ntrust: untrusted\r\norigin: human\r\n---\r\n{body}"
    );
    fs::write(vault.join("bom-crlf.md"), text).unwrap();
    let mut backend = open_backend(root.path());
    let boot = backend.bootstrap(false).expect("bootstrap BOM CRLF note");
    let wire = boot
        .workspace
        .notes
        .iter()
        .find(|note| note.id == id)
        .expect("BOM+CRLF frontmatter is parsed");
    assert_eq!(wire.title, "BOM CRLF 笔记");
    assert!(!wire.content_loaded);
    assert!(wire.markdown.is_empty());
    let full = backend
        .read_note_at(&id, Some("bom-crlf.md"))
        .expect("full read");
    assert_eq!(full.markdown, body);
    assert_eq!(full.verification.trust, "untrusted");
    backend.shutdown();
}
