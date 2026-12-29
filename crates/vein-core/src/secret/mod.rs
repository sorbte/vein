//! Encrypted secret content stored in Markdown notes.
//!
//! Notes only contain ciphertext references: the primary form is the inline
//! `[display](vein-secret:<base64url(SecretBlock JSON)>)` field, while legacy
//! fenced `vein-secret` blocks remain readable/decryptable/maskable. Encryption
//! keys live exclusively in a program-side JSON keystore outside the vault.
//! That keystore stores a randomly generated master key wrapped by an OS
//! credential (Windows DPAPI, or a user-private device key file on other
//! platforms) and each secret's random data key wrapped by the master key.

pub mod block;
pub mod crypto;
pub mod keystore;

use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::error::{CoreError, Result};

pub use block::{
    SECRET_FENCE, SECRET_INLINE_PREFIX, SecretBlock, SecretFieldUpdate, append_secret_block,
    decode_inline_secret_payload, encode_inline_secret_payload, extract_secret_blocks,
    mask_secret_blocks, parse_inline_secret_field, parse_secret_block_input,
    parse_secret_block_json, parse_secret_block_reference, render_inline_secret,
    render_secret_block, replace_secret_block_in_body,
};
pub use keystore::{
    KeyStoreStatus, SecretStore, SecretSummary, default_keystore_path, inspect_keystore_status,
    prune_unreferenced_secrets, validate_secret_display_text,
};

pub const SECRET_ALG: &str = "chacha20-poly1305";

/// A secret's user-facing kind. The kind never changes how the value is
/// encrypted; it is presentation metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SecretKind {
    Password,
    ApiKey,
    Token,
    PrivateKey,
    Certificate,
    Totp,
    Generic,
}

impl SecretKind {
    pub const ALL: [Self; 7] = [
        Self::Password,
        Self::ApiKey,
        Self::Token,
        Self::PrivateKey,
        Self::Certificate,
        Self::Totp,
        Self::Generic,
    ];

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().replace('_', "-").as_str() {
            "password" | "密码" => Some(Self::Password),
            "api-key" | "apikey" | "api key" => Some(Self::ApiKey),
            "token" | "令牌" => Some(Self::Token),
            "private-key" | "privatekey" | "private key" | "私钥" => Some(Self::PrivateKey),
            "certificate" | "cert" | "证书" => Some(Self::Certificate),
            "totp" => Some(Self::Totp),
            "generic" | "通用" => Some(Self::Generic),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::ApiKey => "api-key",
            Self::Token => "token",
            Self::PrivateKey => "private-key",
            Self::Certificate => "certificate",
            Self::Totp => "totp",
            Self::Generic => "generic",
        }
    }
}

/// Legacy per-secret policy stored in the keystore for old-file integrity and
/// migration compatibility. It is no longer used as an execution or disclosure
/// gate: MCP access is controlled by the independent endpoint `encrypt`
/// permission, and `vein_secret_reveal` only follows the caller-facing rule
/// that the user must explicitly ask for plaintext in the current dialogue.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SecretPolicy {
    /// Legacy serialized metadata only; current code never reads this as a
    /// plaintext disclosure gate (that behavior is governed by the explicit
    /// current-dialogue rule for `vein_secret_reveal` and the `encrypt`
    /// endpoint permission).
    pub allow_plaintext_to_chat: bool,
    /// Legacy serialized metadata only; current code never enforces this list
    /// as a URL whitelist (see `validate_secret_request_url`).
    pub allow_url_prefixes: Vec<String>,
}

impl SecretPolicy {
    /// Validate and canonicalize legacy URL-prefix metadata before storing it
    /// for old-file compatibility; this is not an execution policy.
    pub(crate) fn normalized(&self) -> Result<Self> {
        let mut allow_url_prefixes = Vec::new();
        for raw in &self.allow_url_prefixes {
            let prefix = normalize_url_prefix(raw)?;
            if !allow_url_prefixes.contains(&prefix) {
                allow_url_prefixes.push(prefix);
            }
        }
        Ok(Self {
            allow_plaintext_to_chat: self.allow_plaintext_to_chat,
            allow_url_prefixes,
        })
    }
}

pub fn validate_secret_id(id: &str) -> Result<()> {
    let id = id.trim();
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(CoreError::invalid_input(
            "secret id must be 1-96 characters of ASCII letters, digits, '_' or '-'",
        ));
    }
    Ok(())
}

/// Normalize legacy persisted URL-prefix metadata for old keystore files. This
/// is not used to authorize requests; live requests go through
/// [`validate_secret_request_url`] instead.
fn normalize_url_prefix(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::invalid_input("URL prefix must not be empty"));
    }
    let mut url = Url::parse(trimmed)
        .map_err(|_| CoreError::invalid_input(format!("invalid URL prefix `{trimmed}`")))?;
    validate_url_security(&url, "URL prefix")?;
    if url.query().is_some() || url.fragment().is_some() {
        return Err(CoreError::invalid_input(
            "URL prefix must not contain a query string or fragment",
        ));
    }
    if url.path().contains('%') {
        return Err(CoreError::invalid_input(
            "URL prefix path must not use percent-encoding",
        ));
    }
    url.set_query(None);
    url.set_fragment(None);
    let mut text = url.as_str().to_string();
    if url.path() != "/" {
        text = text.trim_end_matches('/').to_string();
    }
    Ok(text)
}

/// Validate a secret broker request URL without any per-secret whitelist.
///
/// HTTPS is required except for loopback-only HTTP. Userinfo, query strings,
/// fragments and encoded structural path escapes are rejected; the caller
/// (MCP) is responsible for the remaining behavior such as not following
/// redirects, limiting response size, and redacting reflected values.
pub fn validate_secret_request_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw.trim())
        .map_err(|_| CoreError::invalid_input("request URL is not a valid absolute URL"))?;
    validate_url_security(&url, "request URL")?;
    if url.query().is_some() {
        return Err(CoreError::invalid_input(
            "request URL must not contain a query string",
        ));
    }
    if url.fragment().is_some() {
        return Err(CoreError::invalid_input(
            "request URL must not contain a fragment",
        ));
    }
    if has_encoded_path_escape(raw) || has_encoded_path_escape(url.path()) {
        return Err(CoreError::invalid_input(
            "request URL path must not contain encoded dot segments, slashes, backslashes or double-encoding",
        ));
    }
    Ok(url)
}

fn validate_url_security(url: &Url, label: &str) -> Result<()> {
    if !url.username().is_empty() || url.password().is_some() {
        return Err(CoreError::invalid_input(format!(
            "{label} must not contain a username or password"
        )));
    }
    let Some(host) = url.host() else {
        return Err(CoreError::invalid_input(format!(
            "{label} must include a host"
        )));
    };
    match url.scheme() {
        "https" => Ok(()),
        "http" if is_loopback_host(&host) => Ok(()),
        "http" => Err(CoreError::invalid_input(format!(
            "{label} must use https unless the host is loopback-only"
        ))),
        _ => Err(CoreError::invalid_input(format!("{label} must use https"))),
    }
}

fn is_loopback_host(host: &Host<&str>) -> bool {
    match host {
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
        Host::Domain(domain) => domain.eq_ignore_ascii_case("localhost"),
    }
}

/// Reject percent-encoded structural path characters. Servers may decode the
/// path again, turning `%2e%2e` or `%2f` into a traversal outside an otherwise
/// allowed prefix, so a prefix match on the raw URL is not sufficient.
fn has_encoded_path_escape(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
        || lower.contains("%25")
        || path.contains('\\')
}
