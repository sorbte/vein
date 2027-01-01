//! Preview-channel update checking, verified download, and installer handoff.
//!
//! The updater deliberately does not use a self-replacing updater plugin:
//! preview artifacts are unsigned, so the desktop app checks the public
//! GitHub Releases feed, downloads the platform package, verifies its SHA-256
//! against the release's `SHA256SUMS.txt`, and only launches the downloaded
//! installer after the user confirms. Installation and restart never happen
//! silently.

use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Local, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const UPDATE_STATE_FILE: &str = "update-state.json";
const UPDATES_DIR: &str = "updates";
const RELEASES_URL: &str = "https://api.github.com/repos/sorbte/vein/releases?per_page=30";
const OFFICIAL_DOWNLOAD_PREFIX: &str = "https://github.com/sorbte/vein/releases/download/";
const MAX_JSON_BYTES: u64 = 2 * 1024 * 1024;
const MAX_CHECKSUM_BYTES: u64 = 512 * 1024;
const MAX_NOTES: usize = 5;
const MAX_NOTE_CHARS: usize = 190;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub version: String,
    pub tag: String,
    pub published_at: String,
    pub notes: Vec<String>,
    pub asset_name: String,
    pub asset_size: u64,
    pub download_url: String,
    pub checksums_url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReleaseDto {
    pub version: String,
    pub tag: String,
    pub published_at: String,
    pub notes: Vec<String>,
    pub asset_name: String,
    pub asset_size: u64,
}

impl From<&ReleaseInfo> for UpdateReleaseDto {
    fn from(release: &ReleaseInfo) -> Self {
        Self {
            version: release.version.clone(),
            tag: release.tag.clone(),
            published_at: release.published_at.clone(),
            notes: release.notes.clone(),
            asset_name: release.asset_name.clone(),
            asset_size: release.asset_size,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressDto {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStateDto {
    /// idle | available | up_to_date | downloading | ready | error
    pub status: String,
    pub current_version: String,
    pub channel: String,
    pub auto_update: bool,
    pub last_checked_at: Option<String>,
    pub release: Option<UpdateReleaseDto>,
    pub progress: UpdateProgressDto,
    pub error: Option<String>,
    /// check | download | install
    pub error_stage: Option<String>,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PendingUpdate {
    release: ReleaseInfo,
    file_name: String,
    sha256: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PersistedUpdateState {
    auto_update: bool,
    last_checked_at: Option<String>,
    pending: Option<PendingUpdate>,
}

struct UpdateInner {
    generation: u64,
    status: String,
    auto_update: bool,
    last_checked_at: Option<String>,
    release: Option<ReleaseInfo>,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    progress_percent: u8,
    error: Option<String>,
    error_stage: Option<String>,
    pending: Option<PendingUpdate>,
}

impl UpdateInner {
    fn new() -> Self {
        Self {
            generation: 0,
            status: "idle".to_string(),
            auto_update: false,
            last_checked_at: None,
            release: None,
            downloaded_bytes: 0,
            total_bytes: None,
            progress_percent: 0,
            error: None,
            error_stage: None,
            pending: None,
        }
    }
}

/// Shared updater owned by the Tauri application state. Network work runs on
/// dedicated blocking tasks / threads; progress is polled through `status()`.
pub struct UpdateManager {
    config_dir: PathBuf,
    current_version: String,
    channel: String,
    releases_url: String,
    trusted_download_prefix: String,
    use_system_proxy: bool,
    inner: Mutex<UpdateInner>,
    check_lock: Mutex<()>,
    cancel_generation: Arc<AtomicU64>,
}

impl UpdateManager {
    pub fn new(config_dir: PathBuf, current_version: &str, channel: &str) -> Self {
        let manager = Self {
            config_dir,
            current_version: current_version.to_string(),
            channel: channel.to_string(),
            releases_url: RELEASES_URL.to_string(),
            trusted_download_prefix: OFFICIAL_DOWNLOAD_PREFIX.to_string(),
            use_system_proxy: true,
            inner: Mutex::new(UpdateInner::new()),
            check_lock: Mutex::new(()),
            cancel_generation: Arc::new(AtomicU64::new(0)),
        };
        manager.load_persisted();
        manager
    }

    fn state_path(&self) -> PathBuf {
        self.config_dir.join(UPDATE_STATE_FILE)
    }

    fn updates_dir(&self) -> PathBuf {
        self.config_dir.join(UPDATES_DIR)
    }

    fn pending_path(&self, pending: &PendingUpdate) -> PathBuf {
        self.updates_dir().join(&pending.file_name)
    }

    fn pending_applies_to_current_version(&self, pending: &PendingUpdate) -> bool {
        version_matches_channel(&pending.release.version, &self.channel)
            && self.is_remote_newer(&pending.release.version)
    }

    fn load_persisted(&self) {
        let Ok(text) = fs::read_to_string(self.state_path()) else {
            return;
        };
        let Ok(persisted) = serde_json::from_str::<PersistedUpdateState>(&text) else {
            eprintln!("vein-desktop: 忽略无法解析的更新状态文件");
            return;
        };
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.auto_update = persisted.auto_update;
        inner.last_checked_at = persisted.last_checked_at;
        if let Some(pending) = persisted.pending {
            let valid_name = is_safe_file_name(&pending.file_name)
                && pending.file_name == pending.release.asset_name
                && is_sha256_hex(&pending.sha256);
            let path = valid_name.then(|| self.pending_path(&pending));
            if let Some(path) = path {
                if self.pending_applies_to_current_version(&pending) && path.is_file() {
                    inner.status = "ready".to_string();
                    inner.release = Some(pending.release.clone());
                    inner.downloaded_bytes = pending.release.asset_size;
                    inner.total_bytes = Some(pending.release.asset_size);
                    inner.progress_percent = 100;
                    inner.pending = Some(pending);
                    return;
                }
                // The app has already been updated to this version (or moved
                // to a newer one). Drop the stale installer instead of
                // re-offering or re-running it on the next start.
                let _ = fs::remove_file(&path);
                inner.pending = None;
                if let Err(error) = self.persist(&inner) {
                    eprintln!("vein-desktop: {error}");
                }
            } else {
                inner.pending = None;
            }
        }
    }

    fn persist(&self, inner: &UpdateInner) -> Result<(), String> {
        fs::create_dir_all(&self.config_dir)
            .map_err(|error| format!("无法创建设置目录：{error}"))?;
        let pending = if inner.status == "ready" {
            inner.pending.clone()
        } else {
            None
        };
        let state = PersistedUpdateState {
            auto_update: inner.auto_update,
            last_checked_at: inner.last_checked_at.clone(),
            pending,
        };
        let text = serde_json::to_string_pretty(&state)
            .map_err(|error| format!("无法序列化更新状态：{error}"))?;
        fs::write(self.state_path(), text).map_err(|error| format!("无法保存更新状态：{error}"))
    }

    fn dto(&self, inner: &UpdateInner) -> UpdateStateDto {
        let total = inner
            .total_bytes
            .or_else(|| inner.release.as_ref().map(|release| release.asset_size))
            .unwrap_or(0);
        UpdateStateDto {
            status: inner.status.clone(),
            current_version: self.current_version.clone(),
            channel: self.channel.clone(),
            auto_update: inner.auto_update,
            last_checked_at: inner.last_checked_at.clone(),
            release: inner.release.as_ref().map(UpdateReleaseDto::from),
            progress: UpdateProgressDto {
                downloaded_bytes: inner.downloaded_bytes,
                total_bytes: total,
                percent: inner.progress_percent,
            },
            error: inner.error.clone(),
            error_stage: inner.error_stage.clone(),
            verified: inner.status == "ready" && inner.pending.is_some(),
        }
    }

    pub fn status(&self) -> UpdateStateDto {
        let inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        self.dto(&inner)
    }

    pub fn set_auto_update(&self, enabled: bool) -> Result<UpdateStateDto, String> {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.auto_update = enabled;
        self.persist(&inner)?;
        Ok(self.dto(&inner))
    }

    fn agent(&self, global_timeout: Option<Duration>) -> ureq::Agent {
        let mut builder = ureq::Agent::config_builder()
            .timeout_global(global_timeout)
            .timeout_connect(Some(Duration::from_secs(15)))
            .timeout_recv_response(Some(Duration::from_secs(25)))
            .timeout_per_read(Some(Duration::from_secs(45)));
        if !self.use_system_proxy {
            builder = builder.proxy(None);
        }
        builder.build().into()
    }

    fn fetch_text(
        &self,
        url: &str,
        limit: u64,
        global_timeout: Duration,
    ) -> Result<String, String> {
        let agent = self.agent(Some(global_timeout));
        let mut response = agent
            .get(url)
            .header("User-Agent", format!("Vein/{}", self.current_version))
            .header("Accept", "application/json")
            .call()
            .map_err(describe_http_error)?;
        response
            .body_mut()
            .with_config()
            .limit(limit)
            .read_to_string()
            .map_err(|error| format!("读取更新服务器响应失败：{}", describe_http_io(error)))
    }

    fn fetch_latest_release(&self) -> Result<ReleaseInfo, String> {
        let text = self.fetch_text(&self.releases_url, MAX_JSON_BYTES, Duration::from_secs(20))?;
        let releases: Vec<GhRelease> =
            serde_json::from_str(&text).map_err(|_| "更新服务返回了无法识别的数据".to_string())?;
        let release = select_latest_gh_release(&releases, &self.channel)
            .ok_or_else(|| "当前渠道没有找到可用的预览版发布".to_string())?;
        let version = release.tag_name.trim_start_matches('v').to_string();
        build_release_info(
            release,
            &release.tag_name,
            &version,
            &self.trusted_download_prefix,
        )
    }

    fn is_remote_newer(&self, remote_version: &str) -> bool {
        match (
            parse_semver(remote_version),
            parse_semver(&self.current_version),
        ) {
            (Some(remote), Some(current)) => remote > current,
            _ => false,
        }
    }

    /// Check the selected channel. This method blocks while the network request
    /// runs; Tauri command wrappers move it to a blocking worker.
    pub fn check(&self) -> UpdateStateDto {
        let _guard = self
            .check_lock
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            if matches!(inner.status.as_str(), "downloading" | "ready") {
                return self.dto(&inner);
            }
            inner.status = "checking".to_string();
            inner.release = None;
            inner.downloaded_bytes = 0;
            inner.total_bytes = None;
            inner.progress_percent = 0;
            inner.error = None;
            inner.error_stage = None;
            inner.pending = None;
        }

        let now = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
        let result = self.fetch_latest_release();
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.last_checked_at = Some(now);
        match result {
            Ok(release) => {
                if self.is_remote_newer(&release.version) {
                    inner.status = "available".to_string();
                    inner.release = Some(release);
                } else {
                    inner.status = "up_to_date".to_string();
                    inner.release = None;
                }
                inner.error = None;
                inner.error_stage = None;
                let _ = self.persist(&inner);
            }
            Err(message) => {
                set_error(&mut inner, "check", message);
            }
        }
        self.dto(&inner)
    }

    /// Start downloading the discovered update in a background thread.
    pub fn start_download(self: &Arc<Self>) -> Result<UpdateStateDto, String> {
        let (release, generation) = {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            if matches!(inner.status.as_str(), "downloading" | "ready") {
                return Ok(self.dto(&inner));
            }
            let can_retry_download =
                inner.status == "error" && inner.error_stage.as_deref() == Some("download");
            if inner.status != "available" && !can_retry_download {
                return Err("当前没有可下载的更新，请先检查更新".to_string());
            }
            let Some(release) = inner.release.clone() else {
                return Err("当前没有可下载的更新，请先检查更新".to_string());
            };
            if !release
                .download_url
                .starts_with(&self.trusted_download_prefix)
                || !release
                    .checksums_url
                    .starts_with(&self.trusted_download_prefix)
            {
                let message = "更新地址不是官方发布资产，已拒绝下载".to_string();
                set_error(&mut inner, "download", message.clone());
                let dto = self.dto(&inner);
                let _ = self.persist(&inner);
                return Ok(dto);
            }
            inner.status = "downloading".to_string();
            inner.error = None;
            inner.error_stage = None;
            inner.downloaded_bytes = 0;
            inner.total_bytes = Some(release.asset_size);
            inner.progress_percent = 0;
            inner.pending = None;
            inner.generation = inner.generation.wrapping_add(1);
            (release, inner.generation)
        };
        let manager = Arc::clone(self);
        let cancel_generation = Arc::clone(&self.cancel_generation);
        std::thread::spawn(move || manager.download_worker(release, generation, cancel_generation));
        Ok(self.status())
    }

    pub fn cancel_download(&self) -> UpdateStateDto {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if inner.status == "downloading" {
            // Return control to the UI immediately. A blocked reader may take
            // up to its socket timeout to notice cancellation, but its attempt
            // is invalidated now and cannot publish/overwrite later results.
            self.cancel_generation
                .store(inner.generation, AtomicOrdering::SeqCst);
            inner.status = "available".to_string();
            inner.downloaded_bytes = 0;
            inner.total_bytes = inner.release.as_ref().map(|release| release.asset_size);
            inner.progress_percent = 0;
            inner.error = None;
            inner.error_stage = None;
            inner.pending = None;
            let _ = self.persist(&inner);
        }
        self.dto(&inner)
    }

    fn fetch_expected_checksum(&self, release: &ReleaseInfo) -> Result<String, String> {
        if !release
            .checksums_url
            .starts_with(&self.trusted_download_prefix)
        {
            return Err("更新校验清单地址不是官方发布资产".to_string());
        }
        let text = self.fetch_text(
            &release.checksums_url,
            MAX_CHECKSUM_BYTES,
            Duration::from_secs(20),
        )?;
        parse_sha256_manifest(&text, &release.asset_name)
    }

    fn download_is_stale(&self, generation: u64, cancel_generation: &AtomicU64) -> bool {
        if cancel_generation.load(AtomicOrdering::SeqCst) == generation {
            return true;
        }
        let inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.generation != generation || inner.status != "downloading"
    }

    fn download_worker(
        &self,
        release: ReleaseInfo,
        generation: u64,
        cancel_generation: Arc<AtomicU64>,
    ) {
        if self.download_is_stale(generation, &cancel_generation) {
            return;
        }
        let expected = match self.fetch_expected_checksum(&release) {
            Ok(checksum) => checksum,
            Err(message) => {
                self.finish_download_error_if_current(generation, &cancel_generation, message);
                return;
            }
        };
        if self.download_is_stale(generation, &cancel_generation) {
            return;
        }
        let dir = self.updates_dir();
        if let Err(error) = fs::create_dir_all(&dir) {
            self.finish_download_error_if_current(
                generation,
                &cancel_generation,
                format!("无法创建更新下载目录：{error}"),
            );
            return;
        }
        let final_path = dir.join(&release.asset_name);
        // Each attempt owns a distinct staging file; a stale worker that wakes
        // up after cancel/retry can only clean its own file.
        let part_path = dir.join(format!("{}.{}.part", release.asset_name, generation));
        let outcome = self.stream_download(
            &release,
            &part_path,
            &expected,
            generation,
            &cancel_generation,
        );
        match outcome {
            DownloadOutcome::Done { sha256, bytes } => {
                let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
                if cancel_generation.load(AtomicOrdering::SeqCst) == generation
                    || inner.generation != generation
                    || inner.status != "downloading"
                {
                    drop(inner);
                    let _ = fs::remove_file(&part_path);
                    return;
                }
                let _ = fs::remove_file(&final_path);
                if let Err(error) = fs::rename(&part_path, &final_path) {
                    let _ = fs::remove_file(&part_path);
                    set_error(
                        &mut inner,
                        "download",
                        format!("无法保存下载的安装包：{error}"),
                    );
                    let _ = self.persist(&inner);
                    return;
                }
                let pending = PendingUpdate {
                    release: release.clone(),
                    file_name: release.asset_name.clone(),
                    sha256,
                };
                inner.status = "ready".to_string();
                inner.release = Some(release);
                inner.downloaded_bytes = bytes;
                inner.total_bytes = Some(bytes);
                inner.progress_percent = 100;
                inner.error = None;
                inner.error_stage = None;
                inner.pending = Some(pending);
                if let Err(error) = self.persist(&inner) {
                    eprintln!("vein-desktop: {error}");
                }
            }
            DownloadOutcome::Cancelled => {
                let _ = fs::remove_file(&part_path);
            }
            DownloadOutcome::Failed(message) => {
                let _ = fs::remove_file(&part_path);
                self.finish_download_error_if_current(generation, &cancel_generation, message);
            }
        }
    }

    fn finish_download_error_if_current(
        &self,
        generation: u64,
        cancel_generation: &AtomicU64,
        message: String,
    ) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if cancel_generation.load(AtomicOrdering::SeqCst) == generation
            || inner.generation != generation
            || inner.status != "downloading"
        {
            return;
        }
        set_error(&mut inner, "download", message);
        let _ = self.persist(&inner);
    }

    fn stream_download(
        &self,
        release: &ReleaseInfo,
        part_path: &Path,
        expected_sha: &str,
        generation: u64,
        cancel_generation: &Arc<AtomicU64>,
    ) -> DownloadOutcome {
        if cancel_generation.load(AtomicOrdering::SeqCst) == generation {
            return DownloadOutcome::Cancelled;
        }
        let agent = self.agent(None);
        let response = match agent
            .get(&release.download_url)
            .header("User-Agent", format!("Vein/{}", self.current_version))
            .call()
        {
            Ok(response) => response,
            Err(error) => return DownloadOutcome::Failed(describe_http_error(error)),
        };
        let (_, body) = response.into_parts();
        let expected_size = release.asset_size;
        if expected_size == 0 {
            return DownloadOutcome::Failed("发布资产大小无效".to_string());
        }
        let read_limit = expected_size.saturating_add(1);
        let mut reader = body.into_with_config().limit(read_limit).reader();
        let mut file = match File::create(part_path) {
            Ok(file) => file,
            Err(error) => return DownloadOutcome::Failed(format!("无法写入更新下载文件：{error}")),
        };
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; 64 * 1024];
        let mut downloaded = 0_u64;
        loop {
            if cancel_generation.load(AtomicOrdering::SeqCst) == generation {
                return DownloadOutcome::Cancelled;
            }
            let count = match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) => {
                    return DownloadOutcome::Failed(format!("下载更新中断：{error}"));
                }
            };
            if cancel_generation.load(AtomicOrdering::SeqCst) == generation {
                return DownloadOutcome::Cancelled;
            }
            downloaded = downloaded.saturating_add(count as u64);
            if downloaded > expected_size {
                return DownloadOutcome::Failed("下载的数据大小与发布信息不一致".to_string());
            }
            if let Err(error) = file.write_all(&buffer[..count]) {
                return DownloadOutcome::Failed(format!("写入更新下载文件失败：{error}"));
            }
            hasher.update(&buffer[..count]);
            {
                let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
                if cancel_generation.load(AtomicOrdering::SeqCst) == generation
                    || inner.generation != generation
                    || inner.status != "downloading"
                {
                    return DownloadOutcome::Cancelled;
                }
                inner.downloaded_bytes = downloaded;
                inner.total_bytes = Some(expected_size);
                inner.progress_percent =
                    ((downloaded.min(expected_size.saturating_sub(1)) * 100) / expected_size) as u8;
            }
        }
        if let Err(error) = file.flush() {
            return DownloadOutcome::Failed(format!("保存更新下载文件失败：{error}"));
        }
        drop(file);
        if cancel_generation.load(AtomicOrdering::SeqCst) == generation {
            return DownloadOutcome::Cancelled;
        }
        if downloaded != expected_size {
            return DownloadOutcome::Failed("下载的更新文件不完整".to_string());
        }
        let sha256 = hex_encode(&hasher.finalize());
        if !sha256.eq_ignore_ascii_case(expected_sha) {
            return DownloadOutcome::Failed(
                "安装包 SHA-256 校验失败，下载文件已删除；请重试或前往官方 Releases 手动下载"
                    .to_string(),
            );
        }
        DownloadOutcome::Done {
            sha256,
            bytes: downloaded,
        }
    }

    /// Verify the downloaded installer once more, then hand off to the native
    /// installer. The caller exits the app after a successful handoff.
    pub fn launch_installer(&self) -> Result<(), String> {
        let pending = {
            let inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            if inner.status != "ready" {
                return Err("更新尚未下载完成，无法安装".to_string());
            }
            inner
                .pending
                .clone()
                .ok_or_else(|| "更新尚未就绪，无法安装".to_string())?
        };
        if !self.pending_applies_to_current_version(&pending) {
            if is_safe_file_name(&pending.file_name) {
                let _ = fs::remove_file(self.pending_path(&pending));
            }
            let message =
                "待安装的更新版本与当前应用不匹配，已取消安装并清理过期安装包".to_string();
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            set_error(&mut inner, "install", message.clone());
            let _ = self.persist(&inner);
            return Err(message);
        }
        if !is_safe_file_name(&pending.file_name) || pending.file_name != pending.release.asset_name
        {
            return Err("更新安装包名称无效".to_string());
        }
        let path = self.pending_path(&pending);
        if !path.is_file() {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            set_error(
                &mut inner,
                "install",
                "下载的安装包已不存在，请重新下载更新".to_string(),
            );
            let _ = self.persist(&inner);
            return Err("下载的安装包已不存在，请重新下载更新".to_string());
        }
        let actual =
            sha256_file(&path).map_err(|error| format!("无法校验待安装的更新包：{error}"))?;
        if !actual.eq_ignore_ascii_case(&pending.sha256) {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            set_error(
                &mut inner,
                "install",
                "待安装的更新包校验失败，请重新下载".to_string(),
            );
            let _ = self.persist(&inner);
            return Err("待安装的更新包校验失败，请重新下载".to_string());
        }
        spawn_installer(&path).inspect_err(|message| {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            set_error(&mut inner, "install", message.clone());
            let _ = self.persist(&inner);
        })
    }
}

enum DownloadOutcome {
    Done { sha256: String, bytes: u64 },
    Cancelled,
    Failed(String),
}

fn set_error(inner: &mut UpdateInner, stage: &str, message: String) {
    inner.status = "error".to_string();
    inner.error = Some(message);
    inner.error_stage = Some(stage.to_string());
    inner.downloaded_bytes = 0;
    inner.total_bytes = inner.release.as_ref().map(|release| release.asset_size);
    inner.progress_percent = 0;
    if stage != "download" {
        inner.release = None;
    }
    inner.pending = None;
}

fn describe_http_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::StatusCode(code) => format!("更新服务器返回 HTTP {code}，请稍后重试"),
        ureq::Error::Timeout(_) => "连接更新服务器超时，请检查网络后重试".to_string(),
        _ => "无法连接更新服务器，请检查网络或代理后重试".to_string(),
    }
}

fn describe_http_io(error: ureq::Error) -> String {
    match error {
        ureq::Error::Timeout(_) => "连接更新服务器超时".to_string(),
        other => other.to_string(),
    }
}

fn spawn_installer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let mut command = windows_installer_command(path);
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg(path);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(path);
        command
    };
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法启动安装程序：{error}"))
}

/// Arguments for the Windows NSIS installer when the update is started from
/// the running app.
///
/// `/P` runs the installer passively so the wizard asks nothing, `/UPDATE`
/// records that shortcuts and app data belong to an update, and `/R` starts
/// the updated app again after a successful passive install.
#[cfg(target_os = "windows")]
fn windows_installer_args() -> &'static [&'static str] {
    &["/P", "/UPDATE", "/R"]
}

#[cfg(target_os = "windows")]
fn windows_installer_command(path: &Path) -> std::process::Command {
    let mut command = std::process::Command::new(path);
    command.current_dir(path.parent().unwrap_or_else(|| Path::new(".")));
    command.args(windows_installer_args());
    command
}

fn sha256_file(path: &Path) -> Result<String, std::io::Error> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(hex_encode(&hasher.finalize()))
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        result.push(DIGITS[(byte >> 4) as usize] as char);
        result.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    result
}

fn is_safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 180
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_sha256_manifest(text: &str, asset_name: &str) -> Result<String, String> {
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let (Some(hash), Some(name)) = (parts.next(), parts.next()) else {
            continue;
        };
        let normalized = name.trim_start_matches('*').trim_start_matches("./");
        if normalized == asset_name && is_sha256_hex(hash) {
            return Ok(hash.to_ascii_lowercase());
        }
    }
    Err("发布校验清单中没有当前安装包的 SHA-256".to_string())
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut result: String = text.chars().take(max_chars).collect();
    result.push('…');
    result
}

fn extract_release_notes(body: &str) -> Vec<String> {
    let mut notes = Vec::new();
    let mut in_changed_section = false;
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            if in_changed_section {
                break;
            }
            if trimmed.to_ascii_lowercase().contains("what changed") {
                in_changed_section = true;
            }
            continue;
        }
        if !in_changed_section {
            continue;
        }
        let Some(item) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        else {
            continue;
        };
        let cleaned = item.replace("**", "").replace('\r', "").trim().to_string();
        if cleaned.is_empty() {
            continue;
        }
        notes.push(truncate_chars(&cleaned, MAX_NOTE_CHARS));
        if notes.len() >= MAX_NOTES {
            break;
        }
    }
    notes
}

fn format_published_date(value: Option<&str>) -> String {
    let Some(raw) = value else {
        return String::new();
    };
    DateTime::parse_from_rfc3339(raw)
        .map(|date| date.with_timezone(&Local).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|_| raw.chars().take(10).collect())
}

fn platform_asset_suffix() -> Result<&'static str, String> {
    #[cfg(target_os = "windows")]
    {
        if cfg!(target_arch = "x86_64") {
            Ok("windows-x64-setup.exe")
        } else {
            Err("当前 Windows 架构没有对应的预览版安装包".to_string())
        }
    }
    #[cfg(target_os = "linux")]
    {
        if cfg!(target_arch = "x86_64") {
            Ok("linux-x64.deb")
        } else {
            Err("当前 Linux 架构没有对应的预览版安装包".to_string())
        }
    }
    #[cfg(target_os = "macos")]
    {
        Ok("macos-universal.dmg")
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        Err("当前平台不支持应用内更新".to_string())
    }
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    #[serde(default)]
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    #[serde(default)]
    name: String,
    #[serde(default)]
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

fn select_latest_gh_release<'a>(releases: &'a [GhRelease], channel: &str) -> Option<&'a GhRelease> {
    releases
        .iter()
        .filter(|release| release_matches_channel(release, channel))
        .filter_map(|release| parse_semver(&release.tag_name).map(|version| (version, release)))
        .max_by(|left, right| left.0.cmp(&right.0))
        .map(|(_, release)| release)
}

fn release_matches_channel(release: &GhRelease, channel: &str) -> bool {
    if release.draft {
        return false;
    }
    let Some(tag) = release.tag_name.strip_prefix('v') else {
        return false;
    };
    if tag.is_empty() || tag.len() > 80 {
        return false;
    }
    // preview + development builds consume the preview channel.
    if channel == "production" {
        !release.prerelease && version_matches_channel(tag, channel)
    } else {
        release.prerelease && version_matches_channel(tag, channel)
    }
}

fn version_matches_channel(version: &str, channel: &str) -> bool {
    let Some(version) = parse_semver(version) else {
        return false;
    };
    if channel == "production" {
        version.pre.is_empty()
    } else {
        matches!(version.pre.first(), Some(PreId::Text(label)) if label == "preview")
    }
}

fn build_release_info(
    release: &GhRelease,
    tag: &str,
    version: &str,
    trusted_download_prefix: &str,
) -> Result<ReleaseInfo, String> {
    let suffix = platform_asset_suffix()?;
    let asset_name = format!("vein-{version}-{suffix}");
    let asset = release
        .assets
        .iter()
        .find(|asset| asset.name == asset_name)
        .ok_or_else(|| "此版本发布中没有当前系统的安装包".to_string())?;
    let checksums = release
        .assets
        .iter()
        .find(|asset| asset.name == "SHA256SUMS.txt")
        .ok_or_else(|| "此版本发布中缺少 SHA256SUMS.txt 校验清单".to_string())?;
    if asset.size == 0 || asset.size > 1024 * 1024 * 1024 {
        return Err("发布安装包大小无效".to_string());
    }
    if !is_safe_file_name(&asset.name)
        || !asset
            .browser_download_url
            .starts_with(trusted_download_prefix)
        || !checksums
            .browser_download_url
            .starts_with(trusted_download_prefix)
    {
        return Err("发布资产的下载地址不是官方更新来源".to_string());
    }
    Ok(ReleaseInfo {
        version: version.to_string(),
        tag: tag.to_string(),
        published_at: format_published_date(release.published_at.as_deref()),
        notes: extract_release_notes(release.body.as_deref().unwrap_or("")),
        asset_name,
        asset_size: asset.size,
        download_url: asset.browser_download_url.clone(),
        checksums_url: checksums.browser_download_url.clone(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PreId {
    Num(u64),
    Text(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SemVer {
    core: (u64, u64, u64),
    pre: Vec<PreId>,
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        match self.core.cmp(&other.core) {
            Ordering::Equal => {}
            ordering => return ordering,
        }
        match (self.pre.is_empty(), other.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => {
                for (left, right) in self.pre.iter().zip(other.pre.iter()) {
                    let ordering = match (left, right) {
                        (PreId::Num(a), PreId::Num(b)) => a.cmp(b),
                        (PreId::Num(_), PreId::Text(_)) => Ordering::Less,
                        (PreId::Text(_), PreId::Num(_)) => Ordering::Greater,
                        (PreId::Text(a), PreId::Text(b)) => a.cmp(b),
                    };
                    if ordering != Ordering::Equal {
                        return ordering;
                    }
                }
                self.pre.len().cmp(&other.pre.len())
            }
        }
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_semver(input: &str) -> Option<SemVer> {
    let trimmed = input.trim().trim_start_matches('v');
    let without_build = trimmed.split('+').next()?;
    let (core_text, pre_text) = match without_build.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (without_build, None),
    };
    let mut parts = core_text.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let mut pre = Vec::new();
    if let Some(pre_text) = pre_text {
        if pre_text.is_empty() {
            return None;
        }
        for part in pre_text.split('.') {
            if part.is_empty() || part.len() > 40 {
                return None;
            }
            if part.bytes().all(|byte| byte.is_ascii_digit()) {
                pre.push(PreId::Num(part.parse::<u64>().ok()?));
            } else if part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            {
                pre.push(PreId::Text(part.to_string()));
            } else {
                return None;
            }
        }
    }
    Some(SemVer {
        core: (major, minor, patch),
        pre,
    })
}

#[cfg(test)]
#[path = "updater_tests.rs"]
mod tests;
