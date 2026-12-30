mod common;

use std::fs::{self, FileTimes};
use std::sync::Arc;

use common::test_env;
use vein_core::clock::Clock;
use vein_core::index::{
    graph_pending_changes_dir, graph_pending_changes_exist, pending_changes_dir,
    read_current_generation,
};
use vein_core::lock::VaultLock;
use vein_core::model::{Actor, CreateInput, MoveInput, UpdateInput, WriteContext};
use vein_core::search::SearchInput;
use vein_core::{NoteService, Result as CoreResult};

fn verified_create(
    note: &NoteService,
    title: &str,
    body: &str,
    path: &str,
) -> vein_core::service::CreateResult {
    note.create(
        CreateInput {
            title: title.to_string(),
            body: body.to_string(),
            path: Some(path.to_string()),
            verified: true,
            verification_basis: Some("incremental fixture".to_string()),
            ..CreateInput::default()
        },
        Actor::Human,
    )
    .unwrap()
}

fn search(note: &NoteService, query: &str) -> vein_core::search::SearchOutput {
    note.search(&SearchInput {
        query: query.to_string(),
        ..SearchInput::default()
    })
    .unwrap()
}

fn pending_files(dir: &std::path::Path) -> usize {
    fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.file_name().to_string_lossy().ends_with(".json"))
                .count()
        })
        .unwrap_or(0)
}

#[test]
fn service_writes_apply_only_changed_paths_and_search_graph_agree() {
    let env = test_env("UTC");
    let note = &env.note;

    // First create on an empty cache builds once; later writes must stay in
    // the same generation and only record/apply their changed path.
    let first = verified_create(note, "Alpha", "alphaunique token", "notes/alpha.md");
    let generation = read_current_generation(&note.cache_dir).unwrap();
    let second = verified_create(
        note,
        "Bravo",
        "bravounique token linking [[Alpha]]",
        "notes/bravo.md",
    );
    assert!(!second.note.index_deferred);
    assert_eq!(
        read_current_generation(&note.cache_dir).unwrap(),
        generation
    );
    assert_eq!(
        pending_files(&pending_changes_dir(&note.cache_dir)),
        0,
        "post-write fast path consumes the index journal record"
    );
    assert!(
        graph_pending_changes_exist(&note.cache_dir),
        "new-note graph refresh is deferred to graph/backlinks"
    );
    let found = search(note, "bravounique");
    assert_eq!(found.results.len(), 1);
    assert_eq!(
        found.results[0].id.as_deref(),
        Some(second.note.id.as_str())
    );
    let graph = note.graph().unwrap();
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(first.note.id.as_str()))
    );
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(second.note.id.as_str()))
    );
    assert!(graph_pending_changes_dir(&note.cache_dir).is_dir());
    assert!(!graph_pending_changes_exist(&note.cache_dir));

    // Metadata-only update (summary) does not change the graph projection and
    // must not queue a graph refresh. Search still sees the new summary.
    let revision = note.read_by_id(&second.note.id).unwrap().revision;
    note.update(
        &second.note.id,
        &revision,
        UpdateInput {
            summary: Some("incremental summary marker".into()),
            ..UpdateInput::default()
        },
        &WriteContext::ai(None),
    )
    .unwrap();
    assert!(!graph_pending_changes_exist(&note.cache_dir));
    assert_eq!(search(note, "incremental summary marker").results.len(), 1);

    // Move keeps the id and moves the single index document/graph source.
    let revision = note.read_by_id(&second.note.id).unwrap().revision;
    note.move_note(
        MoveInput {
            id: second.note.id.clone(),
            expected_revision: revision,
            new_path: "notes/moved-bravo.md".into(),
            update_backlinks: false,
        },
        &WriteContext::ai(None),
    )
    .unwrap();
    assert_eq!(
        read_current_generation(&note.cache_dir).unwrap(),
        generation
    );
    let moved = search(note, "bravounique");
    assert_eq!(moved.results.len(), 1);
    assert_eq!(moved.results[0].path, "notes/moved-bravo.md");
    let graph = note.graph().unwrap();
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| node.path == "notes/moved-bravo.md")
    );
    assert!(!graph.nodes.iter().any(|node| node.path == "notes/bravo.md"));

    // Delete removes the index document and graph source through the journal.
    let revision = note.read_by_id(&second.note.id).unwrap().revision;
    note.delete(
        &second.note.id,
        &revision,
        "incremental-delete-key",
        &WriteContext::ai(None),
    )
    .unwrap();
    assert!(search(note, "bravounique").results.is_empty());
    let graph = note.graph().unwrap();
    assert!(
        !graph
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(second.note.id.as_str()))
    );
    assert_eq!(
        read_current_generation(&note.cache_dir).unwrap(),
        generation
    );
    assert_eq!(pending_files(&pending_changes_dir(&note.cache_dir)), 0);
    assert!(!graph_pending_changes_exist(&note.cache_dir));
}

fn open_second_service(env: &common::TestEnv) -> NoteService {
    let cache_root = env
        .note
        .cache_dir
        .parent()
        .and_then(|path| path.parent())
        .expect("cache root")
        .to_path_buf();
    NoteService::open(
        &env.vault,
        Some(cache_root),
        Arc::new(env.clock.clone()) as Arc<dyn Clock>,
    )
    .unwrap()
}

#[test]
fn cross_process_search_compensates_deferred_write_and_idempotency_replays() -> CoreResult<()> {
    let env = test_env("UTC");
    let note = &env.note;
    verified_create(note, "Alpha", "crossalpha token", "notes/alpha.md");
    let generation = read_current_generation(&note.cache_dir).unwrap();
    let other = open_second_service(&env);

    let input = || CreateInput {
        title: "Cross Process".into(),
        body: "crossprocesstoken deferred body".into(),
        path: Some("notes/cross.md".into()),
        verified: true,
        verification_basis: Some("cross-process fixture".into()),
        idempotency_key: Some("cross-process-key".into()),
        ..CreateInput::default()
    };
    let held = VaultLock::acquire_index(&env.vault, 1_000)?;
    let created = note.create(input(), Actor::Human)?;
    assert!(created.created);
    assert!(
        created.note.index_deferred,
        "index lock held: Markdown commit must only leave a journal record"
    );
    assert_eq!(pending_files(&pending_changes_dir(&note.cache_dir)), 1);

    // Another process must see the committed creation through the pending
    // overlay and replay the same idempotency key instead of creating again.
    let replay = other.create(input(), Actor::Human)?;
    assert!(!replay.created);
    assert!(replay.idempotent_replay);
    assert_eq!(replay.note.id, created.note.id);
    assert_eq!(replay.note.path, created.note.path);
    assert_eq!(pending_files(&pending_changes_dir(&note.cache_dir)), 1);

    // While the lock is still held search returns the committed snapshot with
    // a truthful warning instead of queueing.
    let stale = search(&other, "crossprocesstoken");
    assert!(stale.results.is_empty());
    assert!(
        stale
            .warnings
            .iter()
            .any(|warning| warning.contains("index update in progress"))
    );
    drop(held);

    // The next search compensates only the pending path and sees the note.
    let fresh = search(&other, "crossprocesstoken");
    assert_eq!(fresh.results.len(), 1);
    assert_eq!(
        fresh.results[0].id.as_deref(),
        Some(created.note.id.as_str())
    );
    assert!(
        !fresh
            .warnings
            .iter()
            .any(|warning| warning.contains("index update in progress"))
    );
    assert_eq!(
        read_current_generation(&env.note.cache_dir).unwrap(),
        generation,
        "pending compensation applies in place, no full rebuild"
    );
    assert_eq!(pending_files(&pending_changes_dir(&note.cache_dir)), 0);

    let graph = other.graph()?;
    assert!(
        graph
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(created.note.id.as_str()))
    );
    let replay_again = note.create(input(), Actor::Human)?;
    assert!(replay_again.idempotent_replay);
    assert_eq!(replay_again.note.id, created.note.id);
    assert_eq!(search(&other, "crossprocesstoken").total_matches, 1);
    Ok(())
}

#[test]
fn external_edit_needs_refresh_and_same_size_same_mtime_needs_strict_hash() {
    let env = test_env("UTC");
    let note = &env.note;
    let created = verified_create(
        note,
        "External Refresh",
        "refreshalpha token",
        "notes/external.md",
    );
    let id = created.note.id.clone();
    let full = env.vault.join(&created.note.path);
    let generation = read_current_generation(&note.cache_dir).unwrap();

    // Search is committed-index driven; the refresh entry point applies only
    // the changed path into the existing generation.
    let raw = fs::read_to_string(&full).unwrap();
    fs::write(&full, raw.replace("refreshalpha", "refreshbeta1")).unwrap();
    assert!(search(note, "refreshbeta1").results.is_empty());
    let refreshed = note.refresh_index().unwrap();
    assert!(refreshed.changed);
    assert!(!refreshed.rebuilt);
    assert_eq!(refreshed.read_files, 1);
    assert_eq!(refreshed.upserts, 1);
    assert_eq!(refreshed.deletes, 0);
    assert_eq!(
        read_current_generation(&note.cache_dir).unwrap(),
        generation
    );
    let hit = search(note, "refreshbeta1");
    assert_eq!(hit.results.len(), 1);
    assert_eq!(hit.results[0].id.as_deref(), Some(id.as_str()));

    // Same-size edit with the previous mtime restored: metadata refresh sees
    // no change; strict hash reconcile repairs it in the same generation.
    let old_mtime = fs::metadata(&full).unwrap().modified().unwrap();
    let raw = fs::read_to_string(&full).unwrap();
    let edited = raw.replace("refreshbeta1", "refreshgama2");
    assert_eq!(edited.len(), raw.len());
    fs::write(&full, edited).unwrap();
    let file = fs::OpenOptions::new().write(true).open(&full).unwrap();
    file.set_times(FileTimes::new().set_modified(old_mtime))
        .unwrap();
    drop(file);
    assert!(search(note, "refreshgama2").results.is_empty());
    let metadata_refresh = note.refresh_index().unwrap();
    assert!(!metadata_refresh.changed);
    assert_eq!(metadata_refresh.read_files, 0);
    assert!(search(note, "refreshgama2").results.is_empty());

    let strict = note.reconcile_strict().unwrap();
    assert!(strict.strict_hash);
    assert!(strict.changed);
    assert_eq!(strict.read_files, 1);
    assert_eq!(strict.upserts, 1);
    assert_eq!(
        read_current_generation(&note.cache_dir).unwrap(),
        generation
    );
    let repaired = search(note, "refreshgama2");
    assert_eq!(repaired.results.len(), 1);
    assert_eq!(repaired.results[0].id.as_deref(), Some(id.as_str()));
}

#[test]
fn stale_pending_record_is_not_applied_and_does_not_corrupt_index() {
    let env = test_env("UTC");
    let note = &env.note;
    verified_create(
        note,
        "Pending Guard",
        "pendingguard token",
        "notes/guard.md",
    );
    let before = search(note, "pendingguard");
    assert_eq!(before.results.len(), 1);

    // A journal record whose expected revision no longer matches disk (for
    // example a write that never committed, or a stale record after an
    // external edit) must be left untouched, not applied as a deletion or as
    // uncommitted content.
    let dir = pending_changes_dir(&note.cache_dir);
    fs::create_dir_all(&dir).unwrap();
    let record = dir.join("stale.json");
    fs::write(
        &record,
        br#"{"version":1,"path":"notes/guard.md","expected_revision":"blake3:0000000000000000000000000000000000000000000000000000000000000000"}"#,
    )
    .unwrap();
    let after = search(note, "pendingguard");
    assert_eq!(after.results.len(), 1);
    assert!(
        after
            .warnings
            .iter()
            .any(|warning| warning.contains("pending index changes could not be applied yet")),
        "{:?}",
        after.warnings
    );
    assert!(record.exists());
    assert_eq!(search(note, "pendingguard").results.len(), 1);

    // Replaying the same pending path from a real service write repairs it.
    let revision = note
        .read_by_id(&before.results[0].id.clone().unwrap())
        .unwrap()
        .revision;
    note.update(
        &before.results[0].id.clone().unwrap(),
        &revision,
        UpdateInput {
            append: Some("pendingguard repaired tail".into()),
            ..UpdateInput::default()
        },
        &WriteContext::ai(None),
    )
    .unwrap();
    assert!(record.exists());
    assert_eq!(search(note, "pendingguard").results.len(), 1);
}
