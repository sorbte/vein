//! Hosts the MCP HTTP and HTTPS servers inside the desktop runtime.
//!
//! HTTP and HTTPS are independent endpoints: each has its own enable switch,
//! listening address/port, bearer token, write mode and failure state. HTTP is
//! plaintext and loopback-only; HTTPS requires TLS and may bind any address.

use serde::{Deserialize, Serialize};
use vein_core::NoteService;
use vein_core::config::McpWriteMode;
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
    write_mode: McpWriteMode,
    allow_delete: bool,
    bearer_token: Option<String>,
}

impl std::fmt::Debug for EndpointLaunchSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EndpointLaunchSpec")
            .field("bind_addr", &self.bind_addr)
            .field("port", &self.port)
            .field("write_mode", &self.write_mode)
            .field("allow_delete", &self.allow_delete)
            .field(
                "bearer_token",
                &self.bearer_token.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

/// Permanent deletion is only effective in `ReadWrite` mode. Callers that
/// bypass settings normalization still get the effective (fail-closed) value.
fn effective_allow_delete(write_mode: McpWriteMode, allow_delete: bool) -> bool {
    write_mode == McpWriteMode::ReadWrite && allow_delete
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
            write_mode: http.write_mode,
            allow_delete: effective_allow_delete(http.write_mode, http.allow_delete),
            bearer_token: http.bearer_token.clone(),
        });
        let https_spec = https.enabled.then(|| {
            (
                EndpointLaunchSpec {
                    bind_addr: https.bind_addr.trim().to_string(),
                    port: https.port,
                    write_mode: https.write_mode,
                    allow_delete: effective_allow_delete(https.write_mode, https.allow_delete),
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
        write_mode: settings.write_mode,
        allow_delete: effective_allow_delete(settings.write_mode, settings.allow_delete),
        bearer_token: settings.bearer_token.clone().unwrap_or_default(),
        tls: None,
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
        write_mode: settings.write_mode,
        allow_delete: effective_allow_delete(settings.write_mode, settings.allow_delete),
        bearer_token: settings.bearer_token.clone().unwrap_or_default(),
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

    /// Start the enabled endpoints with `http` and `https`. Any previous
    /// handles are shut down first. A failure stops any listener started in
    /// this call and records a readable error in the returned status.
    pub(crate) fn start(
        &mut self,
        note: &NoteService,
        http: &HttpSettings,
        https: &HttpsSettings,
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
            match Self::start_http_endpoint(note, http) {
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
            match Self::start_https_endpoint(note, https) {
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
    ) -> Result<(HttpServerHandle, String)> {
        let handle = HttpServerHandle::start(note.clone(), http_server_config(settings))
            .map_err(|err| RuntimeError::new(format!("启动 HTTP 服务失败：{err}")))?;
        let bound_addr = handle.local_addr().to_string();
        Ok((handle, bound_addr))
    }

    fn start_https_endpoint(
        note: &NoteService,
        settings: &HttpsSettings,
    ) -> Result<(HttpServerHandle, String)> {
        let config = https_server_config(settings)?;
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
    fn http_config_maps_endpoint_fields_and_three_state_modes() {
        let mut settings = http_only(0);
        let config = http_server_config(&settings);
        assert_eq!(config.bind_addr, "127.0.0.1");
        assert_eq!(config.port, 0);
        assert_eq!(config.write_mode, McpWriteMode::ReadOnly);
        assert!(!config.allow_delete);
        assert_eq!(config.bearer_token, "http-token");
        assert!(config.tls.is_none());
        for mode in [
            McpWriteMode::ReadOnly,
            McpWriteMode::CreateOnly,
            McpWriteMode::ReadWrite,
        ] {
            settings.write_mode = mode;
            let config = http_server_config(&settings);
            assert_eq!(config.write_mode, mode);
            assert!(!config.allow_delete);
            assert!(config.tls.is_none());
        }
        // allow_delete is passed through only in read-write mode; stale values
        // outside read-write fail closed even when callers skip normalization.
        settings.allow_delete = true;
        settings.write_mode = McpWriteMode::ReadWrite;
        let config = http_server_config(&settings);
        assert!(config.allow_delete);
        for mode in [McpWriteMode::ReadOnly, McpWriteMode::CreateOnly] {
            settings.write_mode = mode;
            let config = http_server_config(&settings);
            assert!(!config.allow_delete, "{mode:?}");
        }
        settings.write_mode = McpWriteMode::ReadWrite;
        settings.bind_addr = " 127.0.0.1 ".into();
        settings.port = 8800;
        let config = http_server_config(&settings);
        assert_eq!(config.bind_addr, "127.0.0.1");
        assert_eq!(config.port, 8800);
        assert!(config.allow_delete);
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
        assert_eq!(config.write_mode, McpWriteMode::CreateOnly);
        assert!(!config.allow_delete);
        assert_eq!(config.bearer_token, "https-token");
        let tls = config.tls.expect("tls configured");
        assert!(String::from_utf8_lossy(&tls.cert_pem).contains("CERT"));
        assert!(String::from_utf8_lossy(&tls.key_pem).contains("KEY"));

        settings.write_mode = McpWriteMode::ReadWrite;
        settings.allow_delete = true;
        let config = https_server_config(&settings).unwrap();
        assert!(config.allow_delete);
        settings.write_mode = McpWriteMode::CreateOnly;
        let config = https_server_config(&settings).unwrap();
        assert!(!config.allow_delete, "stale opt-in must fail closed");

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
        let http = http_only(8790);
        let https = HttpsSettings::default();
        let base = HttpLaunchSpec::from_settings(&http, &https);
        let same = HttpSettings {
            bind_addr: " 127.0.0.1 ".into(),
            ..http.clone()
        };
        assert_eq!(base, HttpLaunchSpec::from_settings(&same, &https));

        // Disabled endpoint fields do not take part in the launch spec.
        let disabled_https = HttpsSettings {
            port: 9999,
            bearer_token: Some("disabled-token".into()),
            tls_cert_pem: Some("disabled-cert".into()),
            allow_delete: true,
            ..https.clone()
        };
        assert_eq!(base, HttpLaunchSpec::from_settings(&http, &disabled_https));
        let disabled_http = HttpSettings {
            enabled: false,
            bearer_token: Some("disabled-token".into()),
            ..http.clone()
        };
        assert_ne!(base, HttpLaunchSpec::from_settings(&disabled_http, &https));
        let disabled_http_other = HttpSettings {
            enabled: false,
            bind_addr: "localhost".into(),
            port: 9999,
            write_mode: McpWriteMode::ReadWrite,
            allow_delete: true,
            ..http.clone()
        };
        assert_eq!(
            HttpLaunchSpec::from_settings(&disabled_http, &https),
            HttpLaunchSpec::from_settings(&disabled_http_other, &https)
        );

        // HTTP changes: token, mode, port, bind and enable switch.
        let http_changed = |configure: &dyn Fn(&mut HttpSettings)| {
            let mut candidate = http.clone();
            configure(&mut candidate);
            HttpLaunchSpec::from_settings(&candidate, &https)
        };
        assert_ne!(
            base,
            http_changed(&|s| s.bearer_token = Some("rotated".into()))
        );
        assert_ne!(
            base,
            http_changed(&|s| s.write_mode = McpWriteMode::CreateOnly)
        );
        assert_ne!(base, http_changed(&|s| s.port = 8791));
        assert_ne!(base, http_changed(&|s| s.bind_addr = "localhost".into()));
        assert_ne!(base, http_changed(&|s| s.enabled = false));
        // Toggling allow_delete in read-write mode must restart the endpoint.
        assert_ne!(
            http_changed(&|s| s.write_mode = McpWriteMode::ReadWrite),
            http_changed(&|s| {
                s.write_mode = McpWriteMode::ReadWrite;
                s.allow_delete = true;
            })
        );

        // Enabling HTTPS changes the spec; its fields and TLS material matter.
        let https_on = https_only(8844);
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
        assert_ne!(
            with_https,
            https_changed(&|s| s.write_mode = McpWriteMode::ReadWrite)
        );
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
            https_changed(&|s| s.write_mode = McpWriteMode::ReadWrite),
            https_changed(&|s| {
                s.write_mode = McpWriteMode::ReadWrite;
                s.allow_delete = true;
            })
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
