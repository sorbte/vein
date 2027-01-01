# Vein `0.4.0-preview.2` · Preview

This is a **preview build** for development and evaluation. Vein publishes preview builds only; there is no production or stable release. Features, data formats, interfaces and performance may change. `0.4.0-preview.2` was built and verified locally on Windows x64 and is **not published yet**; the latest public preview is `0.3.0-preview.1`. Actual publication status, files and checksums are listed on [GitHub Releases](https://github.com/sorbte/vein/releases); repository version bumps and local builds do not by themselves publish a release.

## What changed

- **Chinese / English interface language.** Settings → Appearance now starts with an **Interface language** select control offering 中文 (default) and English. Collapsed, it shows only the current value; opening it shows a listbox with 中文 and English and a check on the current item. It reuses the shared settings select (`.info-select settings-select`): a 200 × 32 px trigger, a hidden native `<select>` as the single value source, keyboard/outside-click handling and portal-placed listbox. Selecting a language applies immediately to menus, settings pages, editor tools and popovers, dialogs, the launch and first-run screens, graph labels, native window titles and the system-tray menu, and is saved in local desktop settings (`[ui].language`) so the next launch keeps it. The setting is independent of themes and reading styles and keeps the existing 24 px dialog safe area and dark/light appearance.
- **Defaults, persistence and repair.** Existing configs without `[ui].language` load as Chinese. English is stored as `"en"`, Chinese as `"zh-CN"`. A hand-edited invalid value is normalized back to Chinese at startup and written back so later settings saves are not blocked. Older desktop versions ignore the key and keep their Chinese interface; saving other settings preserves unknown fields.
- **User data is not rewritten by a language switch.** Note bodies, filenames, frontmatter, folder names, the keystore and other user data stay unchanged. Custom folder names are always shown verbatim, even when they match a dictionary key. Untitled new notes keep the canonical persisted fallback `未命名笔记` while the UI displays the localized placeholder; demo and seed note content is not translated.
- **Carried fixes.** This release also includes `0.3.1-preview.1`'s Windows installer branding, in-place update and passive installer-launch fixes.

## Compatibility and known limits

- **No data or schema migration.** Existing notes, vault configuration, keystore, settings and installation directory are preserved. Language preference lives in the local desktop settings file, not in the vault.
- **Backend-generated text can remain Chinese.** System/patrol notification bodies, patrol-generated summaries and low-level backend error strings are not localized. Errors or cached status text that were already displayed before a language switch can keep the previous language until the panel is reopened or refreshed.
- **Startup hint before the runtime snapshot.** The launch screen and first-run onboarding use a local stored language hint before the native runtime snapshot is available; when that hint is missing or stale they show Chinese first and update after the snapshot is ready.
- **Preview only.** `0.4.0` is the current minor target line because the interface language is a new user-visible capability; `0.3.1` was a local-only revision line superseded by this build. Production/stable releases are disabled during development.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. In-app updates use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Nothing installs or restarts without your confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and local desktop configuration before upgrading. Export an `.veinkey` recovery backup from 设置 → 加密密钥 if you rely on encrypted contents.

## Verification

- Build: `node scripts/build-release.mjs` produced `target/release-artifacts/vein-0.4.0-preview.2-windows-x64-setup.exe` (17,899,983 bytes; SHA-256 `4c34df19a05a8fbd8985dfc5acc6a72a6ebbad4222e383c0085bc76473cc9d99`); installer `FileVersion` and `ProductVersion` report `0.4.0-preview.2`; the release executable reports the same version (65,274,873 bytes; SHA-256 `509cd845fe264cf62d50218503604a6cedca0e7d68e4961205b1e8de1c755ba8`).
- Local update: the installer was applied passively with `/P /UPDATE /R` over the locally installed `0.4.0-preview.1`. The running app was relaunched from the original `%LOCALAPPDATA%\知脉` location; the installed `vein-desktop.exe` reports `FileVersion`/`ProductVersion` `0.4.0-preview.2` (65,274,873 bytes; SHA-256 `5db9261898e381cdef852e26eb3e807f85bf610a309a289e6b22c8f1491b1b32`), the uninstall entry reports `DisplayVersion` `0.4.0-preview.2`, and the bundled `WebView2Loader.dll` is unchanged. The stored `desktop-settings.toml` keeps `language = "zh-CN"` and the relaunched window opened in Chinese by default.
- Frontend: this follow-up is frontend-only; `pnpm typecheck` and `pnpm build` passed. All 19 pure-logic `.test.ts` files passed (142 tests). `pnpm test:ui` passed all 63 real-browser UI tests on the final build, including the dropdown regression: the old segmented control is gone; the visible trigger is a `role="combobox"` with 200 × 32 px size and shows 中文 by default; a hidden native `<select>` offers `zh-CN` then `en`; opening shows the two options, choosing English closes the list and updates the trigger and runtime settings; reload restores English from runtime settings; switching back restores Chinese; and an invalid persisted language is repaired and later saves can still select English.
- Rust checks: Rust code is unchanged from `0.4.0-preview.1` and compiled successfully in the release build. The Rust test commands recorded for preview.1 were not rerun for this frontend-only follow-up.
- Release metadata: `node scripts/release-meta.mjs` reports version `0.4.0-preview.2`, tag `v0.4.0-preview.2`, `publish: false`.
- Design review: a temporary select draft (`tmp-language-select.html`) was rendered in real Chrome at 1440×900, checked collapsed (中文, 200 × 32 px), expanded (listbox 中文 / English with current check) and selected (English, menu closed), then removed. Both formal local design prototypes `editor.html` and `components-dialogs.html` and the annotation/README were synced to the same `.info-select settings-select` dropdown; the old segmented control and its 196 px CSS/JS were removed. Design materials are local and not part of this repository.
- Code/doc review: the final diff was self-reviewed against the existing `.settings-select` contract and tests; no blocker was found. The independent review recorded for preview.1 remains applicable to shared i18n behavior; this follow-up changed only the control presentation and its tests.
- Manual limit: the installed native app was verified for version, saved default language and relaunch; the select interaction is covered by real-browser tests against the production bundle, but the native WebView dropdown was not clicked manually.

## Downloads

When published, expected assets (actual files and checksums will be listed on [GitHub Releases](https://github.com/sorbte/vein/releases); the latest public preview remains `0.3.0-preview.1` until then):

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.4.0-preview.2-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.4.0-preview.2-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.4.0-preview.2-macos-universal.dmg` | Universal app image; unsigned and not notarized |
| CLI (Windows/Linux/macOS) | `vein-cli-0.4.0-preview.2-*` | Lightweight packages; no desktop binaries or runtime |
| Checksums | `SHA256SUMS.txt` | SHA-256 manifest generated for the release assets |

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Interface language behavior and limits are described in `docs/USER_GUIDE.md` and `docs/COMPATIBILITY.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
