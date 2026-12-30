# Vein `0.2.0-preview.7` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.6`

This build fixes a legacy patrol-notification data mismatch. It keeps the visual, brand, loading, settings-feedback and compatibility changes delivered through `0.2.0-preview.6`.

- **Old notifications no longer borrow the latest patrol run.** A persisted patrol notification from before per-notification run snapshots could have its title and body taken from an old notice while the detail dialog filled its time, “共 0 项” count, summary and finding list from the newest `recentPatrol`. That made an old “巡检发现 1 个新问题” notification appear beside “共 0 项 / 巡检完成：未发现问题。” The two records came from different patrol runs; this was a data-binding bug, not a false-positive patrol finding.
- **Legacy notices are cleared when patrol state loads.** `vein-runtime` now detects persisted notifications without their own `PatrolRun` snapshot (the pre-snapshot file shape has no `run` field, which deserializes as `None`), removes those entries, and atomically writes the cleaned `patrol-state.json`. Dedupe keys, the latest run, its timestamps and valid notifications with their own snapshots are retained. If the write-back fails, the legacy entries are still excluded from the current session, a warning is recorded, and the cleanup is retried on the next load without blocking startup. New notifications continue to store the run that created them.
- **Frontend defense no longer falls back to the newest run.** The patrol detail binding stopped merging `runtimeInfo.recentPatrol` into a runtime notification that lacks its own snapshot. Only the browser demo mode uses its standalone demo snapshot. If an unexpected snapshotless notice reaches the defensive path, the dialog shows that notice's own time, title and body, labels it “历史通知”, and explains “这条历史通知未保存逐项发现明细。” No new-run counts, summary or findings are mixed in. New or already-clean runtime data never enters this legacy state.

## Compatibility and known limits

- This build changes the patrol-state loader, the desktop notification detail binding, tests, demo/version metadata and documentation. It does **not** change patrol detection rules, notification trigger rules, Rust backend public interfaces, keystore formats, Markdown/vault formats or MCP permissions.
- The only state-file cleanup is removal of in-app notifications that have no per-notification `PatrolRun` snapshot. The latest run, dedupe history and valid new-format notifications remain; no notes, metadata or vault files are touched.
- The normal visual and interaction design for current-format patrol notifications is unchanged. The defensive historical-notification message is an internal compatibility path and is not shown after cleanup.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.7` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “系统设置 → 隐私与安全性”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Rust runtime: `cargo test -p vein-runtime -- --test-threads=1` — **107 passed, 0 failed**. New `patrol::tests::legacy_notifications_without_run_are_pruned_and_persisted` verifies that a pre-snapshot notification file (missing the `run` key) loses only the legacy entry, is written back atomically, and keeps valid notifications, dedupe keys and the latest run. The existing round-trip and corrupt-file quarantine tests continue to pass. `cargo fmt --all -- --check` passes.
- Frontend `pnpm typecheck` and `pnpm build` pass.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner: 110 passed, 0 failed (including the 12 files under `src/lib`: 69 passed).
- Desktop UI regressions: `pnpm test:ui` — **41 passed, 0 failed**. The new native-mock case covers a legacy notification without its own `patrolRun` alongside a latest `recentPatrol` reporting no findings: the dialog keeps the old title, summary and time, adds the “历史通知” marker, shows no “共 0 项” or newest summary/count, and renders the correct missing-detail message. Existing settings-feedback, loading, theme, toolbar, library-width, link/encryption and About regressions remain green.
- The legacy on-disk shape was also checked against the persisted patrol state that exhibited the mismatch: it contained a pre-snapshot notification without `run`, while the latest run reported 0 findings. No personal note content was changed.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.7-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.7-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.7-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
