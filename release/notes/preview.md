# Vein `0.2.0-preview.2` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.1`

This is a UI alignment pass against the current design prototype. The installed desktop application was updated locally; the public release channel remains `0.1.0-preview.12`.

- **Insert-link now uses the shared remote-search component.** The toolbar link popover and the existing hover-pencil link editor share one trigger and result-listbox implementation. The insert-link search field uses `.remote-search` with the placeholder `搜索笔记标题或标签…`; its results are a `.remote-search-menu` portaled to `body` about 6px under the trigger instead of the old embedded `.editor-link-suggestions` list. Options are a single line with the file icon, title, right-side tag/update metadata and selected check. Input now goes through a 180ms debounce with a visible “正在搜索笔记…” spinner, stale-response protection, and loading / results / no-match states. The list overlays the lower part of the dialog rather than stretching it; keyboard selection, Enter behaviour, clearing, Escape and click selection still work. The empty-query state no longer renders a list.
- **Note-info selects match the shared select baseline.** The type, status and superseded-note listboxes in 笔记信息 now portal to `body`, use the shared right-aligned selected check and option text column, and open 6px under the trigger. Keyboard focus starts on the selected option; arrow keys, Home/End, Enter/Space and Escape are handled inside the listbox, and scrolling the form closes it.
- **MCP client configuration and permission copy.** The stdio client configuration JSON keeps `args` on one compact line and the modal returns to the design height (about 600×351); the stdio “复制” button is a primary action like the HTTP/HTTPS buttons. The three write-permission descriptions (stdio, HTTP, HTTPS) now use the design wording and no longer add the extra sentence or fourth line.
- **Archive grouping, order and delete confirmation.** Archiving records the source folder label. Archive management groups by that label (with tag / explicit-folder / note-tag fallbacks), orders groups like the library folder tree, and keeps the initial archived “每周回顾” under “记录”. The demo and native delete confirmations now use the design copy: single “删除这篇归档笔记？” / “将永久删除，无法恢复。” / “直接删除”, and plural “删除这 N 篇归档笔记？” / “删除 N 篇”.
- **Launch, onboarding and notification copy.** If native backend loading continues for more than four seconds, the launch screen switches to the design's slow-start message (`知识库有点大，正在整理本地索引与连接…`); completion, failure and retry reset the timer. The extra rule above the onboarding footer is removed. The first inspection notification action now reads “查看评审笔记” (it still opens the patrol detail).
- **Tests.** `tests/desktop-ui.test.mjs` now has 29 headless-Chrome regressions (up from 23): shared insert-link portal/loading/debounce/keyboard behaviour, note-info portal and check alignment, stdio config and permission hints, archive grouping and delete copy, notification copy, onboarding footer rule and the slow-launch state. The existing encrypted-field test's Tauri mock also received the minimal window metadata/event bridge so a transient shell-aware render no longer logs a `currentWindow` error.

## Compatibility and known limits

- This preview is UI-only: it changes no backend metadata schema and no vault format. The archive source-folder label is a UI-side value; within a session archive/unarchive maintain it, while after a native restart archive grouping falls back to the first tag or explicit folder metadata when available.
- The extra show/hide passphrase buttons in the key export/import dialogs are a software usability enhancement that the current design does not show. They were intentionally **kept** in this preview rather than removed; aligning that last point needs a product/design decision.
- The design prototype's application-menu/about version placeholders still show an older version than the software. That is a design-side cleanup, not a software defect; the software reports its actual build version.
- Existing keystores, encrypted inline fields and legacy `vein-secret` fenced blocks are unchanged. Recovery backups and encrypted-field behaviour are the same as `0.2.0-preview.1`.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.2` build was prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass.
- Desktop UI regressions: `pnpm test:ui` — 29 passed, 0 failed.
- Actual screenshots of the built frontend were checked against the design prototype for the insert-link states, note-info select geometry, stdio configuration modal, archive grouping and delete confirmation.
- No Rust source changed for this UI pass; the Rust workspace suite was last run on `0.2.0-preview.1`. Native file-picker, DPAPI and real-vault write operations were not manually re-tested here.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.2-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.2-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.2-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
