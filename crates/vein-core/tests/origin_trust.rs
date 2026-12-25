mod common;

use std::fs;

use common::{basic_create_input, test_env};
use vein_core::markdown::parse_document_str;
use vein_core::model::{
    Actor, CreateInput, NoteOrigin, TrustInput, TrustState, UpdateInput, WriteContext,
};
use vein_core::search::SearchInput;

fn trust(
    note: &vein_core::NoteService,
    id: &str,
    trusted: bool,
    basis: Option<&str>,
    actor: Actor,
) -> Result<vein_core::service::NoteView, vein_core::CoreError> {
    let revision = note.read_by_id(id).unwrap().revision;
    let context = match actor {
        Actor::Human => WriteContext::human(),
        Actor::Ai => WriteContext::ai(None),
    };
    note.trust(
        id,
        &revision,
        TrustInput {
            trusted,
            basis: basis.map(str::to_string),
        },
        &context,
    )
}

fn replace_body(
    note: &vein_core::NoteService,
    id: &str,
    body: &str,
) -> vein_core::service::NoteView {
    let revision = note.read_by_id(id).unwrap().revision;
    note.update(
        id,
        &revision,
        UpdateInput {
            body: Some(body.to_string()),
            ..UpdateInput::default()
        },
        &WriteContext::human(),
    )
    .unwrap()
}

#[test]
fn human_created_notes_are_trusted_by_origin_and_keep_trust_across_edits() {
    let env = test_env("UTC");
    let note = &env.note;
    let created = note
        .create(
            basic_create_input("Human Origin", "first draft"),
            Actor::Human,
        )
        .unwrap();
    let id = created.note.id.clone();
    assert_eq!(created.note.metadata.origin, NoteOrigin::Human);
    assert_eq!(created.note.metadata.trust, TrustState::Trusted);
    assert_eq!(created.note.trust.effective, TrustState::Trusted);
    assert!(note.read_by_id(&id).unwrap().raw.contains("origin: human"));
    assert!(
        note.search(&SearchInput {
            query: "Human Origin".into(),
            ..SearchInput::default()
        })
        .unwrap()
        .results
        .iter()
        .any(|hit| hit.id.as_deref() == Some(id.as_str())),
        "human-created trusted note is visible in default search"
    );

    // Human notes are trusted by origin: ordinary body edits neither clear nor
    // invalidate trust, and no textual review basis is required.
    let edited = replace_body(note, &id, "second draft with more detail");
    assert_eq!(edited.metadata.trust, TrustState::Trusted);
    assert_eq!(edited.trust.effective, TrustState::Trusted);
    assert_eq!(edited.metadata.origin, NoteOrigin::Human);

    // Explicitly setting the note untrusted is possible with no basis, and a
    // later body edit must not silently make it trusted again.
    let demoted = trust(note, &id, false, None, Actor::Human).unwrap();
    assert_eq!(demoted.metadata.trust, TrustState::Untrusted);
    assert_eq!(demoted.trust.effective, TrustState::Untrusted);
    let edited_untrusted = replace_body(note, &id, "third draft while untrusted");
    assert_eq!(edited_untrusted.metadata.trust, TrustState::Untrusted);
    assert_eq!(edited_untrusted.trust.effective, TrustState::Untrusted);

    let promoted = trust(note, &id, true, None, Actor::Human).unwrap();
    assert_eq!(promoted.metadata.trust, TrustState::Trusted);
    assert_eq!(promoted.trust.effective, TrustState::Trusted);
    assert_eq!(promoted.metadata.origin, NoteOrigin::Human);
}

#[test]
fn imported_and_scanned_notes_default_untrusted_and_promote_without_text_then_invalidate_on_body_edit()
 {
    let env = test_env("UTC");
    let note = &env.note;
    for (title, origin) in [
        ("Imported Research", NoteOrigin::Imported),
        ("Scanned Clipping", NoteOrigin::Scanned),
    ] {
        let created = note
            .create(
                CreateInput {
                    title: title.into(),
                    body: "external content".into(),
                    origin: Some(origin),
                    ..CreateInput::default()
                },
                Actor::Human,
            )
            .unwrap();
        let id = created.note.id.clone();
        assert_eq!(created.note.metadata.origin, origin);
        assert_eq!(created.note.metadata.trust, TrustState::Untrusted);
        assert_eq!(created.note.trust.effective, TrustState::Untrusted);
        assert_eq!(
            note.search(&SearchInput {
                query: title.into(),
                ..SearchInput::default()
            })
            .unwrap()
            .results
            .iter()
            .filter(|hit| hit.id.as_deref() == Some(id.as_str()))
            .count(),
            0,
            "imported/scanned notes stay out of default search until trusted"
        );

        // A human can promote an external note with a one-click action; no
        // free-text review basis is forced through the desktop UI/core.
        let promoted = trust(note, &id, true, None, Actor::Human).unwrap();
        assert_eq!(promoted.metadata.origin, origin);
        assert_eq!(promoted.trust.effective, TrustState::Trusted);
        let stored = note.read_by_id(&id).unwrap();
        assert_eq!(stored.body, "external content");

        // External-content trust remains digest-bound: changing the body
        // invalidates it and clears the review record.
        let edited = replace_body(note, &id, "external content changed");
        assert_eq!(edited.metadata.origin, origin);
        assert_eq!(edited.metadata.trust, TrustState::Untrusted);
        assert_eq!(edited.trust.effective, TrustState::Untrusted);
        assert_eq!(edited.metadata.trust_reviewed_by, None);
    }
}

#[test]
fn ai_created_notes_default_untrusted_and_ai_promotion_still_requires_basis() {
    let env = test_env("UTC");
    let note = &env.note;
    let created = note
        .create(
            basic_create_input("AI Draft", "synthesized body"),
            Actor::Ai,
        )
        .unwrap();
    let id = created.note.id.clone();
    assert_eq!(created.note.metadata.origin, NoteOrigin::Ai);
    assert_eq!(created.note.metadata.trust, TrustState::Untrusted);
    assert_eq!(created.note.trust.effective, TrustState::Untrusted);

    let missing = trust(note, &id, true, None, Actor::Ai).unwrap_err();
    assert_eq!(missing.code, vein_core::ErrorCode::InvalidInput);
    let blank = trust(note, &id, true, Some("   "), Actor::Ai).unwrap_err();
    assert_eq!(blank.code, vein_core::ErrorCode::InvalidInput);

    let promoted = trust(note, &id, true, Some("cross-checked sources"), Actor::Ai).unwrap();
    assert_eq!(promoted.trust.effective, TrustState::Trusted);
    assert_eq!(promoted.metadata.trust_reviewed_by, Some(Actor::Ai));
    let edited = replace_body(note, &id, "AI revision after review");
    assert_eq!(edited.metadata.origin, NoteOrigin::Ai);
    assert_eq!(edited.metadata.trust, TrustState::Untrusted);
    assert_eq!(edited.trust.effective, TrustState::Untrusted);
}

#[test]
fn ai_writer_cannot_claim_human_origin_and_adoption_is_imported() {
    let env = test_env("UTC");
    let note = &env.note;
    let spoof = note
        .create(
            CreateInput {
                title: "AI Claims Human".into(),
                body: "ai body".into(),
                origin: Some(NoteOrigin::Human),
                ..CreateInput::default()
            },
            Actor::Ai,
        )
        .unwrap();
    assert_eq!(spoof.note.metadata.origin, NoteOrigin::Ai);
    assert_eq!(spoof.note.metadata.trust, TrustState::Untrusted);

    let unmanaged_path = "notes/unmanaged-import.md";
    fs::write(
        env.vault.join(unmanaged_path),
        "# Imported file\n\nOriginal bytes live in the body.\n",
    )
    .unwrap();
    let adopted = note.adopt(unmanaged_path, Some("Adopted Import")).unwrap();
    assert_eq!(adopted.metadata.origin, NoteOrigin::Imported);
    assert_eq!(adopted.metadata.trust, TrustState::Untrusted);
    assert_eq!(adopted.trust.effective, TrustState::Untrusted);
}

#[test]
fn legacy_notes_without_origin_keep_conservative_digest_bound_trust() {
    let parsed = parse_document_str(
        "---\nschema: 1\nid: 01ARZ3NDEKTSV4RRFFQ69G5FAV\ntitle: Legacy\ncreated_at: '2026-01-01T00:00:00Z'\nupdated_at: '2026-01-01T00:00:00Z'\n---\nlegacy body\n",
        "legacy",
    );
    let note = parsed.note.expect("legacy managed note parses");
    assert_eq!(note.metadata.origin, NoteOrigin::Legacy);
    assert_eq!(note.metadata.trust, TrustState::Untrusted);
}
