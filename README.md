# Vein（知脉）

[English](README.md) | [中文](README.zh.md)

**A local-first, Markdown-native personal knowledge base for people and AI assistants.**

Vein keeps your notes as ordinary Markdown files on your computer. YAML frontmatter carries titles, tags, verification, freshness and trust information, while the note body stays readable in any text editor. The desktop app provides block editing and reading, a library with tabs, outlines, backlinks and a 3D graph. The `vein` CLI and MCP server let AI clients search, write, verify and review the same knowledge on demand. Full-text indexes are disposable, rebuildable caches, never a second copy of your knowledge.

## Status

- Current public preview: **`0.1.0-preview.12`**. Current local preview build: **`0.2.0-preview.7`** (not yet published to GitHub Releases). During development Vein publishes **preview builds only**; production/stable releases are disabled. Preview features, data formats and interfaces may change; back up your vault before upgrading.
- **Local preview build.** This tree is delivered locally as `0.2.0-preview.7`, building on the encrypted-secret work in `0.2.0-preview.1`, UI alignment in `0.2.0-preview.2`, result-list selection fix in `0.2.0-preview.3`, and the final link/encrypted-field interaction pass in `0.2.0-preview.4`. The `.5` visual/interaction sync adds a color brand mark and white-plate app icon across the app headers, launch screen, About dialog, installers and favicon; aligned settings-dialog and editor spacing; a logo-specific launch animation with reduced-motion support; a facts-only About dialog without a logo; a measured editor-toolbar overflow fix; a narrow-library header that yields its title instead of clipping icons; immediate appearance switching without artificial loading; in-control loading indicators only for real asynchronous work (switches, permission options, key-status reads and encrypted-content decryption); and a 200px write-permission select trigger whose long summary ends in an ellipsis while its hint list can use 240px. The `.6` settings-cleanup pass removes success-only inline status banners, the persistent settings summaries and redundant helper notes (including the AI-access footnote) while keeping validation/application errors inline and reporting completed actions through the top Toast; it also aligns the formal design pages and adds regression coverage. The `.7` compatibility fix removes legacy patrol notifications without a per-notification run snapshot when loading persisted patrol state, and prevents the detail dialog from borrowing the latest patrol run's time, counts, summary or findings for an old notification. The only version source, `release/preview.json`, reads `0.2.0-preview.7`. This build has not been tagged or published to GitHub Releases; the latest public preview remains `0.1.0-preview.12`, whose downloads below do not contain these changes.
- Preview builds are **not code-signed or notarized**. Windows SmartScreen or macOS Gatekeeper may block the first launch. On macOS you can allow the app under “System Settings → Privacy & Security”; the exact prompt depends on your OS version and is not guaranteed to succeed. The app can check official GitHub Releases manually or automatically (off by default), download the platform installer in the background and verify its SHA-256 against `SHA256SUMS.txt`; installation or restart always requires your confirmation and is never silent.
- No telemetry or cloud sync is included; the app does not upload your notes.

### Download

Get preview builds from [GitHub Releases](https://github.com/sorbte/vein/releases). Releases use English names (title `Vein <version> · Preview`, assets `vein-<version>-...`). The expected assets for `0.1.0-preview.12` are listed below; **check the Releases page for the assets that are actually available**, together with `SHA256SUMS.txt`.

| Platform | Expected file | Notes |
|---|---|---|
| Windows x64 | `vein-0.1.0-preview.12-windows-x64-setup.exe` | NSIS installer; requires the WebView2 Runtime (usually present on Windows 11) |
| Linux x64 | `vein-0.1.0-preview.12-linux-x64.deb` | Debian/Ubuntu package; requires the system WebKitGTK runtime |
| macOS (Intel and Apple Silicon) | `vein-0.1.0-preview.12-macos-universal.dmg` | Universal app image; unsigned and not notarized |

This is a development preview, not a production/stable release. Back up your vault and do not treat it as your only copy. A warning from SmartScreen or Gatekeeper does not mean the file was verified; use only assets from the official release page and check their checksums.

## Features

- **Markdown as the source of truth.** Notes are Markdown files with YAML frontmatter. Unknown frontmatter fields, line-ending style and body text are preserved; the search cache can be deleted and rebuilt.
- **Encrypted secrets in the desktop editor.** An encrypted value is stored as an inline Markdown field `[display](vein-secret:<payload>)`: the display text is ordinary, directly editable text while the ciphertext payload lives only in the link target. The display label is single-line, may be empty (an empty label keeps a clickable placeholder field with its payload; the inline field itself has no lock icon), is limited to 160 Unicode characters, and rejects CR/LF, other control characters and U+2028/U+2029. Inline encrypted fields use red text without an underline. The toolbar lock is enabled only when the editor has a caret or selection; a bare caret immediately creates a real placeholder whose default label is 加密文本, and the insert popup edits that placeholder live (pressing Esc cancels, removes it, and restores the caret (clicking outside also removes it without reclaiming focus)); a selection prefills the selected text as the display label and is replaced on confirmation. The insert popup anchors below the placeholder or selection. Typing at the end of a field's display text stays outside the field. In edit mode hovering a field shows just two icon actions (edit and remove). In read mode hovering shows a 260px read-only plaintext card with a tinted rounded content area and a copy icon that becomes a check with 已复制; the card stays open while the pointer is over it, and switching back to edit closes it. The Markdown backend treats token-shaped text inside inline code as a literal example, not a field (including multi-backtick and multiline spans), and the desktop editor uses the same multi-backtick and multiline span rules; update/prune operations ignore them, so do not put real encrypted fields inside inline code. The edit popup decrypts the actual value for viewing, copying and saving without changing the outer display text; there is no separate full-page view or tab. Removing encryption immediately turns the field back into plain display text and marks its secret id for cleanup; the entry is deleted only after this note saves successfully and no other note is dirty, when `secret_prune` scans every persisted note (inline fields and legacy fences) inside the same vault lock and removes only ids with no remaining reference in one atomic keystore rewrite. Save failures/conflicts or exiting unsaved keep the entry; after a successful prune call, all requested ids retire from the in-memory cleanup queue (entries still referenced remain in the keystore and can be re-enqueued by a later editor removal); scan/read or keystore failures abort cleanup without deleting anything and keep the ids pending for a later save without affecting the successful note save; an absent entry or missing keystore counts as cleared and never creates a keystore. The pending queue is in-memory only, so exiting before cleanup completes can leave an unreferenced keystore entry, but a referenced key is never deleted. Editing history is still irreversible (undo snapshots degrade and cannot revive the field). Legacy fenced `vein-secret` blocks remain readable and are masked in indexes and runtime HTML export (the desktop editor still shows legacy fences as ordinary code blocks); the desktop HTML export replaces them with a ciphertext-free placeholder. Search indexes, snippets and independent HTML exports never include the inline field ciphertext payload; only the visible display text remains. The desktop HTML export also masks or placeholder-renders token-shaped references and raw payloads in the document title, headings, table cells, regular code blocks and inline-code examples. The new **加密密钥** settings category (after AI 与 MCP, lock icon) automatically initializes the per-vault keystore, displays the real master-key card (fingerprint, protection, creation/rotation times, real secret count), supports confirmed master-key rotation, and exports/imports passphrase-protected `.veinkey` recovery backups; the UI never displays or copies real keys. If `secret_key_status` fails or the keystore is unreadable/corrupt, the page shows the error, retry and an unavailable card while import recovery stays available (rotate/export are disabled until status can be read again), and only a successful import refreshes the status.
- **Desktop workspace.** Tauri 2 + React 19 + TypeScript app with block editing and reading, headings, lists, tasks, quotes, callouts, code blocks, tables and dividers; toolbar, slash commands and `[[` link completion. A tabbed note library with folder groups (create folders, drag notes between groups with undo, and persisted empty custom folders), archive management, note metadata, rename/move, trust status, Markdown copy and single-note HTML export are included. The workspace also provides overlay scrollbars, per-tab editor/reading mode, side-panel state and article scroll position, paper-white/dark themes and global or per-note reading styles.
- **Connections and retrieval.** Wikilinks, block references, embeds and unresolved references; outline and live-derived backlink panels — click a backlink to jump to its exact paragraph in the source, or Ctrl/⌘-click to open it in a new tab; a searchable, zoomable 3D graph with filters and a node cap. `vein` CLI and MCP full-text search uses Tantivy with Chinese/English and code/error-code tokenization, tag/kind/freshness/trust filters and counts of omitted results. Desktop `Ctrl/⌘ + K` searches notes currently loaded in memory; use `vein search` or MCP `vein_search` for the indexed search.
- **Freshness and trust.** Independent verification and trust records (verifier type, basis, review date, expiry, superseded pointer and a trust review). For notes from non-human origins (import, scan, AI, legacy), body edits invalidate the trust review; human-authored notes are trusted by origin and ordinary edits do not demote them. Derived states such as `fresh`, `review_due`, `unverified`, `expired` and `inactive` are computed at read time. Default search returns only active, non-expired, effectively trusted notes.
- **AI access.** MCP over stdio and desktop-hosted local HTTP/HTTPS, all **disabled by default**. Read/search/folder listing are always available. The desktop permission multi-select independently manages **create**, **modify**, **delete** and **encrypt**: none selected means read-only; stdio defaults to create + modify when enabled, HTTP/HTTPS default to read-only, and none of these defaults grants encrypt; toggling one capability never adds or clears another. Each endpoint persists its authoritative `permissions = [...]` list in the canonical order create, modify, delete, encrypt. Legacy `mode` / `write_mode` tiers (`read-only` / `create-only` / `read-write`), `write_enabled` and `allow_delete` fields are still read for migration and written as conservative compatibility mirrors; they never grant encrypt. Permanent deletion is **off by default** and controlled solely by the independent delete permission. Create gates `vein_create`; modify gates update, verify, trust, move and leases; delete gates delete preview and delete; encrypt gates every secret tool (`vein_secret_list`, `vein_secret_use`, `vein_secret_reveal`, `vein_secret_encrypt`, `vein_secret_update`), and `vein_secret_update` also requires modify. A missing permission returns `READ_ONLY` with `details.reason = "permission_disabled"` and `required_permission`. HTTP and HTTPS are two independent local services: each has its own switch, Bearer access token, independent permissions, listen address/port and copyable client configuration; HTTPS additionally has its own TLS certificate (auto-generated on first enable when none is supplied). HTTP listens on loopback only; HTTPS can bind a non-loopback address once TLS is configured. Sixteen tools: `vein_search`, `vein_read`, `vein_folders`, `vein_create`, `vein_update`, `vein_verify`, `vein_trust`, `vein_move`, `vein_delete_preview`, `vein_delete`, `vein_lease`, `vein_secret_list`, `vein_secret_use`, `vein_secret_reveal`, `vein_secret_encrypt` and `vein_secret_update`. Keys stay in the program-side keystore and Markdown holds only ciphertext references plus visible display text; `vein_secret_encrypt` registers a secret and returns the field to place in a note without writing it, while `vein_secret_update` re-encrypts an existing field in two non-transactional steps: it updates keystore metadata first and then writes the note under `expected_revision`/lease; a failed note write leaves the note unchanged but `updated_at` may already have changed, and the unchanged data key keeps the old ciphertext decryptable. There is no per-secret policy or URL whitelist: `vein_secret_use` only injects a secret into a request to an https URL (or loopback http), rejects userinfo/query/fragment and encoded path traversal, and does not follow redirects. `vein_secret_reveal` has no program-side policy gate and must only be called when the user explicitly asks for or allows plaintext in the current conversation; that is a tool/protocol rule, not server-enforced consent. `vein_delete` requires a `preview_token` from the read-only `vein_delete_preview` tool (bound to the note id and revision, valid for 10 minutes); the AI must show the preview to the user and wait for explicit confirmation before deleting, and the token itself is not user consent. Note write tools and `vein_secret_update` return a `receipt` (`summary`, `target`, `changed`, `warnings` and more), and tool errors include `hint`, `retryable` and, where known, a `field`. The server also exposes an MCP prompt `skill` (commonly `/skill`) and declares note naming rules: `title` lives only in frontmatter, bodies must not repeat it as an H1 and start sections at `##`, and a note can belong to a `folder` grouping chosen from `vein_folders` or created by passing a new folder name. Writes use `expected_revision`, a vault lock, atomic replacement and idempotency keys.
- **Portable agent skill.** [`skills/vein-knowledge/SKILL.md`](skills/vein-knowledge/SKILL.md) gives AI clients a repeatable workflow for ingesting and organizing articles in Vein: search before writing, high-signal metadata, honest verify/trust steps, precise wikilinks, and post-write retrieval checks. The same text is served as the MCP `skill` prompt, so prompt-capable clients can invoke `/skill`; installation notes for skill-file clients are in [`skills/README.md`](skills/README.md).
- **Local runtime.** Read-only background patrol (review/expiry/trust, link and index health), in-app notifications with a secondary patrol-detail view, system notifications, tray residency and login autostart. The app menu provides update checks and a compact About dialog; preview update checks and downloads are verified and only install after confirmation. Patrol never edits notes, verifies notes or calls AI. Settings, tokens, TLS material and updater state live in the per-user desktop config, not in the vault.

## How it fits together

```text
People ─────── desktop app (Tauri 2 + React 19) ──┐
AI clients ─── MCP over stdio (vein process) ──────┤
AI clients ─── HTTP/HTTPS MCP (desktop-hosted) ───┼── vein-core (NoteService) ──► Markdown vault (source of truth)
Scripts ────── vein CLI ──────────────────────────┘                                └── rebuildable caches (Tantivy, manifest, link graph)
```

The CLI, MCP server and desktop app share one `vein-core` service and one Markdown vault. Configuring MCP alone does not make an AI automatically remember; add a client instruction such as “search Vein before technical tasks”.

## Quick start

### Run from source

You need Rust stable (`rust-version = "1.95"` or newer), Node.js 24, pnpm 11.21.0, and the Tauri 2 system prerequisites for your platform. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for details and the Linux package list.

```sh
git clone https://github.com/sorbte/vein.git
cd vein/crates/vein-desktop
pnpm install --frozen-lockfile
pnpm tauri dev
```

To build an unpacked development binary, run `pnpm tauri build --no-bundle` in the same directory; output goes to the repository's `target/release/` and reports the `development` channel. To use MCP over stdio from source, build the CLI at the repository root:

```sh
cargo build --release -p vein-cli
```

The resulting `vein` (`vein.exe` on Windows) is in `target/release/`. The current release workflow packages desktop installers only and does not ship the CLI; with an installer alone, use the desktop-hosted HTTP/HTTPS MCP.

On first launch the desktop app shows a fixed 680 × 520 setup window instead of creating or opening anything automatically. Its default candidate is the `Vein` folder under your system Documents directory; you can choose another empty folder or an existing vault, and only confirming the choice writes files. The chosen location is remembered in `vault-location.json` in the per-user app config directory. Later launches open that vault directly; change it under **Settings → Data & Index → Vault location**. `--vault <DIR>` or `VEIN_VAULT` bypasses the saved choice and attempts to open the given directory directly. A genuinely new vault gets `.vein/config.toml`, `notes/`, `assets/` and one editable, archivable welcome note. The CLI requires initialization first:

```sh
vein --vault "<ABSOLUTE_VAULT_PATH>" init
vein --vault "<ABSOLUTE_VAULT_PATH>" doctor
```

## Documentation

The detailed documentation is primarily in Chinese:

- [docs/README.md](docs/README.md) — documentation map
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — installation, desktop workflows, backup and preview limitations
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — prerequisites, development, builds, tests and CI
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, vault model, indexing, MCP, permissions and security boundaries
- [docs/MCP_CLIENT_SETUP.md](docs/MCP_CLIENT_SETUP.md) — AI client setup, tools, HTTP/HTTPS and TLS
- [docs/RELEASE.md](docs/RELEASE.md) — channels, version rules and release workflow
- [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [SUPPORT.md](SUPPORT.md) · [CHANGELOG.md](CHANGELOG.md)

## Contributing and security

Contributions and issue reports are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. Report security issues privately as described in [SECURITY.md](SECURITY.md); do not open a public issue for an unfixed vulnerability.

## License

Licensed under either [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. SPDX: `MIT OR Apache-2.0`.

Copyright © 2026 Vein contributors
