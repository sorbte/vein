use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64URL;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{SECRET_ALG, validate_secret_id};
use crate::error::{CoreError, Result};

/// Fence info string used for a legacy encrypted secret block. The block body
/// is a JSON object containing only ciphertext metadata; no key material is
/// ever written to Markdown.
pub const SECRET_FENCE: &str = "vein-secret";

/// Link target prefix of the inline encrypted secret field.
pub const SECRET_INLINE_PREFIX: &str = "vein-secret:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretBlock {
    pub v: u32,
    pub id: String,
    pub alg: String,
    pub nonce: String,
    pub ciphertext: String,
}

impl SecretBlock {
    pub fn validate_header(&self) -> Result<()> {
        validate_secret_id(&self.id)?;
        if self.v != 1 {
            return Err(CoreError::invalid_input(format!(
                "unsupported secret block version {}",
                self.v
            )));
        }
        if self.alg != SECRET_ALG {
            return Err(CoreError::invalid_input(format!(
                "unsupported secret block algorithm `{}`",
                self.alg
            )));
        }
        Ok(())
    }
}

/// Parse the JSON body of a legacy secret block. Accepts the same object MCP
/// tools receive as `block` so callers do not need to hand-roll Markdown parsing.
pub fn parse_secret_block_json(input: &str) -> Result<SecretBlock> {
    let block: SecretBlock = serde_json::from_str(input.trim())
        .map_err(|_| CoreError::invalid_input("secret block must be a valid JSON object"))?;
    block.validate_header()?;
    Ok(block)
}

/// Encode a secret block as the unpadded base64url payload used inside an
/// inline Markdown secret field. The JSON is compact and contains ciphertext
/// metadata only.
pub fn encode_inline_secret_payload(block: &SecretBlock) -> Result<String> {
    let json = serde_json::to_string(block)
        .map_err(|_| CoreError::internal("failed to encode secret block JSON"))?;
    Ok(BASE64URL.encode(json.as_bytes()))
}

/// Decode and validate an inline secret payload. Both the base64url encoding
/// and the JSON SecretBlock header (`v`, id, alg) are checked strictly.
pub fn decode_inline_secret_payload(payload: &str) -> Result<SecretBlock> {
    if payload.is_empty()
        || !payload
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(CoreError::invalid_input(
            "secret inline payload is not valid unpadded base64url",
        ));
    }
    let bytes = BASE64URL
        .decode(payload)
        .map_err(|_| CoreError::invalid_input("secret inline payload is not valid base64url"))?;
    let block: SecretBlock = serde_json::from_slice(&bytes).map_err(|_| {
        CoreError::invalid_input("secret inline payload is not a valid SecretBlock JSON object")
    })?;
    block.validate_header()?;
    Ok(block)
}

pub(super) fn is_forbidden_display_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}')
}

fn escape_inline_display(display: &str) -> String {
    let mut escaped = String::with_capacity(display.len());
    for ch in display.chars() {
        if is_forbidden_display_char(ch) {
            // Inline code parsing is line based here, so an embedded line break
            // or control character must never reach the rendered field. Fold it
            // to a visible space defensively even when callers bypass validation.
            escaped.push(' ');
            continue;
        }
        match ch {
            '\\' => escaped.push_str("\\\\"),
            ']' => escaped.push_str("\\]"),
            other => escaped.push(other),
        }
    }
    escaped
}

/// Render the canonical inline Markdown field
/// `[display](vein-secret:<base64url(compact SecretBlock JSON)>)`.
///
/// Only `\` and `]` are escaped in the visible display text; line breaks and
/// control characters are folded to spaces so the field always stays on one
/// line. The ciphertext stays exclusively in the link target.
pub fn render_inline_secret(display: &str, block: &SecretBlock) -> String {
    let payload = encode_inline_secret_payload(block).unwrap_or_default();
    let escaped = escape_inline_display(display);
    format!("[{escaped}]({SECRET_INLINE_PREFIX}{payload})")
}

/// Render the legacy fenced form. The trailing newline is part of the block;
/// callers appending to a note get a separator line automatically.
pub fn render_secret_block(block: &SecretBlock) -> String {
    let json = serde_json::to_string(block).unwrap_or_else(|_| "{}".to_string());
    format!("```{SECRET_FENCE}\n{json}\n```\n")
}

/// Append a legacy secret block to a note body, keeping a blank line separator
/// when the existing body is non-empty.
pub fn append_secret_block(body: &str, block: &SecretBlock) -> String {
    let mut out = body.trim_end().to_string();
    if !out.is_empty() {
        out.push_str("\n\n");
    }
    out.push_str(&render_secret_block(block));
    out
}

#[derive(Debug, Clone, Copy)]
struct FenceState {
    character: char,
    length: usize,
    secret: bool,
}

fn fence_marker(line: &str) -> Option<(char, usize, String)> {
    let trimmed = line.trim_start();
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let run = trimmed.chars().take_while(|ch| *ch == first).count();
    if run < 3 {
        return None;
    }
    let info = trimmed[run..].trim();
    Some((first, run, info.to_string()))
}

fn closing_fence(line: &str, state: FenceState) -> bool {
    let trimmed = line.trim();
    if !trimmed.starts_with(state.character) {
        return false;
    }
    let run = trimmed
        .chars()
        .take_while(|ch| *ch == state.character)
        .count();
    run >= state.length && trimmed[run..].trim().is_empty()
}

fn is_escaped_at(text: &str, index: usize) -> bool {
    let bytes = text.as_bytes();
    let mut cursor = index;
    let mut backslashes = 0usize;
    while cursor > 0 && bytes[cursor - 1] == b'\\' {
        backslashes += 1;
        cursor -= 1;
    }
    backslashes % 2 == 1
}

/// Find CommonMark-style inline code spans in one paragraph of inline text.
/// An opener is a maximal backtick run; it is closed by the next maximal run
/// with exactly the same length (which may be on another line). An unmatched
/// opener is literal text.
fn find_inline_code_spans(text: &str) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        if bytes[cursor] != b'`' || is_escaped_at(text, cursor) {
            cursor += 1;
            continue;
        }
        let run_start = cursor;
        let mut run_end = cursor;
        while run_end < bytes.len() && bytes[run_end] == b'`' {
            run_end += 1;
        }
        let ticks = run_end - run_start;
        let mut search = run_end;
        let mut closing = None;
        while search < bytes.len() {
            if bytes[search] != b'`' {
                search += 1;
                continue;
            }
            let close_start = search;
            let mut close_end = search;
            while close_end < bytes.len() && bytes[close_end] == b'`' {
                close_end += 1;
            }
            if close_end - close_start == ticks {
                closing = Some(close_end);
                break;
            }
            search = close_end;
        }
        if let Some(close_end) = closing {
            spans.push((run_start, close_end));
            cursor = close_end;
        } else {
            cursor = run_end;
        }
    }
    spans
}

fn flush_inline_code_paragraph(paragraph: &[(usize, &str)], ranges: &mut Vec<(usize, usize)>) {
    if paragraph.is_empty() {
        return;
    }
    let mut text = String::new();
    let mut map: Vec<usize> = Vec::new();
    for &(line_offset, line) in paragraph {
        for (char_offset, ch) in line.char_indices() {
            text.push(ch);
            let body_pos = line_offset + char_offset;
            for _ in 0..ch.len_utf8() {
                map.push(body_pos);
            }
        }
        text.push('\n');
        map.push(line_offset + line.len());
    }
    map.push(
        paragraph
            .last()
            .map(|(line_offset, line)| line_offset + line.len())
            .unwrap_or(0),
    );
    for (start, end) in find_inline_code_spans(&text) {
        if let (Some(&body_start), Some(&body_end)) = (map.get(start), map.get(end)) {
            ranges.push((body_start, body_end));
        }
    }
}

/// Inline code spans outside fenced code blocks, mapped to body byte ranges.
/// Secret fields inside these ranges are ordinary visible code, not fields.
fn inline_code_ranges(body: &str) -> Vec<(usize, usize)> {
    if !body.contains('`') {
        return Vec::new();
    }
    let mut ranges = Vec::new();
    let mut paragraph: Vec<(usize, &str)> = Vec::new();
    let mut state: Option<FenceState> = None;
    let mut offset = 0usize;
    for raw in body.split('\n') {
        let line = raw.trim_end_matches('\r');
        match state {
            None => {
                if let Some((character, length, info)) = fence_marker(line) {
                    flush_inline_code_paragraph(&paragraph, &mut ranges);
                    paragraph.clear();
                    state = Some(FenceState {
                        character,
                        length,
                        secret: info == SECRET_FENCE,
                    });
                } else if line.trim().is_empty() {
                    flush_inline_code_paragraph(&paragraph, &mut ranges);
                    paragraph.clear();
                } else {
                    paragraph.push((offset, line));
                }
            }
            Some(open) => {
                if closing_fence(line, open) {
                    state = None;
                }
            }
        }
        offset += raw.len() + 1;
    }
    flush_inline_code_paragraph(&paragraph, &mut ranges);
    ranges
}

fn inline_code_range_end_at(ranges: &[(usize, usize)], offset: usize) -> Option<usize> {
    ranges
        .iter()
        .find(|(start, end)| *start <= offset && offset < *end)
        .map(|(_, end)| *end)
}

struct InlineToken<'a> {
    display: String,
    payload: &'a str,
    end: usize,
    closed: bool,
}

/// Try to parse `[display](vein-secret:<payload>)` starting at `start`.
///
/// The payload is intentionally not required to be valid base64url here:
/// masking still needs to locate malformed tokens so their ciphertext-like
/// payload is hidden while the visible display text survives.
fn parse_inline_link_at(line: &str, start: usize) -> Option<InlineToken<'_>> {
    if line.as_bytes().get(start) != Some(&b'[') {
        return None;
    }
    let mut cursor = start + 1;
    let mut display = String::new();
    loop {
        let ch = line[cursor..].chars().next()?;
        if ch == '\\' {
            cursor += ch.len_utf8();
            let next = line[cursor..].chars().next()?;
            display.push(next);
            cursor += next.len_utf8();
            continue;
        }
        if ch == ']' {
            cursor += ch.len_utf8();
            break;
        }
        display.push(ch);
        cursor += ch.len_utf8();
    }
    if !line[cursor..].starts_with('(') {
        return None;
    }
    cursor += 1;
    if !line[cursor..].starts_with(SECRET_INLINE_PREFIX) {
        return None;
    }
    cursor += SECRET_INLINE_PREFIX.len();
    let payload_start = cursor;
    let mut closed = false;
    while cursor < line.len() {
        let ch = line[cursor..]
            .chars()
            .next()
            .expect("cursor is a char boundary");
        if ch == ')' {
            closed = true;
            break;
        }
        // A malformed token must not swallow unrelated prose on the same line.
        if ch.is_whitespace() {
            break;
        }
        cursor += ch.len_utf8();
    }
    let payload = &line[payload_start..cursor];
    let end = if closed { cursor + 1 } else { cursor };
    Some(InlineToken {
        display,
        payload,
        end,
        closed,
    })
}

fn mask_inline_in_line(line: &str, line_offset: usize, code_ranges: &[(usize, usize)]) -> String {
    let mut out = String::with_capacity(line.len());
    let mut cursor = 0;
    while cursor < line.len() {
        if let Some(range_end) = inline_code_range_end_at(code_ranges, line_offset + cursor) {
            let limit = range_end.saturating_sub(line_offset).min(line.len());
            if limit > cursor {
                out.push_str(&line[cursor..limit]);
                cursor = limit;
                continue;
            }
        }
        let ch = line[cursor..]
            .chars()
            .next()
            .expect("cursor is a char boundary");
        if ch == '\\' {
            out.push(ch);
            cursor += ch.len_utf8();
            if cursor < line.len() {
                let next = line[cursor..]
                    .chars()
                    .next()
                    .expect("cursor is a char boundary");
                out.push(next);
                cursor += next.len_utf8();
            }
            continue;
        }
        if ch == '['
            && let Some(token) = parse_inline_link_at(line, cursor)
        {
            out.push_str(&token.display);
            cursor = token.end;
            continue;
        }
        out.push(ch);
        cursor += ch.len_utf8();
    }
    out
}

fn extract_inline_from_line(
    line: &str,
    line_offset: usize,
    code_ranges: &[(usize, usize)],
    blocks: &mut Vec<SecretBlock>,
) {
    let mut cursor = 0;
    while cursor < line.len() {
        if let Some(range_end) = inline_code_range_end_at(code_ranges, line_offset + cursor) {
            let limit = range_end.saturating_sub(line_offset).min(line.len());
            if limit > cursor {
                cursor = limit;
                continue;
            }
        }
        let ch = line[cursor..]
            .chars()
            .next()
            .expect("cursor is a char boundary");
        if ch == '\\' {
            cursor += ch.len_utf8();
            if cursor < line.len() {
                let next = line[cursor..]
                    .chars()
                    .next()
                    .expect("cursor is a char boundary");
                cursor += next.len_utf8();
            }
            continue;
        }
        if ch == '['
            && let Some(token) = parse_inline_link_at(line, cursor)
        {
            if token.closed
                && let Ok(block) = decode_inline_secret_payload(token.payload)
            {
                blocks.push(block);
            }
            cursor = token.end.max(cursor + 1);
            continue;
        }
        cursor += ch.len_utf8();
    }
}

/// Parse a complete inline secret field and return its visible display text
/// plus the decoded block.
pub fn parse_inline_secret_field(text: &str) -> Result<(String, SecretBlock)> {
    let trimmed = text.trim();
    let token = parse_inline_link_at(trimmed, 0)
        .filter(|token| token.closed && token.end == trimmed.len())
        .ok_or_else(|| {
            CoreError::invalid_input(
                "secret inline field must be a complete [display](vein-secret:<payload>) reference",
            )
        })?;
    let block = decode_inline_secret_payload(token.payload)?;
    Ok((token.display, block))
}

/// Parse a copied ciphertext reference: a legacy SecretBlock JSON object, a
/// complete inline Markdown field, or a bare `vein-secret:<payload>` target.
pub fn parse_secret_block_reference(text: &str) -> Result<SecretBlock> {
    let trimmed = text.trim();
    if trimmed.starts_with('{') {
        return parse_secret_block_json(trimmed);
    }
    if trimmed.starts_with('[') {
        return parse_inline_secret_field(trimmed).map(|(_, block)| block);
    }
    if let Some(payload) = trimmed.strip_prefix(SECRET_INLINE_PREFIX) {
        return decode_inline_secret_payload(payload);
    }
    Err(CoreError::invalid_input(
        "secret block must be a SecretBlock JSON object, a copied inline secret field, or a `vein-secret:<payload>` string",
    ))
}

/// Deserialize the MCP `block` argument from any of the accepted ciphertext
/// reference forms without requiring callers to hand-roll parsing.
pub fn parse_secret_block_input(value: &Value) -> Result<SecretBlock> {
    match value {
        Value::Object(_) => {
            let block: SecretBlock = serde_json::from_value(value.clone()).map_err(|_| {
                CoreError::invalid_input(
                    "secret block JSON must contain v, id, alg, nonce and ciphertext",
                )
            })?;
            block.validate_header()?;
            Ok(block)
        }
        Value::String(text) => parse_secret_block_reference(text),
        _ => Err(CoreError::invalid_input(
            "secret block must be a SecretBlock JSON object, a copied inline secret field, or a `vein-secret:<payload>` string",
        )),
    }
}

/// Replace every legacy `vein-secret` fenced block with empty lines and every
/// inline secret field with its visible display text. Inline code spans are
/// skipped and preserved as ordinary visible code. Search/relevance derivations
/// use this so neither ciphertext nor accidentally pasted plaintext inside a
/// secret fence is ever indexed. Line count is preserved for fenced blocks.
/// Malformed inline payloads are still masked down to their display.
pub fn mask_secret_blocks(body: &str) -> String {
    let code_ranges = inline_code_ranges(body);
    let mut lines: Vec<String> = Vec::new();
    let mut state: Option<FenceState> = None;
    let mut offset = 0usize;
    for raw in body.split('\n') {
        let line = raw.trim_end_matches('\r');
        match state {
            None => {
                if let Some((character, length, info)) = fence_marker(line) {
                    let secret = info == SECRET_FENCE;
                    state = Some(FenceState {
                        character,
                        length,
                        secret,
                    });
                    if secret {
                        lines.push(String::new());
                    } else {
                        lines.push(raw.to_string());
                    }
                } else {
                    lines.push(mask_inline_in_line(raw, offset, &code_ranges));
                }
            }
            Some(open) => {
                if closing_fence(line, open) {
                    state = None;
                    lines.push(if open.secret {
                        String::new()
                    } else {
                        raw.to_string()
                    });
                } else if open.secret {
                    lines.push(String::new());
                } else {
                    lines.push(raw.to_string());
                }
            }
        }
        offset += raw.len() + 1;
    }
    lines.join("\n")
}

/// Extract valid secret blocks from Markdown in order of appearance. Both
/// inline fields and legacy `vein-secret` fences are supported; inline code
/// spans are ignored. Blocks whose JSON body or inline payload is malformed
/// are skipped here; decryption/listing callers report missing ids explicitly.
/// Malformed secret fences and inline payloads are still masked from indexing.
pub fn extract_secret_blocks(body: &str) -> Vec<SecretBlock> {
    let code_ranges = inline_code_ranges(body);
    let mut blocks = Vec::new();
    let mut state: Option<FenceState> = None;
    let mut buffer: Vec<String> = Vec::new();
    let mut offset = 0usize;
    for raw in body.split('\n') {
        let line = raw.trim_end_matches('\r');
        match state {
            None => {
                if let Some((character, length, info)) = fence_marker(line) {
                    state = Some(FenceState {
                        character,
                        length,
                        secret: info == SECRET_FENCE,
                    });
                    buffer.clear();
                } else {
                    extract_inline_from_line(line, offset, &code_ranges, &mut blocks);
                }
            }
            Some(open) => {
                if closing_fence(line, open) {
                    if open.secret {
                        let json = buffer.join("\n");
                        if let Ok(block) = serde_json::from_str::<SecretBlock>(json.trim())
                            && block.validate_header().is_ok()
                        {
                            blocks.push(block);
                        }
                    }
                    state = None;
                    buffer.clear();
                } else if open.secret {
                    buffer.push(line.to_string());
                }
            }
        }
        offset += raw.len() + 1;
    }
    blocks
}

/// Result of re-encrypting a secret field inside a note body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretFieldUpdate {
    pub body: String,
    pub field: String,
    pub inline: bool,
}

struct LocatedSecret {
    start: usize,
    end: usize,
    display: Option<String>,
}

/// Re-encrypt exactly one occurrence of `secret_id` in a note body, preserving
/// inline display text and otherwise keeping the surrounding bytes unchanged.
/// Inline code spans are ignored; legacy fenced occurrences are accepted as a
/// compatibility path.
pub fn replace_secret_block_in_body(
    body: &str,
    secret_id: &str,
    new_block: &SecretBlock,
) -> Result<SecretFieldUpdate> {
    if new_block.id != secret_id {
        return Err(CoreError::internal(
            "replacement secret block id does not match the targeted secret id",
        ));
    }
    let code_ranges = inline_code_ranges(body);
    let mut found: Vec<LocatedSecret> = Vec::new();
    let mut state: Option<FenceState> = None;
    let mut buffer: Vec<String> = Vec::new();
    let mut fence_start = 0usize;
    let mut offset = 0usize;
    for raw in body.split('\n') {
        let line = raw.trim_end_matches('\r');
        match state {
            None => {
                if let Some((character, length, info)) = fence_marker(line) {
                    state = Some(FenceState {
                        character,
                        length,
                        secret: info == SECRET_FENCE,
                    });
                    buffer.clear();
                    fence_start = offset;
                } else {
                    let mut cursor = 0usize;
                    while cursor < line.len() {
                        if let Some(range_end) =
                            inline_code_range_end_at(&code_ranges, offset + cursor)
                        {
                            let limit = range_end.saturating_sub(offset).min(line.len());
                            if limit > cursor {
                                cursor = limit;
                                continue;
                            }
                        }
                        let ch = line[cursor..]
                            .chars()
                            .next()
                            .expect("cursor is a char boundary");
                        if ch == '\\' {
                            cursor += ch.len_utf8();
                            if cursor < line.len() {
                                let next = line[cursor..]
                                    .chars()
                                    .next()
                                    .expect("cursor is a char boundary");
                                cursor += next.len_utf8();
                            }
                            continue;
                        }
                        if ch == '['
                            && let Some(token) = parse_inline_link_at(line, cursor)
                        {
                            if token.closed
                                && let Ok(block) = decode_inline_secret_payload(token.payload)
                                && block.id == secret_id
                            {
                                found.push(LocatedSecret {
                                    start: offset + cursor,
                                    end: offset + token.end,
                                    display: Some(token.display.clone()),
                                });
                            }
                            cursor = token.end.max(cursor + 1);
                            continue;
                        }
                        cursor += ch.len_utf8();
                    }
                }
            }
            Some(open) => {
                if closing_fence(line, open) {
                    if open.secret {
                        let json = buffer.join("\n");
                        if let Ok(block) = serde_json::from_str::<SecretBlock>(json.trim())
                            && block.validate_header().is_ok()
                            && block.id == secret_id
                        {
                            found.push(LocatedSecret {
                                start: fence_start,
                                end: offset + line.len(),
                                display: None,
                            });
                        }
                    }
                    state = None;
                    buffer.clear();
                } else if open.secret {
                    buffer.push(line.to_string());
                }
            }
        }
        offset += raw.len() + 1;
    }
    if found.is_empty() {
        return Err(CoreError::not_found(format!(
            "secret `{secret_id}` was not found in this note body"
        ))
        .with_details(serde_json::json!({
            "field": "secret_id",
            "secret_id": secret_id,
            "occurrences": 0
        })));
    }
    if found.len() > 1 {
        return Err(CoreError::invalid_input(format!(
            "secret `{secret_id}` appears {} times in this note body; exactly one occurrence is required",
            found.len()
        ))
        .with_details(serde_json::json!({
            "field": "secret_id",
            "secret_id": secret_id,
            "occurrences": found.len()
        })));
    }
    let target = found.pop().expect("exactly one match");
    let (field, inline) = match target.display {
        Some(display) => (render_inline_secret(&display, new_block), true),
        None => {
            let rendered = render_secret_block(new_block);
            (rendered.trim_end_matches('\n').to_string(), false)
        }
    };
    let mut updated_body = String::with_capacity(body.len() + field.len());
    updated_body.push_str(&body[..target.start]);
    updated_body.push_str(&field);
    updated_body.push_str(&body[target.end..]);
    Ok(SecretFieldUpdate {
        body: updated_body,
        field,
        inline,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> SecretBlock {
        SecretBlock {
            v: 1,
            id: "sec_test".to_string(),
            alg: SECRET_ALG.to_string(),
            nonce: "bm9uY2U=".to_string(),
            ciphertext: "Y2lwaGVydGV4dA==".to_string(),
        }
    }

    fn other_block() -> SecretBlock {
        SecretBlock {
            v: 1,
            id: "sec_other".to_string(),
            alg: SECRET_ALG.to_string(),
            nonce: "b3RoZXJub25jZQ==".to_string(),
            ciphertext: "b3RoZXJjaXBoZXJ0ZXh0".to_string(),
        }
    }

    fn encoded_block(block: &SecretBlock) -> String {
        encode_inline_secret_payload(block).unwrap()
    }

    #[test]
    fn legacy_fence_render_extract_and_mask_still_work() {
        let body = append_secret_block("hello", &block());
        assert!(body.contains("```vein-secret"));
        assert_eq!(extract_secret_blocks(&body), vec![block()]);
        assert_eq!(mask_secret_blocks(&body), "hello\n\n\n\n\n");
    }

    #[test]
    fn masking_ignores_other_fences_and_masks_unclosed_secret_fence() {
        let body = "```rust\nlet x = 1;\n```\n\n```vein-secret\nsecret plaintext";
        let masked = mask_secret_blocks(body);
        assert!(masked.contains("```rust"));
        assert!(!masked.contains("secret plaintext"));
        assert!(!masked.contains("```vein-secret"));
    }

    #[test]
    fn inline_display_escapes_roundtrip_and_mask_to_visible_text() {
        let display = "主密码 \\ 备份]说明";
        let field = render_inline_secret(display, &block());
        assert!(
            field.starts_with("[主密码 \\\\ 备份\\]说明](vein-secret:"),
            "{field}"
        );
        assert!(!field.contains("Y2lwaGVydGV4dA=="));
        let (parsed_display, parsed_block) = parse_inline_secret_field(&field).unwrap();
        assert_eq!(parsed_display, display);
        assert_eq!(parsed_block, block());
        assert_eq!(extract_secret_blocks(&field), vec![block()]);

        let body = format!("前文\n{field}\n后文");
        let masked = mask_secret_blocks(&body);
        assert_eq!(masked, format!("前文\n{display}\n后文"));
        assert!(!masked.contains("vein-secret"));
        assert!(!masked.contains(&encoded_block(&block())));
    }

    #[test]
    fn extracts_inline_and_legacy_blocks_in_order() {
        let first = other_block();
        let body = format!(
            "前文 {}\n\n{}\n中间 {}\n",
            render_inline_secret("甲", &block()),
            append_secret_block("", &first).trim_end(),
            render_inline_secret("乙", &block()),
        );
        assert_eq!(
            extract_secret_blocks(&body),
            vec![block(), first.clone(), block()]
        );
        let masked = mask_secret_blocks(&body);
        assert!(masked.contains("前文 甲"));
        assert!(masked.contains("中间 乙"));
        assert!(!masked.contains("vein-secret"));
        assert!(!masked.contains(&block().ciphertext));
        assert!(!masked.contains(&first.ciphertext));
    }

    #[test]
    fn invalid_inline_payloads_are_hidden_and_valid_neighbors_survive() {
        let valid = render_inline_secret("有效", &block());
        let invalid_b64 = "[可见一](vein-secret:%%%not-base64)";
        let invalid_json = format!("[可见二](vein-secret:{})", BASE64URL.encode(br#"{"v":1}"#));
        let truncated = "[可见三](vein-secret:abc";
        let body = format!("A {invalid_b64} B {invalid_json} C {truncated} D {valid}");
        let masked = mask_secret_blocks(&body);
        assert_eq!(masked, "A 可见一 B 可见二 C 可见三 D 有效");
        assert!(!masked.contains("vein-secret"));
        assert!(!masked.contains("%%%"));
        assert_eq!(extract_secret_blocks(&body), vec![block()]);
    }

    #[test]
    fn secret_block_input_accepts_object_inline_field_and_link_target() {
        let block_json = serde_json::to_value(block()).unwrap();
        assert_eq!(parse_secret_block_input(&block_json).unwrap(), block());

        let field = render_inline_secret("显示", &block());
        assert_eq!(
            parse_secret_block_input(&Value::String(field.clone())).unwrap(),
            block()
        );
        assert_eq!(
            parse_secret_block_input(&Value::String(format!(
                "vein-secret:{}",
                encoded_block(&block())
            )))
            .unwrap(),
            block()
        );
        assert!(parse_secret_block_input(&Value::String(format!("前缀{field}"))).is_err());
        assert!(parse_secret_block_input(&Value::String("vein-secret:bad!".into())).is_err());
        assert!(parse_secret_block_input(&Value::String("{}".into())).is_err());
        assert!(parse_secret_block_input(&Value::Null).is_err());
    }

    #[test]
    fn replace_inline_secret_preserves_display_and_rejects_ambiguous_or_missing_ids() {
        let mut replacement = block();
        replacement.nonce = "bmV3LW5vbmNl".to_string();
        replacement.ciphertext = "bmV3LWNpcGhlcnRleHQ=".to_string();
        let display = "显示\\]A";
        let body = format!(
            "前文 {} 中间 {} 后文",
            render_inline_secret(display, &block()),
            render_inline_secret("另一个", &other_block())
        );
        let update = replace_secret_block_in_body(&body, "sec_test", &replacement).unwrap();
        assert!(update.inline);
        assert_eq!(update.field, render_inline_secret(display, &replacement));
        assert!(update.body.contains(&update.field));
        assert!(
            update
                .body
                .contains(&render_inline_secret("另一个", &other_block()))
        );
        assert_eq!(
            extract_secret_blocks(&update.body),
            vec![replacement.clone(), other_block()]
        );
        assert!(!update.body.contains(&block().ciphertext));

        let duplicate = format!(
            "{} {}",
            render_inline_secret("一", &block()),
            render_inline_secret("二", &block())
        );
        let error = replace_secret_block_in_body(&duplicate, "sec_test", &replacement).unwrap_err();
        assert_eq!(error.code, crate::error::ErrorCode::InvalidInput);

        let error = replace_secret_block_in_body("没有秘密", "sec_test", &replacement).unwrap_err();
        assert_eq!(error.code, crate::error::ErrorCode::NotFound);
    }

    #[test]
    fn replace_legacy_fence_is_supported() {
        let mut replacement = block();
        replacement.ciphertext = "bmV3LWNpcGhlcnRleHQ=".to_string();
        let body = append_secret_block("旧笔记", &block());
        let update = replace_secret_block_in_body(&body, "sec_test", &replacement).unwrap();
        assert!(!update.inline);
        assert!(update.body.contains("```vein-secret"));
        assert_eq!(extract_secret_blocks(&update.body), vec![replacement]);
    }

    #[test]
    fn inline_code_spans_are_ignored_and_preserved() {
        let mut replacement = block();
        replacement.nonce = "bmV3LW5vbmNl".to_string();
        replacement.ciphertext = "bmV3LWNpcGhlcnRleHQ=".to_string();
        let field = render_inline_secret("真实", &block());
        let example = render_inline_secret("示例", &block());
        let body = format!("真实字段 {field} 与代码 `{example}` 结束\n");
        assert_eq!(extract_secret_blocks(&body), vec![block()]);

        let masked = mask_secret_blocks(&body);
        assert!(masked.contains("真实字段 真实 与代码"));
        assert!(
            masked.contains(&format!("`{example}`")),
            "inline code must stay raw: {masked}"
        );
        assert!(!masked.contains(&field));

        let update = replace_secret_block_in_body(&body, "sec_test", &replacement).unwrap();
        assert!(update.inline);
        assert!(
            update
                .body
                .contains(&render_inline_secret("真实", &replacement))
        );
        assert!(update.body.contains(&format!("`{example}`")));
        assert!(!update.body.contains(&field));
        assert_eq!(extract_secret_blocks(&update.body), vec![replacement]);
    }

    #[test]
    fn multiline_and_multi_backtick_code_spans_are_ignored() {
        let mut replacement = block();
        replacement.nonce = "bmV3LW5vbmNl".to_string();
        replacement.ciphertext = "bmV3LWNpcGhlcnRleHQ=".to_string();
        let field = render_inline_secret("真实", &block());
        let example = render_inline_secret("示例", &block());
        let code_block = format!("``跨行 `示例` {example}\n仍为代码``");
        let body = format!("前文 {code_block} 后文 {field}\n");
        assert_eq!(extract_secret_blocks(&body), vec![block()]);

        let masked = mask_secret_blocks(&body);
        assert!(
            masked.contains(&code_block),
            "multiline code span must stay raw: {masked}"
        );
        assert!(masked.contains("后文 真实"));
        assert!(!masked.contains(&field));

        let update = replace_secret_block_in_body(&body, "sec_test", &replacement).unwrap();
        assert!(update.body.contains(&code_block));
        assert!(
            update
                .body
                .contains(&render_inline_secret("真实", &replacement))
        );
        assert_eq!(extract_secret_blocks(&update.body), vec![replacement]);

        // An unmatched backtick opener is literal, not an open code span.
        let unmatched = format!("未闭合 ` 之后 {field}");
        assert_eq!(extract_secret_blocks(&unmatched), vec![block()]);
        let masked_unmatched = mask_secret_blocks(&unmatched);
        assert!(masked_unmatched.contains("未闭合 ` 之后 真实"));
        assert!(!masked_unmatched.contains(&field));
    }

    #[test]
    fn render_inline_secret_defensively_folds_line_breaks_and_controls() {
        let dangerous = "第一行\n第二行\r\u{0007}\u{2028}尾";
        let field = render_inline_secret(dangerous, &block());
        assert!(!field.contains('\n'));
        assert!(!field.contains('\r'));
        assert!(!field.chars().any(is_forbidden_display_char));
        assert_eq!(field.lines().count(), 1);
        let (display, parsed) = parse_inline_secret_field(&field).unwrap();
        assert_eq!(parsed, block());
        assert!(!display.chars().any(is_forbidden_display_char));
        assert!(display.contains("第一行"));
        assert!(display.contains("第二行"));

        let body = format!("前 {field} 后");
        let masked = mask_secret_blocks(&body);
        assert!(!masked.contains("vein-secret:"));
        assert!(masked.starts_with("前 第一行"));
        assert!(masked.ends_with(" 后"));
    }
}
