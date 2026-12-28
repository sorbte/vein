mod common;

use std::sync::Arc;

use common::{basic_create_input, test_env};
use vein_core::NoteService;
use vein_core::clock::Clock;
use vein_core::folders::DEFAULT_FOLDER;
use vein_core::model::{Actor, NoteStatus, Patch, UpdateInput, WriteContext};

fn ai() -> WriteContext {
    WriteContext::ai(None)
}

#[test]
fn explicit_folder_is_trimmed_stored_read_and_listed() {
    let env = test_env("UTC");
    let note = &env.note;
    let mut input = basic_create_input("Rust 异步取消机制", "## 结论\n\n取消是协作式的。");
    input.folder = Some("  Rust 异步  ".into());
    input.tags = vec!["rust".into(), "async".into()];
    let created = note.create(input, Actor::Ai).unwrap();
    assert_eq!(created.note.folder, "Rust 异步");
    assert_eq!(created.note.metadata.folder.as_deref(), Some("Rust 异步"));

    let read = note.read_by_id(&created.note.id).unwrap();
    assert_eq!(read.folder.as_deref(), Some("Rust 异步"));
    assert_eq!(read.metadata.unwrap().folder.as_deref(), Some("Rust 异步"));
    // The explicit folder is persisted in frontmatter (the source of truth).
    assert!(read.raw.contains("folder: Rust 异步"), "{}", read.raw);

    let listing = note.folders().unwrap();
    assert_eq!(listing.default_folder, DEFAULT_FOLDER);
    let names: Vec<&str> = listing
        .folders
        .iter()
        .map(|folder| folder.name.as_str())
        .collect();
    assert_eq!(names, vec!["原则", "工作方式", "项目", "草稿", "Rust 异步"]);
    let custom = listing
        .folders
        .iter()
        .find(|folder| folder.name == "Rust 异步")
        .unwrap();
    assert_eq!(custom.note_count, 1);
    assert!(!custom.built_in);
    let drafts = listing
        .folders
        .iter()
        .find(|folder| folder.name == "草稿")
        .unwrap();
    assert_eq!(drafts.note_count, 0);
    assert!(drafts.built_in);

    // Moving to another folder keeps the file path and id, and updates the counts.
    let moved = note
        .update(
            &created.note.id,
            &read.revision,
            UpdateInput {
                folder: Patch::Value("项目".into()),
                ..UpdateInput::default()
            },
            &ai(),
        )
        .unwrap();
    assert_eq!(moved.folder, "项目");
    assert_eq!(moved.path, created.note.path);
    let listing = note.folders().unwrap();
    let names: Vec<&str> = listing
        .folders
        .iter()
        .map(|folder| folder.name.as_str())
        .collect();
    assert_eq!(names, vec!["原则", "工作方式", "项目", "草稿"]);
    assert_eq!(
        listing
            .folders
            .iter()
            .find(|folder| folder.name == "项目")
            .unwrap()
            .note_count,
        1
    );

    // Clearing the explicit folder falls back to the legacy tag mapping.
    let cleared = note
        .update(
            &created.note.id,
            &moved.revision,
            UpdateInput {
                folder: Patch::Null,
                ..UpdateInput::default()
            },
            &ai(),
        )
        .unwrap();
    assert_eq!(cleared.metadata.folder, None);
    // Tags alone do not create a folder once no legacy tag matches.
    assert_eq!(cleared.folder, DEFAULT_FOLDER);
}

#[test]
fn legacy_tags_still_select_folders_when_folder_is_absent() {
    let env = test_env("UTC");
    let note = &env.note;
    let mut input = basic_create_input("旧的设计原则", "## 正文\n\n内容");
    input.tags = vec!["设计原则".into()];
    let created = note.create(input, Actor::Human).unwrap();
    assert_eq!(created.note.metadata.folder, None);
    assert_eq!(created.note.folder, "原则");
    let read = note.read_by_id(&created.note.id).unwrap();
    assert_eq!(read.folder.as_deref(), Some("原则"));
}

#[test]
fn invalid_folder_names_are_rejected_without_writing() {
    let env = test_env("UTC");
    let note = &env.note;
    for bad in ["a/b", "a\\b", "line\nbreak", &"长".repeat(61)] {
        let mut input = basic_create_input("Bad Folder Note", "body");
        input.folder = Some(bad.to_string());
        let error = note.create(input, Actor::Ai).unwrap_err();
        assert_eq!(error.code.to_string(), "INVALID_INPUT", "{bad}");
    }
    assert!(note.folders().unwrap().folders.iter().all(|f| f.built_in));
    assert_eq!(note.index_status().unwrap().documents, 0);

    let created = note
        .create(basic_create_input("Good Folder Note", "body"), Actor::Ai)
        .unwrap();
    let error = note
        .update(
            &created.note.id,
            &created.note.revision,
            UpdateInput {
                folder: Patch::Value("bad/name".into()),
                ..UpdateInput::default()
            },
            &ai(),
        )
        .unwrap_err();
    assert_eq!(error.code.to_string(), "INVALID_INPUT");
    let read = note.read_by_id(&created.note.id).unwrap();
    assert_eq!(read.revision, created.note.revision);
    assert_eq!(read.folder.as_deref(), Some(DEFAULT_FOLDER));
}

#[test]
fn archived_notes_do_not_keep_or_count_custom_folders() {
    let env = test_env("UTC");
    let note = &env.note;
    let mut input = basic_create_input("待归档", "## 正文\n\n内容");
    input.folder = Some("Rust 异步".into());
    let created = note.create(input, Actor::Ai).unwrap();
    assert!(
        note.folders()
            .unwrap()
            .folders
            .iter()
            .any(|folder| folder.name == "Rust 异步" && folder.note_count == 1)
    );
    let archived = note
        .update(
            &created.note.id,
            &created.note.revision,
            UpdateInput {
                status: Some(NoteStatus::Archived),
                ..UpdateInput::default()
            },
            &ai(),
        )
        .unwrap();
    assert_eq!(archived.metadata.folder.as_deref(), Some("Rust 异步"));
    let listing = note.folders().unwrap();
    assert!(
        listing
            .folders
            .iter()
            .all(|folder| folder.name != "Rust 异步"),
        "archived-only folders are not suggested: {listing:?}"
    );
}

#[test]
fn empty_vault_lists_only_builtin_folders() {
    let env = test_env("UTC");
    let listing = env.note.folders().unwrap();
    let names: Vec<&str> = listing
        .folders
        .iter()
        .map(|folder| folder.name.as_str())
        .collect();
    assert_eq!(names, vec!["原则", "工作方式", "项目", "草稿"]);
    assert!(listing.folders.iter().all(|folder| folder.built_in));
    assert!(listing.folders.iter().all(|folder| folder.note_count == 0));
}

#[test]
fn hand_edited_invalid_folder_values_are_ignored_on_read_and_listing() {
    let env = test_env("UTC");
    let note = &env.note;
    let mut input = basic_create_input("脏文件夹", "## 正文\n\n内容");
    input.folder = Some("原文件夹".into());
    input.tags = vec!["设计原则".into()];
    let created = note.create(input, Actor::Human).unwrap();
    let full = env.vault.join(&created.note.path);
    let raw = std::fs::read_to_string(&full).unwrap();
    assert!(raw.contains("folder: 原文件夹"), "{raw}");
    // Simulate a hand-edited stored value that bypasses the write API.
    let dirty = raw.replace("folder: 原文件夹", "folder: bad/name");
    std::fs::write(&full, dirty).unwrap();

    let read = note.read_by_id(&created.note.id).unwrap();
    assert_eq!(read.metadata.unwrap().folder, None);
    assert_eq!(read.folder.as_deref(), Some("原则"));
    let listing = note.folders().unwrap();
    assert!(
        listing
            .folders
            .iter()
            .all(|folder| folder.name != "bad/name" && folder.name != "原文件夹"),
        "{listing:?}"
    );
    assert_eq!(
        listing
            .folders
            .iter()
            .find(|folder| folder.name == "原则")
            .unwrap()
            .note_count,
        1
    );
}

fn folders_file(env: &common::TestEnv) -> std::path::PathBuf {
    env.vault.join(".vein").join("folders.toml")
}

fn folder_names(listing: &vein_core::folders::FoldersResult) -> Vec<&str> {
    listing
        .folders
        .iter()
        .map(|folder| folder.name.as_str())
        .collect()
}

#[test]
fn created_empty_folder_persists_without_a_disk_directory_and_survives_reopen() {
    let env = test_env("UTC");
    let note = &env.note;
    let path = folders_file(&env);
    // Missing file: old vaults keep working with no persisted custom folders.
    assert!(!path.exists());
    assert!(note.persisted_folders().unwrap().is_empty());
    let initial = note.folders().unwrap();
    assert!(initial.warnings.is_empty());
    assert_eq!(
        folder_names(&initial),
        vec!["原则", "工作方式", "项目", "草稿"]
    );

    let info = note.create_folder(" 读书笔记 ").unwrap();
    assert_eq!(info.name, "读书笔记");
    assert_eq!(info.note_count, 0);
    assert!(!info.built_in);

    // A folder is a display grouping only: no directory is created on disk.
    assert!(!env.vault.join("读书笔记").exists());
    assert!(!env.vault.join("notes").join("读书笔记").exists());

    // Simple TOML list, atomic write leaves no temp siblings behind.
    let raw = std::fs::read_to_string(&path).unwrap();
    assert_eq!(raw.trim(), "folders = [\"读书笔记\"]");
    let leftovers: Vec<String> = std::fs::read_dir(env.vault.join(".vein"))
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".vein-tmp-"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");

    let listing = note.folders().unwrap();
    assert!(listing.warnings.is_empty());
    let custom = listing
        .folders
        .iter()
        .find(|folder| folder.name == "读书笔记")
        .expect("persisted empty folder is listed");
    assert_eq!(custom.note_count, 0);
    assert!(!custom.built_in);

    // A fresh service instance reads the persisted record from disk.
    let reopened = NoteService::open(
        &env.vault,
        Some(env.vault.parent().unwrap().join("cache-reopen")),
        Arc::new(env.clock.clone()) as Arc<dyn Clock>,
    )
    .unwrap();
    assert_eq!(reopened.persisted_folders().unwrap(), vec!["读书笔记"]);
    let reopened_listing = reopened.folders().unwrap();
    assert_eq!(
        folder_names(&reopened_listing),
        vec!["原则", "工作方式", "项目", "草稿", "读书笔记"]
    );

    // Notes in the folder are counted; moving them away keeps the folder as
    // an empty persisted custom folder (note-only folders would disappear).
    let mut input = basic_create_input("读书笔记第一篇", "## 正文\n\n内容");
    input.folder = Some("读书笔记".into());
    let created = note.create(input, Actor::Ai).unwrap();
    let listing = note.folders().unwrap();
    let custom = listing
        .folders
        .iter()
        .find(|folder| folder.name == "读书笔记")
        .unwrap();
    assert_eq!(custom.note_count, 1);
    assert!(!custom.built_in);

    note.update(
        &created.note.id,
        &created.note.revision,
        UpdateInput {
            folder: Patch::Value("项目".into()),
            ..UpdateInput::default()
        },
        &ai(),
    )
    .unwrap();
    let listing = note.folders().unwrap();
    let custom = listing
        .folders
        .iter()
        .find(|folder| folder.name == "读书笔记")
        .expect("persisted folder remains after becoming empty");
    assert_eq!(custom.note_count, 0);
    assert!(!custom.built_in);
    assert_eq!(
        listing
            .folders
            .iter()
            .find(|folder| folder.name == "项目")
            .unwrap()
            .note_count,
        1
    );
}

#[test]
fn creating_folder_validates_names_and_rejects_duplicates_before_writing() {
    let env = test_env("UTC");
    let note = &env.note;
    let path = folders_file(&env);
    let too_long = "长".repeat(61);
    for (raw, expected) in [
        ("", "INVALID_INPUT"),
        ("   ", "INVALID_INPUT"),
        ("a/b", "INVALID_INPUT"),
        ("a\\b", "INVALID_INPUT"),
        ("line\nbreak", "INVALID_INPUT"),
        (too_long.as_str(), "INVALID_INPUT"),
    ] {
        let err = note.create_folder(raw).unwrap_err();
        assert_eq!(err.code.to_string(), expected, "{raw:?}: {err}");
    }
    assert!(!path.exists(), "invalid names must not write folders.toml");
    assert!(note.persisted_folders().unwrap().is_empty());

    note.create_folder("读书笔记").unwrap();
    for duplicate in ["读书笔记", " 读书笔记 ", "项目", " 草稿 "] {
        let err = note.create_folder(duplicate).unwrap_err();
        assert_eq!(
            err.code.to_string(),
            "TARGET_EXISTS",
            "{duplicate:?}: {err}"
        );
    }

    // Custom folders already visible through notes are duplicates too.
    let mut input = basic_create_input("Rust 异步", "## 正文\n\n内容");
    input.folder = Some("Rust 异步".into());
    note.create(input, Actor::Ai).unwrap();
    let err = note.create_folder(" Rust 异步 ").unwrap_err();
    assert_eq!(err.code.to_string(), "TARGET_EXISTS", "{err}");

    assert_eq!(note.persisted_folders().unwrap(), vec!["读书笔记"]);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap().trim(),
        "folders = [\"读书笔记\"]"
    );

    // Folders that only archived notes still reference are not listed, so the
    // name is free for an explicit (now visible) folder.
    let mut archived_input = basic_create_input("已归档的文件夹", "## 正文\n\n内容");
    archived_input.folder = Some("旧归档".into());
    let archived = note.create(archived_input, Actor::Ai).unwrap();
    note.update(
        &archived.note.id,
        &archived.note.revision,
        UpdateInput {
            status: Some(NoteStatus::Archived),
            ..UpdateInput::default()
        },
        &ai(),
    )
    .unwrap();
    assert!(
        note.folders()
            .unwrap()
            .folders
            .iter()
            .all(|folder| folder.name != "旧归档")
    );
    note.create_folder("旧归档").unwrap();
    let listing = note.folders().unwrap();
    let folder = listing
        .folders
        .iter()
        .find(|folder| folder.name == "旧归档")
        .unwrap();
    assert_eq!(folder.note_count, 0);
    assert!(!folder.built_in);
}

#[test]
fn deleting_persisted_folder_only_removes_the_record_and_leaves_notes_untouched() {
    let env = test_env("UTC");
    let note = &env.note;
    let path = folders_file(&env);
    note.create_folder("读书笔记").unwrap();
    note.create_folder("空文件夹").unwrap();
    assert_eq!(
        note.persisted_folders().unwrap(),
        vec!["读书笔记", "空文件夹"]
    );

    // Deleting an empty persisted folder removes it from the listing.
    note.delete_folder(" 空文件夹 ").unwrap();
    assert_eq!(note.persisted_folders().unwrap(), vec!["读书笔记"]);
    let listing = note.folders().unwrap();
    assert!(
        listing
            .folders
            .iter()
            .all(|folder| folder.name != "空文件夹")
    );

    let mut input = basic_create_input("读书笔记第一篇", "## 正文\n\n内容");
    input.folder = Some("读书笔记".into());
    let created = note.create(input, Actor::Ai).unwrap();
    let read_before = note.read_by_id(&created.note.id).unwrap();

    note.delete_folder("读书笔记").unwrap();
    assert!(note.persisted_folders().unwrap().is_empty());
    assert_eq!(
        std::fs::read_to_string(&path).unwrap().trim(),
        "folders = []"
    );

    // Note ownership and bytes are untouched; the folder remains listed via
    // the note even though its persisted record is gone.
    let read_after = note.read_by_id(&created.note.id).unwrap();
    assert_eq!(read_after.revision, read_before.revision);
    assert_eq!(read_after.folder.as_deref(), Some("读书笔记"));
    let listing = note.folders().unwrap();
    let folder = listing
        .folders
        .iter()
        .find(|folder| folder.name == "读书笔记")
        .expect("note-used folder remains visible after record removal");
    assert_eq!(folder.note_count, 1);
    assert!(!folder.built_in);

    // Once the note leaves, the non-persisted folder disappears as before.
    note.update(
        &created.note.id,
        &created.note.revision,
        UpdateInput {
            folder: Patch::Value("项目".into()),
            ..UpdateInput::default()
        },
        &ai(),
    )
    .unwrap();
    assert!(
        note.folders()
            .unwrap()
            .folders
            .iter()
            .all(|folder| folder.name != "读书笔记")
    );

    for builtin in ["项目", " 草稿 "] {
        let err = note.delete_folder(builtin).unwrap_err();
        assert_eq!(err.code.to_string(), "INVALID_INPUT", "{builtin:?}: {err}");
    }
    for invalid in ["", "   ", "a/b", "line\nbreak"] {
        let err = note.delete_folder(invalid).unwrap_err();
        assert_eq!(err.code.to_string(), "INVALID_INPUT", "{invalid:?}: {err}");
    }
    // Names that are not persisted records (including already-removed ones)
    // are explicit NOT_FOUND errors rather than silent no-ops.
    for missing in ["读书笔记", "不存在"] {
        let err = note.delete_folder(missing).unwrap_err();
        assert_eq!(err.code.to_string(), "NOT_FOUND", "{missing:?}: {err}");
    }
}

#[test]
fn corrupt_persisted_file_degrades_listing_with_a_warning_and_strict_calls_refuse_to_overwrite() {
    let env = test_env("UTC");
    let note = &env.note;
    let path = folders_file(&env);
    let mut input = basic_create_input("笔记文件夹", "## 正文\n\n内容");
    input.folder = Some("Rust 异步".into());
    note.create(input, Actor::Ai).unwrap();

    let corrupt = "folders = [\n";
    std::fs::write(&path, corrupt).unwrap();

    // Listing still succeeds: built-in and note-derived folders remain.
    let listing = note.folders().unwrap();
    assert!(
        listing
            .folders
            .iter()
            .any(|folder| folder.name == "原则" && folder.built_in)
    );
    assert!(
        listing
            .folders
            .iter()
            .any(|folder| folder.name == "Rust 异步" && folder.note_count == 1)
    );
    assert_eq!(listing.warnings.len(), 1, "{:?}", listing.warnings);
    assert!(
        listing.warnings[0].contains(".vein/folders.toml"),
        "{:?}",
        listing.warnings
    );

    let err = note.persisted_folders().unwrap_err();
    assert_eq!(err.code.to_string(), "INVALID_INPUT", "{err}");
    assert!(err.message.contains(".vein/folders.toml"), "{err}");

    // Mutations return the clear error and never rewrite the damaged file.
    for err in [
        note.create_folder("读书笔记").unwrap_err(),
        note.delete_folder("Rust 异步").unwrap_err(),
    ] {
        assert_eq!(err.code.to_string(), "INVALID_INPUT", "{err}");
        assert!(err.message.contains(".vein/folders.toml"), "{err}");
    }
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        corrupt,
        "corrupt folders.toml must not be rewritten"
    );

    // Non-UTF-8 content and wrong value types follow the same strict-error /
    // warning-listing path.
    std::fs::write(&path, [0xff_u8, 0xfe, 0x00]).unwrap();
    let err = note.persisted_folders().unwrap_err();
    assert_eq!(err.code.to_string(), "INVALID_INPUT", "{err}");
    let listing = note.folders().unwrap();
    assert_eq!(listing.warnings.len(), 1, "{:?}", listing.warnings);
    assert!(
        listing
            .folders
            .iter()
            .any(|folder| folder.name == "Rust 异步")
    );
    std::fs::write(&path, "folders = \"not-a-list\"\n").unwrap();
    let err = note.persisted_folders().unwrap_err();
    assert_eq!(err.code.to_string(), "INVALID_INPUT", "{err}");

    // Removing the damaged file restores normal operation.
    std::fs::remove_file(&path).unwrap();
    assert!(note.persisted_folders().unwrap().is_empty());
    assert!(note.folders().unwrap().warnings.is_empty());
    note.create_folder("读书笔记").unwrap();
    assert_eq!(note.persisted_folders().unwrap(), vec!["读书笔记"]);
}

#[test]
fn hand_edited_persisted_file_skips_invalid_and_duplicate_entries() {
    let env = test_env("UTC");
    let note = &env.note;
    let path = folders_file(&env);
    let too_long = "长".repeat(61);
    let content = format!(
        "folders = [\"读书笔记\", \"读书笔记\", \"bad/name\", \"  \", \"项目\", \"{too_long}\", \" Rust 异步 \"]\n"
    );
    std::fs::write(&path, &content).unwrap();

    assert_eq!(
        note.persisted_folders().unwrap(),
        vec!["读书笔记", "Rust 异步"]
    );
    let listing = note.folders().unwrap();
    assert!(listing.warnings.is_empty());
    assert_eq!(
        folder_names(&listing),
        vec!["原则", "工作方式", "项目", "草稿", "Rust 异步", "读书笔记"]
    );
    assert_eq!(
        listing
            .folders
            .iter()
            .filter(|folder| folder.name == "项目")
            .count(),
        1
    );
    let custom = listing
        .folders
        .iter()
        .find(|folder| folder.name == "Rust 异步")
        .unwrap();
    assert_eq!(custom.note_count, 0);
    assert!(!custom.built_in);

    // The next mutation writes back the sanitized list.
    note.create_folder("新文件夹").unwrap();
    assert_eq!(
        note.persisted_folders().unwrap(),
        vec!["读书笔记", "Rust 异步", "新文件夹"]
    );
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(!saved.contains("bad/name"), "{saved}");
    assert!(!saved.contains("项目"), "{saved}");
    let listing = note.folders().unwrap();
    assert_eq!(
        folder_names(&listing),
        vec![
            "原则",
            "工作方式",
            "项目",
            "草稿",
            "Rust 异步",
            "新文件夹",
            "读书笔记"
        ]
    );
}
