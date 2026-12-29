use vein_core::links::{
    DiagnosticKind, LinkKind, build_link_graph, build_source_doc, extract_links, heading_slug,
    note_id_from_link_target,
};
use vein_core::links_store::{
    apply_replacements, backlinks_for, move_replacements_for_source, wikilink_move_replacement,
};

const ID_A: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAA";
const ID_B: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAB";
const MISSING_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

fn target_a_body() -> &'static str {
    "# Heading One\n\nSome paragraph text with anchor. ^blk-1\n"
}

fn rich_source_body() -> &'static str {
    "\
# Source Heading

[std](a.md#heading-one)
[angle](<a.md#Heading One>)
[[Alpha]]
[[甲|别名显示]]
[[a#Heading One]]
[[Alpha#^blk-1]]
![[Alpha]]
[[Beta#Source Heading]]
[broken](missing.md)
[[Missing Note]]
[[Dup]]
[[Alpha#^nope]]
[[Alpha#Missing Heading]]

Inline code `[[Alpha]]` and `[inside](a.md)` stays untouched.

```markdown
[[Alpha]]
[fenced](a.md)
![[Alpha]]
```
"
}

#[test]
fn graph_resolves_all_link_kinds_and_reports_each_failure() {
    let docs = vec![
        build_source_doc(
            "notes/a.md",
            Some(ID_A.into()),
            "Alpha",
            &["甲".into()],
            target_a_body(),
            false,
        ),
        build_source_doc(
            "notes/b.md",
            Some(ID_B.into()),
            "Beta",
            &[],
            rich_source_body(),
            false,
        ),
        build_source_doc(
            "notes/dupblock.md",
            Some("01ARZ3NDEKTSV4RRFFQ69G5FAC".into()),
            "DupBlock",
            &[],
            "line one ^same\nline two ^same\n",
            false,
        ),
        build_source_doc(
            "dup1/x.md",
            Some("01ARZ3NDEKTSV4RRFFQ69G5FAD".into()),
            "Dup",
            &[],
            "first duplicate title\n",
            false,
        ),
        build_source_doc(
            "dup2/y.md",
            Some("01ARZ3NDEKTSV4RRFFQ69G5FAE".into()),
            "Dup",
            &[],
            "second duplicate title\n",
            false,
        ),
        build_source_doc(
            "cycle/c.md",
            Some("01ARZ3NDEKTSV4RRFFQ69G5FAF".into()),
            "Cycle C",
            &[],
            "![[Cycle D]]\n",
            false,
        ),
        build_source_doc(
            "cycle/d.md",
            Some("01ARZ3NDEKTSV4RRFFQ69G5FAG".into()),
            "Cycle D",
            &[],
            "![[Cycle C]]\n",
            false,
        ),
    ];
    let graph = build_link_graph(&docs);
    assert_eq!(graph.nodes.len(), docs.len());
    assert_eq!(heading_slug("Heading One"), "heading-one");

    let b_links: Vec<_> = graph
        .links
        .iter()
        .filter(|l| l.source_path == "notes/b.md")
        .collect();
    // Only real links, not links inside inline code or fenced code.
    assert!(b_links.iter().all(|link| !link.raw.contains("inside")));
    let resolved_a: Vec<_> = b_links
        .iter()
        .filter(|link| {
            link.resolved
                && link.target_path.as_deref() == Some("notes/a.md")
                && link.target_note != "Dup"
        })
        .collect();
    assert_eq!(
        resolved_a.len(),
        7,
        "std, angle, wiki title, alias, filename, blockref, embed; got {resolved_a:#?}"
    );
    assert!(resolved_a.iter().any(|link| link.kind == LinkKind::Standard
        && link.target_heading.as_deref() == Some("Heading One")));
    assert!(resolved_a.iter().any(
        |link| link.kind == LinkKind::BlockRef && link.target_block.as_deref() == Some("blk-1")
    ));
    assert!(
        resolved_a.iter().any(|link| link.kind == LinkKind::Embed
            && link.target_path.as_deref() == Some("notes/a.md"))
    );

    let backlinks = graph.backlinks("notes/a.md", None);
    assert_eq!(backlinks.len(), 7);
    let block_backlinks = graph.backlinks("notes/a.md", Some("blk-1"));
    assert_eq!(block_backlinks.len(), 1);
    assert_eq!(block_backlinks[0].kind, LinkKind::BlockRef);
    let cloned = backlinks_for(&graph, "notes/a.md", None);
    assert_eq!(cloned.len(), 7);

    let kinds: Vec<DiagnosticKind> = graph.diagnostics.iter().map(|d| d.kind).collect();
    for expected in [
        DiagnosticKind::DuplicateBlockId,
        DiagnosticKind::DuplicateBlockId,
        DiagnosticKind::MissingTarget,
        DiagnosticKind::AmbiguousLink,
        DiagnosticKind::MissingBlock,
        DiagnosticKind::MissingHeading,
        DiagnosticKind::EmbedCycle,
    ] {
        assert!(
            kinds.contains(&expected),
            "missing diagnostic {expected:?}: {kinds:?}"
        );
    }
    let ambiguous = graph
        .links
        .iter()
        .find(|link| link.source_path == "notes/b.md" && link.target_note == "Dup")
        .unwrap();
    assert!(ambiguous.ambiguous && !ambiguous.resolved);
    assert_eq!(ambiguous.candidates, vec!["dup1/x.md", "dup2/y.md"]);
    let block_diag = graph
        .diagnostics
        .iter()
        .find(|diag| diag.kind == DiagnosticKind::MissingBlock)
        .unwrap();
    assert!(block_diag.message.contains("block"));
    let heading_diag = graph
        .diagnostics
        .iter()
        .find(|diag| diag.kind == DiagnosticKind::MissingHeading)
        .unwrap();
    assert!(heading_diag.message.contains("heading"));
    let embed_cycle = graph
        .diagnostics
        .iter()
        .find(|diag| diag.kind == DiagnosticKind::EmbedCycle)
        .unwrap();
    assert!(embed_cycle.message.contains("cycle/c.md"));
    assert!(embed_cycle.message.contains("cycle/d.md"));
    // The resolved graph view excludes unresolved/ambiguous links.
    assert!(graph.edges().all(|edge| edge.resolved));
    assert_eq!(
        graph
            .edges()
            .filter(|edge| edge.kind == LinkKind::Embed && edge.source_path.starts_with("cycle/"))
            .count(),
        2
    );
}

#[test]
fn graph_re_resolves_when_targets_are_added_changed_or_removed() {
    let source = build_source_doc(
        "notes/source.md",
        Some(ID_B.into()),
        "Source",
        &[],
        "See [[Future]] and [[Shared]].\n",
        false,
    );
    let future = build_source_doc(
        "notes/f2.md",
        Some(ID_A.into()),
        "Future",
        &[],
        "future target\n",
        false,
    );
    let shared1 = build_source_doc(
        "one/shared.md",
        Some("01ARZ3NDEKTSV4RRFFQ69G5FAH".into()),
        "Shared",
        &[],
        "one\n",
        false,
    );
    let shared2 = build_source_doc(
        "two/shared.md",
        Some("01ARZ3NDEKTSV4RRFFQ69G5FAJ".into()),
        "Shared",
        &[],
        "two\n",
        false,
    );
    let graph = build_link_graph(std::slice::from_ref(&source));
    assert_eq!(graph.backlinks("notes/f2.md", None).len(), 0);
    assert!(graph.links.iter().all(|link| !link.resolved));

    let graph = build_link_graph(&[source.clone(), future.clone()]);
    assert_eq!(graph.backlinks("notes/f2.md", None).len(), 1);
    assert_eq!(graph.backlinks("one/shared.md", None).len(), 0);

    let graph = build_link_graph(&[
        source.clone(),
        future.clone(),
        shared1.clone(),
        shared2.clone(),
    ]);
    let shared_link = graph
        .links
        .iter()
        .find(|link| link.target_note == "Shared")
        .unwrap();
    assert!(shared_link.ambiguous);
    assert_eq!(
        shared_link.candidates,
        vec!["one/shared.md", "two/shared.md"]
    );

    // Changing the title removes the old title match without touching the source.
    let mut retitled = future.clone();
    retitled.title = "Future Renamed".into();
    let graph = build_link_graph(&[source, retitled, shared1, shared2]);
    assert_eq!(graph.backlinks("notes/f2.md", None).len(), 0);
    assert!(
        !graph
            .links
            .iter()
            .any(|link| link.resolved && link.target_path.as_deref() == Some("notes/f2.md"))
    );
}

#[test]
fn move_replacements_rewrite_inbound_links_and_preserve_anchors_aliases_and_code() {
    let target = build_source_doc(
        "notes/a.md",
        Some(ID_A.into()),
        "Alpha",
        &["甲".into()],
        target_a_body(),
        false,
    );
    let source = build_source_doc(
        "notes/b.md",
        Some(ID_B.into()),
        "Beta",
        &[],
        rich_source_body(),
        false,
    );
    let other = build_source_doc(
        "other.md",
        Some("01ARZ3NDEKTSV4RRFFQ69G5FAK".into()),
        "Other",
        &[],
        "[alpha](notes/a.md)\n",
        false,
    );
    let graph = build_link_graph(&[target.clone(), source.clone(), other]);
    let old_path = "notes/a.md";
    let new_path = "archive/renamed.md";
    let replacements = move_replacements_for_source(&graph, "notes/b.md", old_path, new_path);
    assert_eq!(replacements.len(), 9);
    let rewritten = apply_replacements(&source_body(), replacements).unwrap();
    assert!(
        rewritten.contains("[std](../archive/renamed.md#heading-one)"),
        "{rewritten}"
    );
    assert!(
        rewritten.contains("[angle](<../archive/renamed.md#Heading One>)"),
        "{rewritten}"
    );
    assert!(rewritten.contains("[[renamed]]"), "{rewritten}");
    assert!(rewritten.contains("[[renamed|别名显示]]"), "{rewritten}");
    assert!(rewritten.contains("[[renamed#Heading One]]"), "{rewritten}");
    assert!(rewritten.contains("[[renamed#^blk-1]]"), "{rewritten}");
    assert!(rewritten.contains("[[renamed#^nope]]"), "{rewritten}");
    assert!(
        rewritten.contains("[[renamed#Missing Heading]]"),
        "{rewritten}"
    );
    assert!(rewritten.contains("![[renamed]]"), "{rewritten}");
    assert!(rewritten.contains("[[Beta#Source Heading]]"), "{rewritten}");
    assert!(rewritten.contains("[broken](missing.md)"));
    assert!(rewritten.contains("[[Dup]]"));
    assert!(rewritten.contains("`[[Alpha]]` and `[inside](a.md)`"));
    assert!(rewritten.contains("```markdown\n[[Alpha]]\n[fenced](a.md)\n![[Alpha]]\n```"));

    // After move, rebuilding from the new target resolves all rewritten links.
    let moved_target = build_source_doc(
        new_path,
        Some(ID_A.into()),
        "Alpha",
        &["甲".into()],
        target_a_body(),
        false,
    );
    let updated_source = build_source_doc(
        "notes/b.md",
        Some(ID_B.into()),
        "Beta",
        &[],
        &rewritten,
        false,
    );
    let new_graph = build_link_graph(&[moved_target, updated_source]);
    assert_eq!(new_graph.backlinks(new_path, None).len(), 7);
    assert!(
        new_graph
            .links
            .iter()
            .filter(|link| link.source_path == "notes/b.md"
                && !matches!(link.target_note.as_str(), "Dup" | "Missing Note"))
            .all(|link| link.target_path.is_none()
                || link.target_path.as_deref() == Some(new_path)
                || link.target_note == "Beta")
    );

    // A source in a sibling directory gets a relative path from its own folder.
    let root_graph = build_link_graph(&[
        build_source_doc(
            "notes/a.md",
            Some(ID_A.into()),
            "Alpha",
            &[],
            target_a_body(),
            false,
        ),
        build_source_doc(
            "other.md",
            Some("01ARZ3NDEKTSV4RRFFQ69G5FAK".into()),
            "Other",
            &[],
            "[alpha](notes/a.md)\n",
            false,
        ),
        source,
    ]);
    let root_replacements =
        move_replacements_for_source(&root_graph, "other.md", old_path, "archive/renamed.md");
    let root_rewritten = apply_replacements("[alpha](notes/a.md)\n", root_replacements).unwrap();
    assert_eq!(root_rewritten, "[alpha](archive/renamed.md)\n");
}

fn source_body() -> String {
    rich_source_body().to_string()
}

#[test]
fn wikilink_replacement_forms_and_replacement_validation() {
    let graph = build_link_graph(&[
        build_source_doc("notes/a.md", Some(ID_A.into()), "Alpha", &[], "x\n", false),
        build_source_doc(
            "notes/b.md",
            Some(ID_B.into()),
            "Beta",
            &[],
            "[[Alpha]] [[Alpha|show]] [[Alpha#H]] ![[Alpha#^b]]\n",
            false,
        ),
    ]);
    let links: Vec<_> = graph
        .links
        .iter()
        .filter(|l| l.source_path == "notes/b.md")
        .collect();
    assert_eq!(links.len(), 4);
    assert_eq!(
        wikilink_move_replacement(links[0], "docs/new name.md"),
        "new name"
    );
    assert!(graph.links.iter().any(|l| l.raw == "[[Alpha|show]]"));
    assert_eq!(links[1].kind, LinkKind::Wikilink);
    assert_eq!(links[2].kind, LinkKind::Wikilink);
    assert_eq!(links[3].kind, LinkKind::Embed);
    assert!(
        links[3].target_block.is_none(),
        "missing block in tiny target is unresolved"
    );

    assert_eq!(
        apply_replacements("abcdef", vec![(1, 3, "X".into()), (4, 5, "Y".into())]).unwrap(),
        "aXdYf"
    );
    assert!(apply_replacements("abc", vec![(0, 2, "X".into()), (1, 3, "Y".into())]).is_err());
    assert!(apply_replacements("abc", vec![(0, 4, "X".into())]).is_err());
    assert!(apply_replacements("中文", vec![(1, 2, "X".into())]).is_err());
}

#[test]
fn extract_links_skips_code_and_tracks_exact_target_spans() {
    let body =
        "[text](notes/a.md#Heading) and [[Beta#^blk|alias]]\n`[[NotALink]]`\n```\n[x](a.md)\n```\n";
    let links = extract_links(body);
    assert_eq!(links.len(), 2);
    assert_eq!(links[0].kind, LinkKind::Standard);
    assert_eq!(
        &body[links[0].target_span_start..links[0].target_span_end],
        "notes/a.md#Heading"
    );
    assert_eq!(links[0].anchor.as_deref(), Some("Heading"));
    assert_eq!(links[1].kind, LinkKind::BlockRef);
    assert_eq!(
        &body[links[1].target_span_start..links[1].target_span_end],
        "Beta"
    );
    assert_eq!(links[1].anchor.as_deref(), Some("^blk"));
    assert_eq!(links[1].alias.as_deref(), Some("alias"));
}

#[test]
fn identity_bound_wikilinks_follow_the_ulid_not_the_title_or_path() {
    let source_body = "\
[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA|旧标题]]
[[id:01arz3ndektsv4rrffq69g5faa#Heading One|小写身份]]
![[id:01ARZ3NDEKTSV4RRFFQ69G5FAA]]
[[id:01ARZ3NDEKTSV4RRFFQ69G5FAV|已删除]]
[[id:not-a-ulid]]
";
    let source = build_source_doc(
        "notes/source.md",
        Some(ID_B.into()),
        "Source",
        &[],
        source_body,
        false,
    );
    let target = build_source_doc(
        "notes/old.md",
        Some(ID_A.into()),
        "旧标题",
        &[],
        "# Heading One\n\nsection text\n",
        false,
    );
    let weird_title = build_source_doc(
        "notes/weird.md",
        Some("01ARZ3NDEKTSV4RRFFQ69G5FAK".into()),
        "id:not-a-ulid",
        &[],
        "malformed suffix stays a legacy title target\n",
        false,
    );
    let graph = build_link_graph(&[source.clone(), target.clone(), weird_title.clone()]);
    let source_links: Vec<_> = graph
        .links
        .iter()
        .filter(|link| link.source_path == "notes/source.md")
        .collect();
    assert_eq!(source_links.len(), 5);
    assert!(source_links[0].resolved);
    assert_eq!(source_links[0].target_path.as_deref(), Some("notes/old.md"));
    assert!(source_links[1].resolved);
    assert_eq!(
        source_links[1].target_heading.as_deref(),
        Some("Heading One")
    );
    assert!(source_links[2].resolved);
    assert_eq!(source_links[2].kind, LinkKind::Embed);
    assert!(source_links[3].missing_target);
    assert!(!source_links[3].resolved);
    assert!(
        source_links[4].resolved,
        "malformed id stays a title target"
    );
    assert_eq!(
        source_links[4].target_path.as_deref(),
        Some("notes/weird.md")
    );
    assert_eq!(graph.backlinks("notes/old.md", None).len(), 3);

    // Renaming both the title (including a slash) and the path keeps every
    // identity-bound link resolved, while a legacy title link breaks.
    let mut retitled = target.clone();
    retitled.path = "archive/renamed.md".into();
    retitled.title = "CRM 通话记录/录音年度分表".into();
    let mut legacy_source = source.clone();
    legacy_source.links.push(
        extract_links("[[旧标题]]")
            .into_iter()
            .next()
            .expect("legacy wiki link"),
    );
    let graph = build_link_graph(&[legacy_source, retitled, weird_title]);
    assert_eq!(graph.backlinks("archive/renamed.md", None).len(), 3);
    let source_links: Vec<_> = graph
        .links
        .iter()
        .filter(|link| link.source_path == "notes/source.md")
        .collect();
    assert!(
        source_links
            .iter()
            .any(|link| link.target_note == "旧标题" && !link.resolved && link.missing_target)
    );

    assert_eq!(
        note_id_from_link_target("id:01arz3ndektsv4rrffq69g5faa"),
        Some(ID_A.to_string())
    );
    assert_eq!(
        note_id_from_link_target("id:01ARZ3NDEKTSV4RRFFQ69G5FAA.md"),
        Some(ID_A.to_string())
    );
    assert_eq!(
        note_id_from_link_target("id:01ARZ3NDEKTSV4RRFFQ69G5FAA.MD"),
        Some(ID_A.to_string())
    );
    assert_eq!(note_id_from_link_target("id:not-a-ulid"), None);
    assert_eq!(
        note_id_from_link_target("id:80000000000000000000000000"),
        None,
        "overflowing ULID high bits must not alias onto a valid id"
    );
    assert_eq!(
        note_id_from_link_target("id:01ARZ3NDEKTSV4RRFFQ69G5FA"),
        None
    );
    assert_eq!(note_id_from_link_target(ID_A), None);
}

#[test]
fn invalid_ulids_never_alias_onto_the_zero_ulid() {
    let zero = "00000000000000000000000000";
    let graph = build_link_graph(&[
        build_source_doc(
            "notes/source.md",
            Some(ID_B.into()),
            "来源",
            &[],
            "[[id:80000000000000000000000000]]\n",
            false,
        ),
        build_source_doc(
            "notes/zero.md",
            Some(zero.into()),
            "零号",
            &[],
            "zero\n",
            false,
        ),
    ]);
    let link = graph
        .links
        .iter()
        .find(|link| link.source_path == "notes/source.md")
        .unwrap();
    assert!(link.missing_target && !link.resolved, "{link:#?}");
    assert!(graph.backlinks("notes/zero.md", None).is_empty());
}

#[test]
fn identity_bound_wikilinks_refuse_duplicate_ids_and_never_fall_back_to_a_title() {
    let source = build_source_doc(
        "notes/source.md",
        Some(ID_B.into()),
        "Source",
        &[],
        "[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA|重名目标]]\n[[id:01ARZ3NDEKTSV4RRFFQ69G5FAV|缺失身份]]\n",
        false,
    );
    let first = build_source_doc(
        "notes/first.md",
        Some(ID_A.into()),
        "id:01ARZ3NDEKTSV4RRFFQ69G5FAV",
        &[],
        "first\n",
        false,
    );
    let second = build_source_doc(
        "notes/second.md",
        Some(ID_A.into()),
        "id:01ARZ3NDEKTSV4RRFFQ69G5FAV",
        &[],
        "second\n",
        false,
    );
    let graph = build_link_graph(&[source, first, second]);
    let ambiguous = graph
        .links
        .iter()
        .find(|link| link.target_note == format!("id:{ID_A}"))
        .expect("identity link");
    assert!(ambiguous.ambiguous);
    assert!(!ambiguous.resolved);
    assert_eq!(
        ambiguous.candidates,
        vec!["notes/first.md", "notes/second.md"]
    );
    let missing = graph
        .links
        .iter()
        .find(|link| link.target_note == format!("id:{MISSING_ID}"))
        .expect("missing identity link");
    assert!(missing.missing_target);
    assert!(
        !missing.resolved,
        "a missing id must not resolve by a note titled like the marker"
    );
    assert!(graph.backlinks("notes/first.md", None).is_empty());
    assert!(graph.backlinks("notes/second.md", None).is_empty());
    assert!(graph.diagnostics.iter().any(|diagnostic| {
        diagnostic.kind == DiagnosticKind::AmbiguousLink
            && diagnostic.raw.as_deref() == Some("[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA|重名目标]]")
    }));
}

#[test]
fn move_keeps_identity_bound_links_verbatim_and_rewrites_legacy_links() {
    let body = "[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA|Alpha]]\n![[id:01ARZ3NDEKTSV4RRFFQ69G5FAA#^blk-1]]\n[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA.md|带后缀]]\n![[id:01ARZ3NDEKTSV4RRFFQ69G5FAA.MD#^blk-1]]\n[[Alpha]]\n[std](a.md)\n";
    let graph = build_link_graph(&[
        build_source_doc(
            "notes/a.md",
            Some(ID_A.into()),
            "Alpha",
            &[],
            target_a_body(),
            false,
        ),
        build_source_doc("notes/b.md", Some(ID_B.into()), "Beta", &[], body, false),
    ]);
    let replacements =
        move_replacements_for_source(&graph, "notes/b.md", "notes/a.md", "archive/renamed.md");
    assert_eq!(replacements.len(), 2, "{replacements:?}");
    let rewritten = apply_replacements(body, replacements).unwrap();
    assert!(rewritten.contains("[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA|Alpha]]"));
    assert!(rewritten.contains("![[id:01ARZ3NDEKTSV4RRFFQ69G5FAA#^blk-1]]"));
    assert!(rewritten.contains("[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA.md|带后缀]]"));
    assert!(rewritten.contains("![[id:01ARZ3NDEKTSV4RRFFQ69G5FAA.MD#^blk-1]]"));
    assert!(rewritten.contains("[[renamed]]"));
    assert!(rewritten.contains("[std](../archive/renamed.md)"));

    let identity = graph
        .links
        .iter()
        .find(|link| link.target_note == format!("id:{ID_A}"))
        .unwrap();
    assert_eq!(
        wikilink_move_replacement(identity, "archive/renamed.md"),
        format!("id:{ID_A}")
    );
    let suffixed = graph
        .links
        .iter()
        .find(|link| link.target_note == format!("id:{ID_A}.md"))
        .unwrap();
    assert!(suffixed.resolved);
    assert_eq!(
        wikilink_move_replacement(suffixed, "archive/renamed.md"),
        format!("id:{ID_A}.md")
    );
}

#[test]
fn legacy_targets_with_slashes_still_match_titles_and_aliases() {
    let slash_title = "CRM 通话记录/录音年度分表与归档定时任务小结";
    let source = build_source_doc(
        "notes/source.md",
        Some(ID_B.into()),
        "来源",
        &[],
        "[[CRM 通话记录/录音年度分表与归档定时任务小结]]\n[[CRM 通话记录/录音年度分表与归档定时任务小结#一句话结论]]\n[[项目/年度计划]]\n",
        false,
    );
    let target = build_source_doc(
        "notes/crm-detail.md",
        Some(ID_A.into()),
        slash_title,
        &[],
        "# 一句话结论\n\nsummary\n",
        false,
    );
    let alias_target = build_source_doc(
        "notes/review.md",
        Some("01ARZ3NDEKTSV4RRFFQ69G5FAK".into()),
        "年度复盘",
        &["项目/年度计划".into()],
        "review\n",
        false,
    );
    let graph = build_link_graph(&[source, target, alias_target]);
    let links: Vec<_> = graph
        .links
        .iter()
        .filter(|link| link.source_path == "notes/source.md")
        .collect();
    assert_eq!(links.len(), 3);
    assert!(links[0].resolved);
    assert_eq!(links[0].target_path.as_deref(), Some("notes/crm-detail.md"));
    assert!(links[1].resolved);
    assert_eq!(links[1].target_heading.as_deref(), Some("一句话结论"));
    assert!(links[2].resolved);
    assert_eq!(links[2].target_path.as_deref(), Some("notes/review.md"));
    assert_eq!(graph.backlinks("notes/crm-detail.md", None).len(), 2);
    assert_eq!(graph.backlinks("notes/review.md", None).len(), 1);
}

#[test]
fn identity_links_choose_the_right_note_among_duplicate_titles() {
    let source = build_source_doc(
        "notes/source.md",
        Some(ID_B.into()),
        "来源",
        &[],
        "[[id:01ARZ3NDEKTSV4RRFFQ69G5FAA|同名目标]]\n[[同名目标]]\n",
        false,
    );
    let first = build_source_doc(
        "notes/first.md",
        Some(ID_A.into()),
        "同名目标",
        &[],
        "first\n",
        false,
    );
    let second = build_source_doc(
        "notes/second.md",
        Some("01ARZ3NDEKTSV4RRFFQ69G5FAK".into()),
        "同名目标",
        &[],
        "second\n",
        false,
    );
    let graph = build_link_graph(&[source, first, second]);
    let identity = graph
        .links
        .iter()
        .find(|link| link.target_note == format!("id:{ID_A}"))
        .unwrap();
    assert!(identity.resolved);
    assert_eq!(identity.target_path.as_deref(), Some("notes/first.md"));
    let legacy = graph
        .links
        .iter()
        .find(|link| link.target_note == "同名目标")
        .unwrap();
    assert!(legacy.ambiguous && !legacy.resolved);
    assert_eq!(graph.backlinks("notes/first.md", None).len(), 1);
    assert!(graph.backlinks("notes/second.md", None).is_empty());
}
