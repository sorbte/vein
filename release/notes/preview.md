# Vein `0.1.0-preview.8` · Preview

This is a **preview build** for development and evaluation. Vein currently publishes preview builds only; there is no production or stable release. The project is still under active development, so features, data formats, interfaces and performance may change.

## What changed since `0.1.0-preview.7`

- **Faster vault scans and reconciliation on Windows.** Note metadata is read during a single native directory traversal instead of one `stat` per file; directory-level canonicalization is cached. On the 50,000-note synthetic benchmark, end-to-end search and no-op reconciliation drop from roughly 4.9 s to about 0.5 s in the same-host reference runs.
- **Fairer in-process lock queueing.** Vault locks now use FIFO fair queueing. In a local mixed-load test with sustained readers and writers, successful writes improved to 40/40 and reads to 176/176 with zero `BUSY` results; cross-process advisory locks still require clients to retry after `BUSY`/timeout.
- **Lower peak memory for full-vault operations.** Doctor now streams notes instead of retaining a full-vault `LoadedNote` set, and index rebuilds serialize the graph cache from borrowed data while releasing document buffers earlier. Independent 50,000-note benchmark runs measured OS peak working set going from about 1,008 MB to 435 MB and peak private memory from about 1,058 MB to 451 MB, with quality anchors unchanged (18/18, Top-1 12/12, MRR 1.0). These figures are same-host synthetic references, not a performance guarantee.
- **Optional AI knowledge workflow skill.** The repository now includes `skills/vein-knowledge/SKILL.md`, a portable checklist for AI clients that ingest and organize articles through MCP: search before writing, metadata for discoverability, honest verify/trust records, precise wikilinks and post-write search checks. The skill is documentation for external AI clients and is not bundled into the desktop installer.

## Downloads

Use assets from the GitHub Release page and verify them against `SHA256SUMS.txt`. Release names and asset filenames use English ASCII naming.

| Platform | Expected asset | Notes |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.8-windows-x64-setup.exe` | NSIS installer; requires the Microsoft Edge WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.1.0-preview.8-linux-x64.deb` | Debian/Ubuntu package built on Ubuntu 22.04; requires the system WebKitGTK runtime and matching desktop dependencies |
| macOS (Intel and Apple Silicon) | `vein-0.1.0-preview.8-macos-universal.dmg` | Universal app image; unsigned and not notarized |

## Important preview limitations

- **Preview only.** This is not a production/stable release and should not be treated as one. Development builds are published as GitHub Pre-releases only; production releases are disabled during development.
- **Not signed, notarized, and no auto-update.** Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”, or open it from Finder; prompts vary by OS version. Download only from this repository's GitHub Releases and verify `SHA256SUMS.txt`.
- **Back up first.** Back up your vault (Markdown files, attachments and `.vein/config.toml`) and your local desktop configuration before installing or upgrading. Preview data formats and interfaces may change; do not use a preview as your only copy.
- **Validation scope.** The release is validated with synthetic data and a public-article proxy corpus, plus CI tests on Windows, Ubuntu and macOS runners. Real user vaults have not been validated by the publisher. Linux and macOS packages are built and tested in CI but their installed native desktop experience has not been manually validated on physical hardware; Windows is the best-covered desktop platform.
- **Known memory boundary.** A 15-minute release-QA desktop interaction test remained alive and functionally clean, but WebView2 retained substantial GPU private memory (about 313 MB at the end of the run). The ordinary search path also still briefly loads the graph cache (roughly 290–310 MB peak for the 50,000-note synthetic vault). These are known reference points, not a claim of aggressive memory reduction for the desktop shell or WebView2.
- **No bundled CLI.** The desktop installers do not include the separate `vein` CLI. Build it from source when you need the CLI or stdio MCP; see `docs/DEVELOPMENT.md`. The desktop app can host its own local HTTP/HTTPS MCP endpoints, which are disabled by default.
- **Desktop search scope.** `Ctrl/⌘ + K` searches notes already loaded in the desktop app; use `vein search` or MCP `vein_search` for full-text indexed search.

## Documentation

Release channels and version rules are documented in `docs/RELEASE.md`; setup and MCP connection details are in `docs/MCP_CLIENT_SETUP.md`. Issues and support guidance are in `SUPPORT.md`; report security vulnerabilities privately according to `SECURITY.md`.
