# Vein `0.1.0-preview.10` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change.

## What changed since `0.1.0-preview.9`

- **Patrol details → Note filters now selects the matching library category.** Clicking the single **Note filters** action in a patrol detail previously applied the broad “review only” view, which could look unchanged for a broken-link notice. The backend now preserves the specific patrol target and the action maps it to the matching library filter: broken-link notices open **Broken links / references**, review-due notices open **Review due**, and expired notices open **Expired**. Index-health and other findings without a review subcategory fall back to all review-related notes. A specific toast confirms the applied filter and focus moves to the library filter button. Older persisted notifications are mapped from their saved navigation target as well.
- **Archived notes are clearly distinguished in the graph.** Archived notes remain in the graph so real links still resolve, but they no longer look like active notes:
  - archived nodes render as **hollow solid rings in muted ink** instead of solid dark dots, and no longer receive the active-node glow;
  - canvas labels are muted and prefixed **`已归档 · <title>`**, so the state is visible without clicking;
  - the graph summary adds **`含 N 篇已归档（空心圆）`** when archived notes are in the current view;
  - neighbour chips, keyboard announcements and search focus include the archived state, while the inspector continues to mark the node **已归档** and offers no direct “open note” action — use the archive manager to unarchive or delete it.
  - Active notes keep solid dots and unresolved references keep dashed hollow rings. The distinction uses theme palette tokens and works in both light and dark themes.
- **Version and release metadata** were bumped to `0.1.0-preview.10`; the in-browser demo updater now models an update from preview.9 to preview.10 with notes for these fixes.

## Downloads

Use assets from the GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.10-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.1.0-preview.10-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.1.0-preview.10-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Important preview limitations

- **Preview only.** This is not a production/stable release and should not be treated as one. Development builds are published as GitHub Pre-releases only; production releases are disabled during development.
- **Not signed or notarized.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. In-app updates only use official GitHub Releases and verify `SHA256SUMS.txt` after download, but that is not code signing, notarization or a signed update manifest. Installation and restart always require your confirmation.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy.
- **Validation scope.** Automated checks include the workspace Rust tests, formatting, Clippy, frontend typecheck, pure-logic tests and production build, real Windows update-flow checks, and three-platform installer builds in GitHub Actions. Real user vaults have not been validated by the publisher. Linux and macOS packages are built and tested in CI but their installed native desktop experience has not been manually validated on physical hardware; Windows is the best-covered desktop platform.
- **Known memory boundary (not re-measured for this preview).** A previous 15-minute release-QA desktop interaction test remained alive and functionally clean, but WebView2 retained substantial GPU private memory (about 313 MB at the end of the run). The ordinary search path also still briefly loads the graph cache (roughly 290–310 MB peak for the 50,000-note synthetic vault). These are reference points, not a claim of aggressive memory reduction for the desktop shell or WebView2.
- **No bundled CLI.** The desktop installers do not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; see `docs/DEVELOPMENT.md`. The desktop app can host its own local HTTP/HTTPS MCP endpoints, which are disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
