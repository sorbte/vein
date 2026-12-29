use serde::{Deserialize, Serialize};

use super::{SECRET_ALG, validate_secret_id};
use crate::error::{CoreError, Result};

/// Fence info string used for an encrypted secret block. The block body is a
/// JSON object containing only ciphertext metadata; no key material is ever
/// written to Markdown.
pub const SECRET_FENCE: &str = "vein-secret";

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

/// Parse the JSON body of a secret block. Accepts the same object MCP tools
/// receive as `block` so callers do not need to hand-roll Markdown parsing.
pub fn parse_secret_block_json(input: &str) -> Result<SecretBlock> {
    let block: SecretBlock = serde_json::from_str(input.trim())
        .map_err(|_| CoreError::invalid_input("secret block must be a valid JSON object"))?;
    block.validate_header()?;
    Ok(block)
}

/// Render the canonical Markdown form. The trailing newline is part of the
/// block; callers appending to a note get a separator line automatically.
pub fn render_secret_block(block: &SecretBlock) -> String {
    let json = serde_json::to_string(block).unwrap_or_else(|_| "{}".to_string());
    format!("```{SECRET_FENCE}\n{json}\n```\n")
}

/// Append a secret block to a note body, keeping a blank line separator when
/// the existing body is non-empty.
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

/// Replace every `vein-secret` fenced block with empty lines. Search/relevance
/// derivations use this so neither ciphertext nor accidentally pasted plaintext
/// inside a secret fence is ever indexed. Line count is preserved.
pub fn mask_secret_blocks(body: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut state: Option<FenceState> = None;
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
                    lines.push(raw.to_string());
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
    }
    lines.join("\n")
}

/// Extract valid secret blocks from Markdown. Blocks whose JSON body is
/// malformed are skipped here; decryption/listing callers report missing ids
/// explicitly. Malformed secret fences are still masked from indexing.
pub fn extract_secret_blocks(body: &str) -> Vec<SecretBlock> {
    let mut blocks = Vec::new();
    let mut state: Option<FenceState> = None;
    let mut buffer: Vec<String> = Vec::new();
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
    }
    blocks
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

    #[test]
    fn roundtrip_render_and_extract() {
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
}
