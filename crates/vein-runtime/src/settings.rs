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
    pub background: BackgroundSettings,
    pub ui: UiSettings,
}

/// Hand-written so nested settings (notably `HttpSettings::bearer_token`) are
/// printed through their redacted `Debug` implementations.
impl std::fmt::Debug for DesktopSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DesktopSettings")
            .field("http", &self.http)
            .field("background", &self.background)
            .field("ui", &self.ui)
            .finish()
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct HttpSettings {
    /// Outer service master switch. When false, both protocol listeners are
    /// stopped and all inner settings are retained but inactive.
    pub enabled: bool,
    /// Inner HTTP protocol switch (plain HTTP, loopback bind only).
    pub http_enabled: bool,
    /// Inner HTTPS protocol switch (TLS required).
    pub https_enabled: bool,
    /// HTTP protocol listening address and port (independent from HTTPS).
    pub bind_addr: String,
    pub port: u16,
    /// HTTPS protocol listening address and port (independent from HTTP).
    pub https_bind_addr: String,
    pub https_port: u16,
    /// Shared by both protocols.
    pub write_enabled: bool,
    /// Shared by both protocols. Never logged or printed.
    pub bearer_token: Option<String>,
    /// PEM certificate chain and private key entered in the TLS secondary
    /// dialog. Kept only in the local per-user settings file (0600 on Unix).
    pub tls_cert_pem: Option<String>,
    pub tls_key_pem: Option<String>,
    /// True when the TLS pair was generated automatically for first use.
    pub tls_auto_generated: bool,
    /// Legacy r27 file-path TLS settings, read only for migration/backward
    /// compatibility. New writes use the PEM fields above.
    pub tls_cert_path: Option<String>,
    pub tls_key_path: Option<String>,
}

/// Never print the raw bearer token in debug output/logs; show only whether a
/// token is configured. Field access, serde and `PartialEq` are unchanged.
impl std::fmt::Debug for HttpSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpSettings")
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
            .field("tls_auto_generated", &self.tls_auto_generated)
            .field("tls_cert_path", &self.tls_cert_path)
            .field("tls_key_path", &self.tls_key_path)
            .finish()
    }
}

impl Default for HttpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            http_enabled: false,
            https_enabled: false,
            bind_addr: DEFAULT_BIND_ADDR.to_string(),
            port: DEFAULT_HTTP_PORT,
            https_bind_addr: DEFAULT_BIND_ADDR.to_string(),
            https_port: DEFAULT_HTTPS_PORT,
            write_enabled: false,
            bearer_token: None,
            tls_cert_pem: None,
            tls_key_pem: None,
            tls_auto_generated: false,
            tls_cert_path: None,
            tls_key_path: None,
        }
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
    pub graph_show_isolated: bool,
    pub graph_show_broken: bool,
    pub graph_tag_filter: String,
    /// Maximum number of nodes rendered on one graph page. Older settings
    /// files without this key fall back to [`GRAPH_MAX_NODES_DEFAULT`].
    pub graph_max_nodes: u16,
    pub editor_mode_default: String,
    /// UI colour theme preference: "system", "dark" (墨台) or "light" (纸白).
    /// The default follows the DSH-aligned design (`design/vein-editor`), which
    /// opens in the paper-white light theme.
    pub theme: String,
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
            graph_show_isolated: true,
            graph_show_broken: true,
            graph_tag_filter: String::new(),
            graph_max_nodes: GRAPH_MAX_NODES_DEFAULT,
            editor_mode_default: "wysiwyg".to_string(),
            theme: "light".to_string(),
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

/// Validate HTTP settings. Error messages never contain the bearer token or
/// any other credential value.
pub fn validate_http_settings(http: &HttpSettings) -> Result<()> {
    if !http.enabled {
        return Ok(());
    }
    let http_active = http.http_enabled;
    let https_active = http.https_enabled;
    if !http_active && !https_active {
        // The outer service may stay configured while both protocols are off.
        return Ok(());
    }
    if http_active {
        if http.bind_addr.trim().is_empty() {
            return Err(RuntimeError::new("HTTP 监听地址（bind_addr）不能为空"));
        }
        if !is_loopback_bind_addr(&http.bind_addr) {
            return Err(RuntimeError::new(
                "HTTP 明文协议仅支持本机监听地址（127.0.0.1 / localhost / ::1）；非本机访问请使用 HTTPS",
            ));
        }
        if http.port == 0 {
            return Err(RuntimeError::new("HTTP 端口（port）必须大于 0"));
        }
    }
    if https_active {
        if http.https_bind_addr.trim().is_empty() {
            return Err(RuntimeError::new(
                "HTTPS 监听地址（https_bind_addr）不能为空",
            ));
        }
        if http.https_port == 0 {
            return Err(RuntimeError::new("HTTPS 端口（https_port）必须大于 0"));
        }
        if !has_tls_material(http) {
            return Err(RuntimeError::new(
                "启用 HTTPS 前必须成对配置 TLS 公钥与私钥（tls_cert_pem 与 tls_key_pem）",
            ));
        }
    }
    if http_active
        && https_active
        && http.bind_addr.trim() == http.https_bind_addr.trim()
        && http.port == http.https_port
    {
        return Err(RuntimeError::new(
            "HTTP 与 HTTPS 不能使用相同的监听地址和端口",
        ));
    }
    if non_empty_trimmed(&http.bearer_token).is_none() {
        return Err(RuntimeError::new(
            "启用本机 HTTP 服务时必须设置非空的访问令牌（bearer_token）",
        ));
    }
    Ok(())
}

fn tls_pem(http: &HttpSettings) -> (bool, bool) {
    let cert = http
        .tls_cert_pem
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    let key = http
        .tls_key_pem
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    (cert, key)
}

fn tls_paths(http: &HttpSettings) -> (bool, bool) {
    let cert = http
        .tls_cert_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    let key = http
        .tls_key_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|text| !text.is_empty());
    (cert, key)
}

pub(crate) fn has_tls_material(http: &HttpSettings) -> bool {
    let (pem_cert, pem_key) = tls_pem(http);
    let (path_cert, path_key) = tls_paths(http);
    (pem_cert && pem_key) || (path_cert && path_key)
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
    validate_http_settings(&settings.http)?;
    validate_schedule(&settings.background.patrol.schedule)?;
    let graph_max_nodes = settings.ui.graph_max_nodes;
    if !(GRAPH_MAX_NODES_MIN..=GRAPH_MAX_NODES_MAX).contains(&graph_max_nodes) {
        return Err(RuntimeError::new(format!(
            "图谱单页最多显示节点数（graph_max_nodes）必须在 {GRAPH_MAX_NODES_MIN}–{GRAPH_MAX_NODES_MAX} 之间，当前值为 {graph_max_nodes}"
        )));
    }
    let note_style = &settings.ui.note_style;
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
        ("http_enabled", None),
        ("https_enabled", None),
        ("bind_addr", None),
        ("port", None),
        ("https_bind_addr", None),
        ("https_port", None),
        ("write_enabled", None),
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
        ("graph_show_isolated", None),
        ("graph_show_broken", None),
        ("graph_tag_filter", None),
        ("graph_max_nodes", None),
        ("editor_mode_default", None),
        ("theme", None),
        ("archived_origin", None),
        ("note_style", Some(&NOTE_STYLE_SCHEMA)),
    ],
};

static SETTINGS_SCHEMA: Schema = Schema {
    fields: &[
        ("http", Some(&HTTP_SCHEMA)),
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

fn settings_to_table(settings: &DesktopSettings) -> toml::Table {
    let mut root = toml::Table::new();

    let mut http = toml::Table::new();
    http.insert(
        "enabled".to_string(),
        toml::Value::Boolean(settings.http.enabled),
    );
    http.insert(
        "http_enabled".to_string(),
        toml::Value::Boolean(settings.http.http_enabled),
    );
    http.insert(
        "https_enabled".to_string(),
        toml::Value::Boolean(settings.http.https_enabled),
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
        "https_bind_addr".to_string(),
        toml::Value::String(settings.http.https_bind_addr.clone()),
    );
    http.insert(
        "https_port".to_string(),
        toml::Value::Integer(i64::from(settings.http.https_port)),
    );
    http.insert(
        "write_enabled".to_string(),
        toml::Value::Boolean(settings.http.write_enabled),
    );
    insert_string_option(&mut http, "bearer_token", &settings.http.bearer_token);
    insert_string_option(&mut http, "tls_cert_pem", &settings.http.tls_cert_pem);
    insert_string_option(&mut http, "tls_key_pem", &settings.http.tls_key_pem);
    http.insert(
        "tls_auto_generated".to_string(),
        toml::Value::Boolean(settings.http.tls_auto_generated),
    );
    insert_string_option(&mut http, "tls_cert_path", &settings.http.tls_cert_path);
    insert_string_option(&mut http, "tls_key_path", &settings.http.tls_key_path);
    root.insert("http".to_string(), toml::Value::Table(http));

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
/// bearer token).
pub(crate) fn load_settings(config_dir: &Path) -> Result<(DesktopSettings, toml::Table)> {
    let path = config_dir.join(SETTINGS_FILE_NAME);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok((DesktopSettings::default(), toml::Table::new()));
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
    let mut settings: DesktopSettings =
        table.clone().try_into().map_err(|err: toml::de::Error| {
            RuntimeError::new(format!(
                "解析本机配置文件失败（{}）：{}",
                path.display(),
                err.message()
            ))
        })?;
    migrate_loaded_http_settings(&mut settings, &table);
    Ok((settings, table))
}

/// Upgrade r27 single-listener configuration into the r28 master + HTTP /
/// HTTPS shape without losing the old behavior. Legacy TLS path files are read
/// into PEM fields when possible; unreadable paths remain for diagnostics.
fn migrate_loaded_http_settings(settings: &mut DesktopSettings, raw: &toml::Table) {
    let raw_http = raw.get("http").and_then(toml::Value::as_table);
    let has_proto_flags = raw_http.is_some_and(|http| {
        http.contains_key("http_enabled") || http.contains_key("https_enabled")
    });
    let legacy_has_tls = raw_http.is_some_and(|http| {
        [
            "tls_cert_path",
            "tls_key_path",
            "tls_cert_pem",
            "tls_key_pem",
        ]
        .iter()
        .any(|key| {
            http.get(*key)
                .and_then(toml::Value::as_str)
                .is_some_and(|value| !value.trim().is_empty())
        })
    });
    let (pem_cert, pem_key) = tls_pem(&settings.http);
    if !(pem_cert && pem_key) {
        let (path_cert, path_key) = tls_paths(&settings.http);
        if path_cert && path_key {
            let cert = settings
                .http
                .tls_cert_path
                .as_deref()
                .and_then(|path| fs::read_to_string(Path::new(path.trim())).ok());
            let key = settings
                .http
                .tls_key_path
                .as_deref()
                .and_then(|path| fs::read_to_string(Path::new(path.trim())).ok());
            if let (Some(cert), Some(key)) = (cert, key)
                && !cert.trim().is_empty()
                && !key.trim().is_empty()
            {
                settings.http.tls_cert_pem = Some(cert);
                settings.http.tls_key_pem = Some(key);
                settings.http.tls_cert_path = None;
                settings.http.tls_key_path = None;
            }
        }
    }
    if !has_proto_flags && settings.http.enabled {
        let tls_active = legacy_has_tls || has_tls_material(&settings.http);
        settings.http.https_enabled = tls_active;
        settings.http.http_enabled = !tls_active;
        if tls_active {
            if !raw_http.is_some_and(|http| http.contains_key("https_bind_addr")) {
                settings.http.https_bind_addr = settings.http.bind_addr.clone();
            }
            if !raw_http.is_some_and(|http| http.contains_key("https_port")) {
                settings.http.https_port = settings.http.port;
            }
        }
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
        http.remove("allow_remote_without_tls");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> tempfile::TempDir {
        tempfile::tempdir().expect("tempdir")
    }

    #[test]
    fn debug_output_redacts_bearer_token_and_private_key() {
        let token = "debug-output-secret-bearer-token-0123456789";
        let key = "SECRET-PRIVATE-KEY-BODY";
        let mut settings = DesktopSettings::default();
        settings.http.enabled = true;
        settings.http.bearer_token = Some(token.to_string());
        settings.http.tls_cert_pem = Some("CERT".into());
        settings.http.tls_key_pem = Some(key.to_string());
        for rendered in [
            format!("{:?}", settings.http),
            format!("{:?}", settings),
            format!("{settings:#?}"),
        ] {
            assert!(!rendered.contains(token), "token leaked: {rendered}");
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
        assert!(!settings.http.http_enabled);
        assert!(!settings.http.https_enabled);
        assert_eq!(settings.http.bind_addr, "127.0.0.1");
        assert_eq!(settings.http.port, 8790);
        assert_eq!(settings.http.https_bind_addr, "127.0.0.1");
        assert_eq!(settings.http.https_port, 8843);
        assert!(!settings.http.write_enabled);
        assert!(settings.http.bearer_token.is_none());
        assert!(settings.http.tls_cert_pem.is_none());
        assert!(settings.http.tls_key_pem.is_none());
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
    fn save_and_load_roundtrip_preserves_unknown_fields_and_drops_retired() {
        let dir = temp_dir();
        let path = dir.path().join(SETTINGS_FILE_NAME);
        fs::write(
            &path,
            "custom_top = 1\n[http]\nenabled = false\nallow_remote_without_tls = true\nunknown_http = \"keep\"\n[ui]\npinned_ids = [\"old\"]\ncustom_ui = 2\n",
        )
        .unwrap();
        let (mut settings, mut raw) = load_settings(dir.path()).unwrap();
        assert!(!settings.http.enabled);
        settings.http.enabled = true;
        settings.http.http_enabled = true;
        settings.http.port = 8800;
        settings.http.bearer_token = Some("token-value-1".into());
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let (loaded, raw) = load_settings(dir.path()).unwrap();
        assert_eq!(loaded, settings);
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains("allow_remote_without_tls"), "{text}");
        assert!(!text.contains("pinned_ids"), "{text}");
        assert!(text.contains("custom_top = 1"), "{text}");
        assert!(text.contains("custom_ui = 2"), "{text}");
        assert!(text.contains("unknown_http = \"keep\""), "{text}");
        assert!(raw["http"].get("allow_remote_without_tls").is_none());
        assert!(text.contains("unknown_http"), "{text}");
        assert!(text.contains("http_enabled = true"), "{text}");
    }

    #[test]
    fn legacy_r27_http_config_migrates_to_https_or_http_without_changing_behavior() {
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
        assert!(settings.http.enabled);
        assert!(!settings.http.http_enabled);
        assert!(settings.http.https_enabled);
        assert_eq!(settings.http.https_bind_addr, "0.0.0.0");
        assert_eq!(settings.http.https_port, 9443);
        assert!(
            settings
                .http
                .tls_cert_pem
                .as_deref()
                .unwrap()
                .contains("LEGACY")
        );
        assert!(
            settings
                .http
                .tls_key_pem
                .as_deref()
                .unwrap()
                .contains("LEGACY-KEY")
        );
        assert!(settings.http.tls_cert_path.is_none());
        save_settings(dir.path(), &mut raw, &settings).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("https_enabled = true"), "{text}");
        assert!(text.contains("tls_cert_pem"), "{text}");
        assert!(!text.contains("tls_cert_path"), "{text}");
        assert!(!text.contains("allow_remote_without_tls"), "{text}");

        // Legacy plain HTTP maps to the inner HTTP switch.
        let plain_dir = temp_dir();
        fs::write(
            plain_dir.path().join(SETTINGS_FILE_NAME),
            "[http]\nenabled = true\nbind_addr = \"127.0.0.1\"\nport = 8791\nbearer_token = \"token\"\n",
        )
        .unwrap();
        let (plain, _) = load_settings(plain_dir.path()).unwrap();
        assert!(plain.http.http_enabled);
        assert!(!plain.http.https_enabled);
        assert_eq!(plain.http.port, 8791);
    }

    #[test]
    fn validation_rules_for_two_cards_and_removed_remote_proxy_toggle() {
        assert!(validate_settings(&DesktopSettings::default()).is_ok());
        let mut both_off = DesktopSettings::default();
        both_off.http.enabled = true;
        assert!(validate_settings(&both_off).is_ok());

        let mut http = both_off.http.clone();
        http.http_enabled = true;
        http.bearer_token = Some("token-abc".into());
        http.port = 0;
        assert!(validate_http_settings(&http).is_err());
        http.port = 8800;
        assert!(validate_http_settings(&http).is_ok());
        http.bind_addr = "0.0.0.0".into();
        let err = validate_http_settings(&http).unwrap_err().to_string();
        assert!(err.contains("HTTPS"), "{err}");
        http.bind_addr = "127.0.0.1".into();
        http.bearer_token = None;
        assert!(validate_http_settings(&http).is_err());

        let mut https = both_off.http.clone();
        https.https_enabled = true;
        https.https_bind_addr = "0.0.0.0".into();
        https.bearer_token = Some("token-abc".into());
        let err = validate_http_settings(&https).unwrap_err().to_string();
        assert!(err.contains("TLS"), "{err}");
        https.tls_cert_pem = Some("cert".into());
        let err = validate_http_settings(&https).unwrap_err().to_string();
        assert!(err.contains("TLS"), "{err}");
        https.tls_key_pem = Some("key".into());
        assert!(validate_http_settings(&https).is_ok());

        let mut conflict = https.clone();
        conflict.http_enabled = true;
        conflict.bind_addr = "127.0.0.1".into();
        conflict.https_bind_addr = "127.0.0.1".into();
        conflict.port = conflict.https_port;
        let err = validate_http_settings(&conflict).unwrap_err().to_string();
        assert!(err.contains("相同"), "{err}");
        conflict.https_port = 8845;
        assert!(validate_http_settings(&conflict).is_ok());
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
        s.http.http_enabled = true;
        s.http.bind_addr = "0.0.0.0".into();
        s.http.bearer_token = Some(token.into());
        let err = validate_http_settings(&s.http).unwrap_err().to_string();
        assert!(!err.contains(token), "{err}");
        let dir = temp_dir();
        fs::write(dir.path().join(SETTINGS_FILE_NAME), "not = [valid").unwrap();
        let err = load_settings(dir.path()).unwrap_err().to_string();
        assert!(!err.contains("bearer"), "{err}");
        let dir2 = temp_dir();
        fs::write(
            dir2.path().join(SETTINGS_FILE_NAME),
            "[http]\nenabled = true\ntls_key_pem = \"TOPSECRETKEY\"\n",
        )
        .unwrap();
        let (_, raw) = load_settings(dir2.path()).unwrap();
        assert_eq!(raw["http"]["tls_key_pem"].as_str(), Some("TOPSECRETKEY"));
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
}
