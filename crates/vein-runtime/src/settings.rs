//! Local desktop settings and atomic local file helpers.
//!
//! Desktop settings (including HTTP bearer tokens and TLS paths) live in the
//! per-user config directory returned by [`RuntimePaths`], never in the vault
//! (`.vein/config.toml` holds vault-level stdio configuration only).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

use chrono::{Datelike, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};
use vein_core::config::{McpPermission, McpPermissions, McpWriteMode};

use crate::error::{Result, RuntimeError};

pub const SETTINGS_FILE_NAME: &str = "desktop-settings.toml";
pub const PATROL_STATE_FILE_NAME: &str = "patrol-state.json";
pub const DEFAULT_BIND_ADDR: &str = "127.0.0.1";
pub const DEFAULT_HTTP_PORT: u16 = 8790;
pub const DEFAULT_HTTPS_PORT: u16 = 8843;
pub const DEFAULT_PATROL_CRON: &str = "30 9 * * *";
/// Default for `UiSettings::graph_max_nodes`; also used when older settings
/// files do not contain the key yet.
pub const GRAPH_MAX_NODES_DEFAULT: u16 = 200;
pub const GRAPH_MAX_NODES_MIN: u16 = 1;
pub const GRAPH_MAX_NODES_MAX: u16 = 5000;
/// Canonical identifiers for the interface language. Existing settings files
/// without `[ui].language` default to Simplified Chinese.
pub const UI_LANGUAGE_DEFAULT: &str = "zh-CN";
pub const UI_LANGUAGE_ENGLISH: &str = "en";

/// Per-user desktop runtime configuration directory.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimePaths {
    pub config_dir: PathBuf,
}

impl RuntimePaths {
    /// Platform-appropriate per-user config directory (e.g. `%APPDATA%` on
    /// Windows, `~/.config/vein` on Linux, Application Support on macOS).
    pub fn platform_default() -> Self {
        let config_dir = directories::ProjectDirs::from("", "vein", "vein")
            .map(|dirs| dirs.config_dir().to_path_buf())
            .or_else(|| directories::BaseDirs::new().map(|dirs| dirs.config_dir().join("vein")))
            .unwrap_or_else(|| std::env::temp_dir().join("vein-desktop-config"));
        Self { config_dir }
    }

    /// Explicit config directory (used by tests and `--config-dir`).
    pub fn custom(config_dir: PathBuf) -> Self {
        Self { config_dir }
    }

    pub fn settings_path(&self) -> PathBuf {
        self.config_dir.join(SETTINGS_FILE_NAME)
    }

    pub fn patrol_state_path(&self) -> PathBuf {
        self.config_dir.join(PATROL_STATE_FILE_NAME)
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct DesktopSettings {
    pub http: HttpSettings,
    pub https: HttpsSettings,
    pub background: BackgroundSettings,
    pub ui: UiSettings,
}

/// Hand-written so nested settings (notably bearer tokens and the TLS private
/// key) are printed through their redacted `Debug` implementations.
impl std::fmt::Debug for DesktopSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DesktopSettings")
            .field("http", &self.http)
            .field("https", &self.https)
            .field("background", &self.background)
            .field("ui", &self.ui)
            .finish()
    }
}

/// Independently configured plain HTTP MCP endpoint.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct HttpSettings {
    /// Whether the plain HTTP endpoint is enabled (loopback bind only).
    pub enabled: bool,
    pub bind_addr: String,
    pub port: u16,
    /// Legacy tier used only when `permissions` is absent (migration) and as a
    /// conservative compatibility mirror when writing.
    pub write_mode: McpWriteMode,
    /// Compatibility mirror (`true` only for `ReadWrite`), normalized from
    /// `write_mode` before validation and persistence.
    pub write_enabled: bool,
    /// Legacy delete opt-in mirror. New writes keep the authoritative copy in
    /// `permissions`; this is never combined with the mode for enforcement.
    pub allow_delete: bool,
    /// Authoritative independent create / modify / delete capabilities.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<McpPermission>>,
    /// Never logged or printed.
    pub bearer_token: Option<String>,
}

/// Never print the raw bearer token in debug output/logs; show only whether a
/// token is configured.
impl std::fmt::Debug for HttpSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpSettings")
            .field("enabled", &self.enabled)
            .field("bind_addr", &self.bind_addr)
            .field("port", &self.port)
            .field("write_mode", &self.write_mode)
            .field("write_enabled", &self.write_enabled)
            .field("allow_delete", &self.allow_delete)
            .field("permissions", &self.permissions)
            .field(
                "bearer_token",
                &self.bearer_token.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

impl Default for HttpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            bind_addr: DEFAULT_BIND_ADDR.to_string(),
            port: DEFAULT_HTTP_PORT,
            write_mode: McpWriteMode::ReadOnly,
            write_enabled: false,
            allow_delete: false,
            permissions: None,
            bearer_token: None,
        }
    }
}

impl HttpSettings {
    /// Keep the legacy `write_enabled` mirror consistent with `write_mode`.
    pub fn normalize_write_enabled(&mut self) {
        self.write_enabled = self.write_mode == McpWriteMode::ReadWrite;
    }

    /// Resolve the authoritative independent permissions. Old files without the
    /// explicit list migrate from the legacy tier and delete opt-in.
    pub fn effective_permissions(&self) -> McpPermissions {
        match &self.permissions {
            Some(list) => McpPermissions::from_list(list),
            None => McpPermissions::from_legacy(self.write_mode, self.allow_delete),
        }
    }

    /// Store the independent set and update the legacy mirrors conservatively.
    pub fn set_permissions(&mut self, permissions: McpPermissions) {
        self.permissions = Some(permissions.to_vec());
        let (mode, allow_delete) = permissions.legacy_mirror();
        self.write_mode = mode;
        self.allow_delete = allow_delete;
        self.write_enabled = mode == McpWriteMode::ReadWrite;
    }

    /// Normalize the authoritative permission list and legacy mirrors.
    pub fn normalize_permissions(&mut self) {
        let permissions = self.effective_permissions();
        self.set_permissions(permissions);
    }
}

/// Independently configured HTTPS MCP endpoint.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct HttpsSettings {
    /// Whether the HTTPS endpoint is enabled.
    pub enabled: bool,
    pub bind_addr: String,
    pub port: u16,
    /// Legacy tier used only when `permissions` is absent (migration) and as a
    /// conservative compatibility mirror when writing.
    pub write_mode: McpWriteMode,
    /// Compatibility mirror (`true` only for `ReadWrite`), normalized from
    /// `write_mode` before validation and persistence.
    pub write_enabled: bool,
    /// Legacy delete opt-in mirror. New writes keep the authoritative copy in
    /// `permissions`; this is never combined with the mode for enforcement.
    pub allow_delete: bool,
    /// Authoritative independent create / modify / delete capabilities.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<McpPermission>>,
    /// Never logged or printed.
    pub bearer_token: Option<String>,
    /// PEM certificate chain and private key. Kept only in the local per-user
    /// settings file (0600 on Unix).
    pub tls_cert_pem: Option<String>,
    pub tls_key_pem: Option<String>,
    /// True when the TLS pair was generated automatically for first use.
    pub tls_auto_generated: bool,
    /// Legacy r27 file-path TLS settings, read only for migration/backward
    /// compatibility. New writes use the PEM fields above.
    pub tls_cert_path: Option<String>,
    pub tls_key_path: Option<String>,
}

/// Never print raw bearer tokens or the TLS private key in debug output/logs;
/// show only whether they are configured.
impl std::fmt::Debug for HttpsSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpsSettings")
            .field("enabled", &self.enabled)
            .field("bind_addr", &self.bind_addr)
            .field("port", &self.port)
            .field("write_mode", &self.write_mode)
            .field("write_enabled", &self.write_enabled)
            .field("allow_delete", &self.allow_delete)
            .field("permissions", &self.permissions)
            .field(
                "bearer_token",
                &self.bearer_token.as_ref().map(|_| "<redacted>"),
            )
            .field("tls_cert_pem", &self.tls_cert_pem.as_ref().map(|_| "<pem>"))
            .field(
                "tls_key_pem",
                &self.tls_key_pem.as_ref().map(|_| "<redacted>"),
            )
            .field("tls_auto_generated", &self.tls_auto_generated)
            .field("tls_cert_path", &self.tls_cert_path)
            .field("tls_key_path", &self.tls_key_path)
            .finish()
    }
}

impl Default for HttpsSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            bind_addr: DEFAULT_BIND_ADDR.to_string(),
            port: DEFAULT_HTTPS_PORT,
            write_mode: McpWriteMode::ReadOnly,
            write_enabled: false,
            allow_delete: false,
            permissions: None,
            bearer_token: None,
            tls_cert_pem: None,
            tls_key_pem: None,
            tls_auto_generated: false,
            tls_cert_path: None,
            tls_key_path: None,
        }
    }
}

impl HttpsSettings {
    /// Keep the legacy `write_enabled` mirror consistent with `write_mode`.
    pub fn normalize_write_enabled(&mut self) {
        self.write_enabled = self.write_mode == McpWriteMode::ReadWrite;
    }

    /// Resolve the authoritative independent permissions. Old files without the
    /// explicit list migrate from the legacy tier and delete opt-in.
    pub fn effective_permissions(&self) -> McpPermissions {
        match &self.permissions {
            Some(list) => McpPermissions::from_list(list),
            None => McpPermissions::from_legacy(self.write_mode, self.allow_delete),
        }
    }

    /// Store the independent set and update the legacy mirrors conservatively.
    pub fn set_permissions(&mut self, permissions: McpPermissions) {
        self.permissions = Some(permissions.to_vec());
        let (mode, allow_delete) = permissions.legacy_mirror();
        self.write_mode = mode;
        self.allow_delete = allow_delete;
        self.write_enabled = mode == McpWriteMode::ReadWrite;
    }

    /// Normalize the authoritative permission list and legacy mirrors.
    pub fn normalize_permissions(&mut self) {
        let permissions = self.effective_permissions();
        self.set_permissions(permissions);
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct BackgroundSettings {
    pub tray_resident: bool,
    pub autostart: bool,
    pub patrol: PatrolSettings,
    pub system_notifications: bool,
    pub in_app_notifications: bool,
    pub include_titles_in_notifications: bool,
}

impl Default for BackgroundSettings {
    fn default() -> Self {
        Self {
            tray_resident: false,
            autostart: false,
            patrol: PatrolSettings::default(),
            system_notifications: false,
            in_app_notifications: true,
            include_titles_in_notifications: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct PatrolSettings {
    pub enabled: bool,
    pub schedule: PatrolSchedule,
    pub scope: PatrolScope,
    pub notifications_paused: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PatrolSchedule {
    /// Standard five-field local-time cron expression:
    /// minute hour day-of-month month day-of-week.
    Cron { expression: String },
    /// Legacy r27 local wall-clock time every day.
    Daily { hour: u8, minute: u8 },
    /// Legacy r27 elapsed-time interval between runs.
    Interval { minutes: u32 },
}

impl Default for PatrolSchedule {
    fn default() -> Self {
        Self::Cron {
            expression: DEFAULT_PATROL_CRON.to_string(),
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct CronSpec {
    minutes: [bool; 60],
    hours: [bool; 24],
    days: [bool; 32],
    months: [bool; 13],
    weekdays: [bool; 7],
    dom_any: bool,
    dow_any: bool,
}

fn parse_cron_part(
    part: &str,
    min: u32,
    max: u32,
    label: &str,
) -> std::result::Result<Vec<u32>, String> {
    let mut out = Vec::new();
    for item in part.split(',') {
        let item = item.trim();
        if item.is_empty() {
            return Err(format!("{label}段存在空项"));
        }
        let (range, step) = match item.split_once('/') {
            Some((range, step)) => {
                let step: u32 = step
                    .parse()
                    .map_err(|_| format!("{label}段步长无效：`{item}`"))?;
                if step == 0 {
                    return Err(format!("{label}段步长必须大于 0"));
                }
                (range, Some(step))
            }
            None => (item, None),
        };
        let (start, end) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            let start: u32 = a
                .trim()
                .parse()
                .map_err(|_| format!("{label}段范围无效：`{item}`"))?;
            let end: u32 = b
                .trim()
                .parse()
                .map_err(|_| format!("{label}段范围无效：`{item}`"))?;
            (start, end)
        } else {
            let value: u32 = range
                .trim()
                .parse()
                .map_err(|_| format!("{label}段数值无效：`{item}`"))?;
            if step.is_some() {
                (value, max)
            } else {
                (value, value)
            }
        };
        if start < min || end > max || start > end {
            return Err(format!("{label}段超出允许范围（{min}–{max}）：`{item}`"));
        }
        let step = step.unwrap_or(1);
        let mut value = start;
        while value <= end {
            out.push(value);
            value = match value.checked_add(step) {
                Some(next) => next,
                None => break,
            };
        }
    }
    if out.is_empty() {
        return Err(format!("{label}段不能为空"));
    }
    Ok(out)
}

/// Parse a five-field local-time cron expression. Supports `*`, single
/// numbers, comma lists, `a-b` ranges and `/step` on `*`, ranges or values.
pub(crate) fn parse_cron_expression(expression: &str) -> Result<CronSpec> {
    let fields: Vec<&str> = expression.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(RuntimeError::new(
            "巡检 Cron 表达式必须为 5 段（分 时 日 月 周），例如 30 9 * * *",
        ));
    }
    let minutes = parse_cron_part(fields[0], 0, 59, "分钟").map_err(RuntimeError::new)?;
    let hours = parse_cron_part(fields[1], 0, 23, "小时").map_err(RuntimeError::new)?;
    let days = parse_cron_part(fields[2], 1, 31, "日期").map_err(RuntimeError::new)?;
    let months = parse_cron_part(fields[3], 1, 12, "月份").map_err(RuntimeError::new)?;
    let weekdays_raw = parse_cron_part(fields[4], 0, 7, "星期").map_err(RuntimeError::new)?;
    let mut minute_set = [false; 60];
    for value in minutes {
        minute_set[value as usize] = true;
    }
    let mut hour_set = [false; 24];
    for value in hours {
        hour_set[value as usize] = true;
    }
    let mut day_set = [false; 32];
    for value in days {
        day_set[value as usize] = true;
    }
    let mut month_set = [false; 13];
    for value in months {
        month_set[value as usize] = true;
    }
    let mut weekday_set = [false; 7];
    for value in weekdays_raw {
        weekday_set[(value % 7) as usize] = true;
    }
    let spec = CronSpec {
        minutes: minute_set,
        hours: hour_set,
        days: day_set,
        months: month_set,
        weekdays: weekday_set,
        dom_any: fields[2].trim() == "*" || fields[2].trim().starts_with("*/"),
        dow_any: fields[4].trim() == "*" || fields[4].trim().starts_with("*/"),
    };
    if cron_next_after(
        &spec,
        chrono::NaiveDate::from_ymd_opt(2000, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap(),
    )
    .is_none()
    {
        return Err(RuntimeError::new(format!(
            "巡检 Cron 表达式没有可执行的日期：`{}`",
            expression.trim()
        )));
    }
    Ok(spec)
}

fn cron_day_matches(spec: &CronSpec, date: chrono::NaiveDate) -> bool {
    let dom_ok = spec.days[date.day() as usize];
    let dow_ok = spec.weekdays[date.weekday().num_days_from_sunday() as usize];
    match (spec.dom_any, spec.dow_any) {
        (true, true) => dom_ok && dow_ok,
        (true, false) => dow_ok,
        (false, true) => dom_ok,
        (false, false) => dom_ok || dow_ok,
    }
}

/// First matching local minute at or after `from` (seconds ignored), capped
/// at eight years so impossible day/month combinations fail cleanly.
pub(crate) fn cron_next_after(spec: &CronSpec, from: NaiveDateTime) -> Option<NaiveDateTime> {
    use chrono::Months;
    let mut candidate = from.with_second(0)?.with_nanosecond(0)?;
    let limit = candidate + chrono::Duration::days(366 * 8);
    while candidate <= limit {
        if !spec.months[candidate.month() as usize] {
            let first_next_month = candidate
                .date()
                .with_day(1)?
                .checked_add_months(Months::new(1))?;
            candidate = first_next_month.and_hms_opt(0, 0, 0)?;
            continue;
        }
        if !cron_day_matches(spec, candidate.date()) {
            let next_day = candidate.date().succ_opt()?.and_hms_opt(0, 0, 0)?;
            candidate = next_day;
            continue;
        }
        if !spec.hours[candidate.hour() as usize] {
            candidate =
                candidate.date().and_hms_opt(candidate.hour(), 0, 0)? + chrono::Duration::hours(1);
            continue;
        }
        if !spec.minutes[candidate.minute() as usize] {
            candidate += chrono::Duration::minutes(1);
            continue;
        }
        return Some(candidate);
    }
    None
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct PatrolScope {
    pub review_expired: bool,
    pub link_structure: bool,
    pub index_health: bool,
}

impl Default for PatrolScope {
    fn default() -> Self {
        Self {
            review_expired: true,
            link_structure: true,
            index_health: true,
        }
    }
}

/// Global reading-style preferences for the note editor. Validated by
/// [`validate_settings`] and stored under `[ui.note_style]` in the local
/// desktop settings file.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct NoteStyleSettings {
    /// Page width: `"standard"` or `"wide"`.
    pub page_width: String,
    /// Body text size in px: 12–18.
    pub body_size: u8,
    /// Paragraph spacing: `"normal"` or `"relaxed"`.
    pub paragraph_spacing: String,
    /// Whether to insert spacing between CJK and Latin text automatically.
    pub autospace: bool,
}

impl Default for NoteStyleSettings {
    fn default() -> Self {
        Self {
            page_width: "standard".to_string(),
            body_size: 14,
            paragraph_spacing: "normal".to_string(),
            autospace: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct UiSettings {
    pub graph_layout: String,
    /// Graph interaction mode: "classic" (default, bounded constellation) or
    /// "wander" (window-clipped, unbounded panning).
    pub graph_mode: String,
    pub graph_show_isolated: bool,
    pub graph_show_broken: bool,
    pub graph_tag_filter: String,
    /// Maximum number of nodes rendered on one graph page. Older settings
    /// files without this key fall back to [`GRAPH_MAX_NODES_DEFAULT`].
    pub graph_max_nodes: u16,
    pub editor_mode_default: String,
    /// UI colour theme preference: "system", "dark" (墨台) or "light" (纸白).
    /// The default opens in the paper-white light theme.
    pub theme: String,
    /// Interface language: `"zh-CN"` (default) or `"en"`. This changes only
    /// application chrome, never note content or stored data.
    pub language: String,
    /// Status a note had before it was archived ("active" / "deprecated"),
    /// keyed by stable note ID. 取消归档 restores that status; permanent delete
    /// removes the entry so nothing is retained after deletion.
    pub archived_origin: std::collections::BTreeMap<String, String>,
    /// Global reading-style preferences, persisted as `[ui.note_style]`.
    pub note_style: NoteStyleSettings,
}

impl Default for UiSettings {
    fn default() -> Self {
        Self {
            graph_layout: "circle".to_string(),
            graph_mode: "classic".to_string(),
            graph_show_isolated: true,
            graph_show_broken: true,
            graph_tag_filter: String::new(),
            graph_max_nodes: GRAPH_MAX_NODES_DEFAULT,
            editor_mode_default: "wysiwyg".to_string(),
            theme: "light".to_string(),
            language: UI_LANGUAGE_DEFAULT.to_string(),
            archived_origin: std::collections::BTreeMap::new(),
            note_style: NoteStyleSettings::default(),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum NavigationTarget {
    ReviewDue,
    Expired,
    BrokenLink,
    IndexIssue,
    Other,
}

/// True only for loopback bind addresses (`localhost`, `127.0.0.0/8`, `::1`
/// and IPv4-mapped loopback addresses).
pub fn is_loopback_bind_addr(addr: &str) -> bool {
    let addr = addr.trim();
    if addr.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let unbracketed = addr
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(addr);
    match unbracketed.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.is_loopback(),
        Ok(IpAddr::V6(v6)) => {
            v6.is_loopback()
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|mapped| mapped.is_loopback())
        }
        Err(_) => false,
    }
}

fn non_empty_trimmed(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn validate_endpoint_common(
    label: &str,
    bind_addr: &str,
    port: u16,
    bearer_token: &Option<String>,
) -> Result<()> {
    if bind_addr.trim().is_empty() {
        return Err(RuntimeError::new(format!(
            "{label} 监听地址（bind_addr）不能为空"
        )));
    }
    if port == 0 {
        return Err(RuntimeError::new(format!("{label} 端口（port）必须大于 0")));
    }
    if non_empty_trimmed(bearer_token).is_none() {
        return Err(RuntimeError::new(format!(
            "启用 {label} 服务时必须设置非空的访问令牌（bearer_token）"
        )));
    }
    Ok(())
}

/// Validate the plain HTTP endpoint. Error messages never contain the bearer
/// token or any other credential value.
pub fn validate_http_settings(http: &HttpSettings) -> Result<()> {
    if !http.enabled {
        return Ok(());
    }
    validate_endpoint_common("HTTP", &http.bind_addr, http.port, &http.bearer_token)?;
    if !is_loopback_bind_addr(&http.bind_addr) {
        return Err(RuntimeError::new(
            "HTTP 明文协议仅支持本机监听地址（127.0.0.1 / localhost / ::1）；非本机访问请使用 HTTPS",
        ));
    }
    Ok(())
}

/// Validate the HTTPS endpoint. Error messages never contain the bearer token
/// or any TLS private-key material.
pub fn validate_https_settings(https: &HttpsSettings) -> Result<()> {
    if !https.enabled {
        return Ok(());
    }
    validate_endpoint_common("HTTPS", &https.bind_addr, https.port, &https.bearer_token)?;
    if !has_tls_material(https) {
        return Err(RuntimeError::new(
            "启用 HTTPS 前必须成对配置 TLS 公钥与私钥（tls_cert_pem 与 tls_key_pem）",
        ));
    }
    Ok(())
}

/// Validate both independent endpoints and the shared-listener constraints.
pub fn validate_http_endpoints(http: &HttpSettings, https: &HttpsSettings) -> Result<()> {
    validate_http_settings(http)?;
    validate_https_settings(https)?;
    if http.enabled
        && https.enabled
        && http.bind_addr.trim() == https.bind_addr.trim()
        && http.port == https.port
    {
        return Err(RuntimeError::new(
            "HTTP 与 HTTPS 不能使用相同的监听地址和端口",
        ));
    }
    Ok(())
}

fn tls_pem(https: &HttpsSettings) -> (bool, bool) {
    let cert = https
        .tls_cert_pem
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    let key = https
        .tls_key_pem
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    (cert, key)
}

fn tls_paths(https: &HttpsSettings) -> (bool, bool) {
    let cert = https
        .tls_cert_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    let key = https
        .tls_key_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    (cert, key)
}

pub(crate) fn has_tls_material(https: &HttpsSettings) -> bool {
    let (pem_cert, pem_key) = tls_pem(https);
    let (path_cert, path_key) = tls_paths(https);
    (pem_cert && pem_key) || (path_cert && path_key)
}

/// True when any TLS field is present (including a broken half pair). Used to
/// distinguish "no material yet, auto-generate a self-signed pair" from a
/// partial configuration, which must be rejected instead of overwritten.
pub(crate) fn has_any_tls_material(https: &HttpsSettings) -> bool {
    let present = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .is_some_and(|text| !text.is_empty())
    };
    present(&https.tls_cert_pem)
        || present(&https.tls_key_pem)
        || present(&https.tls_cert_path)
        || present(&https.tls_key_path)
}

/// Generate a local self-signed TLS certificate (public certificate chain PEM
/// and private key PEM) for first-time HTTPS use. Users can later replace the
/// pair in the TLS dialog; nothing here touches the filesystem.
pub fn generate_self_signed_tls() -> Result<(String, String)> {
    let certified = rcgen::generate_simple_self_signed(vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
    ])
    .map_err(|err| RuntimeError::new(format!("生成本机自签名 TLS 证书失败：{err}")))?;
    Ok((certified.cert.pem(), certified.signing_key.serialize_pem()))
}

pub fn validate_schedule(schedule: &PatrolSchedule) -> Result<()> {
    match schedule {
        PatrolSchedule::Cron { expression } => {
            let _ = parse_cron_expression(expression)?;
        }
        PatrolSchedule::Daily { hour, minute } => {
            if *hour > 23 {
                return Err(RuntimeError::new(format!(
                    "巡检每日时间不合法：hour={hour}（必须在 0-23 之间）"
                )));
            }
            if *minute > 59 {
                return Err(RuntimeError::new(format!(
                    "巡检每日时间不合法：minute={minute}（必须在 0-59 之间）"
                )));
            }
        }
        PatrolSchedule::Interval { minutes } => {
            if *minutes < 1 {
                return Err(RuntimeError::new("巡检间隔不合法：minutes 必须大于等于 1"));
            }
        }
    }
    Ok(())
}

pub fn validate_settings(settings: &DesktopSettings) -> Result<()> {
    validate_http_endpoints(&settings.http, &settings.https)?;
    validate_schedule(&settings.background.patrol.schedule)?;
    let graph_max_nodes = settings.ui.graph_max_nodes;
    if !(GRAPH_MAX_NODES_MIN..=GRAPH_MAX_NODES_MAX).contains(&graph_max_nodes) {
        return Err(RuntimeError::new(format!(
            "图谱单页最多显示节点数（graph_max_nodes）必须在 {GRAPH_MAX_NODES_MIN}–{GRAPH_MAX_NODES_MAX} 之间，当前值为 {graph_max_nodes}"
        )));
    }
    if !matches!(settings.ui.graph_mode.as_str(), "classic" | "wander") {
        return Err(RuntimeError::new(format!(
            "图谱模式（graph_mode）必须为 \"classic\" 或 \"wander\"，当前值为 {:?}",
            settings.ui.graph_mode
        )));
    }
    let note_style = &settings.ui.note_style;
    if !matches!(
        settings.ui.language.as_str(),
        UI_LANGUAGE_DEFAULT | UI_LANGUAGE_ENGLISH
    ) {
        return Err(RuntimeError::new(format!(
            "界面语言（language）必须为 \"zh-CN\" 或 \"en\"，当前值为 {:?}",
            settings.ui.language
        )));
    }
    if !matches!(note_style.page_width.as_str(), "standard" | "wide") {
        return Err(RuntimeError::new(format!(
            "阅读样式页宽（note_style.page_width）必须为 \"standard\" 或 \"wide\"，当前值为 {:?}",
            note_style.page_width
        )));
    }
    if !(12..=18).contains(&note_style.body_size) {
        return Err(RuntimeError::new(format!(
            "阅读样式正文字号（note_style.body_size）必须在 12–18 之间，当前值为 {}",
            note_style.body_size
        )));
    }
    if !matches!(note_style.paragraph_spacing.as_str(), "normal" | "relaxed") {
        return Err(RuntimeError::new(format!(
            "阅读样式段间距（note_style.paragraph_spacing）必须为 \"normal\" 或 \"relaxed\"，当前值为 {:?}",
            note_style.paragraph_spacing
        )));
    }
    Ok(())
}

/// Best-effort read of the persisted interface language before the runtime is
/// started. The desktop shell uses this for native menu labels and window
/// titles; malformed or unknown values fall back to Simplified Chinese so the
/// onboarding window never fails to open because of a display preference.
pub fn saved_ui_language(config_dir: &Path) -> String {
    let Ok(text) = fs::read_to_string(config_dir.join(SETTINGS_FILE_NAME)) else {
        return UI_LANGUAGE_DEFAULT.to_string();
    };
    let Ok(table) = text.parse::<toml::Table>() else {
        return UI_LANGUAGE_DEFAULT.to_string();
    };
    match table
        .get("ui")
        .and_then(toml::Value::as_table)
        .and_then(|ui| ui.get("language"))
        .and_then(toml::Value::as_str)
    {
        Some(UI_LANGUAGE_ENGLISH) => UI_LANGUAGE_ENGLISH.to_string(),
        _ => UI_LANGUAGE_DEFAULT.to_string(),
    }
}

/// Write `bytes` to `path` via a uniquely named sibling temp file, fsync and
/// rename. On Unix `private` requests mode 0600. The target is never partially
/// written; failures leave the previous file in place and remove the temp file.
pub(crate) fn atomic_write(path: &Path, bytes: &[u8], private: bool) -> std::io::Result<()> {
    let parent = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    };
    fs::create_dir_all(parent)?;
    let temp = parent.join(format!(".vein-runtime-tmp-{}.tmp", ulid::Ulid::generate()));
    #[cfg(not(unix))]
    let _ = private;
    let write_result = (|| -> std::io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            if private {
                options.mode(0o600);
            }
        }
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(err);
    }
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = fs::set_permissions(&temp, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(&temp);
            return Err(err);
        }
    }
    if let Err(err) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(err);
    }
    vein_core::platform::sync_dir_best_effort(parent);
    Ok(())
}

// ---------------------------------------------------------------------------
// Settings document layer: preserves unknown keys from the local settings file.
// ---------------------------------------------------------------------------

struct Schema {
    fields: &'static [(&'static str, Option<&'static Schema>)],
}

static SCOPE_SCHEMA: Schema = Schema {
    fields: &[
        ("review_expired", None),
        ("link_structure", None),
        ("index_health", None),
    ],
};

static PATROL_SCHEMA: Schema = Schema {
    fields: &[
        ("enabled", None),
        ("schedule", None),
        ("scope", Some(&SCOPE_SCHEMA)),
        ("notifications_paused", None),
    ],
};

static BACKGROUND_SCHEMA: Schema = Schema {
    fields: &[
        ("tray_resident", None),
        ("autostart", None),
        ("patrol", Some(&PATROL_SCHEMA)),
        ("system_notifications", None),
        ("in_app_notifications", None),
        ("include_titles_in_notifications", None),
    ],
};

static HTTP_SCHEMA: Schema = Schema {
    fields: &[
        ("enabled", None),
        ("bind_addr", None),
        ("port", None),
        ("permissions", None),
        ("write_mode", None),
        ("write_enabled", None),
        ("allow_delete", None),
        ("bearer_token", None),
    ],
};

static HTTPS_SCHEMA: Schema = Schema {
    fields: &[
        ("enabled", None),
        ("bind_addr", None),
        ("port", None),
        ("permissions", None),
        ("write_mode", None),
        ("write_enabled", None),
        ("allow_delete", None),
        ("bearer_token", None),
        ("tls_cert_pem", None),
        ("tls_key_pem", None),
        ("tls_auto_generated", None),
        ("tls_cert_path", None),
        ("tls_key_path", None),
    ],
};

static NOTE_STYLE_SCHEMA: Schema = Schema {
    fields: &[
        ("page_width", None),
        ("body_size", None),
        ("paragraph_spacing", None),
        ("autospace", None),
    ],
};

static UI_SCHEMA: Schema = Schema {
    fields: &[
        ("graph_layout", None),
        ("graph_mode", None),
        ("graph_show_isolated", None),
        ("graph_show_broken", None),
        ("graph_tag_filter", None),
        ("graph_max_nodes", None),
        ("editor_mode_default", None),
        ("theme", None),
        ("language", None),
        ("archived_origin", None),
        ("note_style", Some(&NOTE_STYLE_SCHEMA)),
    ],
};

static SETTINGS_SCHEMA: Schema = Schema {
    fields: &[
        ("http", Some(&HTTP_SCHEMA)),
        ("https", Some(&HTTPS_SCHEMA)),
        ("background", Some(&BACKGROUND_SCHEMA)),
        ("ui", Some(&UI_SCHEMA)),
    ],
};

/// Merge known keys from `new` into `raw`, deleting known keys that are absent
/// from `new` (e.g. an `Option` cleared to `None`) while leaving unknown keys
/// at every schema level untouched.
fn merge_known(raw: &mut toml::Table, new: &toml::Table, schema: &Schema) {
    for (name, child_schema) in schema.fields {
        let Some(new_value) = new.get(*name) else {
            raw.remove(*name);
            continue;
        };
        match (raw.get_mut(*name), new_value, child_schema) {
            (Some(toml::Value::Table(raw_child)), toml::Value::Table(new_child), Some(child)) => {
                merge_known(raw_child, new_child, child);
            }
            (Some(existing), new_value, _) => {
                *existing = new_value.clone();
            }
            (None, new_value, _) => {
                raw.insert((*name).to_string(), new_value.clone());
            }
        }
    }
}

fn insert_string_option(table: &mut toml::Table, key: &str, value: &Option<String>) {
    if let Some(value) = value {
        table.insert(key.to_string(), toml::Value::String(value.clone()));
    }
}

fn write_mode_str(mode: McpWriteMode) -> &'static str {
    match mode {
        McpWriteMode::ReadOnly => "read-only",
        McpWriteMode::CreateOnly => "create-only",
        McpWriteMode::ReadWrite => "read-write",
    }
}

fn permission_array(permissions: McpPermissions) -> toml::Value {
    toml::Value::Array(
        permissions
            .to_vec()
            .into_iter()
            .map(|permission| toml::Value::String(permission.as_str().to_string()))
            .collect(),
    )
}

fn settings_to_table(settings: &DesktopSettings) -> toml::Table {
    let mut root = toml::Table::new();

    let http_permissions = settings.http.effective_permissions();
    let (http_mode, http_allow_delete) = http_permissions.legacy_mirror();
    let mut http = toml::Table::new();
    http.insert(
        "enabled".to_string(),
        toml::Value::Boolean(settings.http.enabled),
    );
    http.insert(
        "bind_addr".to_string(),
        toml::Value::String(settings.http.bind_addr.clone()),
    );
    http.insert(
        "port".to_string(),
        toml::Value::Integer(i64::from(settings.http.port)),
    );
    http.insert(
        "write_mode".to_string(),
        toml::Value::String(write_mode_str(http_mode).to_string()),
    );
    http.insert(
        "write_enabled".to_string(),
        toml::Value::Boolean(http_mode == McpWriteMode::ReadWrite),
    );
    http.insert(
        "allow_delete".to_string(),
        toml::Value::Boolean(http_allow_delete),
    );
    http.insert(
        "permissions".to_string(),
        permission_array(http_permissions),
    );
    insert_string_option(&mut http, "bearer_token", &settings.http.bearer_token);
    root.insert("http".to_string(), toml::Value::Table(http));

    let https_permissions = settings.https.effective_permissions();
    let (https_mode, https_allow_delete) = https_permissions.legacy_mirror();
    let mut https = toml::Table::new();
    https.insert(
        "enabled".to_string(),
        toml::Value::Boolean(settings.https.enabled),
    );
    https.insert(
        "bind_addr".to_string(),
        toml::Value::String(settings.https.bind_addr.clone()),
    );
    https.insert(
        "port".to_string(),
        toml::Value::Integer(i64::from(settings.https.port)),
    );
    https.insert(
        "write_mode".to_string(),
        toml::Value::String(write_mode_str(https_mode).to_string()),
    );
    https.insert(
        "write_enabled".to_string(),
        toml::Value::Boolean(https_mode == McpWriteMode::ReadWrite),
    );
    https.insert(
        "allow_delete".to_string(),
        toml::Value::Boolean(https_allow_delete),
    );
    https.insert(
        "permissions".to_string(),
        permission_array(https_permissions),
    );
    insert_string_option(&mut https, "bearer_token", &settings.https.bearer_token);
    insert_string_option(&mut https, "tls_cert_pem", &settings.https.tls_cert_pem);
    insert_string_option(&mut https, "tls_key_pem", &settings.https.tls_key_pem);
    https.insert(
        "tls_auto_generated".to_string(),
        toml::Value::Boolean(settings.https.tls_auto_generated),
    );
    insert_string_option(&mut https, "tls_cert_path", &settings.https.tls_cert_path);
    insert_string_option(&mut https, "tls_key_path", &settings.https.tls_key_path);
    root.insert("https".to_string(), toml::Value::Table(https));

    let mut scope = toml::Table::new();
    scope.insert(
        "review_expired".to_string(),
        toml::Value::Boolean(settings.background.patrol.scope.review_expired),
    );
    scope.insert(
        "link_structure".to_string(),
        toml::Value::Boolean(settings.background.patrol.scope.link_structure),
    );
    scope.insert(
        "index_health".to_string(),
        toml::Value::Boolean(settings.background.patrol.scope.index_health),
    );

    let mut schedule = toml::Table::new();
    match &settings.background.patrol.schedule {
        PatrolSchedule::Cron { expression } => {
            schedule.insert("kind".to_string(), toml::Value::String("cron".into()));
            schedule.insert(
                "expression".to_string(),
                toml::Value::String(expression.clone()),
            );
        }
        PatrolSchedule::Daily { hour, minute } => {
            schedule.insert("kind".to_string(), toml::Value::String("daily".into()));
            schedule.insert("hour".to_string(), toml::Value::Integer(i64::from(*hour)));
            schedule.insert(
                "minute".to_string(),
                toml::Value::Integer(i64::from(*minute)),
            );
        }
        PatrolSchedule::Interval { minutes } => {
            schedule.insert("kind".to_string(), toml::Value::String("interval".into()));
            schedule.insert(
                "minutes".to_string(),
                toml::Value::Integer(i64::from(*minutes)),
            );
        }
    }

    let mut patrol = toml::Table::new();
    patrol.insert(
        "enabled".to_string(),
        toml::Value::Boolean(settings.background.patrol.enabled),
    );
    patrol.insert("schedule".to_string(), toml::Value::Table(schedule));
    patrol.insert("scope".to_string(), toml::Value::Table(scope));
    patrol.insert(
        "notifications_paused".to_string(),
        toml::Value::Boolean(settings.background.patrol.notifications_paused),
    );

    let mut background = toml::Table::new();
    background.insert(
        "tray_resident".to_string(),
        toml::Value::Boolean(settings.background.tray_resident),
    );
    background.insert(
        "autostart".to_string(),
        toml::Value::Boolean(settings.background.autostart),
    );
    background.insert("patrol".to_string(), toml::Value::Table(patrol));
    background.insert(
        "system_notifications".to_string(),
        toml::Value::Boolean(settings.background.system_notifications),
    );
    background.insert(
        "in_app_notifications".to_string(),
        toml::Value::Boolean(settings.background.in_app_notifications),
    );
    background.insert(
        "include_titles_in_notifications".to_string(),
        toml::Value::Boolean(settings.background.include_titles_in_notifications),
    );
    root.insert("background".to_string(), toml::Value::Table(background));

    let mut ui = toml::Table::new();
    ui.insert(
        "graph_layout".to_string(),
        toml::Value::String(settings.ui.graph_layout.clone()),
    );
    ui.insert(
        "graph_mode".to_string(),
        toml::Value::String(settings.ui.graph_mode.clone()),
    );
    ui.insert(
        "graph_show_isolated".to_string(),
        toml::Value::Boolean(settings.ui.graph_show_isolated),
    );
    ui.insert(
        "graph_show_broken".to_string(),
        toml::Value::Boolean(settings.ui.graph_show_broken),
    );
    ui.insert(
        "graph_tag_filter".to_string(),
        toml::Value::String(settings.ui.graph_tag_filter.clone()),
    );
    ui.insert(
        "graph_max_nodes".to_string(),
        toml::Value::Integer(i64::from(settings.ui.graph_max_nodes)),
    );
    ui.insert(
        "editor_mode_default".to_string(),
        toml::Value::String(settings.ui.editor_mode_default.clone()),
    );
    ui.insert(
        "theme".to_string(),
        toml::Value::String(settings.ui.theme.clone()),
    );
    ui.insert(
        "language".to_string(),
        toml::Value::String(settings.ui.language.clone()),
    );
    let mut archived_origin = toml::Table::new();
    for (id, status) in &settings.ui.archived_origin {
        archived_origin.insert(id.clone(), toml::Value::String(status.clone()));
    }
    ui.insert(
        "archived_origin".to_string(),
        toml::Value::Table(archived_origin),
    );
    let mut note_style = toml::Table::new();
    note_style.insert(
        "page_width".to_string(),
        toml::Value::String(settings.ui.note_style.page_width.clone()),
    );
    note_style.insert(
        "body_size".to_string(),
        toml::Value::Integer(i64::from(settings.ui.note_style.body_size)),
    );
    note_style.insert(
        "paragraph_spacing".to_string(),
        toml::Value::String(settings.ui.note_style.paragraph_spacing.clone()),
    );
    note_style.insert(
        "autospace".to_string(),
        toml::Value::Boolean(settings.ui.note_style.autospace),
    );
    ui.insert("note_style".to_string(), toml::Value::Table(note_style));
    root.insert("ui".to_string(), toml::Value::Table(ui));

    root
}

/// Load local desktop settings. A missing file yields defaults. Parse errors
/// report only the TOML message (never the file excerpt, which could contain a
/// bearer token). Legacy shared `[http]` files are migrated in memory only;
/// the next save writes the split `[http]` / `[https]` document.
pub(crate) fn load_settings(config_dir: &Path) -> Result<(DesktopSettings, toml::Table)> {
    let path = config_dir.join(SETTINGS_FILE_NAME);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let mut settings = DesktopSettings::default();
            // Keep snapshot consumers on the explicit-list contract even on a
            // fresh install where no settings file exists yet.
            settings.http.normalize_permissions();
            settings.https.normalize_permissions();
            return Ok((settings, toml::Table::new()));
        }
        Err(err) => {
            return Err(RuntimeError::io(
                format!("读取本机配置文件失败（{}）", path.display()),
                &err,
            ));
        }
    };
    let text = String::from_utf8(bytes).map_err(|_| {
        RuntimeError::new(format!(
            "本机配置文件不是有效的 UTF-8 文本（{}）",
            path.display()
        ))
    })?;
    let table: toml::Table = toml::from_str(&text).map_err(|err| {
        RuntimeError::new(format!(
            "解析本机配置文件失败（{}）：{}",
            path.display(),
            err.message()
        ))
    })?;
    let mut normalized = table.clone();
    if let Err(message) = migrate_legacy_http_config(&mut normalized) {
        return Err(RuntimeError::new(format!(
            "解析本机配置文件失败（{}）：{message}",
            path.display()
        )));
    }
    migrate_split_legacy_write_mirrors(&mut normalized);
    let mut settings: DesktopSettings = normalized.try_into().map_err(|err: toml::de::Error| {
        RuntimeError::new(format!(
            "解析本机配置文件失败（{}）：{}",
            path.display(),
            err.message()
        ))
    })?;
    // Legacy file-path TLS material is read into PEM when possible. Unreadable
    // paths stay in place for diagnostics; startup reports a readable error.
    migrate_loaded_https_tls_paths(&mut settings.https);
    settings.http.normalize_permissions();
    settings.https.normalize_permissions();
    Ok((settings, table))
}

/// Before explicit `permissions` existed, split `[http]` / `[https]` tables
/// used the optional `write_mode` and `write_enabled` pair. Preserve their
/// fail-closed migration rules: an older binary may have disabled writes by
/// changing only `write_enabled`, while very old files with only
/// `write_enabled=true` still mean read-write. Explicit permission lists are
/// authoritative and never rewritten here.
fn migrate_split_legacy_write_mirrors(table: &mut toml::Table) {
    for endpoint in ["http", "https"] {
        let Some(toml::Value::Table(settings)) = table.get_mut(endpoint) else {
            continue;
        };
        if settings.contains_key("permissions") {
            continue;
        }
        let mode = settings
            .get("write_mode")
            .and_then(toml::Value::as_str)
            .map(str::to_string);
        let write_enabled = settings.get("write_enabled").and_then(toml::Value::as_bool);
        let migrated_mode = match (mode.as_deref(), write_enabled) {
            (Some("read-write"), Some(false)) | (None, Some(false)) | (None, None) => {
                Some("read-only")
            }
            (None, Some(true)) => Some("read-write"),
            _ => None,
        };
        if let Some(migrated_mode) = migrated_mode {
            settings.insert(
                "write_mode".to_string(),
                toml::Value::String(migrated_mode.to_string()),
            );
        }
    }
}

/// Legacy keys that only existed on the old shared `[http]` table. They are
/// consumed during migration and removed from `[http]` on the next save.
const LEGACY_HTTP_KEYS: [&str; 10] = [
    "http_enabled",
    "https_enabled",
    "https_bind_addr",
    "https_port",
    "tls_cert_pem",
    "tls_key_pem",
    "tls_auto_generated",
    "tls_cert_path",
    "tls_key_path",
    "allow_remote_without_tls",
];

/// Shape of the previous shared `[http]` table (r28) and the older r27
/// single-listener table. Used only while migrating legacy files.
#[derive(Deserialize)]
#[serde(default)]
struct LegacyHttpSettings {
    enabled: bool,
    http_enabled: Option<bool>,
    https_enabled: Option<bool>,
    bind_addr: String,
    port: u16,
    https_bind_addr: Option<String>,
    https_port: Option<u16>,
    write_mode: Option<McpWriteMode>,
    write_enabled: Option<bool>,
    bearer_token: Option<String>,
    tls_cert_pem: Option<String>,
    tls_key_pem: Option<String>,
    tls_auto_generated: bool,
    tls_cert_path: Option<String>,
    tls_key_path: Option<String>,
}

impl Default for LegacyHttpSettings {
    fn default() -> Self {
        let http = HttpSettings::default();
        Self {
            enabled: false,
            http_enabled: None,
            https_enabled: None,
            bind_addr: http.bind_addr,
            port: http.port,
            https_bind_addr: None,
            https_port: None,
            write_mode: None,
            write_enabled: None,
            bearer_token: None,
            tls_cert_pem: None,
            tls_key_pem: None,
            tls_auto_generated: false,
            tls_cert_path: None,
            tls_key_path: None,
        }
    }
}

/// New documents always contain both `[http]` and `[https]`. An existing
/// `[http]` table without `[https]` therefore predates the split and is
/// migrated in memory before deserialization.
fn is_legacy_http_config(table: &toml::Table) -> bool {
    !table.contains_key("https") && matches!(table.get("http"), Some(toml::Value::Table(_)))
}

/// Normalize a legacy shared `[http]` table into the split `[http]` +
/// `[https]` shape before deserializing `DesktopSettings`. Unknown fields stay
/// on the original table (and therefore in `[http]`); the next save removes
/// the legacy keys.
fn migrate_legacy_http_config(table: &mut toml::Table) -> std::result::Result<(), String> {
    if !is_legacy_http_config(table) {
        return Ok(());
    }
    let old_http = match table.get("http") {
        Some(toml::Value::Table(http)) => http.clone(),
        _ => return Ok(()),
    };
    let legacy: LegacyHttpSettings = toml::Value::Table(old_http.clone())
        .try_into()
        .map_err(|err: toml::de::Error| err.message().to_string())?;

    let has_proto_flags = legacy.http_enabled.is_some() || legacy.https_enabled.is_some();
    let legacy_has_tls = [
        "tls_cert_path",
        "tls_key_path",
        "tls_cert_pem",
        "tls_key_pem",
    ]
    .iter()
    .any(|key| {
        old_http
            .get(*key)
            .and_then(toml::Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
    });
    let (http_enabled, https_enabled) = if has_proto_flags {
        (
            legacy.enabled && legacy.http_enabled.unwrap_or(false),
            legacy.enabled && legacy.https_enabled.unwrap_or(false),
        )
    } else if legacy.enabled {
        // r27 had a single listener: TLS material meant HTTPS, otherwise HTTP.
        (!legacy_has_tls, legacy_has_tls)
    } else {
        (false, false)
    };

    // The old shared mode is copied to both endpoints. An older binary can
    // turn writes off by rewriting only `write_enabled=false` while leaving a
    // stale `write_mode="read-write"` behind, so that pair fails closed to
    // read-only. Otherwise an explicit `write_mode` wins; without it, the
    // legacy boolean maps true => ReadWrite, false/absent => ReadOnly.
    let write_mode = match (legacy.write_mode, legacy.write_enabled) {
        (Some(McpWriteMode::ReadWrite), Some(false)) => McpWriteMode::ReadOnly,
        (Some(mode), _) => mode,
        (None, Some(true)) => McpWriteMode::ReadWrite,
        (None, _) => McpWriteMode::ReadOnly,
    };
    let mirror = write_mode == McpWriteMode::ReadWrite;
    let https_bind_addr = legacy
        .https_bind_addr
        .clone()
        .unwrap_or_else(|| legacy.bind_addr.clone());
    let https_port = legacy.https_port.unwrap_or(legacy.port);
    let mode_text = write_mode_str(write_mode).to_string();

    let mut http = old_http;
    for key in LEGACY_HTTP_KEYS {
        http.remove(key);
    }
    http.insert("enabled".to_string(), toml::Value::Boolean(http_enabled));
    http.insert(
        "bind_addr".to_string(),
        toml::Value::String(legacy.bind_addr),
    );
    http.insert(
        "port".to_string(),
        toml::Value::Integer(i64::from(legacy.port)),
    );
    http.insert(
        "write_mode".to_string(),
        toml::Value::String(mode_text.clone()),
    );
    http.insert("write_enabled".to_string(), toml::Value::Boolean(mirror));
    // The shared legacy table had no per-endpoint delete permission; never
    // inherit a hand-edited or newer key into migrated endpoints.
    http.insert("allow_delete".to_string(), toml::Value::Boolean(false));
    if let Some(token) = &legacy.bearer_token {
        http.insert(
            "bearer_token".to_string(),
            toml::Value::String(token.clone()),
        );
    }

    let mut https = toml::Table::new();
    https.insert("enabled".to_string(), toml::Value::Boolean(https_enabled));
    https.insert(
        "bind_addr".to_string(),
        toml::Value::String(https_bind_addr),
    );
    https.insert(
        "port".to_string(),
        toml::Value::Integer(i64::from(https_port)),
    );
    https.insert("write_mode".to_string(), toml::Value::String(mode_text));
    https.insert("write_enabled".to_string(), toml::Value::Boolean(mirror));
    https.insert("allow_delete".to_string(), toml::Value::Boolean(false));
    if let Some(token) = &legacy.bearer_token {
        https.insert(
            "bearer_token".to_string(),
            toml::Value::String(token.clone()),
        );
    }
    for (key, value) in [
        ("tls_cert_pem", legacy.tls_cert_pem),
        ("tls_key_pem", legacy.tls_key_pem),
        ("tls_cert_path", legacy.tls_cert_path),
        ("tls_key_path", legacy.tls_key_path),
    ] {
        if let Some(value) = value {
            https.insert(key.to_string(), toml::Value::String(value));
        }
    }
    if legacy.tls_auto_generated {
        https.insert("tls_auto_generated".to_string(), toml::Value::Boolean(true));
    }

    table.insert("http".to_string(), toml::Value::Table(http));
    table.insert("https".to_string(), toml::Value::Table(https));
    Ok(())
}

/// Read legacy file-path TLS material into PEM fields when possible, clearing
/// the paths. Unreadable paths remain for diagnostics (startup then reports a
/// readable error instead of silently discarding the configuration).
fn migrate_loaded_https_tls_paths(https: &mut HttpsSettings) {
    let (pem_cert, pem_key) = tls_pem(https);
    if pem_cert && pem_key {
        return;
    }
    let (path_cert, path_key) = tls_paths(https);
    if !(path_cert && path_key) {
        return;
    }
    let cert = https
        .tls_cert_path
        .as_deref()
        .and_then(|path| fs::read_to_string(Path::new(path.trim())).ok());
    let key = https
        .tls_key_path
        .as_deref()
        .and_then(|path| fs::read_to_string(Path::new(path.trim())).ok());
    if let (Some(cert), Some(key)) = (cert, key)
        && !cert.trim().is_empty()
        && !key.trim().is_empty()
    {
        https.tls_cert_pem = Some(cert);
        https.tls_key_pem = Some(key);
        https.tls_cert_path = None;
        https.tls_key_path = None;
    }
}

/// Atomically persist local desktop settings, preserving unknown fields from
/// `raw` and updating `raw` only after the write succeeded.
pub(crate) fn save_settings(
    config_dir: &Path,
    raw: &mut toml::Table,
    settings: &DesktopSettings,
) -> Result<()> {
    let path = config_dir.join(SETTINGS_FILE_NAME);
    let new_table = settings_to_table(settings);
    let mut merged = raw.clone();
    merge_known(&mut merged, &new_table, &SETTINGS_SCHEMA);
    remove_retired_ui_keys(&mut merged);
    remove_retired_http_keys(&mut merged);
    let text = toml::to_string_pretty(&merged)
        .map_err(|err| RuntimeError::new(format!("序列化本机设置失败：{err}")))?;
    atomic_write(&path, text.as_bytes(), true).map_err(|err| {
        RuntimeError::io(format!("写入本机配置文件失败（{}）", path.display()), &err)
    })?;
    *raw = merged;
    Ok(())
}

/// Keys that are no longer part of `UiSettings` but may still exist in older
/// `desktop-settings.toml` files. They are ignored on load; the next save drops
/// them instead of preserving them as unknown fields forever.
fn remove_retired_ui_keys(table: &mut toml::Table) {
    if let Some(toml::Value::Table(ui)) = table.get_mut("ui") {
        ui.remove("pinned_ids");
    }
}

fn remove_retired_http_keys(table: &mut toml::Table) {
    if let Some(toml::Value::Table(http)) = table.get_mut("http") {
        for key in LEGACY_HTTP_KEYS {
            http.remove(key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> tempfile::TempDir {
        tempfile::tempdir().expect("tempdir")
    }

    fn toml_permissions(value: &toml::Value) -> Vec<&str> {
        value
            .as_array()
            .expect("permission array")
            .iter()
            .map(|permission| permission.as_str().expect("permission string"))
            .collect()
    }

    #[test]
    fn debug_output_redacts_bearer_tokens_and_private_key() {
        let http_token = "debug-output-http-token-0123456789";
        let https_token = "debug-output-https-token-9876543210";
        let key = "SECRET-PRIVATE-KEY-BODY";
        let mut settings = DesktopSettings::default();
        settings.http.enabled = true;
        settings.http.bearer_token = Some(http_token.to_string());
        settings.https.enabled = true;
        settings.https.bearer_token = Some(https_token.to_string());
        settings.https.tls_cert_pem = Some("CERT".into());
        settings.https.tls_key_pem = Some(key.to_string());
        for rendered in [
            format!("{:?}", settings.http),
            format!("{:?}", settings.https),
            format!("{:?}", settings),
            format!("{settings:#?}"),
        ] {
            assert!(
                !rendered.contains(http_token),
                "HTTP token leaked: {rendered}"
            );
            assert!(
                !rendered.contains(https_token),
                "HTTPS token leaked: {rendered}"
            );
            assert!(!rendered.contains(key), "private key leaked: {rendered}");
            assert!(
                rendered.contains("<redacted>"),
                "missing marker: {rendered}"
            );
        }
    }

    #[test]
    fn defaults_and_new_schedule_contract() {
        let settings = DesktopSettings::default();
        assert!(!settings.http.enabled);
        assert_eq!(settings.http.bind_addr, "127.0.0.1");
        assert_eq!(settings.http.port, 8790);
        assert_eq!(settings.http.write_mode, McpWriteMode::ReadOnly);
        assert!(!settings.http.write_enabled);
        assert!(!settings.http.allow_delete);
        assert!(settings.http.permissions.is_none());
        assert_eq!(settings.http.effective_permissions(), McpPermissions::NONE);
        assert!(settings.http.bearer_token.is_none());
        assert!(!settings.https.enabled);
        assert_eq!(settings.https.bind_addr, "127.0.0.1");
        assert_eq!(settings.https.port, 8843);
        assert_eq!(settings.https.write_mode, McpWriteMode::ReadOnly);
        assert!(!settings.https.write_enabled);
        assert!(!settings.https.allow_delete);
        assert!(settings.https.permissions.is_none());
        assert_eq!(settings.https.effective_permissions(), McpPermissions::NONE);
        assert!(settings.https.bearer_token.is_none());
        assert!(settings.https.tls_cert_pem.is_none());
        assert!(settings.https.tls_key_pem.is_none());
        assert!(!settings.https.tls_auto_generated);
        assert!(settings.https.tls_cert_path.is_none());
        assert!(settings.https.tls_key_path.is_none());
        assert_eq!(
            settings.background.patrol.schedule,
            PatrolSchedule::Cron {
                expression: "30 9 * * *".into()
            }
        );
        assert_eq!(settings.background.patrol.scope, PatrolScope::default());
        assert!(settings.background.in_app_notifications);
        assert_eq!(settings.ui.theme, "light");
        assert_eq!(settings.ui.graph_max_nodes, 200);
        assert!(format!("{:?}", settings.http).contains("allow_delete"));
        assert!(format!("{:?}", settings.https).contains("allow_delete"));
        assert!(format!("{:?}", settings.http).contains("permissions"));
        assert!(format!("{:?}", settings.https).contains("permissions"));
    }

    #[test]
    fn legacy_delete_migration_and_independent_permissions_roundtrip() {
        let defaults = DesktopSettings::default();
        assert!(!defaults.http.allow_delete);
        assert!(!defaults.https.allow_delete);
        assert_eq!(defaults.http.effective_permissions(), McpPermissions::NONE);

        // JSON without the explicit list still uses the legacy tier; delete
        // stays off because the old opt-in defaults to false.
        let parsed_http: HttpSettings =
            serde_json::from_str(r#"{"write_mode":"read-write"}"#).unwrap();
        let parsed_https: HttpsSettings =
            serde_json::from_str(r#"{"write_mode":"read-write"}"#).unwrap();
        assert!(!parsed_http.allow_delete);
        assert!(!parsed_https.allow_delete);
        assert_eq!(
            parsed_http.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            parsed_https.effective_permissions(),
            McpPermissions::new(true, true, false)
        );

        // Older split files without `permissions` normalize in memory but are
        // not rewritten until the next save.
        let dir = temp_dir();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(
            &path,
            "[http]\nenabled = false\nwrite_mode = \"read-write\"\n[https]\nenabled = false\nwrite_mode = \"read-write\"\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert!(!settings.http.allow_delete);
        assert!(!settings.https.allow_delete);
        assert_eq!(
            settings.http.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            settings.https.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            settings.http.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert_eq!(
            settings.https.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert!(validate_settings(&settings).is_ok());
        assert!(raw["http"].get("permissions").is_none());
        assert!(raw["https"].get("permissions").is_none());
        assert!(raw["http"].get("allow_delete").is_none());
        assert!(raw["https"].get("allow_delete").is_none());

        // Explicit independent permissions persist as canonical lists and
        // conservative legacy mirrors, including partial sets that the legacy
        // tier could not express.
        settings
            .http
            .set_permissions(McpPermissions::new(false, true, true));
        settings
            .https
            .set_permissions(McpPermissions::new(false, false, true));
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("permissions ="), "{text}");
        assert_eq!(
            toml_permissions(&raw["http"]["permissions"]),
            vec!["modify", "delete"]
        );
        assert_eq!(
            toml_permissions(&raw["https"]["permissions"]),
            vec!["delete"]
        );
        assert_eq!(raw["http"]["write_mode"].as_str(), Some("read-only"));
        assert_eq!(raw["http"]["write_enabled"].as_bool(), Some(false));
        assert_eq!(raw["http"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(raw["https"]["write_mode"].as_str(), Some("read-only"));
        assert_eq!(raw["https"]["allow_delete"].as_bool(), Some(false));
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded, settings);
        assert_eq!(
            reloaded.http.effective_permissions(),
            McpPermissions::new(false, true, true)
        );
        assert_eq!(
            reloaded.https.effective_permissions(),
            McpPermissions::new(false, false, true)
        );

        // Unchecking create does not uncheck modify or delete, on the other
        // endpoint, or in backend persistence.
        let mut toggled = reloaded;
        toggled
            .http
            .set_permissions(McpPermissions::new(true, true, true));
        save_settings(dir.path(), &mut raw, &toggled).unwrap();
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(
            reloaded.http.effective_permissions(),
            McpPermissions::new(true, true, true)
        );
        assert_eq!(
            reloaded.https.effective_permissions(),
            McpPermissions::new(false, false, true)
        );
        toggled
            .http
            .set_permissions(McpPermissions::new(false, true, true));
        save_settings(dir.path(), &mut raw, &toggled).unwrap();
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(
            reloaded.http.effective_permissions(),
            McpPermissions::new(false, true, true)
        );
        assert_eq!(
            reloaded.https.effective_permissions(),
            McpPermissions::new(false, false, true),
            "the other endpoint's permissions must remain untouched"
        );
        assert_eq!(raw["http"]["write_mode"].as_str(), Some("read-only"));
        assert_eq!(raw["http"]["allow_delete"].as_bool(), Some(false));
    }

    #[test]
    fn legacy_delete_is_dropped_outside_read_write_without_linking_permissions() {
        let dir = temp_dir();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(
            &path,
            "[http]\nwrite_mode = \"read-only\"\nallow_delete = true\n[https]\nwrite_mode = \"create-only\"\nallow_delete = true\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert_eq!(settings.http.effective_permissions(), McpPermissions::NONE);
        assert_eq!(
            settings.https.effective_permissions(),
            McpPermissions::new(true, false, false)
        );
        assert_eq!(settings.http.permissions, Some(Vec::new()));
        assert_eq!(
            settings.https.permissions,
            Some(vec![McpPermission::Create])
        );
        assert!(!settings.http.allow_delete && !settings.https.allow_delete);
        assert_eq!(settings.http.write_mode, McpWriteMode::ReadOnly);
        assert_eq!(settings.https.write_mode, McpWriteMode::CreateOnly);
        assert!(
            raw["http"]
                .get("allow_delete")
                .and_then(toml::Value::as_bool)
                == Some(true),
            "loading alone must not rewrite the document"
        );
        assert!(raw["http"].get("permissions").is_none());

        // Saving the normalized migration ignores stale allow_delete mutations
        // and writes canonical lists plus conservative mirrors.
        settings.http.allow_delete = true;
        settings.https.allow_delete = true;
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        assert_eq!(
            toml_permissions(&raw["http"]["permissions"]),
            Vec::<&str>::new()
        );
        assert_eq!(
            toml_permissions(&raw["https"]["permissions"]),
            vec!["create"]
        );
        assert_eq!(raw["http"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(raw["https"]["allow_delete"].as_bool(), Some(false));
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded.http.effective_permissions(), McpPermissions::NONE);
        assert_eq!(
            reloaded.https.effective_permissions(),
            McpPermissions::new(true, false, false)
        );
        assert!(!reloaded.http.allow_delete && !reloaded.https.allow_delete);

        // Legacy structs without the explicit list migrate fail-closed: delete
        // is only honored in read-write, and create-only is only create.
        for mode in [McpWriteMode::ReadOnly, McpWriteMode::CreateOnly] {
            let mut http = HttpSettings {
                write_mode: mode,
                write_enabled: true,
                allow_delete: true,
                ..HttpSettings::default()
            };
            http.normalize_permissions();
            assert!(!http.allow_delete, "{mode:?}");
            assert!(!http.write_enabled, "{mode:?}");
            assert_eq!(
                http.effective_permissions(),
                McpPermissions::from_legacy(mode, false),
                "{mode:?}"
            );
            let mut https = HttpsSettings {
                write_mode: mode,
                write_enabled: true,
                allow_delete: true,
                ..HttpsSettings::default()
            };
            https.normalize_permissions();
            assert!(!https.allow_delete, "{mode:?}");
            assert!(!https.write_enabled, "{mode:?}");
            assert_eq!(
                https.effective_permissions(),
                McpPermissions::from_legacy(mode, false),
                "{mode:?}"
            );
        }

        // read-write honors delete only when the legacy opt-in is true.
        let mut http = HttpSettings {
            write_mode: McpWriteMode::ReadWrite,
            write_enabled: false,
            allow_delete: true,
            ..HttpSettings::default()
        };
        http.normalize_permissions();
        assert!(http.allow_delete);
        assert!(http.write_enabled);
        assert_eq!(
            http.effective_permissions(),
            McpPermissions::new(true, true, true)
        );
        let mut https = HttpsSettings {
            write_mode: McpWriteMode::ReadWrite,
            write_enabled: false,
            allow_delete: true,
            ..HttpsSettings::default()
        };
        https.normalize_permissions();
        assert!(https.allow_delete);
        assert!(https.write_enabled);
        assert_eq!(
            https.effective_permissions(),
            McpPermissions::new(true, true, true)
        );

        let mut http_without_delete = HttpSettings {
            write_mode: McpWriteMode::ReadWrite,
            write_enabled: true,
            allow_delete: false,
            ..HttpSettings::default()
        };
        http_without_delete.normalize_permissions();
        assert_eq!(
            http_without_delete.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            http_without_delete.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert!(!http_without_delete.allow_delete);

        // An explicit list is authoritative and survives read-only mirrors:
        // delete-only and modify-only are neither cleared nor linked.
        let mut explicit_http = HttpSettings::default();
        explicit_http.set_permissions(McpPermissions::new(false, false, true));
        assert_eq!(explicit_http.write_mode, McpWriteMode::ReadOnly);
        explicit_http.normalize_permissions();
        assert_eq!(
            explicit_http.effective_permissions(),
            McpPermissions::new(false, false, true)
        );
        assert_eq!(explicit_http.permissions, Some(vec![McpPermission::Delete]));
        assert_eq!(explicit_http.write_mode, McpWriteMode::ReadOnly);
        assert!(!explicit_http.allow_delete);
        assert!(!explicit_http.write_enabled);

        let mut explicit_https = HttpsSettings::default();
        explicit_https.set_permissions(McpPermissions::new(false, true, false));
        explicit_https.normalize_permissions();
        assert_eq!(
            explicit_https.effective_permissions(),
            McpPermissions::new(false, true, false)
        );
        assert_eq!(
            explicit_https.permissions,
            Some(vec![McpPermission::Modify])
        );
        assert_eq!(explicit_https.write_mode, McpWriteMode::ReadOnly);
        assert!(!explicit_https.allow_delete);

        // The legacy helper remains available for old callers/tests.
        let mut legacy = HttpSettings {
            write_mode: McpWriteMode::CreateOnly,
            write_enabled: true,
            allow_delete: false,
            ..HttpSettings::default()
        };
        legacy.normalize_write_enabled();
        assert!(!legacy.write_enabled);
    }

    #[test]
    fn all_independent_permission_combinations_roundtrip_without_linking() {
        let cases = [
            McpPermissions::NONE,
            McpPermissions::new(true, false, false),
            McpPermissions::new(false, true, false),
            McpPermissions::new(false, false, true),
            McpPermissions::new(true, true, false),
            McpPermissions::new(true, false, true),
            McpPermissions::new(false, true, true),
            McpPermissions::new(true, true, true),
        ];
        let dir = temp_dir();
        for permissions in cases {
            let mut settings = DesktopSettings::default();
            settings.http.set_permissions(permissions);
            settings.https.set_permissions(permissions);
            let mut raw = toml::Table::new();
            save_settings(dir.path(), &mut raw, &settings).unwrap();
            let expected: Vec<&str> = permissions
                .to_vec()
                .into_iter()
                .map(McpPermission::as_str)
                .collect();
            assert_eq!(
                toml_permissions(&raw["http"]["permissions"]),
                expected,
                "HTTP permissions for {permissions:?}"
            );
            assert_eq!(
                toml_permissions(&raw["https"]["permissions"]),
                expected,
                "HTTPS permissions for {permissions:?}"
            );
            let (mode, allow_delete) = permissions.legacy_mirror();
            for endpoint in ["http", "https"] {
                assert_eq!(
                    raw[endpoint]["write_mode"].as_str(),
                    Some(write_mode_str(mode)),
                    "{endpoint} mirror for {permissions:?}"
                );
                assert_eq!(
                    raw[endpoint]["write_enabled"].as_bool(),
                    Some(mode == McpWriteMode::ReadWrite),
                    "{endpoint} mirror for {permissions:?}"
                );
                assert_eq!(
                    raw[endpoint]["allow_delete"].as_bool(),
                    Some(allow_delete),
                    "{endpoint} mirror for {permissions:?}"
                );
            }
            let (reloaded, _) = load_settings(dir.path()).unwrap();
            assert_eq!(reloaded, settings, "{permissions:?}");
            assert_eq!(reloaded.http.effective_permissions(), permissions);
            assert_eq!(reloaded.https.effective_permissions(), permissions);
        }
    }

    #[test]
    fn graph_max_nodes_contract_defaults_and_bounds() {
        assert_eq!(GRAPH_MAX_NODES_DEFAULT, 200);
        assert_eq!(GRAPH_MAX_NODES_MIN, 1);
        assert_eq!(GRAPH_MAX_NODES_MAX, 5000);
        for value in [1u16, 200, 5000] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.graph_max_nodes = value;
            assert!(
                validate_settings(&candidate).is_ok(),
                "graph_max_nodes={value} must be accepted"
            );
        }
        for value in [0u16, 5001, u16::MAX] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.graph_max_nodes = value;
            let err = validate_settings(&candidate).unwrap_err().to_string();
            assert!(err.contains("图谱"), "{err}");
            assert!(err.contains("1–5000"), "{err}");
            assert!(err.contains(&format!("当前值为 {value}")), "{err}");
        }
    }

    #[test]
    fn graph_mode_defaults_validates_and_writes_on_next_save() {
        assert_eq!(DesktopSettings::default().ui.graph_mode, "classic");
        for value in ["classic", "wander"] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.graph_mode = value.to_string();
            assert!(
                validate_settings(&candidate).is_ok(),
                "graph_mode={value} must be accepted"
            );
        }
        let mut invalid = DesktopSettings::default();
        invalid.ui.graph_mode = "circle".into();
        let err = validate_settings(&invalid).unwrap_err().to_string();
        assert!(err.contains("图谱模式"), "{err}");
        assert!(err.contains("circle"), "{err}");

        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[ui]\ncustom_ui = \"keep\"\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert_eq!(settings.ui.graph_mode, "classic");
        assert!(raw["ui"].get("graph_mode").is_none());
        settings.ui.graph_mode = "wander".into();
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains("graph_mode = \"wander\""), "{text}");
        assert!(text.contains("custom_ui = \"keep\""), "{text}");
        let (reloaded, raw) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded, settings);
        assert_eq!(raw["ui"]["graph_mode"].as_str(), Some("wander"));
    }

    #[test]
    fn legacy_ui_section_without_graph_max_nodes_loads_200_and_next_save_writes_it() {
        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[ui]\ngraph_layout = \"grid\"\ncustom_ui = \"keep\"\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert_eq!(settings.ui.graph_layout, "grid");
        assert_eq!(settings.ui.graph_max_nodes, 200);
        assert!(validate_settings(&settings).is_ok());
        assert!(
            raw["ui"].get("graph_max_nodes").is_none(),
            "missing key stays absent until the next save"
        );

        settings.ui.graph_max_nodes = 5000;
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(dir.path().join(SETTINGS_FILE_NAME)).unwrap();
        assert!(text.contains("graph_max_nodes = 5000"), "{text}");
        assert!(text.contains("custom_ui = \"keep\""), "{text}");
        let (reloaded, raw) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded, settings);
        assert_eq!(raw["ui"]["graph_max_nodes"].as_integer(), Some(5000));
    }

    #[test]
    fn schedule_serialization_roundtrip_supports_cron_and_legacy() {
        let cron = PatrolSchedule::Cron {
            expression: "*/15 * * * *".into(),
        };
        let text = toml::to_string(&PatrolSettings {
            schedule: cron.clone(),
            ..PatrolSettings::default()
        })
        .unwrap();
        assert!(text.contains("kind = \"cron\""), "{text}");
        let parsed: PatrolSettings = toml::from_str(&text).unwrap();
        assert_eq!(parsed.schedule, cron);
        let daily = PatrolSchedule::Daily { hour: 7, minute: 5 };
        let parsed: PatrolSchedule =
            toml::from_str("kind = \"daily\"\nhour = 7\nminute = 5\n").unwrap();
        assert_eq!(parsed, daily);
        let interval = PatrolSchedule::Interval { minutes: 15 };
        let parsed: PatrolSchedule = toml::from_str("kind = \"interval\"\nminutes = 15\n").unwrap();
        assert_eq!(parsed, interval);
    }

    #[test]
    fn new_structure_roundtrip_preserves_unknown_fields_and_splits_tables() {
        let dir = temp_dir();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(
            &path,
            "custom_top = 1\n[http]\nenabled = false\nunknown_http = \"keep\"\n[https]\nenabled = false\nunknown_https = \"keep-https\"\n[ui]\npinned_ids = [\"old\"]\ncustom_ui = 2\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert!(!settings.http.enabled);
        assert!(!settings.https.enabled);
        assert_eq!(raw["http"]["unknown_http"].as_str(), Some("keep"));
        assert_eq!(raw["https"]["unknown_https"].as_str(), Some("keep-https"));
        settings.http.enabled = true;
        settings.http.port = 8800;
        settings.http.bearer_token = Some("token-value-1".into());
        settings
            .http
            .set_permissions(McpPermissions::new(true, false, false));
        settings.https.port = 8844;
        settings.https.bearer_token = Some("token-value-2".into());
        settings
            .https
            .set_permissions(McpPermissions::new(true, true, true));
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let (loaded, raw) = load_settings(dir.path()).unwrap();
        assert_eq!(loaded, settings);
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains("pinned_ids"), "{text}");
        assert!(text.contains("custom_top = 1"), "{text}");
        assert!(text.contains("custom_ui = 2"), "{text}");
        assert!(text.contains("unknown_http = \"keep\""), "{text}");
        assert!(text.contains("unknown_https = \"keep-https\""), "{text}");
        assert!(text.contains("[http]"), "{text}");
        assert!(text.contains("[https]"), "{text}");
        assert_eq!(raw["http"]["unknown_http"].as_str(), Some("keep"));
        assert_eq!(raw["https"]["unknown_https"].as_str(), Some("keep-https"));
        assert_eq!(raw["http"]["write_mode"].as_str(), Some("create-only"));
        assert_eq!(raw["http"]["write_enabled"].as_bool(), Some(false));
        assert_eq!(raw["http"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(
            toml_permissions(&raw["http"]["permissions"]),
            vec!["create"]
        );
        assert_eq!(raw["https"]["write_mode"].as_str(), Some("read-write"));
        assert_eq!(raw["https"]["write_enabled"].as_bool(), Some(true));
        assert_eq!(raw["https"]["allow_delete"].as_bool(), Some(true));
        assert_eq!(
            toml_permissions(&raw["https"]["permissions"]),
            vec!["create", "modify", "delete"]
        );
        assert_eq!(raw["https"]["port"].as_integer(), Some(8844));
        assert!(
            raw["http"].get("http_enabled").is_none()
                && raw["http"].get("https_bind_addr").is_none()
                && raw["http"].get("tls_cert_pem").is_none()
        );

        // `allow_remote_without_tls` and other retired keys are dropped on save
        // while unknown fields survive.
        let dir2 = temp_dir();
        let path2 = dir2.path().join(SETTINGS_FILE_NAME);
        fs::write(
            &path2,
            "deep = { nested = 1 }\n[http]\nenabled = false\nallow_remote_without_tls = true\nunknown_http = \"keep\"\n",
        )
        .unwrap();
        let (settings, mut raw) = load_settings(dir2.path()).unwrap();
        assert!(!settings.http.enabled);
        save_settings(dir2.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(&path2).unwrap();
        assert!(!text.contains("allow_remote_without_tls"), "{text}");
        assert!(!text.contains("http_enabled"), "{text}");
        assert!(text.contains("unknown_http = \"keep\""), "{text}");
        assert_eq!(raw["http"].get("allow_remote_without_tls"), None);
        assert_eq!(raw["deep"]["nested"].as_integer(), Some(1));
    }

    #[test]
    fn legacy_r27_http_config_migrates_to_split_endpoints_without_changing_behavior() {
        let dir = temp_dir();
        let cert_path = dir.path().join("legacy-cert.pem");
        let key_path = dir.path().join("legacy-key.pem");
        fs::write(
            &cert_path,
            "-----BEGIN CERTIFICATE-----\nLEGACY\n-----END CERTIFICATE-----",
        )
        .unwrap();
        fs::write(
            &key_path,
            "-----BEGIN PRIVATE KEY-----\nLEGACY-KEY\n-----END PRIVATE KEY-----",
        )
        .unwrap();
        let legacy = format!(
            "[http]\nenabled = true\nbind_addr = \"0.0.0.0\"\nport = 9443\nwrite_enabled = true\nbearer_token = \"legacy-token\"\ntls_cert_path = {:?}\ntls_key_path = {:?}\nallow_remote_without_tls = false\n",
            cert_path.to_string_lossy(),
            key_path.to_string_lossy()
        );
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(&path, legacy).unwrap();
        let (settings, mut raw) = load_settings(dir.path()).unwrap();
        assert!(!settings.http.enabled);
        assert_eq!(settings.http.bind_addr, "0.0.0.0");
        assert_eq!(settings.http.port, 9443);
        assert_eq!(settings.http.bearer_token.as_deref(), Some("legacy-token"));
        assert_eq!(settings.http.write_mode, McpWriteMode::ReadWrite);
        assert!(settings.http.write_enabled);
        assert_eq!(
            settings.http.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            settings.http.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert!(settings.https.enabled);
        assert_eq!(settings.https.bind_addr, "0.0.0.0");
        assert_eq!(settings.https.port, 9443);
        assert_eq!(settings.https.bearer_token.as_deref(), Some("legacy-token"));
        assert_eq!(settings.https.write_mode, McpWriteMode::ReadWrite);
        assert!(settings.https.write_enabled);
        assert_eq!(
            settings.https.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            settings.https.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert!(
            settings
                .https
                .tls_cert_pem
                .as_deref()
                .unwrap()
                .contains("LEGACY")
        );
        assert!(
            settings
                .https
                .tls_key_pem
                .as_deref()
                .unwrap()
                .contains("LEGACY-KEY")
        );
        assert!(settings.https.tls_cert_path.is_none());
        assert!(settings.https.tls_key_path.is_none());
        assert!(!settings.https.tls_auto_generated);
        // Loading alone never rewrites the legacy file.
        let on_disk = fs::read_to_string(&path).unwrap();
        assert!(on_disk.contains("write_enabled = true"));
        assert!(!on_disk.contains("[https]"));
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("[https]"), "{text}");
        assert!(!text.contains("https_enabled"), "{text}");
        assert!(!text.contains("tls_cert_path"), "{text}");
        assert!(!text.contains("allow_remote_without_tls"), "{text}");
        assert_eq!(raw["https"]["enabled"].as_bool(), Some(true));
        assert_eq!(raw["http"]["enabled"].as_bool(), Some(false));
        assert_eq!(raw["https"]["port"].as_integer(), Some(9443));
        assert!(
            raw["https"]["tls_cert_pem"]
                .as_str()
                .unwrap()
                .contains("LEGACY")
        );
        assert_eq!(raw["https"]["write_mode"].as_str(), Some("read-write"));
        assert_eq!(raw["https"]["write_enabled"].as_bool(), Some(true));
        assert_eq!(raw["http"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(raw["https"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(
            toml_permissions(&raw["http"]["permissions"]),
            vec!["create", "modify"]
        );
        assert_eq!(
            toml_permissions(&raw["https"]["permissions"]),
            vec!["create", "modify"]
        );
        assert!(raw["http"].get("tls_cert_pem").is_none());
        assert!(raw["http"].get("tls_cert_path").is_none());
        assert!(raw["http"].get("https_enabled").is_none());
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded, settings);

        // Legacy plain HTTP maps to the HTTP endpoint.
        let plain_dir = temp_dir();
        fs::write(
            plain_dir.path().join(SETTINGS_FILE_NAME),
            "[http]\nenabled = true\nbind_addr = \"127.0.0.1\"\nport = 8791\nbearer_token = \"token\"\n",
        )
        .unwrap();
        let (plain, _) = load_settings(plain_dir.path()).unwrap();
        assert!(plain.http.enabled);
        assert!(!plain.https.enabled);
        assert_eq!(plain.http.bind_addr, "127.0.0.1");
        assert_eq!(plain.http.port, 8791);
        assert_eq!(plain.https.bind_addr, "127.0.0.1");
        assert_eq!(plain.https.port, 8791);
        assert_eq!(plain.http.write_mode, McpWriteMode::ReadOnly);
        assert!(!plain.http.write_enabled);
        assert_eq!(plain.https.write_mode, McpWriteMode::ReadOnly);
        assert_eq!(plain.http.effective_permissions(), McpPermissions::NONE);
        assert_eq!(plain.https.effective_permissions(), McpPermissions::NONE);
        assert_eq!(plain.http.permissions, Some(Vec::new()));
        assert_eq!(plain.https.permissions, Some(Vec::new()));
        assert_eq!(plain.http.bearer_token.as_deref(), Some("token"));
        assert_eq!(plain.https.bearer_token.as_deref(), Some("token"));
    }

    #[test]
    fn legacy_r28_shared_config_migrates_to_independent_endpoints() {
        let dir = temp_dir();
        let fixture = "[http]\nenabled = true\nhttp_enabled = true\nhttps_enabled = true\nbind_addr = \"127.0.0.1\"\nport = 8790\nhttps_bind_addr = \"0.0.0.0\"\nhttps_port = 8844\nwrite_mode = \"create-only\"\nwrite_enabled = false\nallow_delete = true\nbearer_token = \"shared-token\"\ntls_cert_pem = \"CERT\"\ntls_key_pem = \"KEY\"\ntls_auto_generated = true\n";
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(&path, fixture).unwrap();
        let (settings, mut raw) = load_settings(dir.path()).unwrap();
        assert!(settings.http.enabled && settings.https.enabled);
        assert_eq!(settings.http.bind_addr, "127.0.0.1");
        assert_eq!(settings.http.port, 8790);
        assert_eq!(settings.https.bind_addr, "0.0.0.0");
        assert_eq!(settings.https.port, 8844);
        assert_eq!(settings.http.write_mode, McpWriteMode::CreateOnly);
        assert_eq!(settings.https.write_mode, McpWriteMode::CreateOnly);
        assert!(!settings.http.write_enabled && !settings.https.write_enabled);
        assert!(
            !settings.http.allow_delete && !settings.https.allow_delete,
            "legacy shared migration must not inherit allow_delete"
        );
        assert_eq!(
            settings.http.effective_permissions(),
            McpPermissions::new(true, false, false)
        );
        assert_eq!(
            settings.https.effective_permissions(),
            McpPermissions::new(true, false, false)
        );
        assert_eq!(settings.http.permissions, Some(vec![McpPermission::Create]));
        assert_eq!(
            settings.https.permissions,
            Some(vec![McpPermission::Create])
        );
        assert_eq!(settings.http.bearer_token.as_deref(), Some("shared-token"));
        assert_eq!(settings.https.bearer_token.as_deref(), Some("shared-token"));
        assert_eq!(settings.https.tls_cert_pem.as_deref(), Some("CERT"));
        assert_eq!(settings.https.tls_key_pem.as_deref(), Some("KEY"));
        assert!(settings.https.tls_auto_generated);
        // Loading alone never rewrites the legacy file.
        assert_eq!(fs::read_to_string(&path).unwrap(), fixture);
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            text.contains("[http]") && text.contains("[https]"),
            "{text}"
        );
        for legacy in [
            "http_enabled",
            "https_enabled",
            "https_bind_addr",
            "https_port",
            "tls_cert_pem",
            "tls_key_pem",
            "tls_auto_generated",
            "tls_cert_path",
            "tls_key_path",
            "allow_remote_without_tls",
        ] {
            assert!(
                raw["http"].get(legacy).is_none(),
                "legacy http key {legacy} survived"
            );
        }
        assert_eq!(raw["http"]["enabled"].as_bool(), Some(true));
        assert_eq!(raw["https"]["enabled"].as_bool(), Some(true));
        assert_eq!(raw["https"]["tls_cert_pem"].as_str(), Some("CERT"));
        assert_eq!(raw["https"]["write_mode"].as_str(), Some("create-only"));
        assert_eq!(raw["https"]["write_enabled"].as_bool(), Some(false));
        assert_eq!(raw["http"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(raw["https"]["allow_delete"].as_bool(), Some(false));
        assert_eq!(
            toml_permissions(&raw["http"]["permissions"]),
            vec!["create"]
        );
        assert_eq!(
            toml_permissions(&raw["https"]["permissions"]),
            vec!["create"]
        );
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded, settings);

        // Master switch off disables both endpoints while retaining copied
        // token, mode and TLS fields.
        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[http]\nenabled = false\nhttp_enabled = true\nhttps_enabled = true\nwrite_mode = \"read-write\"\nwrite_enabled = true\nbearer_token = \"kept-token\"\ntls_cert_pem = \"CERT\"\ntls_key_pem = \"KEY\"\n",
        )
        .unwrap();
        let (off, _) = load_settings(dir.path()).unwrap();
        assert!(!off.http.enabled && !off.https.enabled);
        assert_eq!(off.http.bearer_token.as_deref(), Some("kept-token"));
        assert_eq!(off.https.bearer_token.as_deref(), Some("kept-token"));
        assert_eq!(off.http.write_mode, McpWriteMode::ReadWrite);
        assert_eq!(off.https.write_mode, McpWriteMode::ReadWrite);
        assert!(off.http.write_enabled && off.https.write_enabled);
        assert_eq!(
            off.http.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            off.https.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            off.http.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert_eq!(
            off.https.permissions,
            Some(vec![McpPermission::Create, McpPermission::Modify])
        );
        assert_eq!(off.https.tls_cert_pem.as_deref(), Some("CERT"));

        // Only HTTP enabled: HTTPS stays disabled but retains its own port
        // and the copied shared fields.
        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[http]\nenabled = true\nhttp_enabled = true\nhttps_enabled = false\nbind_addr = \"127.0.0.1\"\nport = 8790\nhttps_bind_addr = \"127.0.0.1\"\nhttps_port = 8843\nwrite_mode = \"read-only\"\nbearer_token = \"shared-token\"\n",
        )
        .unwrap();
        let (only_http, _) = load_settings(dir.path()).unwrap();
        assert!(only_http.http.enabled && !only_http.https.enabled);
        assert_eq!(only_http.http.effective_permissions(), McpPermissions::NONE);
        assert_eq!(
            only_http.https.effective_permissions(),
            McpPermissions::NONE
        );
        assert_eq!(only_http.http.port, 8790);
        assert_eq!(only_http.https.port, 8843);
        assert_eq!(only_http.http.bearer_token.as_deref(), Some("shared-token"));
        assert_eq!(
            only_http.https.bearer_token.as_deref(),
            Some("shared-token")
        );

        // Only HTTPS enabled: HTTP stays disabled, HTTPS uses its old fields.
        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[http]\nenabled = true\nhttp_enabled = false\nhttps_enabled = true\nbind_addr = \"127.0.0.1\"\nport = 8790\nhttps_bind_addr = \"0.0.0.0\"\nhttps_port = 8443\nwrite_enabled = true\nbearer_token = \"shared-token\"\ntls_cert_pem = \"CERT\"\ntls_key_pem = \"KEY\"\n",
        )
        .unwrap();
        let (only_https, _) = load_settings(dir.path()).unwrap();
        assert!(!only_https.http.enabled && only_https.https.enabled);
        assert_eq!(only_https.http.port, 8790);
        assert_eq!(only_https.https.bind_addr, "0.0.0.0");
        assert_eq!(only_https.https.port, 8443);
        assert_eq!(
            only_https.http.bearer_token.as_deref(),
            Some("shared-token")
        );
        assert_eq!(
            only_https.https.bearer_token.as_deref(),
            Some("shared-token")
        );
        assert_eq!(only_https.http.write_mode, McpWriteMode::ReadWrite);
        assert_eq!(only_https.https.write_mode, McpWriteMode::ReadWrite);
        assert!(only_https.http.write_enabled && only_https.https.write_enabled);
        assert_eq!(
            only_https.http.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
        assert_eq!(
            only_https.https.effective_permissions(),
            McpPermissions::new(true, true, false)
        );
    }

    #[test]
    fn legacy_write_mode_conflict_migrates_conservatively_and_saves_normalized_mirrors() {
        let cases = [
            ("[http]\nwrite_enabled = true\n", McpWriteMode::ReadWrite),
            ("[http]\nwrite_enabled = false\n", McpWriteMode::ReadOnly),
            ("[http]\nenabled = false\n", McpWriteMode::ReadOnly),
            (
                "[http]\nwrite_mode = \"create-only\"\nwrite_enabled = true\n",
                McpWriteMode::CreateOnly,
            ),
            (
                "[http]\nwrite_mode = \"create-only\"\nwrite_enabled = false\n",
                McpWriteMode::CreateOnly,
            ),
            (
                "[http]\nwrite_mode = \"read-only\"\nwrite_enabled = true\n",
                McpWriteMode::ReadOnly,
            ),
            (
                "[http]\nwrite_mode = \"read-write\"\nwrite_enabled = true\n",
                McpWriteMode::ReadWrite,
            ),
            // Older binaries can turn writes off by rewriting only
            // write_enabled=false while leaving write_mode="read-write".
            (
                "[http]\nwrite_mode = \"read-write\"\nwrite_enabled = false\n",
                McpWriteMode::ReadOnly,
            ),
        ];
        for (source, expected) in cases {
            let dir = temp_dir();
            let path = dir.path().join(SETTINGS_FILE_NAME);
            fs::write(&path, source).unwrap();
            let (settings, mut raw) = load_settings(dir.path()).unwrap();
            let mirror = expected == McpWriteMode::ReadWrite;
            let expected_permissions = match expected {
                McpWriteMode::ReadOnly => Vec::new(),
                McpWriteMode::CreateOnly => vec!["create"],
                McpWriteMode::ReadWrite => vec!["create", "modify"],
            };
            let permission_set = McpPermissions::from_legacy(expected, false);
            assert_eq!(settings.http.write_mode, expected, "{source}");
            assert_eq!(settings.https.write_mode, expected, "{source}");
            assert_eq!(settings.http.write_enabled, mirror, "{source}");
            assert_eq!(settings.https.write_enabled, mirror, "{source}");
            assert_eq!(
                settings.http.effective_permissions(),
                permission_set,
                "{source}"
            );
            assert_eq!(
                settings.https.effective_permissions(),
                permission_set,
                "{source}"
            );
            assert_eq!(
                settings.http.permissions,
                Some(permission_set.to_vec()),
                "{source}"
            );
            assert_eq!(
                settings.https.permissions,
                Some(permission_set.to_vec()),
                "{source}"
            );
            let original: toml::Table = toml::from_str(source).unwrap();
            assert_eq!(
                raw, original,
                "loading must not rewrite the legacy document"
            );
            save_settings(dir.path(), &mut raw, &settings).unwrap();
            let text = fs::read_to_string(&path).unwrap();
            let mode_text = match expected {
                McpWriteMode::ReadOnly => "read-only",
                McpWriteMode::CreateOnly => "create-only",
                McpWriteMode::ReadWrite => "read-write",
            };
            for table in [&raw["http"], &raw["https"]] {
                assert_eq!(table["write_mode"].as_str(), Some(mode_text), "{text}");
                assert_eq!(table["write_enabled"].as_bool(), Some(mirror), "{text}");
                assert_eq!(table["allow_delete"].as_bool(), Some(false), "{text}");
                assert_eq!(
                    toml_permissions(&table["permissions"]),
                    expected_permissions,
                    "{text}"
                );
            }
            let (reloaded, _) = load_settings(dir.path()).unwrap();
            assert_eq!(reloaded, settings, "{source}");
        }

        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[http]\nwrite_mode = \"write-all\"\n",
        )
        .unwrap();
        let err = load_settings(dir.path()).unwrap_err().to_string();
        assert!(err.contains("解析本机配置文件失败"), "{err}");
    }

    #[test]
    fn json_serialization_uses_independent_endpoint_shapes_and_normalizes_mirrors() {
        let mut settings = DesktopSettings::default();
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["http"]["write_mode"], "read-only");
        assert_eq!(json["http"]["write_enabled"], false);
        assert_eq!(json["http"]["allow_delete"], false);
        assert_eq!(json["https"]["write_mode"], "read-only");
        assert_eq!(json["https"]["write_enabled"], false);
        assert_eq!(json["https"]["allow_delete"], false);
        assert!(json["http"].get("permissions").is_none());
        assert!(json["https"].get("permissions").is_none());
        assert!(json["http"].get("http_enabled").is_none());
        assert!(json["http"].get("https_enabled").is_none());
        assert!(json["http"].get("tls_cert_pem").is_none());
        assert!(json["https"]["tls_cert_pem"].is_null());

        settings
            .http
            .set_permissions(McpPermissions::new(true, false, false));
        settings
            .https
            .set_permissions(McpPermissions::new(true, true, true));
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["http"]["write_mode"], "create-only");
        assert_eq!(json["http"]["write_enabled"], false);
        assert_eq!(json["http"]["allow_delete"], false);
        assert_eq!(json["http"]["permissions"], serde_json::json!(["create"]));
        assert_eq!(json["https"]["write_mode"], "read-write");
        assert_eq!(json["https"]["write_enabled"], true);
        assert_eq!(json["https"]["allow_delete"], true);
        assert_eq!(
            json["https"]["permissions"],
            serde_json::json!(["create", "modify", "delete"])
        );
        let parsed: DesktopSettings = serde_json::from_value(json).unwrap();
        assert_eq!(parsed, settings);

        let minimal: DesktopSettings = serde_json::from_value(serde_json::json!({
            "http": { "write_mode": "create-only", "port": 8800 },
            "https": { "enabled": true, "write_mode": "read-write", "port": 8443 }
        }))
        .unwrap();
        assert_eq!(minimal.http.write_mode, McpWriteMode::CreateOnly);
        assert_eq!(minimal.http.port, 8800);
        assert!(!minimal.http.allow_delete);
        assert_eq!(minimal.https.write_mode, McpWriteMode::ReadWrite);
        assert_eq!(minimal.https.port, 8443);
        assert!(!minimal.https.allow_delete);
        assert!(minimal.https.enabled);
        assert!(minimal.http.permissions.is_none());
        assert!(minimal.https.permissions.is_none());
        assert_eq!(
            minimal.http.effective_permissions(),
            McpPermissions::new(true, false, false)
        );
        assert_eq!(
            minimal.https.effective_permissions(),
            McpPermissions::new(true, true, false)
        );

        // Saving normalizes a stale mirror from write_mode even before any
        // update_settings pass.
        let stale = DesktopSettings {
            http: HttpSettings {
                write_mode: McpWriteMode::CreateOnly,
                write_enabled: true,
                allow_delete: true,
                ..HttpSettings::default()
            },
            https: HttpsSettings {
                write_mode: McpWriteMode::ReadWrite,
                write_enabled: false,
                allow_delete: true,
                ..HttpsSettings::default()
            },
            ..DesktopSettings::default()
        };
        let dir = temp_dir();
        let mut raw = toml::Table::new();
        save_settings(dir.path(), &mut raw, &stale).unwrap();
        assert_eq!(
            toml_permissions(&raw["http"]["permissions"]),
            vec!["create"]
        );
        assert_eq!(
            toml_permissions(&raw["https"]["permissions"]),
            vec!["create", "modify", "delete"]
        );
        let (reloaded, _) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded.http.write_mode, McpWriteMode::CreateOnly);
        assert!(!reloaded.http.write_enabled);
        assert!(!reloaded.http.allow_delete);
        assert_eq!(reloaded.http.permissions, Some(vec![McpPermission::Create]));
        assert_eq!(reloaded.https.write_mode, McpWriteMode::ReadWrite);
        assert!(reloaded.https.write_enabled);
        assert!(reloaded.https.allow_delete);
        assert_eq!(
            reloaded.https.permissions,
            Some(vec![
                McpPermission::Create,
                McpPermission::Modify,
                McpPermission::Delete
            ])
        );
    }

    #[test]
    fn validation_rules_for_independent_endpoints() {
        assert!(validate_settings(&DesktopSettings::default()).is_ok());

        let mut http = HttpSettings {
            enabled: true,
            bearer_token: Some("token-abc".into()),
            port: 0,
            ..HttpSettings::default()
        };
        assert!(validate_http_settings(&http).is_err());
        http.port = 8800;
        assert!(validate_http_settings(&http).is_ok());
        http.bind_addr = "0.0.0.0".into();
        let err = validate_http_settings(&http).unwrap_err().to_string();
        assert!(err.contains("HTTPS"), "{err}");
        http.bind_addr = "127.0.0.1".into();
        http.bearer_token = Some("   ".into());
        let err = validate_http_settings(&http).unwrap_err().to_string();
        assert!(err.contains("bearer_token"), "{err}");
        assert!(!err.contains("token-abc"), "{err}");
        http.bearer_token = None;
        assert!(validate_http_settings(&http).is_err());
        http.bearer_token = Some("token-abc".into());
        http.bind_addr = "localhost".into();
        assert!(validate_http_settings(&http).is_ok());

        let mut https = HttpsSettings {
            enabled: true,
            bind_addr: "0.0.0.0".into(),
            bearer_token: Some("token-abc".into()),
            ..HttpsSettings::default()
        };
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("TLS"), "{err}");
        https.tls_cert_pem = Some("cert".into());
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("TLS"), "{err}");
        https.tls_key_pem = Some("key".into());
        assert!(validate_https_settings(&https).is_ok());
        https.bind_addr = " ".into();
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("bind_addr"), "{err}");
        https.bind_addr = "0.0.0.0".into();
        https.port = 0;
        assert!(validate_https_settings(&https).is_err());
        https.port = 8843;
        https.bearer_token = Some(" ".into());
        let err = validate_https_settings(&https).unwrap_err().to_string();
        assert!(err.contains("bearer_token"), "{err}");

        let http = HttpSettings {
            enabled: true,
            bind_addr: "127.0.0.1".into(),
            port: 8843,
            bearer_token: Some("token-abc".into()),
            ..HttpSettings::default()
        };
        let mut conflict = https.clone();
        conflict.bearer_token = Some("token-abc".into());
        conflict.bind_addr = "127.0.0.1".into();
        conflict.port = 8843;
        let mut both = DesktopSettings {
            http: http.clone(),
            https: conflict.clone(),
            ..DesktopSettings::default()
        };
        let err = validate_settings(&both).unwrap_err().to_string();
        assert!(err.contains("相同"), "{err}");
        conflict.port = 8845;
        both.https = conflict;
        assert!(validate_settings(&both).is_ok());
        // Disabled endpoints may retain incomplete fields.
        let mut off = DesktopSettings::default();
        off.http.port = 0;
        off.https.tls_cert_pem = Some("half".into());
        assert!(validate_settings(&off).is_ok());
    }

    #[test]
    fn cron_validation_and_next_occurrence() {
        for good in [
            "30 9 * * *",
            "*/15 * * * *",
            "0 8 1,15 * 1-5",
            "5 0 * * 0",
            "0 12 * * 7",
        ] {
            validate_schedule(&PatrolSchedule::Cron {
                expression: good.into(),
            })
            .unwrap();
        }
        for bad in [
            "",
            "60 9 * * *",
            "30 24 * * *",
            "30 9 * *",
            "a b c d e",
            "*/0 * * * *",
            "0 9 31 2 *",
        ] {
            assert!(
                validate_schedule(&PatrolSchedule::Cron {
                    expression: bad.into()
                })
                .is_err(),
                "expected invalid cron: {bad}"
            );
        }
        let spec = parse_cron_expression("*/15 9 * * *").unwrap();
        let from = chrono::NaiveDate::from_ymd_opt(2026, 3, 14)
            .unwrap()
            .and_hms_opt(9, 1, 0)
            .unwrap();
        assert_eq!(
            cron_next_after(&spec, from),
            Some(from.with_minute(15).unwrap())
        );
    }

    #[test]
    fn validation_never_leaks_token_and_corrupt_load_is_safe() {
        let token = "very-secret-token-xyz";
        let mut s = DesktopSettings::default();
        s.http.enabled = true;
        s.http.bind_addr = "0.0.0.0".into();
        s.http.bearer_token = Some(token.into());
        let err = validate_http_settings(&s.http).unwrap_err().to_string();
        assert!(!err.contains(token), "{err}");
        s.http.enabled = false;
        s.https.enabled = true;
        s.https.bind_addr = "0.0.0.0".into();
        s.https.bearer_token = Some(token.into());
        let err = validate_https_settings(&s.https).unwrap_err().to_string();
        assert!(!err.contains(token), "{err}");
        s.https.tls_cert_pem = Some("cert".into());
        s.https.tls_key_pem = Some("TOPSECRETKEY".into());
        assert!(validate_https_settings(&s.https).is_ok());
        let debug = format!("{s:?}");
        assert!(!debug.contains(token), "{debug}");
        assert!(!debug.contains("TOPSECRETKEY"), "{debug}");
        let dir = temp_dir();
        fs::write(dir.path().join(SETTINGS_FILE_NAME), "not = [valid").unwrap();
        let err = load_settings(dir.path()).unwrap_err().to_string();
        assert!(!err.contains("bearer"), "{err}");
        let dir2 = temp_dir();
        fs::write(
            dir2.path().join(SETTINGS_FILE_NAME),
            "[https]\nenabled = true\ntls_key_pem = \"TOPSECRETKEY\"\n",
        )
        .unwrap();
        let (loaded, raw) = load_settings(dir2.path()).unwrap();
        assert_eq!(raw["https"]["tls_key_pem"].as_str(), Some("TOPSECRETKEY"));
        assert_eq!(loaded.https.tls_key_pem.as_deref(), Some("TOPSECRETKEY"));
    }

    #[test]
    fn note_style_defaults_and_validation_boundaries() {
        let expected = NoteStyleSettings {
            page_width: "standard".into(),
            body_size: 14,
            paragraph_spacing: "normal".into(),
            autospace: false,
        };
        assert_eq!(NoteStyleSettings::default(), expected);
        assert_eq!(DesktopSettings::default().ui.note_style, expected);
        assert!(validate_settings(&DesktopSettings::default()).is_ok());

        for (page_width, body_size, paragraph_spacing, autospace) in [
            ("standard", 12, "normal", false),
            ("standard", 18, "relaxed", true),
            ("wide", 15, "relaxed", false),
            ("wide", 14, "normal", true),
        ] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.note_style = NoteStyleSettings {
                page_width: page_width.into(),
                body_size,
                paragraph_spacing: paragraph_spacing.into(),
                autospace,
            };
            assert!(
                validate_settings(&candidate).is_ok(),
                "valid note_style rejected: {candidate:?}"
            );
        }
    }

    #[test]
    fn legacy_config_without_note_style_loads_defaults() {
        let dir = temp_dir();
        fs::write(
            dir.path().join(SETTINGS_FILE_NAME),
            "[ui]\ngraph_layout = \"grid\"\ntheme = \"dark\"\n",
        )
        .unwrap();
        let (settings, raw) = load_settings(dir.path()).unwrap();
        assert_eq!(settings.ui.graph_layout, "grid");
        assert_eq!(settings.ui.theme, "dark");
        assert_eq!(settings.ui.note_style, NoteStyleSettings::default());
        assert!(
            raw["ui"].get("note_style").is_none(),
            "missing section stays absent until the next save"
        );

        // Missing keys inside an existing [ui.note_style] table fall back too.
        let partial_dir = temp_dir();
        fs::write(
            partial_dir.path().join(SETTINGS_FILE_NAME),
            "[ui.note_style]\npage_width = \"wide\"\nbody_size = 16\n",
        )
        .unwrap();
        let (partial, _) = load_settings(partial_dir.path()).unwrap();
        assert_eq!(
            partial.ui.note_style,
            NoteStyleSettings {
                page_width: "wide".into(),
                body_size: 16,
                paragraph_spacing: "normal".into(),
                autospace: false,
            }
        );
    }

    #[test]
    fn note_style_save_writes_nested_table_and_roundtrips() {
        let dir = temp_dir();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(
            &path,
            "[ui]\ncustom_ui = \"keep\"\n[ui.note_style]\ncustom_style = \"keep\"\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert_eq!(settings.ui.note_style, NoteStyleSettings::default());
        settings.ui.note_style = NoteStyleSettings {
            page_width: "wide".into(),
            body_size: 18,
            paragraph_spacing: "relaxed".into(),
            autospace: true,
        };
        assert!(validate_settings(&settings).is_ok());
        save_settings(dir.path(), &mut raw, &settings).unwrap();

        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("[ui.note_style]"), "{text}");
        assert!(text.contains("page_width = \"wide\""), "{text}");
        assert!(text.contains("body_size = 18"), "{text}");
        assert!(text.contains("paragraph_spacing = \"relaxed\""), "{text}");
        assert!(text.contains("autospace = true"), "{text}");
        assert!(text.contains("custom_ui = \"keep\""), "{text}");
        assert!(text.contains("custom_style = \"keep\""), "{text}");

        let (reloaded, reloaded_raw) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded, settings);
        assert_eq!(reloaded.ui.note_style, settings.ui.note_style);
        assert_eq!(
            reloaded_raw["ui"]["note_style"]["body_size"].as_integer(),
            Some(18)
        );

        // JSON uses snake_case keys and defaults missing keys.
        let json = serde_json::to_value(&settings.ui.note_style).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "page_width": "wide",
                "body_size": 18,
                "paragraph_spacing": "relaxed",
                "autospace": true
            })
        );
        let from_json: NoteStyleSettings = serde_json::from_str("{\"body_size\": 12}").unwrap();
        assert_eq!(
            from_json,
            NoteStyleSettings {
                body_size: 12,
                ..NoteStyleSettings::default()
            }
        );
    }

    #[test]
    fn note_style_validation_rejects_invalid_values() {
        for bad in ["narrow", "", "Wide", " wide ", "full"] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.note_style.page_width = bad.into();
            let err = validate_settings(&candidate).unwrap_err().to_string();
            assert!(
                err.contains("note_style.page_width"),
                "page_width={bad:?}: {err}"
            );
            assert!(err.contains("wide"), "{err}");
        }
        for bad in [0u8, 11, 19, u8::MAX] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.note_style.body_size = bad;
            let err = validate_settings(&candidate).unwrap_err().to_string();
            assert!(
                err.contains("note_style.body_size"),
                "body_size={bad}: {err}"
            );
            assert!(err.contains("12–18"), "{err}");
        }
        for bad in ["compact", "", "Normal", "loose"] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.note_style.paragraph_spacing = bad.into();
            let err = validate_settings(&candidate).unwrap_err().to_string();
            assert!(
                err.contains("note_style.paragraph_spacing"),
                "paragraph_spacing={bad:?}: {err}"
            );
            assert!(err.contains("relaxed"), "{err}");
        }
    }

    #[test]
    fn ui_language_defaults_validates_and_roundtrips() {
        assert_eq!(UiSettings::default().language, UI_LANGUAGE_DEFAULT);
        assert_eq!(DesktopSettings::default().ui.language, "zh-CN");
        assert!(validate_settings(&DesktopSettings::default()).is_ok());

        let mut english = DesktopSettings::default();
        english.ui.language = "en".into();
        assert!(validate_settings(&english).is_ok());

        for bad in ["", "zh", "en-US", "EN", "zh-TW", "fr"] {
            let mut candidate = DesktopSettings::default();
            candidate.ui.language = bad.into();
            let err = validate_settings(&candidate).unwrap_err().to_string();
            assert!(err.contains("language"), "language={bad:?}: {err}");
            assert!(err.contains("zh-CN"), "{err}");
        }

        // Missing keys in older files default to Chinese; the next save writes
        // the canonical language without disturbing unknown fields.
        let dir = temp_dir();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(&path, "[ui]\ntheme = \"dark\"\ncustom_ui = \"keep\"\n").unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert_eq!(settings.ui.language, "zh-CN");
        assert_eq!(saved_ui_language(dir.path()), "zh-CN");
        settings.ui.language = "en".into();
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("language = \"en\""), "{text}");
        assert!(text.contains("custom_ui = \"keep\""), "{text}");
        let (reloaded, reloaded_raw) = load_settings(dir.path()).unwrap();
        assert_eq!(reloaded.ui.language, "en");
        assert_eq!(reloaded, settings);
        assert_eq!(saved_ui_language(dir.path()), "en");
        assert_eq!(reloaded_raw["ui"]["language"].as_str(), Some("en"));

        let invalid_dir = temp_dir();
        fs::write(
            invalid_dir.path().join(SETTINGS_FILE_NAME),
            "[ui]\nlanguage = \"fr\"\n",
        )
        .unwrap();
        assert_eq!(saved_ui_language(invalid_dir.path()), "zh-CN");
    }

    #[test]
    fn split_legacy_write_mirrors_migrate_conservatively_without_permissions() {
        let cases = [
            (
                "[http]\nwrite_mode = \"read-write\"\nwrite_enabled = false\n[https]\nwrite_mode = \"read-write\"\nwrite_enabled = false\n",
                McpPermissions::NONE,
                McpPermissions::NONE,
            ),
            (
                "[http]\nwrite_enabled = true\n[https]\nwrite_enabled = false\n",
                McpPermissions::new(true, true, false),
                McpPermissions::NONE,
            ),
            (
                "[http]\nwrite_mode = \"create-only\"\nwrite_enabled = true\n[https]\nwrite_mode = \"create-only\"\nwrite_enabled = true\n",
                McpPermissions::new(true, false, false),
                McpPermissions::new(true, false, false),
            ),
            (
                "[http]\npermissions = [\"delete\"]\nwrite_mode = \"read-write\"\nwrite_enabled = false\n[https]\npermissions = [\"modify\", \"delete\"]\nwrite_mode = \"read-write\"\nwrite_enabled = false\n",
                McpPermissions::new(false, false, true),
                McpPermissions::new(false, true, true),
            ),
        ];

        for (source, expected_http, expected_https) in cases {
            let dir = temp_dir();
            fs::write(dir.path().join(SETTINGS_FILE_NAME), source).unwrap();
            let (settings, _) = load_settings(dir.path()).unwrap();
            assert_eq!(
                settings.http.effective_permissions(),
                expected_http,
                "{source}"
            );
            assert_eq!(
                settings.https.effective_permissions(),
                expected_https,
                "{source}"
            );
            assert_eq!(
                settings.http.permissions,
                Some(expected_http.to_vec()),
                "{source}"
            );
            let (http_mode, http_delete) = expected_http.legacy_mirror();
            assert_eq!(settings.http.write_mode, http_mode, "{source}");
            assert_eq!(
                settings.http.write_enabled,
                http_mode == McpWriteMode::ReadWrite,
                "{source}"
            );
            assert_eq!(settings.http.allow_delete, http_delete, "{source}");

            assert_eq!(
                settings.https.permissions,
                Some(expected_https.to_vec()),
                "{source}"
            );
            let (https_mode, https_delete) = expected_https.legacy_mirror();
            assert_eq!(settings.https.write_mode, https_mode, "{source}");
            assert_eq!(
                settings.https.write_enabled,
                https_mode == McpWriteMode::ReadWrite,
                "{source}"
            );
            assert_eq!(settings.https.allow_delete, https_delete, "{source}");
        }
    }
}
