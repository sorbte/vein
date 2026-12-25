//! Hosts the MCP HTTP and HTTPS servers inside the desktop runtime.
//!
//! The outer `enabled` switch gates everything. `http_enabled` and
//! `https_enabled` may run together, individually, or both be off while the
//! outer service remains configured. Both listeners share one bearer token and
//! write mode; each has its own address and port. TLS belongs only to HTTPS.

use serde::{Deserialize, Serialize};
use vein_core::NoteService;
use vein_core::config::McpWriteMode;
use vein_mcp::http::{HttpServerConfig, HttpServerHandle, HttpTlsConfig};

use crate::error::{Result, RuntimeError};
use crate::settings::{HttpSettings, validate_http_settings};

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

/// The subset of HTTP settings that requires the servers to be restarted when
/// changed. Deliberately not `Debug` so secrets can never be logged.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct HttpLaunchSpec {
    enabled: bool,
    http_enabled: bool,
    https_enabled: bool,
    bind_addr: String,
    port: u16,
    https_bind_addr: String,
    https_port: u16,
    write_enabled: bool,
    bearer_token: Option<String>,
    tls_cert_pem: Option<String>,
    tls_key_pem: Option<String>,
    tls_cert_path: Option<String>,
    tls_key_path: Option<String>,
}

impl std::fmt::Debug for HttpLaunchSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpLaunchSpec")
            .field("enabled", &self.enabled)
            .field("http_enabled", &self.http_enabled)
            .field("https_enabled", &self.https_enabled)
            .field("bind_addr", &self.bind_addr)
            .field("port", &self.port)
            .field("https_bind_addr", &self.https_bind_addr)
            .field("https_port", &self.https_port)
            .field("write_enabled", &self.write_enabled)
            .field(
                "bearer_token",
                &self.bearer_token.as_ref().map(|_| "<redacted>"),
            )
            .field("tls_cert_pem", &self.tls_cert_pem.as_ref().map(|_| "<pem>"))
            .field(
                "tls_key_pem",
                &self.tls_key_pem.as_ref().map(|_| "<redacted>"),
            )
            .field("tls_cert_path", &self.tls_cert_path)
            .field("tls_key_path", &self.tls_key_path)
            .finish()
    }
}

impl HttpLaunchSpec {
    pub fn from_settings(settings: &HttpSettings) -> Self {
        let trimmed = |value: &Option<String>| {
            value
                .as_deref()
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(ToOwned::to_owned)
        };
        Self {
            enabled: settings.enabled,
            http_enabled: settings.http_enabled,
            https_enabled: settings.https_enabled,
            bind_addr: settings.bind_addr.trim().to_string(),
            port: settings.port,
            https_bind_addr: settings.https_bind_addr.trim().to_string(),
            https_port: settings.https_port,
            write_enabled: settings.write_enabled,
            bearer_token: settings.bearer_token.clone(),
            tls_cert_pem: trimmed(&settings.tls_cert_pem),
            tls_key_pem: trimmed(&settings.tls_key_pem),
            tls_cert_path: trimmed(&settings.tls_cert_path),
            tls_key_path: trimmed(&settings.tls_key_path),
        }
    }
}

fn non_empty_trimmed(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn tls_config_from_settings(settings: &HttpSettings) -> Result<Option<HttpTlsConfig>> {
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

/// Translate settings into the selected protocol's transport config.
pub(crate) fn protocol_server_config(
    settings: &HttpSettings,
    https: bool,
) -> Result<HttpServerConfig> {
    let bearer_token = settings.bearer_token.clone().unwrap_or_default();
    let write_mode = if settings.write_enabled {
        McpWriteMode::ReadWrite
    } else {
        McpWriteMode::ReadOnly
    };
    let tls = if https {
        let tls = tls_config_from_settings(settings)?;
        if tls.is_none() {
            return Err(RuntimeError::new(
                "启用 HTTPS 前必须成对配置 TLS 公钥与私钥",
            ));
        }
        tls
    } else {
        None
    };
    let (bind_addr, port) = if https {
        (
            settings.https_bind_addr.trim().to_string(),
            settings.https_port,
        )
    } else {
        (settings.bind_addr.trim().to_string(), settings.port)
    };
    Ok(HttpServerConfig {
        bind_addr,
        port,
        write_mode,
        bearer_token,
        tls,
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

    /// Start enabled protocol listeners with `settings`. Any previous handles
    /// are shut down first. A failure stops any listener started in this call
    /// and records a readable error in the returned status.
    pub(crate) fn start(
        &mut self,
        note: &NoteService,
        settings: &HttpSettings,
    ) -> Result<HttpRuntimeStatus> {
        self.shutdown_handles();
        self.status = HttpRuntimeStatus::stopped();
        if !settings.enabled || (!settings.http_enabled && !settings.https_enabled) {
            return Ok(self.status.clone());
        }
        if let Err(err) = validate_http_settings(settings) {
            let message = err.to_string();
            self.status = HttpRuntimeStatus::failed(message);
            return Err(err);
        }

        let mut status = HttpRuntimeStatus::stopped();
        if settings.http_enabled {
            match Self::start_protocol(note, settings, false) {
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
        if settings.https_enabled {
            match Self::start_protocol(note, settings, true) {
                Ok((handle, bound_addr)) => {
                    status.https_running = handle.is_running();
                    status.https_bound_addr = Some(bound_addr);
                    self.https = Some(handle);
                }
                Err(err) => {
                    let message = err.to_string();
                    status.https_error = Some(message.clone());
                    status.error = Some(message);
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

    fn start_protocol(
        note: &NoteService,
        settings: &HttpSettings,
        https: bool,
    ) -> Result<(HttpServerHandle, String)> {
        let config = protocol_server_config(settings, https)?;
        let label = if https { "HTTPS" } else { "HTTP" };
        let handle = HttpServerHandle::start(note.clone(), config)
            .map_err(|err| RuntimeError::new(format!("启动 {label} 服务失败：{err}")))?;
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
    use crate::settings::validate_http_settings;

    fn http_only(port: u16) -> HttpSettings {
        HttpSettings {
            enabled: true,
            http_enabled: true,
            bind_addr: "127.0.0.1".into(),
            port,
            bearer_token: Some("token-abc".into()),
            ..HttpSettings::default()
        }
    }

    #[test]
    fn config_mapping_defaults_to_read_only_loopback() {
        let settings = http_only(0);
        let config = protocol_server_config(&settings, false).unwrap();
        assert_eq!(config.bind_addr, "127.0.0.1");
        assert_eq!(config.port, 0);
        assert_eq!(config.write_mode, McpWriteMode::ReadOnly);
        assert_eq!(config.bearer_token, "token-abc");
        assert!(config.tls.is_none());
    }

    #[test]
    fn config_mapping_uses_independent_https_endpoint_and_pem_tls() {
        let mut settings = http_only(8800);
        settings.https_enabled = true;
        settings.https_bind_addr = " 0.0.0.0 ".into();
        settings.https_port = 8844;
        settings.write_enabled = true;
        settings.bearer_token = Some("token-shared".into());
        settings.tls_cert_pem =
            Some("-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----".into());
        settings.tls_key_pem =
            Some("-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----".into());
        validate_http_settings(&settings).unwrap();

        let http_config = protocol_server_config(&settings, false).unwrap();
        assert_eq!(http_config.bind_addr, "127.0.0.1");
        assert_eq!(http_config.port, 8800);
        assert!(http_config.tls.is_none());
        assert_eq!(http_config.write_mode, McpWriteMode::ReadWrite);
        assert_eq!(http_config.bearer_token, "token-shared");

        let https_config = protocol_server_config(&settings, true).unwrap();
        assert_eq!(https_config.bind_addr, "0.0.0.0");
        assert_eq!(https_config.port, 8844);
        let tls = https_config.tls.expect("tls configured");
        assert!(String::from_utf8_lossy(&tls.cert_pem).contains("CERT"));
        assert!(String::from_utf8_lossy(&tls.key_pem).contains("KEY"));
        assert_eq!(https_config.write_mode, McpWriteMode::ReadWrite);
        assert_eq!(https_config.bearer_token, "token-shared");
    }

    #[test]
    fn config_rejects_bad_inputs_without_leaking_secrets() {
        let mut settings = http_only(0);
        settings.bearer_token = Some("very-secret-bearer-token-777".into());
        let err = validate_http_settings(&settings).unwrap_err().to_string();
        assert!(!err.contains("very-secret-bearer-token-777"), "{err}");
        assert!(err.contains("端口"), "{err}");
        settings.port = 8790;
        assert!(validate_http_settings(&settings).is_ok());
        settings.bearer_token = None;
        let err = validate_http_settings(&settings).unwrap_err().to_string();
        assert!(err.contains("bearer_token"), "{err}");

        let mut non_loopback = http_only(8790);
        non_loopback.bind_addr = "0.0.0.0".into();
        let err = validate_http_settings(&non_loopback)
            .unwrap_err()
            .to_string();
        assert!(err.contains("HTTPS"), "{err}");
        assert!(!err.contains("token-abc"), "{err}");

        let mut https_missing = http_only(8790);
        https_missing.https_enabled = true;
        let err = validate_http_settings(&https_missing)
            .unwrap_err()
            .to_string();
        assert!(err.contains("TLS"), "{err}");

        let mut both = http_only(8790);
        both.https_enabled = true;
        both.https_bind_addr = "127.0.0.1".into();
        both.https_port = 8790;
        both.tls_cert_pem = Some("cert".into());
        both.tls_key_pem = Some("key".into());
        let err = validate_http_settings(&both).unwrap_err().to_string();
        assert!(err.contains("相同"), "{err}");
    }

    #[test]
    fn both_protocols_may_be_off_under_outer_master() {
        let mut settings = HttpSettings::default();
        assert!(validate_http_settings(&settings).is_ok());
        settings.enabled = true;
        assert!(validate_http_settings(&settings).is_ok());
        settings.http_enabled = false;
        settings.https_enabled = false;
        assert!(validate_http_settings(&settings).is_ok());
    }

    #[test]
    fn launch_spec_detects_effective_changes_but_ignores_bind_whitespace() {
        let base = http_only(8790);
        let same = HttpSettings {
            bind_addr: " 127.0.0.1 ".into(),
            ..base.clone()
        };
        assert_eq!(
            HttpLaunchSpec::from_settings(&base),
            HttpLaunchSpec::from_settings(&same)
        );
        let rotated = HttpSettings {
            bearer_token: Some("secret2".into()),
            ..base.clone()
        };
        assert_ne!(
            HttpLaunchSpec::from_settings(&base),
            HttpLaunchSpec::from_settings(&rotated)
        );
        let writable = HttpSettings {
            write_enabled: true,
            ..base.clone()
        };
        assert_ne!(
            HttpLaunchSpec::from_settings(&base),
            HttpLaunchSpec::from_settings(&writable)
        );
        let https = HttpSettings {
            https_enabled: true,
            ..base.clone()
        };
        assert_ne!(
            HttpLaunchSpec::from_settings(&base),
            HttpLaunchSpec::from_settings(&https)
        );
    }

    #[test]
    fn new_host_status_is_stopped() {
        let host = HttpHost::new();
        assert!(!host.is_running());
        assert_eq!(host.status(), &HttpRuntimeStatus::stopped());
        assert!(host.local_addr().is_none());
    }
}
