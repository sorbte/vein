//! Hosts the MCP HTTP and HTTPS servers inside the desktop runtime.
//!
//! HTTP and HTTPS are independent endpoints: each has its own enable switch,
//! listening address/port, bearer token, write mode and failure state. HTTP is
//! plaintext and loopback-only; HTTPS requires TLS and may bind any address.

use std::path::Path;

use serde::{Deserialize, Serialize};
use vein_core::NoteService;
use vein_core::config::McpPermissions;
use vein_mcp::http::{HttpServerConfig, HttpServerHandle, HttpTlsConfig};

use crate::error::{Result, RuntimeError};
use crate::settings::{HttpSettings, HttpsSettings, validate_http_endpoints};

/// Observable state of the embedded MCP listeners.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct HttpRuntimeStatus {
    /// True when at least one protocol listener is running.
    pub running: bool,
    /// Legacy aggregate scheme (`http`, `https` or `http+https`).
    pub scheme: Option<String>,
    /// Legacy primary bound address (HTTP first, then HTTPS).
    pub bound_addr: Option<String>,
    /// Last start failure, if any. Cleared when stopped or started.
    pub error: Option<String>,
    pub http_running: bool,
    pub http_bound_addr: Option<String>,
    pub http_error: Option<String>,
    pub https_running: bool,
    pub https_bound_addr: Option<String>,
    pub https_error: Option<String>,
}

impl HttpRuntimeStatus {
    pub fn stopped() -> Self {
        Self {
            running: false,
            scheme: None,
            bound_addr: None,
            error: None,
            http_running: false,
            http_bound_addr: None,
            http_error: None,
            https_running: false,
            https_bound_addr: None,
            https_error: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        let mut status = Self::stopped();
        status.error = Some(message.into());
        status
    }
}

/// Launch-relevant settings of one enabled endpoint. Never prints the bearer
/// token in `Debug`.
#[derive(Clone, PartialEq, Eq)]
struct EndpointLaunchSpec {
    bind_addr: String,
    port: u16,
    permissions: McpPermissions,
    bearer_token: Option<String>,
}

impl std::fmt::Debug for EndpointLaunchSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EndpointLaunchSpec")
            .field("bind_addr", &self.bind_addr)
            .field("port", &self.port)
            .field("permissions", &self.permissions)
            .field(
                "bearer_token",
                &self.bearer_token.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

#[derive(Clone, PartialEq, Eq, Default)]
struct TlsLaunchSpec {
    cert_pem: Option<String>,
    key_pem: Option<String>,
    cert_path: Option<String>,
    key_path: Option<String>,
}

impl std::fmt::Debug for TlsLaunchSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TlsLaunchSpec")
            .field("cert_pem", &self.cert_pem.as_ref().map(|_| "<pem>"))
            .field("key_pem", &self.key_pem.as_ref().map(|_| "<redacted>"))
            .field("cert_path", &self.cert_path)
            .field("key_path", &self.key_path)
            .finish()
    }
}

/// The subset of both endpoint settings that requires the listeners to be
/// restarted when changed. Disabled endpoints contribute no spec, so editing
/// their retained fields does not restart the other endpoint.
#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct HttpLaunchSpec {
    http: Option<EndpointLaunchSpec>,
    https: Option<(EndpointLaunchSpec, TlsLaunchSpec)>,
}

fn trimmed_option(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToOwned::to_owned)
}

impl HttpLaunchSpec {
    pub fn from_settings(http: &HttpSettings, https: &HttpsSettings) -> Self {
        let http_spec = http.enabled.then(|| EndpointLaunchSpec {
            bind_addr: http.bind_addr.trim().to_string(),
            port: http.port,
            permissions: http.effective_permissions(),
            bearer_token: http.bearer_token.clone(),
        });
        let https_spec = https.enabled.then(|| {
            (
                EndpointLaunchSpec {
                    bind_addr: https.bind_addr.trim().to_string(),
                    port: https.port,
                    permissions: https.effective_permissions(),
                    bearer_token: https.bearer_token.clone(),
                },
                TlsLaunchSpec {
                    cert_pem: trimmed_option(&https.tls_cert_pem),
                    key_pem: trimmed_option(&https.tls_key_pem),
                    cert_path: trimmed_option(&https.tls_cert_path),
                    key_path: trimmed_option(&https.tls_key_path),
                },
            )
        });
        Self {
            http: http_spec,
            https: https_spec,
        }
    }
}

fn non_empty_trimmed(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn tls_config_from_settings(settings: &HttpsSettings) -> Result<Option<HttpTlsConfig>> {
    let pem_cert = non_empty_trimmed(&settings.tls_cert_pem);
    let pem_key = non_empty_trimmed(&settings.tls_key_pem);
    if pem_cert.is_some() || pem_key.is_some() {
        return match (pem_cert, pem_key) {
            (Some(cert), Some(key)) => Ok(Some(HttpTlsConfig {
                cert_pem: cert.as_bytes().to_vec(),
                key_pem: key.as_bytes().to_vec(),
            })),
            _ => Err(RuntimeError::new(
                "TLS 公钥与私钥必须同时提供（tls_cert_pem 与 tls_key_pem）",
            )),
        };
    }
    let cert = non_empty_trimmed(&settings.tls_cert_path);
    let key = non_empty_trimmed(&settings.tls_key_path);
    match (cert, key) {
        (Some(cert), Some(key)) => Ok(Some(HttpTlsConfig {
            cert_pem: std::fs::read(cert)
                .map_err(|err| RuntimeError::new(format!("读取 TLS 证书文件失败：{err}")))?,
            key_pem: std::fs::read(key)
                .map_err(|err| RuntimeError::new(format!("读取 TLS 私钥文件失败：{err}")))?,
        })),
        (None, None) => Ok(None),
        _ => Err(RuntimeError::new(
            "TLS 证书与私钥必须成对配置（tls_cert_path 与 tls_key_path）",
        )),
    }
}

/// Transport config for the independent plain HTTP endpoint (never TLS).
pub(crate) fn http_server_config(settings: &HttpSettings) -> HttpServerConfig {
    HttpServerConfig {
        bind_addr: settings.bind_addr.trim().to_string(),
        port: settings.port,
        permissions: settings.effective_permissions(),
        bearer_token: settings.bearer_token.clone().unwrap_or_default(),
        tls: None,
        config_dir: None,
    }
}

/// Transport config for the independent HTTPS endpoint (TLS is mandatory).
pub(crate) fn https_server_config(settings: &HttpsSettings) -> Result<HttpServerConfig> {
    let tls = tls_config_from_settings(settings)?;
    if tls.is_none() {
        return Err(RuntimeError::new(
            "启用 HTTPS 前必须成对配置 TLS 公钥与私钥",
        ));
    }
    Ok(HttpServerConfig {
        bind_addr: settings.bind_addr.trim().to_string(),
        port: settings.port,
        permissions: settings.effective_permissions(),
        bearer_token: settings.bearer_token.clone().unwrap_or_default(),
        tls,
        config_dir: None,
    })
}

/// Owns the optional running HTTP/HTTPS handles and their status.
pub struct HttpHost {
    http: Option<HttpServerHandle>,
    https: Option<HttpServerHandle>,
    status: HttpRuntimeStatus,
}

impl Default for HttpHost {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpHost {
    pub fn new() -> Self {
        Self {
            http: None,
            https: None,
            status: HttpRuntimeStatus::stopped(),
        }
    }

    pub fn status(&self) -> &HttpRuntimeStatus {
        &self.status
    }

    pub fn is_running(&self) -> bool {
        self.http.as_ref().is_some_and(|handle| handle.is_running())
            || self
                .https
                .as_ref()
                .is_some_and(|handle| handle.is_running())
    }

    pub fn local_addr(&self) -> Option<std::net::SocketAddr> {
        self.http
            .as_ref()
            .or(self.https.as_ref())
            .map(|handle| handle.local_addr())
    }

    /// Start the enabled endpoints with `http` and `https`. Any previous
    /// handles are shut down first. A failure stops any listener started in
    /// this call and records a readable error in the returned status.
    pub(crate) fn start(
        &mut self,
        note: &NoteService,
        http: &HttpSettings,
        https: &HttpsSettings,
        config_dir: &Path,
    ) -> Result<HttpRuntimeStatus> {
        self.shutdown_handles();
        self.status = HttpRuntimeStatus::stopped();
        if !http.enabled && !https.enabled {
            return Ok(self.status.clone());
        }
        if let Err(err) = validate_http_endpoints(http, https) {
            let message = err.to_string();
            self.status = HttpRuntimeStatus::failed(message);
            return Err(err);
        }

        let mut status = HttpRuntimeStatus::stopped();
        if http.enabled {
            match Self::start_http_endpoint(note, http, config_dir) {
                Ok((handle, bound_addr)) => {
                    status.http_running = handle.is_running();
                    status.http_bound_addr = Some(bound_addr);
                    self.http = Some(handle);
                }
                Err(err) => {
                    let message = err.to_string();
                    status.http_error = Some(message.clone());
                    status.error = Some(message);
                    self.shutdown_handles();
                    self.status = status;
                    return Err(err);
                }
            }
        }
        if https.enabled {
            match Self::start_https_endpoint(note, https, config_dir) {
                Ok((handle, bound_addr)) => {
                    status.https_running = handle.is_running();
                    status.https_bound_addr = Some(bound_addr);
                    self.https = Some(handle);
                }
                Err(err) => {
                    let message = err.to_string();
                    status.https_error = Some(message.clone());
                    status.error = Some(message);
                    // A failure while starting HTTPS stops the HTTP listener
                    // that was already started in this call.
                    status.http_running = false;
                    status.http_bound_addr = None;
                    self.shutdown_handles();
                    self.status = status;
                    return Err(err);
                }
            }
        }

        status.running = status.http_running || status.https_running;
        status.scheme = match (status.http_running, status.https_running) {
            (true, true) => Some("http+https".to_string()),
            (true, false) => Some("http".to_string()),
            (false, true) => Some("https".to_string()),
            (false, false) => None,
        };
        status.bound_addr = status
            .http_bound_addr
            .clone()
            .or_else(|| status.https_bound_addr.clone());
        self.status = status.clone();
        Ok(status)
    }

    fn start_http_endpoint(
        note: &NoteService,
        settings: &HttpSettings,
        config_dir: &Path,
    ) -> Result<(HttpServerHandle, String)> {
        let mut config = http_server_config(settings);
        config.config_dir = Some(config_dir.to_path_buf());
        let handle = HttpServerHandle::start(note.clone(), config)
            .map_err(|err| RuntimeError::new(format!("启动 HTTP 服务失败：{err}")))?;
        let bound_addr = handle.local_addr().to_string();
        Ok((handle, bound_addr))
    }

    fn start_https_endpoint(
        note: &NoteService,
        settings: &HttpsSettings,
        config_dir: &Path,
    ) -> Result<(HttpServerHandle, String)> {
        let mut config = https_server_config(settings)?;
        config.config_dir = Some(config_dir.to_path_buf());
        let handle = HttpServerHandle::start(note.clone(), config)
            .map_err(|err| RuntimeError::new(format!("启动 HTTPS 服务失败：{err}")))?;
        let bound_addr = handle.local_addr().to_string();
        Ok((handle, bound_addr))
    }

    /// Stop both listeners (idempotent, blocks until ports are released).
    pub fn stop(&mut self) {
        self.shutdown_handles();
        self.status = HttpRuntimeStatus::stopped();
    }

    /// Record a readable failure while no server is running (used after a
    /// failed settings update was rolled back to a stopped configuration).
    pub(crate) fn mark_failed(&mut self, message: impl Into<String>) {
        debug_assert!(self.http.is_none() && self.https.is_none());
        self.status = HttpRuntimeStatus::failed(message);
    }

    fn shutdown_handles(&mut self) {
        if let Some(handle) = self.http.take() {
            handle.shutdown();
        }
        if let Some(handle) = self.https.take() {
            handle.shutdown();
        }
    }
}

impl Drop for HttpHost {
    fn drop(&mut self) {
        self.shutdown_handles();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{
        validate_http_endpoints, validate_http_settings, validate_https_settings,
    };
    use vein_core::config::McpWriteMode;

    fn http_only(port: u16) -> HttpSettings {
        HttpSettings {
            enabled: true,
            bind_addr: "127.0.0.1".into(),
            port,
            bearer_token: Some("http-token".into()),
            ..HttpSettings::default()
        }
    }

    fn https_only(port: u16) -> HttpsSettings {
        HttpsSettings {
            enabled: true,
            bind_addr: "127.0.0.1".into(),
            port,
            bearer_token: Some("https-token".into()),
            tls_cert_pem: Some(
                "-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----".into(),
            ),
            tls_key_pem: Some("-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----".into()),
            ..HttpsSettings::default()
        }
    }

    #[test]
    fn http_config_maps_endpoint_fields_and_independent_permissions() {
        let mut settings = http_only(0);
        let config = http_server_config(&settings);
        assert_eq!(config.bind_addr, "127.0.0.1");
        assert_eq!(config.port, 0);
        assert_eq!(config.permissions, McpPermissions::NONE);
        assert_eq!(config.bearer_token, "http-token");
        assert!(config.tls.is_none());

        // Legacy files without an explicit list migrate fail-closed from the
        // old tier; a stale delete opt-in outside read-write stays ignored.
        for (mode, allow_delete, expected) in [
            (McpWriteMode::ReadOnly, false, McpPermissions::NONE),
            (McpWriteMode::ReadOnly, true, McpPermissions::NONE),
            (
                McpWriteMode::CreateOnly,
                false,
                McpPermissions::new(true, false, false),
            ),
            (
                McpWriteMode::CreateOnly,
                true,
                McpPermissions::new(true, false, false),
            ),
            (
                McpWriteMode::ReadWrite,
                false,
                McpPermissions::new(true, true, false),
            ),
            (
                McpWriteMode::ReadWrite,
                true,
                McpPermissions::new(true, true, true),
            ),
        ] {
            settings.permissions = None;
            settings.write_mode = mode;
            settings.allow_delete = allow_delete;
            let config = http_server_config(&settings);
            assert_eq!(
                config.permissions, expected,
                "{mode:?}, allow_delete={allow_delete}"
            );
            assert!(config.tls.is_none());
        }

        // Explicit independent permissions are authoritative even when the
        // legacy mirrors are stale.
        settings.set_permissions(McpPermissions::new(false, true, false));
        settings.write_mode = McpWriteMode::ReadWrite;
        settings.allow_delete = true;
        let config = http_server_config(&settings);
        assert_eq!(config.permissions, McpPermissions::new(false, true, false));
        settings.set_permissions(McpPermissions::new(false, false, true));
        settings.write_mode = McpWriteMode::CreateOnly;
        settings.allow_delete = true;
        let config = http_server_config(&settings);
        assert_eq!(config.permissions, McpPermissions::new(false, false, true));

        settings.write_mode = McpWriteMode::ReadWrite;
        settings.bind_addr = " 127.0.0.1 ".into();
        settings.port = 8800;
        let config = http_server_config(&settings);
        assert_eq!(config.bind_addr, "127.0.0.1");
        assert_eq!(config.port, 8800);
        assert_eq!(config.permissions, McpPermissions::new(false, false, true));
    }

    #[test]
    fn https_config_uses_independent_fields_and_pem_tls() {
        let mut settings = https_only(8844);
        settings.bind_addr = " 0.0.0.0 ".into();
        settings.write_mode = McpWriteMode::CreateOnly;
        validate_https_settings(&settings).unwrap();
        let config = https_server_config(&settings).unwrap();
        assert_eq!(config.bind_addr, "0.0.0.0");
        assert_eq!(config.port, 8844);
        assert_eq!(config.permissions, McpPermissions::new(true, false, false));
        assert_eq!(config.bearer_token, "https-token");
        let tls = config.tls.expect("tls configured");
        assert!(String::from_utf8_lossy(&tls.cert_pem).contains("CERT"));
        assert!(String::from_utf8_lossy(&tls.key_pem).contains("KEY"));

        settings.write_mode = McpWriteMode::ReadWrite;
        settings.allow_delete = true;
        let config = https_server_config(&settings).unwrap();
        assert_eq!(config.permissions, McpPermissions::new(true, true, true));
        settings.write_mode = McpWriteMode::CreateOnly;
        let config = https_server_config(&settings).unwrap();
        assert_eq!(
            config.permissions,
            McpPermissions::new(true, false, false),
            "stale opt-in must fail closed outside legacy read-write"
        );

        // Explicit independent permissions win over stale mirrors.
        settings.set_permissions(McpPermissions::new(false, true, false));
        settings.write_mode = McpWriteMode::ReadWrite;
        settings.allow_delete = true;
        let config = https_server_config(&settings).unwrap();
        assert_eq!(config.permissions, McpPermissions::new(false, true, false));
        settings.set_permissions(McpPermissions::new(false, false, true));
        settings.write_mode = McpWriteMode::CreateOnly;
        let config = https_server_config(&settings).unwrap();
        assert_eq!(config.permissions, McpPermissions::new(false, false, true));

        let mut missing = https_only(8844);
        missing.tls_cert_pem = None;
        missing.tls_key_pem = None;
        let err = https_server_config(&missing).unwrap_err().to_string();
        assert!(err.contains("TLS"), "{err}");
    }

    #[test]
    fn validation_rejects_bad_endpoints_without_leaking_secrets() {
        assert!(validate_http_settings(&HttpSettings::default()).is_ok());
        assert!(validate_https_settings(&HttpsSettings::default()).is_ok());
        assert!(
            validate_http_endpoints(&HttpSettings::default(), &HttpsSettings::default()).is_ok()
        );

        let mut settings = http_only(0);
        settings.bearer_token = Some("very-secret-http-token-777".into());
        let err = validate_http_settings(&settings).unwrap_err().to_string();
        assert!(!err.contains("very-secret-http-token-777"), "{err}");
        assert!(err.contains("端口"), "{err}");
        settings.port = 8790;
        assert!(validate_http_settings(&settings).is_ok());
        settings.bind_addr = "0.0.0.0".into();
        let err = validate_http_settings(&settings).unwrap_err().to_string();
        assert!(err.contains("HTTPS"), "{err}");
        assert!(!err.contains("very-secret-http-token-777"), "{err}");
        settings.bind_addr = "127.0.0.1".into();
        settings.bearer_token = Some("   ".into());
        let err = validate_http_settings(&settings).unwrap_err().to_string();
        assert!(err.contains("bearer_token"), "{err}");

        let mut https = https_only(8843);
        https.bind_addr = "0.0.0.0".into();
        assert!(validate_https_settings(&https).is_ok());
        https.bearer_token = Some("very-secret-https-token-888".into());
        https.port = 0;
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("端口"), "{err}");
        assert!(!err.contains("very-secret-https-token-888"), "{err}");
        https.port = 8843;
        https.bind_addr = "  ".into();
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("bind_addr"), "{err}");
        https.bind_addr = "127.0.0.1".into();
        https.bearer_token = None;
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("bearer_token"), "{err}");
        assert!(!err.contains("https-token"), "{err}");
        https.bearer_token = Some("https-token".into());
        https.tls_cert_pem = Some("cert".into());
        https.tls_key_pem = None;
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("TLS"), "{err}");
        https.tls_key_pem = Some("key".into());
        assert!(validate_https_settings(&https).is_ok());

        let http = http_only(8790);
        let https_same_port = https_only(8790);
        let err = validate_http_endpoints(&http, &https_same_port)
            .unwrap_err()
            .to_string();
        assert!(err.contains("相同"), "{err}");
        assert!(validate_http_endpoints(&http_only(8791), &https_same_port).is_ok());
        let other_bind = HttpSettings {
            bind_addr: "localhost".into(),
            ..http.clone()
        };
        assert!(validate_http_endpoints(&other_bind, &https_same_port).is_ok());
        let trimmed_bind = HttpSettings {
            bind_addr: " 127.0.0.1 ".into(),
            ..http.clone()
        };
        let err = validate_http_endpoints(&trimmed_bind, &https_same_port)
            .unwrap_err()
            .to_string();
        assert!(err.contains("相同"), "{err}");
    }

    #[test]
    fn endpoints_may_be_enabled_independently() {
        let http = HttpSettings::default();
        let https = HttpsSettings::default();
        assert!(validate_http_endpoints(&http, &https).is_ok());
        let http_no_token = HttpSettings {
            enabled: true,
            ..HttpSettings::default()
        };
        assert!(validate_http_endpoints(&http_no_token, &https).is_err());
        let http = HttpSettings {
            enabled: true,
            bearer_token: Some("http-token".into()),
            ..HttpSettings::default()
        };
        assert!(validate_http_endpoints(&http, &https).is_ok());
        let https_no_material = HttpsSettings {
            enabled: true,
            bearer_token: Some("https-token".into()),
            ..HttpsSettings::default()
        };
        assert!(validate_http_endpoints(&http, &https_no_material).is_err());
        let https = HttpsSettings {
            enabled: true,
            bearer_token: Some("https-token".into()),
            tls_cert_pem: Some("cert".into()),
            tls_key_pem: Some("key".into()),
            ..HttpsSettings::default()
        };
        assert!(validate_http_endpoints(&HttpSettings::default(), &https).is_ok());
        assert!(validate_http_endpoints(&http, &https).is_ok());
        let https_conflict = HttpsSettings {
            port: http.port,
            ..https.clone()
        };
        let err = validate_http_endpoints(&http, &https_conflict)
            .unwrap_err()
            .to_string();
        assert!(err.contains("相同"), "{err}");
    }

    #[test]
    fn launch_spec_detects_changes_per_endpoint_and_ignores_disabled_fields() {
        let mut http = http_only(8790);
        http.set_permissions(McpPermissions::new(true, false, false));
        let https = HttpsSettings::default();
        let base = HttpLaunchSpec::from_settings(&http, &https);
        let same = HttpSettings {
            bind_addr: " 127.0.0.1 ".into(),
            ..http.clone()
        };
        assert_eq!(base, HttpLaunchSpec::from_settings(&same, &https));

        // Disabled endpoint fields (including independent permissions) do not
        // take part in the launch spec.
        let mut disabled_https = HttpsSettings {
            port: 9999,
            bearer_token: Some("disabled-token".into()),
            tls_cert_pem: Some("disabled-cert".into()),
            ..https.clone()
        };
        disabled_https.set_permissions(McpPermissions::new(true, true, true));
        assert_eq!(base, HttpLaunchSpec::from_settings(&http, &disabled_https));
        let mut disabled_http = HttpSettings {
            enabled: false,
            bearer_token: Some("disabled-token".into()),
            ..http.clone()
        };
        disabled_http.set_permissions(McpPermissions::NONE);
        assert_ne!(base, HttpLaunchSpec::from_settings(&disabled_http, &https));
        let mut disabled_http_other = HttpSettings {
            enabled: false,
            bind_addr: "localhost".into(),
            port: 9999,
            bearer_token: Some("disabled-token".into()),
            ..http.clone()
        };
        disabled_http_other.set_permissions(McpPermissions::new(true, true, true));
        assert_eq!(
            HttpLaunchSpec::from_settings(&disabled_http, &https),
            HttpLaunchSpec::from_settings(&disabled_http_other, &https)
        );

        // HTTP changes: token, any independent permission, port, bind and
        // enable switch.
        let http_changed = |configure: &dyn Fn(&mut HttpSettings)| {
            let mut candidate = http.clone();
            configure(&mut candidate);
            HttpLaunchSpec::from_settings(&candidate, &https)
        };
        assert_ne!(
            base,
            http_changed(&|s| s.bearer_token = Some("rotated".into()))
        );
        for permissions in [
            McpPermissions::NONE,
            McpPermissions::new(false, true, false),
            McpPermissions::new(false, false, true),
            McpPermissions::new(true, true, false),
            McpPermissions::new(true, false, true),
            McpPermissions::new(false, true, true),
            McpPermissions::new(true, true, true),
        ] {
            let mut candidate = http.clone();
            candidate.set_permissions(permissions);
            assert_ne!(
                base,
                HttpLaunchSpec::from_settings(&candidate, &https),
                "HTTP permission set {permissions:?}"
            );
        }
        {
            let mut candidate = http.clone();
            candidate.set_permissions(McpPermissions::new(true, false, false));
            assert_eq!(base, HttpLaunchSpec::from_settings(&candidate, &https));
        }
        assert_ne!(base, http_changed(&|s| s.port = 8791));
        assert_ne!(base, http_changed(&|s| s.bind_addr = "localhost".into()));
        assert_ne!(base, http_changed(&|s| s.enabled = false));
        // Turning create off while modify and delete stay on must restart.
        assert_ne!(
            http_changed(&|s| s.set_permissions(McpPermissions::new(true, true, true))),
            http_changed(&|s| s.set_permissions(McpPermissions::new(false, true, true)))
        );

        // Enabling HTTPS changes the spec; its fields and TLS material matter.
        let mut https_on = https_only(8844);
        https_on.set_permissions(McpPermissions::new(true, false, false));
        let with_https = HttpLaunchSpec::from_settings(&http, &https_on);
        assert_ne!(base, with_https);
        assert_eq!(
            with_https,
            HttpLaunchSpec::from_settings(
                &http,
                &HttpsSettings {
                    bind_addr: " 127.0.0.1 ".into(),
                    ..https_on.clone()
                }
            )
        );
        let https_changed = |configure: &dyn Fn(&mut HttpsSettings)| {
            let mut candidate = https_on.clone();
            configure(&mut candidate);
            HttpLaunchSpec::from_settings(&http, &candidate)
        };
        assert_ne!(
            with_https,
            https_changed(&|s| s.bearer_token = Some("https-rotated".into()))
        );
        for permissions in [
            McpPermissions::NONE,
            McpPermissions::new(false, true, false),
            McpPermissions::new(false, false, true),
            McpPermissions::new(true, true, false),
            McpPermissions::new(true, false, true),
            McpPermissions::new(false, true, true),
            McpPermissions::new(true, true, true),
        ] {
            let mut candidate = https_on.clone();
            candidate.set_permissions(permissions);
            assert_ne!(
                with_https,
                HttpLaunchSpec::from_settings(&http, &candidate),
                "HTTPS permission set {permissions:?}"
            );
        }
        assert_ne!(with_https, https_changed(&|s| s.port = 8845));
        assert_ne!(
            with_https,
            https_changed(&|s| s.bind_addr = "0.0.0.0".into())
        );
        assert_ne!(
            with_https,
            https_changed(&|s| s.tls_cert_pem = Some("OTHER CERT".into()))
        );
        assert_ne!(with_https, https_changed(&|s| s.tls_key_pem = None));
        assert_ne!(with_https, https_changed(&|s| s.enabled = false));
        assert_ne!(
            https_changed(&|s| s.set_permissions(McpPermissions::new(true, true, true))),
            https_changed(&|s| s.set_permissions(McpPermissions::new(false, true, true)))
        );

        // Launch spec Debug never prints tokens or private keys.
        let debug = format!("{:?}", HttpLaunchSpec::from_settings(&http, &https_on));
        assert!(!debug.contains("http-token"), "{debug}");
        assert!(!debug.contains("https-token"), "{debug}");
        assert!(!debug.contains("\nKEY\n"), "{debug}");
        assert!(debug.contains("<redacted>"), "{debug}");
    }

    #[test]
    fn new_host_status_is_stopped() {
        let host = HttpHost::new();
        assert!(!host.is_running());
        assert_eq!(host.status(), &HttpRuntimeStatus::stopped());
        assert!(host.local_addr().is_none());
    }
}
