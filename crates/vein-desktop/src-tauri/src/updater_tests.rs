use super::*;

use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use std::time::{Duration, Instant};

fn spawn_files_server(build: impl FnOnce(&str) -> Vec<(String, Vec<u8>)>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let files = build(&base);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buffer = [0_u8; 8192];
            let Ok(count) = stream.read(&mut buffer) else {
                continue;
            };
            let request = String::from_utf8_lossy(&buffer[..count]);
            let path = request
                .lines()
                .next()
                .unwrap_or("")
                .split_whitespace()
                .nth(1)
                .unwrap_or("");
            let (status, body) = files
                .iter()
                .find(|(name, _)| name == path)
                .map(|(_, body)| ("200 OK", body.as_slice()))
                .unwrap_or(("404 Not Found", b"not found".as_slice()));
            let header = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(header.as_bytes());
            let _ = stream.write_all(body);
            let _ = stream.flush();
        }
    });
    base
}

fn platform_asset(version: &str) -> String {
    format!(
        "vein-{version}-{}",
        platform_asset_suffix().expect("supported platform")
    )
}

fn sha256_hex_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex_encode(&hasher.finalize())
}

fn fixture_files(
    base: &str,
    version: &str,
    payload: &[u8],
    checksum_override: Option<&str>,
) -> Vec<(String, Vec<u8>)> {
    let asset_name = platform_asset(version);
    let asset_url = format!("{base}/download/{asset_name}");
    let checksums_url = format!("{base}/download/SHA256SUMS.txt");
    let checksum = checksum_override
        .map(str::to_string)
        .unwrap_or_else(|| sha256_hex_bytes(payload));
    let releases = serde_json::json!([{
        "tag_name": format!("v{version}"),
        "draft": false,
        "prerelease": true,
        "published_at": "2026-12-26T08:32:53Z",
        "body": "## What changed\n\n- **First item.** Details here.\n- Second item.\n\n## Limitations\n\n- Ignored\n",
        "assets": [
            { "name": "SHA256SUMS.txt", "size": 100, "browser_download_url": checksums_url },
            { "name": asset_name, "size": payload.len(), "browser_download_url": asset_url }
        ]
    }])
    .to_string()
    .into_bytes();
    vec![
        ("/releases".to_string(), releases),
        (
            "/download/SHA256SUMS.txt".to_string(),
            format!("{checksum}  {asset_name}\n").into_bytes(),
        ),
        (format!("/download/{asset_name}"), payload.to_vec()),
    ]
}

fn test_manager(dir: &Path, base: &str, version: &str, channel: &str) -> Arc<UpdateManager> {
    let manager = Arc::new(UpdateManager {
        config_dir: dir.to_path_buf(),
        current_version: version.to_string(),
        channel: channel.to_string(),
        releases_url: format!("{base}/releases"),
        trusted_download_prefix: format!("{base}/download/"),
        use_system_proxy: false,
        inner: Mutex::new(UpdateInner::new()),
        check_lock: Mutex::new(()),
        cancel_generation: Arc::new(AtomicU64::new(0)),
    });
    manager.load_persisted();
    manager
}

fn wait_until_finished(manager: &UpdateManager) -> UpdateStateDto {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let state = manager.status();
        if state.status != "downloading" || Instant::now() >= deadline {
            return state;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[test]
fn semver_orders_preview_numbers_and_stable_releases() {
    assert!(parse_semver("v0.1.0-preview.10").unwrap() > parse_semver("v0.1.0-preview.9").unwrap());
    assert!(parse_semver("v0.1.0").unwrap() > parse_semver("v0.1.0-preview.9").unwrap());
    assert!(parse_semver("v0.2.0-preview.1").unwrap() > parse_semver("v0.1.0").unwrap());
    assert_eq!(
        parse_semver("v0.1.0-preview.8"),
        parse_semver("0.1.0-preview.8")
    );
    assert!(parse_semver("not-a-version").is_none());
    assert!(parse_semver("v0.1-preview.1").is_none());
}

#[test]
fn selects_highest_preview_release_and_ignores_drafts_and_stable() {
    let body = r#"[
      {"tag_name":"v0.1.0-preview.7","draft":false,"prerelease":true},
      {"tag_name":"v0.1.0-preview.10","draft":false,"prerelease":true},
      {"tag_name":"v9.9.9-preview.1","draft":true,"prerelease":true},
      {"tag_name":"v9.9.9","draft":false,"prerelease":false},
      {"tag_name":"not-semver","draft":false,"prerelease":true}
    ]"#;
    let releases: Vec<GhRelease> = serde_json::from_str(body).unwrap();
    let selected = select_latest_gh_release(&releases, "preview").unwrap();
    assert_eq!(selected.tag_name, "v0.1.0-preview.10");
    assert_eq!(
        select_latest_gh_release(&releases, "production")
            .expect("stable release")
            .tag_name,
        "v9.9.9"
    );
}

#[test]
fn extracts_notes_from_what_changed_section_and_formats_date() {
    let body = "Intro\n\n## What changed since `0.1.0-preview.7`\n\n- **First item.** Details here.\n- Second `item`.\n\n## Limitations\n\n- Do not include this.\n";
    let notes = extract_release_notes(body);
    assert_eq!(notes, vec!["First item. Details here.", "Second `item`."]);
    assert!(!notes.iter().any(|note| note.contains("Do not include")));
    assert_eq!(
        format_published_date(Some("2026-12-26T08:32:53Z")).len(),
        10
    );
    assert_eq!(format_published_date(None), "");
}

#[test]
fn checksum_manifest_requires_matching_entry_and_valid_hash() {
    let hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let text = format!("{hash}  ./other.exe\n{hash}  ./target.exe\n");
    assert_eq!(parse_sha256_manifest(&text, "target.exe").unwrap(), hash);
    assert!(parse_sha256_manifest(&text, "missing.exe").is_err());
    assert!(parse_sha256_manifest("short  target.exe\n", "target.exe").is_err());
}

#[test]
fn release_info_requires_current_platform_asset_and_official_urls() {
    let version = "0.1.0-preview.8";
    let asset_name = platform_asset(version);
    let base = OFFICIAL_DOWNLOAD_PREFIX.to_string() + &format!("v{version}");
    let mut release = GhRelease {
        tag_name: format!("v{version}"),
        body: Some("## What changed\n\n- Item one".to_string()),
        draft: false,
        prerelease: true,
        published_at: Some("2026-12-26T08:32:53Z".to_string()),
        assets: vec![
            GhAsset {
                name: asset_name.clone(),
                browser_download_url: format!("{base}/{asset_name}"),
                size: 32,
            },
            GhAsset {
                name: "SHA256SUMS.txt".to_string(),
                browser_download_url: format!("{base}/SHA256SUMS.txt"),
                size: 100,
            },
        ],
    };
    let info = build_release_info(
        &release,
        &format!("v{version}"),
        version,
        OFFICIAL_DOWNLOAD_PREFIX,
    )
    .unwrap();
    assert_eq!(info.asset_name, asset_name);
    assert_eq!(info.notes, vec!["Item one"]);
    assert_eq!(info.asset_size, 32);
    assert!(info.download_url.starts_with(OFFICIAL_DOWNLOAD_PREFIX));

    release.assets[0].browser_download_url = "https://evil.example/installer.exe".to_string();
    assert!(
        build_release_info(
            &release,
            &format!("v{version}"),
            version,
            OFFICIAL_DOWNLOAD_PREFIX
        )
        .is_err()
    );
    release.assets[0].browser_download_url = format!("{base}/{asset_name}");
    release.assets[0].name = "vein-0.1.0-preview.8-plan9.rpm".to_string();
    assert!(
        build_release_info(
            &release,
            &format!("v{version}"),
            version,
            OFFICIAL_DOWNLOAD_PREFIX
        )
        .is_err()
    );
}

#[test]
fn auto_update_setting_and_verified_pending_state_persist() {
    let dir = tempfile::tempdir().unwrap();
    let base = "http://127.0.0.1:9";
    let manager = test_manager(dir.path(), base, "0.1.0-preview.7", "preview");
    assert!(manager.launch_installer().is_err());
    let state = manager.set_auto_update(true).unwrap();
    assert!(state.auto_update);
    let persisted: PersistedUpdateState =
        serde_json::from_str(&fs::read_to_string(manager.state_path()).unwrap()).unwrap();
    assert!(persisted.auto_update);
    assert!(persisted.pending.is_none());

    let release = ReleaseInfo {
        version: "0.1.0-preview.8".to_string(),
        tag: "v0.1.0-preview.8".to_string(),
        published_at: "2026-12-26".to_string(),
        notes: vec!["Item".to_string()],
        asset_name: platform_asset("0.1.0-preview.8"),
        asset_size: 4,
        download_url: format!("{base}/download/asset"),
        checksums_url: format!("{base}/download/SHA256SUMS.txt"),
    };
    let pending = PendingUpdate {
        file_name: release.asset_name.clone(),
        sha256: sha256_hex_bytes(b"data"),
        release,
    };
    fs::create_dir_all(manager.updates_dir()).unwrap();
    fs::write(manager.pending_path(&pending), b"data").unwrap();
    let persisted = PersistedUpdateState {
        auto_update: true,
        last_checked_at: Some("2026-12-26T08:00:00Z".to_string()),
        pending: Some(pending),
    };
    fs::write(
        manager.state_path(),
        serde_json::to_string(&persisted).unwrap(),
    )
    .unwrap();
    let reloaded = test_manager(dir.path(), base, "0.1.0-preview.7", "preview");
    let state = reloaded.status();
    assert_eq!(state.status, "ready");
    assert!(state.verified);
    assert_eq!(state.progress.percent, 100);
    assert_eq!(state.release.unwrap().version, "0.1.0-preview.8");
    assert!(state.auto_update);

    // A pending entry whose file disappeared must not stay ready.
    fs::remove_file(
        reloaded
            .updates_dir()
            .join(platform_asset("0.1.0-preview.8")),
    )
    .unwrap();
    let missing_file = test_manager(dir.path(), base, "0.1.0-preview.7", "preview");
    assert_eq!(missing_file.status().status, "idle");
}

#[test]
fn pending_installer_is_discarded_once_current_version_catches_up() {
    let version = "0.1.0-preview.8";
    let base = "http://127.0.0.1:9";
    for current_version in [version, "0.1.0-preview.9", "0.1.0"] {
        let dir = tempfile::tempdir().unwrap();
        let manager = test_manager(dir.path(), base, "0.1.0-preview.7", "preview");
        let release = ReleaseInfo {
            version: version.to_string(),
            tag: format!("v{version}"),
            published_at: "2026-12-26".to_string(),
            notes: vec!["Item".to_string()],
            asset_name: platform_asset(version),
            asset_size: 4,
            download_url: format!("{base}/download/asset"),
            checksums_url: format!("{base}/download/SHA256SUMS.txt"),
        };
        let pending = PendingUpdate {
            file_name: release.asset_name.clone(),
            sha256: sha256_hex_bytes(b"data"),
            release,
        };
        fs::create_dir_all(manager.updates_dir()).unwrap();
        let installer = manager.pending_path(&pending);
        fs::write(&installer, b"data").unwrap();
        let persisted = PersistedUpdateState {
            auto_update: true,
            last_checked_at: Some("2026-12-26T08:00:00Z".to_string()),
            pending: Some(pending),
        };
        fs::write(
            manager.state_path(),
            serde_json::to_string(&persisted).unwrap(),
        )
        .unwrap();

        let restarted = test_manager(dir.path(), base, current_version, "preview");
        let state = restarted.status();
        assert_eq!(state.status, "idle", "current version {current_version}");
        assert!(!state.verified);
        assert!(state.release.is_none());
        assert!(!installer.exists(), "stale installer should be removed");
        assert!(restarted.launch_installer().is_err());
        let cleaned: PersistedUpdateState =
            serde_json::from_str(&fs::read_to_string(restarted.state_path()).unwrap()).unwrap();
        assert!(cleaned.pending.is_none());
        assert!(cleaned.auto_update);
    }
}

#[test]
fn check_download_and_sha256_verification_run_end_to_end() {
    let version = "0.1.0-preview.8";
    let payload = b"vein mock installer payload for updater tests".to_vec();
    let payload_for_server = payload.clone();
    let base =
        spawn_files_server(move |base| fixture_files(base, version, &payload_for_server, None));
    let dir = tempfile::tempdir().unwrap();
    let manager = test_manager(dir.path(), &base, "0.1.0-preview.7", "preview");
    let checked = manager.check();
    assert_eq!(checked.status, "available");
    assert!(checked.last_checked_at.is_some());
    assert_eq!(checked.progress.percent, 0);
    let release = checked.release.expect("release info");
    assert_eq!(release.version, version);
    assert_eq!(release.asset_size, payload.len() as u64);
    assert_eq!(
        release.notes,
        vec!["First item. Details here.", "Second item."]
    );
    assert_eq!(release.published_at.len(), 10);

    let started = manager.start_download().unwrap();
    assert!(matches!(started.status.as_str(), "downloading" | "ready"));
    let finished = wait_until_finished(&manager);
    assert_eq!(finished.status, "ready", "error: {:?}", finished.error);
    assert!(finished.verified);
    assert_eq!(finished.progress.percent, 100);
    assert_eq!(finished.progress.downloaded_bytes, payload.len() as u64);
    let saved = manager.updates_dir().join(platform_asset(version));
    assert_eq!(fs::read(&saved).unwrap(), payload);
    assert!(
        !manager
            .updates_dir()
            .join(format!("{}.part", platform_asset(version)))
            .exists()
    );
    let raw = fs::read_to_string(manager.state_path()).unwrap();
    assert!(raw.contains("\"pending\""));
    assert!(raw.contains(&sha256_hex_bytes(&payload)));

    // Ready state survives restart and is not lost by a non-destructive status poll.
    let reloaded = test_manager(dir.path(), &base, "0.1.0-preview.7", "preview");
    assert_eq!(reloaded.status().status, "ready");
    assert!(
        reloaded.check().status == "ready",
        "a check while ready must not discard the downloaded package"
    );
}

#[test]
fn checksum_mismatch_is_reported_and_leaves_no_installer() {
    let version = "0.1.0-preview.8";
    let payload = b"tampered payload".to_vec();
    let payload_for_server = payload.clone();
    let base = spawn_files_server(move |base| {
        fixture_files(base, version, &payload_for_server, Some(&"0".repeat(64)))
    });
    let dir = tempfile::tempdir().unwrap();
    let manager = test_manager(dir.path(), &base, "0.1.0-preview.7", "preview");
    assert_eq!(manager.check().status, "available");
    manager.start_download().unwrap();
    let finished = wait_until_finished(&manager);
    assert_eq!(finished.status, "error");
    assert_eq!(finished.error_stage.as_deref(), Some("download"));
    assert!(finished.error.unwrap().contains("SHA-256"));
    assert!(!finished.verified);
    let file_name = platform_asset(version);
    assert!(!manager.updates_dir().join(&file_name).exists());
    assert!(
        !manager
            .updates_dir()
            .join(format!("{file_name}.part"))
            .exists()
    );
    // A failed download keeps the discovered release so retry/download can work.
    assert!(finished.release.is_some());
}

#[test]
fn cancelling_download_cleans_partial_file_and_returns_to_available() {
    let version = "0.1.0-preview.8";
    let payload = vec![7_u8; 256 * 1024];
    let payload_for_server = payload.clone();
    let base =
        spawn_files_server(move |base| fixture_files(base, version, &payload_for_server, None));
    let dir = tempfile::tempdir().unwrap();
    let manager = test_manager(dir.path(), &base, "0.1.0-preview.7", "preview");
    assert_eq!(manager.check().status, "available");
    let started = manager.start_download().unwrap();
    assert_eq!(started.status, "downloading");
    let cancelling = manager.cancel_download();
    assert_eq!(cancelling.status, "available");
    assert!(!cancelling.verified);
    assert_eq!(cancelling.progress.downloaded_bytes, 0);
    assert!(cancelling.release.is_some());
    let file_name = platform_asset(version);
    assert!(!manager.updates_dir().join(&file_name).exists());
    let persisted: PersistedUpdateState =
        serde_json::from_str(&fs::read_to_string(manager.state_path()).unwrap()).unwrap();
    assert!(persisted.pending.is_none());
    // A new attempt can start immediately while an old worker may still be
    // unwinding; only the current generation may publish its verified file.
    let retry_started = manager.start_download().unwrap();
    assert_eq!(retry_started.status, "downloading");
    let retried = wait_until_finished(&manager);
    assert_eq!(retried.status, "ready", "error: {:?}", retried.error);
    assert!(retried.verified);
    assert_eq!(
        fs::read(manager.updates_dir().join(&file_name)).unwrap(),
        payload
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let leftovers: Vec<_> = fs::read_dir(manager.updates_dir())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".part"))
            .collect();
        if leftovers.is_empty() {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "stale partial files were not cleaned"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn check_failure_is_reported_and_older_previews_are_never_offered() {
    let base = spawn_files_server(|_| Vec::new());
    let dir = tempfile::tempdir().unwrap();
    let manager = test_manager(dir.path(), &base, "0.1.0", "development");
    let failed = manager.check();
    assert_eq!(failed.status, "error");
    assert_eq!(failed.error_stage.as_deref(), Some("check"));
    assert!(failed.error.is_some());
    assert!(failed.release.is_none());

    let version = "0.1.0-preview.8";
    let payload = b"payload".to_vec();
    let payload_for_server = payload.clone();
    let base =
        spawn_files_server(move |base| fixture_files(base, version, &payload_for_server, None));
    let dev_dir = tempfile::tempdir().unwrap();
    let dev_manager = test_manager(dev_dir.path(), &base, "0.1.0", "development");
    let checked = dev_manager.check();
    assert_eq!(checked.status, "up_to_date");
    assert!(checked.release.is_none());

    let older_dir = tempfile::tempdir().unwrap();
    let older_manager = test_manager(older_dir.path(), &base, "0.1.0-preview.7", "preview");
    assert_eq!(older_manager.check().status, "available");

    let same_preview = test_manager(dev_dir.path(), &base, version, "preview");
    let current = same_preview.check();
    assert_eq!(current.status, "up_to_date");
    assert!(current.release.is_none());
}

#[test]
#[ignore = "requires network access to GitHub Releases"]
fn live_github_preview_check_and_verified_download() {
    let dir = tempfile::tempdir().unwrap();
    let manager = Arc::new(UpdateManager::new(
        dir.path().to_path_buf(),
        "0.0.0-preview.1",
        "preview",
    ));
    let checked = manager.check();
    assert_eq!(
        checked.status, "available",
        "check error: {:?}",
        checked.error
    );
    let release = checked.release.expect("release info");
    assert!(parse_semver(&release.version).is_some());
    assert!(release.asset_name.contains(&release.version));
    assert!(!release.notes.is_empty(), "release notes should be parsed");
    assert!(release.asset_size > 1_000_000);
    let started = manager.start_download().unwrap();
    assert!(matches!(started.status.as_str(), "downloading" | "ready"));
    let deadline = Instant::now() + Duration::from_secs(180);
    let mut state = manager.status();
    while state.status == "downloading" && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(150));
        state = manager.status();
    }
    assert_eq!(state.status, "ready", "download error: {:?}", state.error);
    assert!(state.verified);
    assert_eq!(state.progress.downloaded_bytes, release.asset_size);
    let path = manager.updates_dir().join(&release.asset_name);
    assert_eq!(fs::metadata(&path).unwrap().len(), release.asset_size);
    let expected = manager
        .inner
        .lock()
        .unwrap()
        .pending
        .as_ref()
        .expect("pending verified installer")
        .sha256
        .clone();
    assert_eq!(sha256_hex_file(&path), expected);
}

fn sha256_hex_file(path: &Path) -> String {
    let bytes = fs::read(path).unwrap();
    sha256_hex_bytes(&bytes)
}

#[cfg(target_os = "windows")]
#[test]
fn windows_installer_command_is_passive_update_with_relaunch() {
    let installer = Path::new(r"C:\Temp\vein-setup.exe");
    let command = windows_installer_command(installer);
    let args: Vec<String> = command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert_eq!(args, ["/P", "/UPDATE", "/R"]);
    assert_eq!(command.get_program(), std::ffi::OsStr::new(installer));
    assert_eq!(command.get_current_dir(), Some(Path::new(r"C:\Temp")));
}
