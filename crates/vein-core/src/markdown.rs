use serde_yaml_ng::{Mapping, Value};

use crate::error::{CoreError, Result};
use crate::folders::clean_folder_name;
use crate::model::{NOTE_SCHEMA, NoteMetadata, NoteSchemaIssue, normalize_list, normalize_tags};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewlineStyle {
    Lf,
    CrLf,
}

impl NewlineStyle {
    pub fn detect(raw: &str) -> Self {
        match raw.find('\n') {
            Some(index) if index > 0 && raw.as_bytes()[index - 1] == b'\r' => Self::CrLf,
            _ => Self::Lf,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::CrLf => "\r\n",
        }
    }
}

/// A managed note: validated frontmatter plus raw Markdown body and preserved
/// unknown frontmatter fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    pub metadata: NoteMetadata,
    pub body: String,
    pub extra: Mapping,
}

#[derive(Debug, Clone)]
pub struct ParsedDocument {
    pub note: Option<Note>,
    /// Body for a managed note; whole text for an unmanaged file.
    pub body: String,
    pub body_start: usize,
    pub newline: NewlineStyle,
    pub title_fallback: String,
    pub issues: Vec<String>,
    /// Machine-readable schema/version failure; `issues` carries the same
    /// code as human-readable text. `None` when `schema: 1` was accepted or
    /// when there is no YAML mapping to inspect.
    pub schema_issue: Option<NoteSchemaIssue>,
    pub raw: String,
}

/// Extract YAML frontmatter and the body without interpreting either as a
/// serialization round-trip. Returns `(yaml, body, body_start)`.
pub fn split_frontmatter(raw: &str) -> Option<(&str, &str, usize)> {
    let content = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let first_newline = content.find('\n')?;
    let first_line = content[..first_newline].trim_end_matches('\r');
    if first_line.trim_end() != "---" {
        return None;
    }
    let mut cursor = first_newline + 1;
    while cursor <= content.len() {
        let line_end = content[cursor..]
            .find('\n')
            .map(|relative| cursor + relative)
            .unwrap_or(content.len());
        let line = content[cursor..line_end].trim_end_matches('\r');
        if line.trim_end() == "---" {
            let yaml = &content[first_newline + 1..cursor];
            let body_start_rel = if line_end < content.len() {
                line_end + 1
            } else {
                content.len()
            };
            let body = &content[body_start_rel..];
            // Adjust for a stripped BOM so callers can slice the original raw
            // string with the returned offset.
            let bom_offset = raw.len().saturating_sub(content.len());
            return Some((yaml, body, body_start_rel + bom_offset));
        }
        if line_end >= content.len() {
            break;
        }
        cursor = line_end + 1;
    }
    None
}

/// Whether `text` starts with a closed `---` block whose content parses as a
/// YAML mapping. Used to reject frontmatter pasted into an MCP note body
/// without misclassifying horizontal rules around ordinary Markdown text
/// (`---\n\nintro\n\n---` parses as a YAML string, not a mapping).
pub fn has_yaml_frontmatter(text: &str) -> bool {
    let Some((yaml, _body, _body_start)) = split_frontmatter(text) else {
        return false;
    };
    matches!(
        serde_yaml_ng::from_str::<Value>(yaml),
        Ok(Value::Mapping(_))
    )
}

const KNOWN_FIELDS: &[&str] = &[
    "schema",
    "id",
    "title",
    "summary",
    "kind",
    "status",
    "folder",
    "tags",
    "aliases",
    "applies_to",
    "created_at",
    "updated_at",
    "verified_at",
    "verified_by",
    "verification_basis",
    "review_after",
    "expires_at",
    "superseded_by",
    "sources",
    "trust",
    "origin",
    "trust_reviewed_by",
    "trust_reviewed_at",
    "trust_review_basis",
    "trust_body_digest",
    "request_id",
];

struct ManagedParseFailure {
    issue: String,
    schema_issue: Option<NoteSchemaIssue>,
}

impl ManagedParseFailure {
    fn plain(issue: impl Into<String>) -> Self {
        Self {
            issue: issue.into(),
            schema_issue: None,
        }
    }

    fn schema(issue: NoteSchemaIssue) -> Self {
        Self {
            issue: issue.to_string(),
            schema_issue: Some(issue),
        }
    }
}

fn invalid_schema_value_kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a non-integer number",
        Value::String(_) => "a string",
        Value::Sequence(_) => "a sequence",
        Value::Mapping(_) => "a mapping",
        Value::Tagged(_) => "a tagged value",
    }
}

/// Read `schema` before deserializing the remaining fields. A future schema
/// may change field shapes or add required fields, so the version must be
/// recognized even when the rest of the mapping would not deserialize as v1.
fn declared_schema(mapping: &Mapping) -> std::result::Result<u32, NoteSchemaIssue> {
    let Some(value) = mapping.get("schema") else {
        return Err(NoteSchemaIssue::Missing);
    };
    match value {
        Value::Number(number) => {
            if let Some(version) = number.as_u64() {
                if version == u64::from(NOTE_SCHEMA) {
                    Ok(NOTE_SCHEMA)
                } else {
                    Err(NoteSchemaIssue::UnsupportedVersion {
                        found: version.to_string(),
                        supported: NOTE_SCHEMA,
                    })
                }
            } else if let Some(version) = number.as_i64() {
                Err(NoteSchemaIssue::UnsupportedVersion {
                    found: version.to_string(),
                    supported: NOTE_SCHEMA,
                })
            } else {
                Err(NoteSchemaIssue::InvalidType {
                    found: invalid_schema_value_kind(value).to_string(),
                })
            }
        }
        _ => Err(NoteSchemaIssue::InvalidType {
            found: invalid_schema_value_kind(value).to_string(),
        }),
    }
}

enum RawSchemaValue {
    Supported,
    Unsupported(String),
    Invalid(String),
    Unknown,
}

/// Return the raw value after a top-level `schema:` key. Indented fields,
/// comments and block-scalar content are not top-level keys and are skipped.
fn top_level_schema_raw_value(line: &str) -> Option<&str> {
    if line.trim_start().starts_with('#') {
        return None;
    }
    let rest = line
        .strip_prefix("schema")
        .or_else(|| line.strip_prefix("\"schema\""))
        .or_else(|| line.strip_prefix("'schema'"))?;
    let rest = rest.trim_start_matches([' ', '\t']);
    let rest = rest.strip_prefix(':')?;
    if !(rest.is_empty() || rest.starts_with([' ', '\t'])) {
        return None;
    }
    Some(rest)
}

/// Strip an unquoted YAML comment (`#` at the start or after whitespace).
fn strip_yaml_comment(value: &str) -> &str {
    let mut quote = None;
    let mut escaped = false;
    let mut previous_was_whitespace = true;
    for (index, ch) in value.char_indices() {
        match quote {
            Some('"') => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '"' {
                    quote = None;
                }
            }
            Some(_) => {
                if ch == '\'' {
                    quote = None;
                }
            }
            None => {
                if ch == '#' && (index == 0 || previous_was_whitespace) {
                    return &value[..index];
                }
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                    escaped = false;
                }
                previous_was_whitespace = ch.is_whitespace();
            }
        }
    }
    value
}

fn explicit_non_integer_kind(value: &str) -> Option<&'static str> {
    match value.chars().next()? {
        '"' | '\'' => Some("a string"),
        '[' => Some("a sequence"),
        '{' => Some("a mapping"),
        '|' | '>' => Some("a block scalar"),
        _ => None,
    }
}

fn classify_raw_schema_value(raw: &str) -> RawSchemaValue {
    let value = strip_yaml_comment(raw).trim();
    if value.is_empty() {
        return RawSchemaValue::Invalid("an empty value".into());
    }
    match serde_yaml_ng::from_str::<Value>(value) {
        Ok(Value::Number(number)) => {
            if let Some(version) = number.as_u64() {
                if version == u64::from(NOTE_SCHEMA) {
                    RawSchemaValue::Supported
                } else {
                    RawSchemaValue::Unsupported(version.to_string())
                }
            } else if let Some(version) = number.as_i64() {
                RawSchemaValue::Unsupported(version.to_string())
            } else {
                RawSchemaValue::Invalid("a non-integer number".into())
            }
        }
        // Tags or aliases may resolve to an integer; do not guess when the
        // surrounding document is already syntactically broken.
        Ok(Value::Tagged(_)) => RawSchemaValue::Unknown,
        Ok(other) => RawSchemaValue::Invalid(invalid_schema_value_kind(&other).to_string()),
        Err(_) => match explicit_non_integer_kind(value) {
            Some(kind) => RawSchemaValue::Invalid(kind.to_string()),
            None => RawSchemaValue::Unknown,
        },
    }
}

/// Conservative fallback for frontmatter whose full YAML is broken. Only an
/// unambiguous single top-level `schema` line is classified; a supported v1
/// declaration or anything we cannot read reliably yields no schema issue.
fn raw_frontmatter_schema_issue(yaml: &str) -> Option<NoteSchemaIssue> {
    let mut declarations = yaml
        .lines()
        .filter_map(top_level_schema_raw_value)
        .map(classify_raw_schema_value);
    let Some(first) = declarations.next() else {
        return Some(NoteSchemaIssue::Missing);
    };
    if declarations.next().is_some() {
        // Duplicate top-level declarations are malformed YAML; do not guess
        // which one should win.
        return None;
    }
    match first {
        RawSchemaValue::Supported | RawSchemaValue::Unknown => None,
        RawSchemaValue::Unsupported(found) => Some(NoteSchemaIssue::UnsupportedVersion {
            found,
            supported: NOTE_SCHEMA,
        }),
        RawSchemaValue::Invalid(found) => Some(NoteSchemaIssue::InvalidType { found }),
    }
}

fn parse_managed_from_mapping(
    mapping: Mapping,
    _body: String,
) -> std::result::Result<(NoteMetadata, Mapping), ManagedParseFailure> {
    if let Err(issue) = declared_schema(&mapping) {
        return Err(ManagedParseFailure::schema(issue));
    }
    let mut known = Mapping::new();
    let mut extra = Mapping::new();
    for (key, value) in mapping {
        let Some(name) = key.as_str() else {
            return Err(ManagedParseFailure::plain(
                "frontmatter keys must be strings",
            ));
        };
        if KNOWN_FIELDS.contains(&name) {
            known.insert(key, value);
        } else {
            extra.insert(key, value);
        }
    }
    let mut metadata: NoteMetadata = serde_yaml_ng::from_value(Value::Mapping(known))
        .map_err(|err| ManagedParseFailure::plain(format!("invalid frontmatter fields: {err}")))?;
    if metadata.schema != NOTE_SCHEMA {
        return Err(ManagedParseFailure::schema(
            NoteSchemaIssue::UnsupportedVersion {
                found: metadata.schema.to_string(),
                supported: NOTE_SCHEMA,
            },
        ));
    }
    if metadata.id.parse::<ulid::Ulid>().is_err() {
        return Err(ManagedParseFailure::plain("id must be a valid ULID"));
    }
    if metadata.title.trim().is_empty() {
        return Err(ManagedParseFailure::plain("title must not be empty"));
    }
    metadata.tags = normalize_tags(metadata.tags);
    // Read-side sanitizing: unsafe/oversized values from hand-edited files are
    // ignored (legacy tag mapping / 草稿 applies) rather than echoed in folder
    // listings and MCP text output.
    metadata.folder = metadata.folder.as_deref().and_then(clean_folder_name);
    metadata.aliases = normalize_list(metadata.aliases);
    metadata.applies_to = normalize_list(metadata.applies_to);
    metadata.sources = normalize_list(metadata.sources);
    if metadata
        .trust_review_basis
        .as_deref()
        .is_some_and(|basis| basis.trim().is_empty())
    {
        metadata.trust_review_basis = None;
    }
    Ok((metadata, extra))
}

pub fn parse_document(raw: &str, fallback_stem: &str, raw_bytes: &[u8]) -> ParsedDocument {
    let newline = NewlineStyle::detect(raw);
    let title_fallback = extract_first_h1(raw).unwrap_or_else(|| {
        let stem = fallback_stem.trim();
        if stem.is_empty() {
            "Untitled".to_string()
        } else {
            stem.to_string()
        }
    });
    if let Some((yaml, _body, body_start)) = split_frontmatter(raw) {
        match serde_yaml_ng::from_str::<Value>(yaml) {
            Ok(Value::Mapping(mapping)) => {
                let body = raw[body_start..].to_string();
                match parse_managed_from_mapping(mapping, body.clone()) {
                    Ok((metadata, extra)) => {
                        return ParsedDocument {
                            note: Some(Note {
                                metadata,
                                body,
                                extra,
                            }),
                            body: raw[body_start..].to_string(),
                            body_start,
                            newline,
                            title_fallback,
                            issues: Vec::new(),
                            schema_issue: None,
                            raw: raw.to_string(),
                        };
                    }
                    Err(ManagedParseFailure {
                        issue,
                        schema_issue,
                    }) => {
                        return ParsedDocument {
                            note: None,
                            body: raw.to_string(),
                            body_start: 0,
                            newline,
                            title_fallback,
                            issues: vec![issue],
                            schema_issue,
                            raw: raw.to_string(),
                        };
                    }
                }
            }
            Ok(_) => {
                return ParsedDocument {
                    note: None,
                    body: raw.to_string(),
                    body_start: 0,
                    newline,
                    title_fallback,
                    issues: vec!["frontmatter must be a YAML mapping".into()],
                    schema_issue: None,
                    raw: raw.to_string(),
                };
            }
            Err(err) => {
                let schema_issue = raw_frontmatter_schema_issue(yaml);
                let issue = match &schema_issue {
                    Some(issue) => issue.to_string(),
                    None => format!("invalid YAML frontmatter: {err}"),
                };
                return ParsedDocument {
                    note: None,
                    body: raw.to_string(),
                    body_start: 0,
                    newline,
                    title_fallback,
                    issues: vec![issue],
                    schema_issue,
                    raw: raw.to_string(),
                };
            }
        }
    }
    let issue = if raw.starts_with("---") {
        "frontmatter is missing a closing `---` delimiter".to_string()
    } else {
        "missing YAML frontmatter".to_string()
    };
    let _ = raw_bytes;
    ParsedDocument {
        note: None,
        body: raw.to_string(),
        body_start: 0,
        newline,
        title_fallback,
        issues: vec![issue],
        schema_issue: None,
        raw: raw.to_string(),
    }
}

pub fn parse_document_str(raw: &str, fallback_stem: &str) -> ParsedDocument {
    parse_document(raw, fallback_stem, raw.as_bytes())
}

fn extract_first_h1(raw: &str) -> Option<String> {
    let mut in_fence = false;
    for line in raw.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            let title = rest.trim();
            if !title.is_empty() {
                return Some(title.to_string());
            }
        }
    }
    None
}

/// Serialize a managed note back to Markdown, keeping the body and unknown
/// frontmatter fields while using the requested line-ending style.
pub fn serialize_note(note: &Note, newline: NewlineStyle) -> Result<String> {
    if note.metadata.schema != NOTE_SCHEMA {
        return Err(NoteSchemaIssue::UnsupportedVersion {
            found: note.metadata.schema.to_string(),
            supported: NOTE_SCHEMA,
        }
        .to_core_error());
    }
    let value = serde_yaml_ng::to_value(&note.metadata)
        .map_err(|err| CoreError::internal(format!("failed to encode metadata: {err}")))?;
    let mut mapping = match value {
        Value::Mapping(mapping) => mapping,
        _ => return Err(CoreError::internal("metadata did not encode as a mapping")),
    };
    if let Some(request_id) = &note.metadata.request_id {
        mapping.insert(
            Value::String("request_id".into()),
            Value::String(request_id.clone()),
        );
    }
    for (key, value) in &note.extra {
        if let Some(name) = key.as_str()
            && KNOWN_FIELDS.contains(&name)
        {
            continue;
        }
        mapping.insert(key.clone(), value.clone());
    }
    let yaml_value = Value::Mapping(mapping);
    let mut yaml = serde_yaml_ng::to_string(&yaml_value)
        .map_err(|err| CoreError::internal(format!("failed to encode frontmatter: {err}")))?;
    if !yaml.ends_with('\n') {
        yaml.push('\n');
    }
    if newline == NewlineStyle::CrLf {
        yaml = yaml.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    let nl = newline.as_str();
    Ok(format!("---{nl}{yaml}---{nl}{}", note.body))
}

pub fn render_note(
    metadata: &NoteMetadata,
    extra: &Mapping,
    body: &str,
    newline: NewlineStyle,
) -> Result<String> {
    serialize_note(
        &Note {
            metadata: metadata.clone(),
            body: body.to_string(),
            extra: extra.clone(),
        },
        newline,
    )
}
