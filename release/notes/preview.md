# Vein `0.2.0-preview.11` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed since `0.2.0-preview.10`

This build fixes a note-link interaction defect in task lists, lists and paragraphs. It keeps the visual, brand, loading, settings-feedback, compatibility, patrol-notification, wide-editor, dialog/notification and 24px dialog safe-area changes delivered through `0.2.0-preview.10`.

- **Enter inside a note link no longer exposes an internal ID.** When the caret was inside the text of a link backed by a stable ID, pressing Enter in a task item, list item or paragraph could split the range at a link boundary and clone an empty `<a>` shell into the new row. The inline HTML sanitizer then used `data-link` as a fallback label, so the new item displayed a raw blue `id:<ULID>` (for example, in a task created from a “未命名笔记” link). The labelled link and its target were intact; the defect was the empty clone and the display fallback, not user data or link resolution. The formal design prototype had the same fallback.
- **Empty link shells are discarded.** The desktop `sanitizeInlineHtml` and the formal design prototype's `safeInlineHtml` now derive a link label only from actual text content. A textless anchor is dropped and its `data-link` is never used as visible link text. Real labelled links keep their visible label, target, `href` and class. After the fix, pressing Enter inside the “未命名笔记” link keeps the complete link in the original task and creates an empty next task (`<br>`) with no duplicate link or raw ID; later tasks remain unchanged. The same cleaning covers Enter splitting in task lists, unordered/ordered lists and paragraphs, while ordinary text and labelled links are unchanged.
- **Previously saved malformed rows are not rewritten.** Rows already stored in a user's notes with a raw-ID label are not automatically deleted or rewritten, so the app does not silently alter note content. A user can manually remove the affected row or undo the edit. New edits no longer generate that malformed row.

## Compatibility and known limits

- This build changes the desktop inline HTML sanitizer, the matching cleaning rule in the formal design prototype, UI regression coverage, design notes, version metadata and project documentation. It does **not** change Rust sources, Tauri commands, the Rust updater, persisted storage formats, saved note files, Markdown link syntax, stable-ID rules, MCP, encryption, layout, visual styling, ordinary text behavior or the visible label of real links.
- Real labelled links and ordinary text keep their existing behavior. The change only removes textless link shells created by rich-text splitting; it does not repurpose a link's internal target as its label.
- Existing malformed rows that were already saved to notes remain as they are and require manual removal or undo. Historical content is not migrated automatically.
- Temporary confirmation design files and their local preview server were removed after the approved change was synchronized into the formal design and the application.

## Important preview limitations

- **Preview only.** This is a local build; production/stable releases are disabled during development. This `0.2.0-preview.11` build is prepared for local installation and is not published to GitHub Releases.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “系统设置 → 隐私与安全性”, or open it from Finder; prompts vary by OS version. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.
- **No bundled CLI.** The desktop installer does not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; the desktop app can host its own local HTTP/HTTPS MCP endpoints, disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Verification

- Frontend `pnpm typecheck` and `pnpm build` pass after the fix.
- Desktop UI regressions: `pnpm test:ui` — **45 passed, 0 failed** (about 80.9 seconds). The case count increased from 44 to 45 with the new real-Chrome test `Enter inside a task wikilink keeps the link in the original item and leaves the next item empty`. The test inserts a stable-ID link labelled “未命名笔记” into a task, places the caret at the end of the link text and presses Enter; it asserts that the original task keeps the single complete link and its target, the next task is an empty `<br>` with no anchor and no raw `id:<ULID>`, and later tasks are preserved. The new case passes in the full suite.
- All 15 frontend pure-logic `.test.ts` files pass under Node's test runner: **110 passed, 0 failed**.
- No Rust sources changed in this interaction-fix build, so Rust suites were not rerun for `0.2.0-preview.11`. The `0.2.0-preview.9` runtime result (108 passed) and desktop-crate run (98 passed / 1 pre-existing environment-permission failure / 1 ignored) remain historical records, not reruns for this build.
- Formal design: `safeInlineHtml` is synchronized with the same fix; the design README records the `.11` entry, and the `editor-task-enter-01` rule note takes the annotation total from 69 to **70**. All **13 HTML pages** report **ISSUES 0** at both sizes, and all **70 annotations resolve**. Design version placeholders are `.11` and demo-next `.12`. Temporary confirmation files and their preview server are removed.

## Downloads

Use assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming. No `0.2.0-preview.11` assets have been published to GitHub Releases; the local Windows installer built for this version is for the current machine's evaluation only.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.2.0-preview.11-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.2.0-preview.11-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.2.0-preview.11-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
