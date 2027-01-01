# Vein `0.4.0-preview.3` · Preview

This is a **preview build** for development and evaluation. Vein publishes preview builds only; there is no production or stable release. Features, data formats, interfaces and performance may change. `0.4.0-preview.3` was built and verified locally on Windows x64 and is **not published yet**; the latest public preview is `0.3.0-preview.1`. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed

- **Capsule boundary caret positioning.** Fixed an editor bug where inline code, note links or encrypted fields directly adjacent to following text with no space (for example `1231` followed by inline code `` `231231231` `` followed by `321`) caused the caret bar to paint inside the capsule when clicking before the next character, while typing landed outside or ArrowLeft moved inside the capsule. Every caret position intended for the outside start immediately after a capsule now uses a transient zero-width caret anchor right after the capsule so the painted caret, DOM selection and input destination all sit outside the capsule before the next glyph. This applies when deleting a separating space after a capsule, clicking the right margin, code-tail →/End/Esc, outside-boundary IME composition and outside click normalization. The anchor is removed when the caret leaves or text is entered and is stripped before saving, so it never enters Markdown.
- **Inside-capsule typing extends labels; outside typing stays outside.** When the caret is inside a note-link, inline-code or encrypted-field label (including the label tail and right-inner-padding clicks), direct typing, Space and Chinese IME preedit/commits stay inside that label while preserving the link target (`data-link`) and encrypted payload. Typing at the outside boundary immediately after a capsule goes into the following plain text. Backspace on the outside anchor deletes one character at the capsule tail and keeps the caret there; forward Delete removes the first following plain-text character and keeps the outside caret. Encrypted label's 160-code-point limit is enforced after IME composition ends so preedit text is never rewritten mid-composition.
- **Chinese / English interface language (carried from preview.1 / preview.2).** Settings → Appearance starts with an **Interface language** select control offering 中文 (default) and English (a `.info-select settings-select` 200 × 32 px trigger backed by a hidden native `<select>`). Selecting a language applies immediately to menus, settings pages, editor tools and popovers, dialogs, launch/onboarding, graph labels, window titles and the tray menu, and persists in local desktop settings (`[ui].language`).
- **Defaults, persistence and repair.** Existing configs without `[ui].language` load as Chinese. English is stored as `"en"`, Chinese as `"zh-CN"`. An invalid hand-edited value is normalized back to Chinese at startup and written back. Older desktop versions ignore the key and keep their Chinese interface.
- **User data is not rewritten by a language switch or this cursor fix.** Note bodies, filenames, frontmatter, folder names, keystore and other user data stay unchanged. Custom folder names are shown verbatim. Untitled new notes keep the canonical persisted fallback `未命名笔记` while the UI shows the localized placeholder; demo and seed content is not translated.

## Compatibility and known limits

- **No data or schema migration.** Existing notes, vault configuration, keystore, settings and installation directory are preserved.
- **Backend-generated text can remain Chinese.** System/patrol notification bodies, patrol summaries and low-level backend error strings are not localized.
- **Preview only.** `0.4.0` is the current minor target line; `0.3.1` was a local-only revision line superseded by this build. Production/stable releases are disabled during development. Nothing is published to GitHub by this local build.
- **Not signed or notarized.** Windows SmartScreen may block first launch of preview builds. In-app updates check GitHub Releases and verify `SHA256SUMS.txt`.
- **Back up first.** Back up your vault before upgrading and export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.

## Verification

- Build: `node scripts/build-release.mjs` produced `target/release-artifacts/vein-0.4.0-preview.3-windows-x64-setup.exe` (17,899,738 bytes; SHA-256 `090cc97e9773f07fe6bd075379480d5619f61191378e38878e708b1ef7a2d421`); installer `FileVersion` and `ProductVersion` report `0.4.0-preview.3`. Release binary `target/release/vein-desktop.exe` (65,275,043 bytes, SHA-256 `d64675bb5cfaf9a2600696e419b64522959e49f10441a3ad52ae928a6426cd8f`) also reports `0.4.0-preview.3` (Tauri patches bundle type metadata before embedding, so the embedded installed binary hash differs from the unpatched path).
- Local update: the installer was applied passively with `/P /UPDATE /R` over the locally installed `0.4.0-preview.2`. The app was relaunched from the original `%LOCALAPPDATA%\知脉` location; the installed `vein-desktop.exe` reports `FileVersion`/`ProductVersion` `0.4.0-preview.3` (65,275,043 bytes; SHA-256 `96c759f6505e6e48e179942d378f0a64ddeb7cd01b39ff0bafba598e7535e759`), the uninstall entry reports `DisplayVersion` `0.4.0-preview.3`, the running process's WebView2 reports `--webview-exe-version=0.4.0-preview.3`, and the stored `desktop-settings.toml` still keeps `language = "zh-CN"`.
- Frontend automated checks on the final source: `pnpm build` (`tsc --noEmit` + Vite) passed; all 19 pure-logic `.test.ts` files passed (142 tests, 0 failed); `pnpm test:ui` passed all **64** real-browser UI tests on the final bundle, including the new pixel-diff painted-caret regression covering zero-space `1231` + inline code + `321` clicks, space-deletion anchor placement, ZW-anchor Backspace/Delete (with and without `<strong>` wrappers), IME starting on the outside anchor, ArrowRight leaving the anchor, Space inside inline code, read-mode cleanup, and 158-character label IME preedit overflow (enforced to ≤160 only at compositionend).
- Rust checks: Rust source is unchanged from `0.4.0-preview.2` and compiled successfully during the release build; Rust test suites were not rerun for this frontend-only fix.
- Release metadata: `node scripts/release-meta.mjs` reports version `0.4.0-preview.3`, tag `v0.4.0-preview.3`, `publish: false`.
- Design & review: the confirmed rule was first updated in the local design prototype (`editor.html`, `editor.js`, `components/editor/rich-text-events.js`, `README.md`, `annotations.json`) and verified with pixel-diff caret checks in both Chrome and Edge before syncing to software. An independent read-only code review flagged six issues; all were verified and fixed (ZW-anchor Backspace/Delete semantics, IME-composition-safe anchor cleanup, encrypted-label 160 limit deferred past composition with caret offset preservation, ambiguous boundary re-pinning, unified inside-code Space rule, cached selection normalization, and stricter pixel-cluster/exact-text assertions) and rerun through the full UI suite.
- Manual limit: the installed native app was verified for version, relaunch, WebView runtime version and preserved settings; cursor click/IME interactions are covered by automated real-browser tests against the production bundle, not by manual mouse clicks inside the native WebView2 window.

## Downloads

When published, expected assets (actual files and checksums will be listed on [GitHub Releases](https://github.com/sorbte/vein/releases); the latest public preview remains `0.3.0-preview.1` until then):

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.4.0-preview.3-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.4.0-preview.3-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.4.0-preview.3-macos-universal.dmg` | Universal app image; unsigned and not notarized |
| CLI (Windows/Linux/macOS) | `vein-cli-0.4.0-preview.3-*` | Lightweight packages; no desktop binaries or runtime |
| Checksums | `SHA256SUMS.txt` | SHA-256 manifest generated for the release assets |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Editor behavior is described in `docs/USER_GUIDE.md` and user-visible changes in `CHANGELOG.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
