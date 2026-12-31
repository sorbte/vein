# Vein `0.3.0-preview.1` · Preview

This is a **preview build** for development and evaluation. Vein publishes preview builds only; there is no production or stable release. Features, data formats, interfaces and performance may change. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed

This release synchronizes the approved rich-text editor design into the desktop app, along with the link, encrypted-field and inline-code capsule refinements from the latest design rounds.

- **Toolbar and text formatting.** The editor toolbar is regrouped into history, text format, text style, list/paragraph and insert groups. It now offers undo/redo/clear formatting, bold, italic, underline, strikethrough, superscript, subscript, inline code, text color, background color, unordered lists, ordered list styles, indentation, line height, links, tables, dividers and inline encrypted fields. Selection formatting supports pending styles for the next typed characters when only a caret is present. Text style, color and list controls live in concise popovers without titles or helper copy; Esc and outside clicks close them in layers.
- **Colors and the custom picker.** Text color offers a 32-color palette and background color offers a 40-color palette, both with reset entries and a custom picker. The picker provides hue, saturation/value and alpha controls plus HEX, A, R, G and B fields; valid edits apply live and stay open, invalid or incomplete input is marked without changing the selection. Repeated live edits keep the original selection and update existing color spans instead of nesting redundant wrappers. A pastel highlight chosen on otherwise uncolored text gets a readable dark foreground automatically; an explicit text color is preserved.
- **Lists, indentation and line height.** Ordered lists switch between classic, Chinese and outline numbering and propagate the chosen style across the contiguous ordered list run. Indentation is available for paragraphs, quotes, callouts, tasks and lists (lists nest up to three levels; ordinary blocks up to four). Line height offers default and seven ratios and affects only empty/new lines, so existing text is not reflowed.
- **Inline code pill.** Inline code is a padded rounded pill with renderable empty placeholder and edit-mode caret anchor. Typing continues inside the code, toggling from inside unwraps it, and read mode removes edit-only anchors and typing markers.
- **Link and encrypted capsules.** Note links are blue capsules with a chain-link glyph; encrypted fields are red capsules with a lock glyph, thin inset ring, 6px radius and 4px transparent margins. Edit mode uses real non-editable glyph nodes so the caret lands after the glyph; read mode restores the same glyph through a pseudo-element. Icon and left-padding clicks enter the label start, right-padding clicks reach the label tail, and the transparent margins remain ordinary text. Opening Backspace deletes preceding plain text instead of cloning a capsule, and empty links are cleaned up after deleting their label; empty encrypted labels keep their clickable placeholder.
- **Safe editing boundaries.** Formatting, color and inline-code commands that intersect an encrypted field are rejected with the plain-text notice. Encrypted labels remain plain text, payloads stay untouched, and selection/copy/remove/export behavior remains covered by regression tests.
- **Reliable saving and selection.** Inline changes made through the rich toolbar (colors, inline code and other marks) mark the note dirty and autosave through the normal persistence path. Cross-block selections are rejected instead of reusing an older single-block range, clear formatting at a caret keeps an encrypted field and its payload intact rather than flattening it, whitespace and soft breaks inside formatting survive sanitisation, and toolbar picker widths recover after closing the overflow menu and widening the window.

## Compatibility and known limits

- **No schema or data migration.** Existing Markdown, frontmatter, folders, key stores, links and encrypted fields load unchanged. The fix does not rewrite notes on disk until you edit them.
- **Inline formatting is Markdown inline HTML.** Bold/italic/underline/strikethrough/superscript/subscript/inline code and controlled color, background and inline line-height spans are saved using the existing limited inline HTML whitelist. External Markdown tools that do not render inline HTML may show literal tags; unknown tags, styles and unsafe `var()` values are dropped or escaped on the next edit.
- **Block-level layout is device-local presentation memory.** Indentation, ordered-list numbering style and per-item list depth are stored in the desktop WebView's local presentation store keyed by the current vault and note id, not in Markdown. They survive normal saves and reopening the same note on the same device (including after Markdown splits a multi-item list into single-item blocks), but are not included in vault backups, are not synchronized across devices, and are lost or stop matching when text is rewritten externally or WebView storage is cleared. Line height chosen for a new empty line is a seed: once text is typed it persists as a controlled inline `.rt-lh` span in Markdown. An empty styled block that is never typed into is not preserved.
- **Preview only.** Production/stable releases are disabled during development. Linux and macOS assets are built by their native GitHub Actions runners; local validation was performed on Windows x64.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and local desktop configuration before upgrading. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.

## Verification

- Frontend: `pnpm typecheck` and `pnpm build` passed. All 18 frontend `.test.ts` files — **136/136 passed**, including 13 rich-text inline/sanitisation/round-trip cases and 4 presentation persistence cases.
- Desktop UI regression: `pnpm test:ui` — **61/61 passed, 0 failed** (about two minutes in headless Chrome). New coverage includes the five-group toolbar and text-style popover, color palettes and custom RGBA picker, list markers and style propagation, list/paragraph indentation, inline-code placeholder/typing/read cleanup, link and encrypted capsule click zones and Backspace, line-height seeds, inline-format autosave/reload, cross-block selection rejection, overflow-menu picker-width recovery, clear-format encryption preservation, and block-presentation save/reload through the mock native backend.
- Rust: `cargo fmt --all -- --check` passed. `cargo clippy -p vein-runtime -p vein-desktop --all-targets --locked -- -D warnings` passed. `cargo test -p vein-runtime --lib --locked -- --test-threads=1` — **65 passed, 0 failed**. `cargo test -p vein-desktop --all-targets --locked -- --test-threads=1` — **98 passed, 1 failed, 1 ignored**; the single failure is the pre-existing Windows environment-privilege limitation in `vault_location::tests::failed_copy_removes_partial_target_and_leaves_source` (removal requires privileges not available in this environment, OS error 1314), unchanged by this release.
- CI: `.github/workflows/ci.yml` runs frontend typecheck, all 18 pure logic tests, build and the browser UI suite, plus Rust and three-platform CLI packaging. The preview release workflow requires a successful CI run for the tagged commit and builds the Windows, Linux and macOS desktop installers plus the CLI packages.

## Downloads

Download assets from the official GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.3.0-preview.1-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.3.0-preview.1-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.3.0-preview.1-macos-universal.dmg` | Universal app image; unsigned and not notarized |
| CLI (Windows/Linux/macOS) | `vein-cli-0.3.0-preview.1-*` | Lightweight packages; no desktop binaries or runtime |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
