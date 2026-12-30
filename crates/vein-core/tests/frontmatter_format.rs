use chrono::{DateTime, Utc};
use serde_yaml_ng::{Mapping, Value};
use vein_core::ErrorCode;
use vein_core::markdown::{
    NewlineStyle, Note, parse_document_str, render_note, serialize_note, split_frontmatter,
};
use vein_core::model::{NOTE_SCHEMA, NoteMetadata, NoteSchemaIssue};

const ULID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

fn sample_raw(schema_line: Option<&str>, newline: &str) -> String {
    let mut lines: Vec<String> = vec!["---".into()];
    if let Some(line) = schema_line {
        lines.push(line.into());
    }
    lines.extend([
        format!("id: {ULID}"),
        "title: 示例标题".into(),
        "summary: 示例摘要".into(),
        "kind: knowledge".into(),
        "status: active".into(),
        "tags: [ops, rust]".into(),
        "aliases: [\"别名\"]".into(),
        "created_at: 2026-12-17T09:30:00Z".into(),
        "updated_at: 2026-12-17T09:30:00Z".into(),
        "custom_flag: true".into(),
        "extra_list: [a, b]".into(),
        "custom_nested:".into(),
        "  keep: true".into(),
        "---".into(),
        "".into(),
        "## 正文".into(),
        "".into(),
        "第一段。".into(),
        "".into(),
    ]);
    lines.join(newline)
}

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-17T10:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
}

fn metadata_with_schema(schema: u32) -> NoteMetadata {
    let mut metadata = NoteMetadata::new(ULID.to_string(), "新笔记".into(), now());
    metadata.schema = schema;
    metadata
}

#[test]
fn schema_one_roundtrip_preserves_unknown_fields_crlf_and_body() {
    let raw = sample_raw(Some("schema: 1"), "\r\n");
    let parsed = parse_document_str(&raw, "example");
    assert!(parsed.issues.is_empty(), "{:?}", parsed.issues);
    assert!(parsed.schema_issue.is_none());
    assert_eq!(parsed.newline, NewlineStyle::CrLf);
    let note = parsed.note.expect("managed note");
    assert_eq!(note.metadata.schema, NOTE_SCHEMA);
    assert_eq!(note.body, "\r\n## 正文\r\n\r\n第一段。\r\n");
    assert!(!note.extra.contains_key("schema"));
    for key in ["custom_flag", "extra_list", "custom_nested"] {
        assert!(note.extra.contains_key(key), "missing unknown field {key}");
    }

    let serialized = serialize_note(&note, parsed.newline).expect("serialize");
    let envelope = &serialized[..serialized.len() - note.body.len()];
    assert!(envelope.ends_with("---\r\n"));
    for (index, byte) in envelope.bytes().enumerate() {
        if byte == b'\n' {
            assert!(
                index > 0 && envelope.as_bytes()[index - 1] == b'\r',
                "bare LF in CRLF frontmatter at byte {index}"
            );
        }
    }
    assert!(serialized.ends_with(&note.body));
    let (yaml, _, _) = split_frontmatter(&serialized).expect("frontmatter delimiters");
    let value: Value = serde_yaml_ng::from_str(yaml).expect("valid serialized YAML");
    let schema = value
        .as_mapping()
        .expect("mapping")
        .get("schema")
        .expect("schema field");
    assert!(matches!(schema, Value::Number(_)));
    assert_eq!(schema.as_u64(), Some(u64::from(NOTE_SCHEMA)));

    let reparsed = parse_document_str(&serialized, "example");
    assert!(reparsed.issues.is_empty(), "{:?}", reparsed.issues);
    assert!(reparsed.schema_issue.is_none());
    let reparsed_note = reparsed.note.expect("reparsed managed note");
    assert_eq!(reparsed.newline, NewlineStyle::CrLf);
    assert_eq!(reparsed_note.metadata, note.metadata);
    assert_eq!(reparsed_note.extra, note.extra);
    assert_eq!(reparsed_note.body, note.body);
}

#[test]
fn missing_schema_is_unmanaged_instead_of_being_read_as_v1() {
    let raw = sample_raw(None, "\n");
    let parsed = parse_document_str(&raw, "example");
    assert!(parsed.note.is_none());
    assert_eq!(parsed.body, raw);
    assert_eq!(parsed.body_start, 0);
    assert_eq!(parsed.raw, raw);
    let issue = parsed.schema_issue.expect("schema issue");
    assert_eq!(issue, NoteSchemaIssue::Missing);
    assert_eq!(issue.code(), NoteSchemaIssue::MISSING_CODE);
    assert!(!issue.is_unsupported_version());
    // Missing schema is still the ordinary unmanaged-file adoption case.
    assert!(!issue.blocks_rewrite());
    assert!(
        parsed
            .issues
            .iter()
            .any(|text| text.starts_with("MISSING_NOTE_SCHEMA:")),
        "{:?}",
        parsed.issues
    );

    let plain = "# 普通 Markdown\n\n正文\n";
    let parsed = parse_document_str(plain, "plain");
    assert!(parsed.note.is_none());
    assert!(parsed.schema_issue.is_none());
    assert_eq!(parsed.issues, vec!["missing YAML frontmatter"]);
}

#[test]
fn future_schema_is_unmanaged_with_a_recognizable_code_before_v1_field_parsing() {
    for version in ["2", "3", "4294967296"] {
        let raw = sample_raw(Some(&format!("schema: {version}")), "\n");
        let parsed = parse_document_str(&raw, "example");
        assert!(
            parsed.note.is_none(),
            "future schema {version} must not be parsed as a managed v1 note"
        );
        assert_eq!(parsed.body, raw);
        assert_eq!(parsed.body_start, 0);
        assert_eq!(parsed.raw, raw);
        let issue = parsed.schema_issue.expect("schema issue");
        assert_eq!(issue.code(), NoteSchemaIssue::UNSUPPORTED_CODE);
        assert!(issue.is_unsupported_version());
        assert!(issue.blocks_rewrite());
        assert_eq!(
            issue,
            NoteSchemaIssue::UnsupportedVersion {
                found: version.to_string(),
                supported: NOTE_SCHEMA,
            }
        );
        assert!(
            parsed
                .issues
                .iter()
                .any(|text| text.starts_with("UNSUPPORTED_NOTE_SCHEMA:")),
            "{:?}",
            parsed.issues
        );
    }

    // A future format may change field shapes. Version recognition must not
    // depend on the rest of the mapping still deserializing as v1.
    let future_shape = [
        "---",
        "schema: 2",
        "id: not-a-ulid",
        "title: [future shape]",
        "tags: now-a-scalar",
        "future_only: {nested: true}",
        "---",
        "future body",
        "",
    ]
    .join("\n");
    let parsed = parse_document_str(&future_shape, "future");
    assert!(parsed.note.is_none());
    assert_eq!(parsed.body, future_shape);
    let issue = parsed.schema_issue.expect("schema issue");
    assert!(issue.is_unsupported_version());
    assert!(
        parsed
            .issues
            .iter()
            .any(|text| text.starts_with("UNSUPPORTED_NOTE_SCHEMA:")),
        "{:?}",
        parsed.issues
    );
    assert!(
        !parsed
            .issues
            .iter()
            .any(|text| text.contains("invalid frontmatter fields")),
        "version error must win over v1 field deserialization: {:?}",
        parsed.issues
    );
}

#[test]
fn invalid_schema_types_and_zero_are_rejected_as_unmanaged() {
    for line in [
        "schema: \"1\"",
        "schema: 1.0",
        "schema: true",
        "schema: null",
        "schema: [1]",
        "schema: {major: 1}",
    ] {
        let raw = sample_raw(Some(line), "\n");
        let parsed = parse_document_str(&raw, "example");
        assert!(parsed.note.is_none(), "unexpected managed note for {line}");
        assert_eq!(parsed.body, raw);
        let issue = parsed.schema_issue.expect("schema issue");
        assert_eq!(issue.code(), NoteSchemaIssue::INVALID_CODE);
        assert!(!issue.is_unsupported_version());
        assert!(issue.blocks_rewrite());
        assert!(
            matches!(&issue, NoteSchemaIssue::InvalidType { found } if !found.is_empty()),
            "{issue:?}"
        );
        assert!(
            parsed
                .issues
                .iter()
                .any(|text| text.starts_with("INVALID_NOTE_SCHEMA:")),
            "{:?}",
            parsed.issues
        );
    }

    for found in ["0", "-1"] {
        let raw = sample_raw(Some(&format!("schema: {found}")), "\n");
        let parsed = parse_document_str(&raw, "example");
        assert!(parsed.note.is_none(), "schema {found} must not be accepted");
        assert_eq!(parsed.body, raw);
        let issue = parsed.schema_issue.expect("schema issue");
        assert_eq!(issue.code(), NoteSchemaIssue::UNSUPPORTED_CODE);
        assert!(issue.is_unsupported_version());
        assert!(issue.blocks_rewrite());
        assert_eq!(
            issue,
            NoteSchemaIssue::UnsupportedVersion {
                found: found.to_string(),
                supported: NOTE_SCHEMA,
            }
        );
        assert!(
            parsed
                .issues
                .iter()
                .any(|text| text.starts_with("UNSUPPORTED_NOTE_SCHEMA:")),
            "{:?}",
            parsed.issues
        );
    }
}

#[test]
fn new_notes_write_schema_as_the_integer_one() {
    assert_eq!(NOTE_SCHEMA, 1);
    let metadata = NoteMetadata::new(ULID.to_string(), "新笔记".into(), now());
    assert_eq!(metadata.schema, 1);
    let raw = render_note(&metadata, &Mapping::new(), "正文\n", NewlineStyle::Lf).expect("render");
    assert_eq!(raw.matches("schema:").count(), 1, "{raw}");
    assert!(raw.contains("schema: 1\n"), "{raw}");
    assert!(!raw.contains("schema: \"1\""), "{raw}");

    let (yaml, _, _) = split_frontmatter(&raw).expect("frontmatter delimiters");
    let value: Value = serde_yaml_ng::from_str(yaml).expect("valid serialized YAML");
    let schema = value
        .as_mapping()
        .expect("mapping")
        .get("schema")
        .expect("schema field");
    assert!(matches!(schema, Value::Number(_)));
    assert_eq!(schema.as_u64(), Some(1));

    let parsed = parse_document_str(&raw, "new");
    assert!(parsed.issues.is_empty(), "{:?}", parsed.issues);
    assert!(parsed.schema_issue.is_none());
    let note = parsed.note.expect("managed new note");
    assert_eq!(note.metadata.schema, 1);
    assert_eq!(note.body, "正文\n");
}

#[test]
fn serializer_refuses_hand_constructed_non_current_schemas() {
    for schema in [0u32, 2u32, u32::MAX] {
        let note = Note {
            metadata: metadata_with_schema(schema),
            body: "正文\n".into(),
            extra: Mapping::new(),
        };
        let error = serialize_note(&note, NewlineStyle::Lf)
            .expect_err("non-current schema must not be serialized");
        assert_eq!(error.code, ErrorCode::InvalidInput);
        assert!(
            error.message.starts_with("UNSUPPORTED_NOTE_SCHEMA:"),
            "{}",
            error.message
        );
        assert!(error.message.contains(&schema.to_string()));
    }
}

#[test]
fn extra_schema_cannot_override_the_supported_metadata_schema() {
    let mut extra = Mapping::new();
    extra.insert(Value::String("schema".into()), Value::from(2u64));
    extra.insert(
        Value::String("custom_field".into()),
        Value::String("keep".into()),
    );
    let note = Note {
        metadata: metadata_with_schema(1),
        body: "正文\n".into(),
        extra,
    };
    let raw = serialize_note(&note, NewlineStyle::Lf).expect("serialize");
    assert_eq!(raw.matches("schema:").count(), 1, "{raw}");
    assert!(raw.contains("schema: 1\n"), "{raw}");
    assert!(!raw.contains("schema: 2"), "{raw}");
    assert!(raw.contains("custom_field: keep"), "{raw}");

    let parsed = parse_document_str(&raw, "example");
    assert!(parsed.issues.is_empty(), "{:?}", parsed.issues);
    let parsed_note = parsed.note.expect("managed note");
    assert_eq!(parsed_note.metadata.schema, NOTE_SCHEMA);
    assert!(!parsed_note.extra.contains_key("schema"));
    assert_eq!(
        parsed_note
            .extra
            .get("custom_field")
            .and_then(Value::as_str),
        Some("keep")
    );
}

fn broken_raw(schema_line: Option<&str>, newline: &str) -> String {
    let mut lines = vec!["---"];
    lines.extend(schema_line);
    lines.extend([
        "id: not-a-ulid",
        "title: [unterminated",
        "---",
        "",
        "BROKEN BODY keep-me",
        "",
    ]);
    lines.join(newline)
}

#[test]
fn broken_yaml_still_recognizes_a_future_schema_as_unsupported() {
    for newline in ["\n", "\r\n"] {
        for version in ["2", "4", "4294967296"] {
            let line = format!("schema: {version}");
            let raw = broken_raw(Some(&line), newline);
            let parsed = parse_document_str(&raw, "broken");
            assert!(parsed.note.is_none());
            assert_eq!(parsed.body, raw);
            assert_eq!(parsed.body_start, 0);
            assert_eq!(parsed.raw, raw);
            let issue = parsed.schema_issue.expect("schema issue");
            assert_eq!(issue.code(), NoteSchemaIssue::UNSUPPORTED_CODE);
            assert!(issue.is_unsupported_version());
            assert!(issue.blocks_rewrite());
            assert_eq!(
                issue,
                NoteSchemaIssue::UnsupportedVersion {
                    found: version.to_string(),
                    supported: NOTE_SCHEMA,
                }
            );
            assert!(
                parsed
                    .issues
                    .iter()
                    .any(|text| text.starts_with("UNSUPPORTED_NOTE_SCHEMA:")),
                "{:?}",
                parsed.issues
            );
            assert!(
                !parsed
                    .issues
                    .iter()
                    .any(|text| text.starts_with("invalid YAML frontmatter:")),
                "{:?}",
                parsed.issues
            );
        }
    }

    // Line-level recognition does not depend on `schema` appearing before the
    // broken YAML.
    let raw = "---\nid: not-a-ulid\ntitle: [unterminated\nschema: 4\n---\nbody\n";
    let parsed = parse_document_str(raw, "broken");
    assert!(parsed.note.is_none());
    assert_eq!(parsed.body, raw);
    assert!(matches!(
        parsed.schema_issue,
        Some(NoteSchemaIssue::UnsupportedVersion { ref found, .. }) if found == "4"
    ));

    // Quoted top-level keys are the same YAML declaration.
    let raw = "---\n\"schema\": 4\ntitle: [unterminated\n---\nbody\n";
    let parsed = parse_document_str(raw, "broken");
    assert!(parsed.note.is_none());
    assert!(matches!(
        parsed.schema_issue,
        Some(NoteSchemaIssue::UnsupportedVersion { ref found, .. }) if found == "4"
    ));
}

#[test]
fn broken_yaml_still_recognizes_a_non_integer_schema_as_invalid() {
    for value in ["", "\"1\"", "1.0", "true", "null", "[1]", "not-an-integer"] {
        let line = format!("schema: {value}");
        let raw = broken_raw(Some(&line), "\n");
        let parsed = parse_document_str(&raw, "broken");
        assert!(parsed.note.is_none(), "unexpected managed note for {line}");
        assert_eq!(parsed.body, raw);
        assert_eq!(parsed.body_start, 0);
        assert_eq!(parsed.raw, raw);
        let issue = parsed.schema_issue.expect("schema issue");
        assert_eq!(issue.code(), NoteSchemaIssue::INVALID_CODE);
        assert!(!issue.is_unsupported_version());
        assert!(issue.blocks_rewrite());
        assert!(
            matches!(&issue, NoteSchemaIssue::InvalidType { found } if !found.is_empty()),
            "{issue:?} for {line}"
        );
        assert!(
            parsed
                .issues
                .iter()
                .any(|text| text.starts_with("INVALID_NOTE_SCHEMA:")),
            "{:?}",
            parsed.issues
        );
    }
}

#[test]
fn broken_yaml_without_a_top_level_schema_is_missing_but_remains_adoptable() {
    let commented_and_nested = [
        "---",
        "# schema: 2",
        "meta:",
        "  schema: 2",
        "title: [unterminated",
        "---",
        "",
        "body",
        "",
    ]
    .join("\n");
    for raw in [broken_raw(None, "\n"), commented_and_nested] {
        let parsed = parse_document_str(&raw, "broken");
        assert!(parsed.note.is_none());
        assert_eq!(parsed.body, raw);
        assert_eq!(parsed.body_start, 0);
        assert_eq!(parsed.raw, raw);
        let issue = parsed.schema_issue.expect("schema issue");
        assert_eq!(issue, NoteSchemaIssue::Missing);
        assert_eq!(issue.code(), NoteSchemaIssue::MISSING_CODE);
        assert!(!issue.is_unsupported_version());
        // Missing schema stays the ordinary unmanaged-file adoption case.
        assert!(!issue.blocks_rewrite());
        assert!(
            parsed
                .issues
                .iter()
                .any(|text| text.starts_with("MISSING_NOTE_SCHEMA:")),
            "{:?}",
            parsed.issues
        );
    }
}

#[test]
fn broken_yaml_with_schema_one_remains_a_plain_yaml_failure() {
    for line in ["schema: 1", "schema: 1 # supported v1"] {
        let raw = broken_raw(Some(line), "\n");
        let parsed = parse_document_str(&raw, "broken");
        assert!(parsed.note.is_none());
        assert_eq!(parsed.body, raw);
        assert_eq!(parsed.body_start, 0);
        assert_eq!(parsed.raw, raw);
        assert!(parsed.schema_issue.is_none(), "{:?}", parsed.schema_issue);
        assert!(
            parsed
                .issues
                .iter()
                .any(|text| text.starts_with("invalid YAML frontmatter:")),
            "{:?}",
            parsed.issues
        );
        assert!(
            !parsed
                .issues
                .iter()
                .any(|text| text.contains("NOTE_SCHEMA")),
            "{:?}",
            parsed.issues
        );
    }
}

#[test]
fn raw_schema_scan_ignores_inline_comments_but_not_quoted_hashes() {
    let raw = broken_raw(Some("schema: 2 # future version"), "\n");
    let parsed = parse_document_str(&raw, "broken");
    assert!(matches!(
        parsed.schema_issue,
        Some(NoteSchemaIssue::UnsupportedVersion { ref found, .. }) if found == "2"
    ));

    let raw = broken_raw(Some("schema: \"2 # still a string\""), "\n");
    let parsed = parse_document_str(&raw, "broken");
    assert!(matches!(
        parsed.schema_issue,
        Some(NoteSchemaIssue::InvalidType { ref found }) if found == "a string"
    ));
}
