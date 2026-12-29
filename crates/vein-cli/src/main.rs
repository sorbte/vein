use std::io::{IsTerminal as _, Read as _, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::str::FromStr;

use chrono::NaiveDate;
use clap::{ArgAction, Parser, Subcommand, ValueEnum};
use serde::Serialize;
use vein_core::config::{McpPermission, McpPermissions, McpWriteMode, ReviewPolicy};
use vein_core::doctor::run_doctor;
use vein_core::model::{
    Actor, CreateInput, MoveInput, NoteKind, NoteOrigin, NoteStatus, Patch, TrustInput,
    UpdateInput, VerifyInput, WriteContext,
};
use vein_core::search::SearchInput;
use vein_core::secret::{
    SecretKind, SecretPolicy, SecretStore, default_keystore_path, extract_secret_blocks,
    inspect_keystore_status, render_secret_block,
};
use vein_core::{CoreError, ErrorCode, NoteService};

#[derive(Parser)]
#[command(
    name = "vein",
    version,
    about = "Vein personal knowledge base (CLI + stdio MCP)"
)]
struct Cli {
    /// Vault directory (defaults to current directory). Can also use VEIN_VAULT.
    #[arg(long, global = true, env = "VEIN_VAULT")]
    vault: Option<PathBuf>,
    /// Cache base directory (defaults to the per-user cache dir). Can also use VEIN_CACHE_DIR.
    #[arg(long = "cache-dir", global = true, env = "VEIN_CACHE_DIR")]
    cache_dir: Option<PathBuf>,
    /// Local Vein config directory holding the program-side secret keystore (defaults to the per-user config dir). Can also use VEIN_CONFIG_DIR.
    #[arg(long = "config-dir", global = true, env = "VEIN_CONFIG_DIR")]
    config_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Initialize a vault (creates .vein/config.toml, notes/ and assets/).
    Init {
        /// IANA timezone used to compute "today"; defaults to the system timezone.
        #[arg(long)]
        timezone: Option<String>,
    },
    /// Search the knowledge base (reconciles the cache first).
    Search {
        query: String,
        #[arg(long, value_delimiter = ',')]
        tags: Vec<String>,
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        include_expired: bool,
        #[arg(long)]
        include_inactive: bool,
        #[arg(long)]
        include_untrusted: bool,
        #[arg(long, default_value_t = 8)]
        limit: usize,
    },
    /// Read a note by stable id or vault-relative .md path.
    Read {
        #[arg(long)]
        id: Option<String>,
        #[arg(long)]
        path: Option<String>,
    },
    /// Create a new note.
    Create {
        title: String,
        #[arg(long)]
        body: Option<String>,
        #[arg(long)]
        body_file: Option<PathBuf>,
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        kind: Option<String>,
        /// Library folder name (display grouping, not a filesystem directory).
        #[arg(long)]
        folder: Option<String>,
        #[arg(long, value_delimiter = ',')]
        tags: Vec<String>,
        #[arg(long, value_delimiter = ',')]
        aliases: Vec<String>,
        #[arg(long = "applies-to", value_delimiter = ',')]
        applies_to: Vec<String>,
        #[arg(long = "source", value_delimiter = ',')]
        sources: Vec<String>,
        #[arg(long)]
        verified: bool,
        #[arg(long)]
        verification_basis: Option<String>,
        #[arg(long)]
        review_policy: Option<String>,
        #[arg(long)]
        review_after: Option<String>,
        #[arg(long)]
        expires_at: Option<String>,
        #[arg(long)]
        idempotency_key: Option<String>,
        #[arg(long)]
        path: Option<String>,
        /// Provenance used for the default trust policy (defaults to human for CLI authors).
        #[arg(long)]
        origin: Option<String>,
    },
    /// Update specific fields of a note using expected_revision. Changing the
    /// title without --aliases preserves the old title as an alias unless the
    /// name is already claimed by another note.
    Update {
        id: String,
        #[arg(long)]
        expected_revision: String,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        body: Option<String>,
        #[arg(long)]
        body_file: Option<PathBuf>,
        #[arg(long)]
        append: Option<String>,
        #[arg(long)]
        append_file: Option<PathBuf>,
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        kind: Option<String>,
        /// Library folder name; pass an empty string to clear the explicit folder.
        #[arg(long)]
        folder: Option<String>,
        #[arg(long, value_delimiter = ',')]
        tags: Option<Vec<String>>,
        #[arg(long, value_delimiter = ',')]
        aliases: Option<Vec<String>>,
        #[arg(long = "applies-to", value_delimiter = ',')]
        applies_to: Option<Vec<String>>,
        #[arg(long = "source", value_delimiter = ',')]
        sources: Option<Vec<String>>,
        #[arg(long)]
        review_after: Option<String>,
        #[arg(long)]
        expires_at: Option<String>,
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        superseded_by: Option<String>,
    },
    /// Mark a note verified (records verified_by=human for CLI).
    Verify {
        id: String,
        #[arg(long)]
        expected_revision: String,
        #[arg(long)]
        verification_basis: Option<String>,
        #[arg(long)]
        review_policy: Option<String>,
        #[arg(long)]
        review_after: Option<String>,
        #[arg(long)]
        expires_at: Option<String>,
    },
    /// Record a trust review (records trust_reviewed_by=human for CLI).
    Trust {
        id: String,
        #[arg(long)]
        expected_revision: String,
        #[arg(long, action = ArgAction::Set)]
        trusted: bool,
        #[arg(long)]
        basis: Option<String>,
    },
    /// Rename or move a note file, preserving id and revision.
    Move {
        id: String,
        #[arg(long)]
        expected_revision: String,
        #[arg(long)]
        new_path: String,
        #[arg(long, default_value_t = true, action = ArgAction::Set)]
        update_backlinks: bool,
    },
    /// Permanently delete a note (no trash or undo).
    Delete {
        id: String,
        #[arg(long)]
        expected_revision: String,
        #[arg(long)]
        idempotency_key: String,
    },
    /// Human-only: adopt an unmanaged Markdown file in place, preserving its original text as the body.
    Adopt {
        /// Vault-relative path to an existing .md file not yet managed by Vein.
        path: String,
        /// Optional title; defaults to the first H1 or file stem.
        #[arg(long)]
        title: Option<String>,
    },
    /// Task-level lease operations.
    Lease {
        #[arg(value_enum)]
        action: LeaseAction,
        id: String,
        #[arg(long = "token", alias = "lease-token")]
        lease_token: Option<String>,
        #[arg(long)]
        ttl_seconds: Option<u64>,
    },
    /// Read or change vault configuration.
    Config {
        #[command(subcommand)]
        command: ConfigCommand,
    },
    /// Inspect note, link, trust, lease and cache health (read-only on Markdown).
    Doctor {
        /// Strictly hash every Markdown file instead of trusting stat fast-path.
        #[arg(long)]
        check: bool,
    },
    /// Force a full rebuild of the derived search cache.
    Reindex,
    /// Index cache operations.
    Index {
        #[command(subcommand)]
        command: IndexCommand,
    },
    /// Print the derived link graph.
    Graph,
    /// Show inbound links for a note (optionally for one block).
    Backlinks {
        id: String,
        #[arg(long)]
        block: Option<String>,
    },
    /// Run the stdio MCP server. Disabled by default; enable explicitly first.
    Mcp,
    /// Manage encrypted secret content and the program-side JSON keystore.
    Secret {
        #[command(subcommand)]
        command: SecretCommand,
    },
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum LeaseAction {
    Acquire,
    Renew,
    Release,
    Takeover,
    Status,
}

#[derive(Subcommand)]
enum ConfigCommand {
    /// Print the resolved vault configuration.
    Get,
    /// Explicitly enable/disable stdio MCP and set its independent permissions.
    SetStdio {
        #[arg(long, action = ArgAction::Set)]
        enabled: bool,
        /// Legacy preset applied before explicit permission flags:
        /// read-only clears all three, create-only grants only create, and
        /// read-write grants create + modify while preserving delete.
        /// Omit to keep the currently configured permissions.
        #[arg(long)]
        mode: Option<String>,
        /// Independently allow or forbid creating notes.
        #[arg(long, action = ArgAction::Set)]
        allow_create: Option<bool>,
        /// Independently allow or forbid updating, verifying, trusting, moving
        /// and leasing existing notes.
        #[arg(long, action = ArgAction::Set)]
        allow_modify: Option<bool>,
        /// Independently allow or forbid permanent deletion. Omit to keep the
        /// current value unless --mode cleared it.
        #[arg(long, action = ArgAction::Set)]
        allow_delete: Option<bool>,
    },
}

#[derive(Subcommand)]
enum SecretCommand {
    /// Initialize the per-vault keystore (system-random master key) or show its status.
    Init,
    /// Rotate the master key; data keys are rewrapped without rewriting notes.
    Rotate,
    /// List secret metadata for this vault; never prints secret values.
    List,
    /// Human-only: encrypt a value read from stdin and append a secret block to a note.
    Add {
        /// Note id that will receive the encrypted block.
        note: String,
        /// Non-secret display label for this secret.
        #[arg(long)]
        label: String,
        /// password, api-key, token, private-key, certificate, totp or generic.
        #[arg(long, default_value = "generic")]
        kind: String,
        /// URL prefix that the broker-side HTTP use action may access (repeatable).
        #[arg(long = "allow-url", value_delimiter = ',')]
        allow_url: Vec<String>,
        /// Explicitly allow the plaintext to be returned to an AI chat later.
        #[arg(long)]
        allow_chat_plaintext: bool,
    },
    /// Human-only: find a secret block by id in the vault, decrypt it, and print plaintext.
    Show { id: String },
    /// Change one secret's MCP policy. Never callable through MCP itself.
    Policy {
        id: String,
        #[arg(long)]
        allow_chat_plaintext: Option<bool>,
        /// Add URL prefixes allowed for the broker-side HTTP action (repeatable).
        #[arg(long = "add-allow-url", value_delimiter = ',')]
        add_allow_url: Vec<String>,
        /// Remove all existing allowed URL prefixes before adding any new ones.
        #[arg(long)]
        clear_allow_urls: bool,
    },
}

#[derive(Subcommand)]
enum IndexCommand {
    /// Show current cache generation and document counts.
    Status,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            let _ = writeln!(std::io::stderr(), "error: {err}");
            ExitCode::from(exit_code(err.code))
        }
    }
}

fn exit_code(code: ErrorCode) -> u8 {
    match code {
        ErrorCode::InvalidInput | ErrorCode::PathOutsideVault => 2,
        ErrorCode::NotFound => 3,
        ErrorCode::RevisionConflict => 4,
        ErrorCode::Busy => 5,
        ErrorCode::LeaseHeld | ErrorCode::LeaseLost => 6,
        ErrorCode::TargetExists | ErrorCode::AmbiguousId => 7,
        ErrorCode::IndexUnavailable => 8,
        ErrorCode::ReadOnly => 9,
        ErrorCode::Internal => 1,
    }
}

fn vault_path(cli: &Cli) -> PathBuf {
    cli.vault
        .clone()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn config_dir_path(cli: &Cli) -> Result<PathBuf, CoreError> {
    if let Some(dir) = &cli.config_dir {
        return Ok(dir.clone());
    }
    directories::ProjectDirs::from("", "vein", "vein")
        .map(|dirs| dirs.config_dir().to_path_buf())
        .or_else(|| directories::BaseDirs::new().map(|dirs| dirs.config_dir().join("vein")))
        .ok_or_else(|| CoreError::internal("could not resolve the local Vein config directory"))
}

fn read_secret_from_stdin() -> Result<String, CoreError> {
    let mut text = String::new();
    std::io::stdin()
        .lock()
        .read_to_string(&mut text)
        .map_err(|_| CoreError::internal("failed to read secret value from stdin as UTF-8"))?;
    while text.ends_with('\n') || text.ends_with('\r') {
        text.pop();
    }
    if text.is_empty() {
        return Err(CoreError::invalid_input(
            "secret value is empty; pipe the value to stdin",
        ));
    }
    Ok(text)
}

fn print_json<T: Serialize>(value: &T) -> Result<(), CoreError> {
    let text = serde_json::to_string_pretty(value)
        .map_err(|_| CoreError::internal("failed to encode result as JSON"))?;
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{text}").map_err(|_| CoreError::internal("failed to write result"))?;
    Ok(())
}

fn read_body_arg(
    direct: Option<String>,
    file: Option<PathBuf>,
    allow_missing: bool,
) -> Result<Option<String>, CoreError> {
    if direct.is_some() && file.is_some() {
        return Err(CoreError::invalid_input(
            "provide only one of --body/--append or --body-file/--append-file",
        ));
    }
    if let Some(text) = direct {
        return Ok(Some(text));
    }
    if let Some(path) = file {
        let text = std::fs::read_to_string(&path)
            .map_err(|_| CoreError::invalid_input("failed to read body file as UTF-8"))?;
        return Ok(Some(text));
    }
    if allow_missing {
        Ok(None)
    } else {
        Err(CoreError::invalid_input("a body is required"))
    }
}

fn parse_policy(value: Option<String>) -> Result<Option<ReviewPolicy>, CoreError> {
    match value {
        None => Ok(None),
        Some(text) => ReviewPolicy::parse(text.trim()).map(Some).ok_or_else(|| {
            CoreError::invalid_input(format!(
                "invalid review_policy `{text}`; expected fast, normal, slow or none"
            ))
        }),
    }
}

fn parse_date(text: &str) -> Result<NaiveDate, CoreError> {
    NaiveDate::parse_from_str(text.trim(), "%Y-%m-%d").map_err(|_| {
        CoreError::invalid_input(format!("invalid date `{text}`; expected YYYY-MM-DD"))
    })
}

fn parse_optional_date(value: Option<String>) -> Result<Option<NaiveDate>, CoreError> {
    match value {
        None => Ok(None),
        Some(text) => parse_date(&text).map(Some),
    }
}

fn parse_date_patch(value: Option<String>) -> Result<Patch<NaiveDate>, CoreError> {
    match value {
        None => Ok(Patch::Missing),
        Some(text) if text.eq_ignore_ascii_case("null") => Ok(Patch::Null),
        Some(text) => parse_date(&text).map(Patch::Value),
    }
}

fn parse_string_patch(value: Option<String>) -> Patch<String> {
    match value {
        None => Patch::Missing,
        Some(text) if text.eq_ignore_ascii_case("null") => Patch::Null,
        Some(text) => Patch::Value(text),
    }
}

fn run_secret(
    command: SecretCommand,
    vault: &std::path::Path,
    cache_override: Option<PathBuf>,
    config_dir: &std::path::Path,
) -> Result<(), CoreError> {
    let note = NoteService::open_system(vault, cache_override)?;
    let keystore_path = default_keystore_path(config_dir, &note.vault_root);
    match command {
        SecretCommand::Init => {
            let store = SecretStore::init_or_open(&keystore_path, &note.vault_root)?;
            print_json(&store.status())
        }
        SecretCommand::Rotate => {
            let mut store = SecretStore::open(&keystore_path, &note.vault_root)?;
            print_json(&store.rotate_master_key()?)
        }
        SecretCommand::List => {
            let status = inspect_keystore_status(&keystore_path)?;
            let secrets = if status.initialized {
                SecretStore::open(&keystore_path, &note.vault_root)?.list_secrets()
            } else {
                Vec::new()
            };
            print_json(&serde_json::json!({
                "keystore": status,
                "secrets": secrets
            }))
        }
        SecretCommand::Add {
            note: note_id,
            label,
            kind,
            allow_url,
            allow_chat_plaintext,
        } => {
            let kind = SecretKind::parse(&kind).ok_or_else(|| {
                CoreError::invalid_input(format!(
                    "invalid secret kind `{kind}`; expected password, api-key, token, private-key, certificate, totp or generic"
                ))
            })?;
            let plaintext = read_secret_from_stdin()?;
            note.read_by_id(note_id.trim())?;
            let mut store = SecretStore::init_or_open(&keystore_path, &note.vault_root)?;
            let (block, summary) = store.add_secret(
                kind,
                &label,
                SecretPolicy {
                    allow_plaintext_to_chat: allow_chat_plaintext,
                    allow_url_prefixes: allow_url,
                },
                &plaintext,
            )?;
            let read = note.read_by_id(note_id.trim())?;
            let input = UpdateInput {
                append: Some(render_secret_block(&block)),
                ..Default::default()
            };
            match note.update(
                note_id.trim(),
                &read.revision,
                input,
                &WriteContext::human(),
            ) {
                Ok(view) => print_json(&serde_json::json!({
                    "secret_id": summary.id,
                    "note_id": view.id,
                    "path": view.path,
                    "revision": view.revision,
                    "block": block,
                    "policy": summary.policy
                })),
                Err(err) => {
                    if let Err(rollback) = store.discard_secret(&summary.id) {
                        eprintln!(
                            "warning: failed to roll back the unused secret keystore entry {}: {rollback}",
                            summary.id
                        );
                    }
                    Err(err)
                }
            }
        }
        SecretCommand::Show { id } => {
            let store = SecretStore::open(&keystore_path, &note.vault_root)?;
            let mut blocks = Vec::new();
            for path in vein_core::store::enumerate_note_paths(&note.vault_root, &note.config)? {
                let Ok(read) = note.read_by_path(&path) else {
                    continue;
                };
                for block in extract_secret_blocks(&read.body) {
                    if block.id == id.trim() {
                        blocks.push(block);
                    }
                }
            }
            if blocks.is_empty() {
                return Err(CoreError::not_found(format!(
                    "no secret block with id `{}` was found in this vault",
                    id.trim()
                )));
            }
            if blocks.len() > 1 {
                return Err(CoreError::invalid_input(format!(
                    "secret block `{}` appears more than once in this vault; remove duplicates first",
                    id.trim()
                )));
            }
            if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
                return Err(CoreError::invalid_input(
                    "`vein secret show` requires an interactive terminal for both input and output; plaintext is never printed through a pipe, redirected output or non-interactive process",
                ));
            }
            let mut stdout = std::io::stdout().lock();
            let mut stderr = std::io::stderr().lock();
            write!(
                stderr,
                "将在当前终端显示秘密 `{}` 的明文。输入该 id 以确认，其他输入取消：",
                id.trim()
            )
            .map_err(|_| CoreError::internal("failed to write the reveal confirmation prompt"))?;
            stderr.flush().map_err(|_| {
                CoreError::internal("failed to flush the reveal confirmation prompt")
            })?;
            drop(stderr);
            let mut confirmation = String::new();
            std::io::stdin()
                .read_line(&mut confirmation)
                .map_err(|_| CoreError::internal("failed to read the reveal confirmation"))?;
            if confirmation.trim() != id.trim() {
                return Err(CoreError::invalid_input(
                    "reveal confirmation did not match the secret id; no plaintext was shown",
                ));
            }
            let plaintext = store.decrypt_block(&blocks[0])?;
            stdout
                .write_all(plaintext.as_bytes())
                .map_err(|_| CoreError::internal("failed to write secret plaintext"))?;
            if !plaintext.ends_with('\n') {
                stdout
                    .write_all(b"\n")
                    .map_err(|_| CoreError::internal("failed to write secret plaintext"))?;
            }
            Ok(())
        }
        SecretCommand::Policy {
            id,
            allow_chat_plaintext,
            add_allow_url,
            clear_allow_urls,
        } => {
            let mut store = SecretStore::open(&keystore_path, &note.vault_root)?;
            let current = store.secret(id.trim()).ok_or_else(|| {
                CoreError::not_found(format!("secret `{}` does not exist", id.trim()))
            })?;
            let mut policy = current.policy;
            if let Some(value) = allow_chat_plaintext {
                policy.allow_plaintext_to_chat = value;
            }
            if clear_allow_urls {
                policy.allow_url_prefixes.clear();
            }
            policy.allow_url_prefixes.extend(add_allow_url);
            let updated = store.set_policy(id.trim(), policy)?;
            print_json(&updated)
        }
    }
}

fn run(cli: Cli) -> Result<(), CoreError> {
    let vault = vault_path(&cli);
    let cache_override = cli.cache_dir.clone();
    let config_dir = config_dir_path(&cli)?;
    match cli.command {
        Command::Init { timezone } => {
            let result = NoteService::init(&vault, timezone, cache_override)?;
            print_json(&result)
        }
        Command::Search {
            query,
            tags,
            kind,
            include_expired,
            include_inactive,
            include_untrusted,
            limit,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let input = SearchInput {
                query,
                tags,
                kind: match kind {
                    Some(value) => {
                        Some(NoteKind::from_str(&value).map_err(CoreError::invalid_input)?)
                    }
                    None => None,
                },
                include_expired,
                include_inactive,
                include_untrusted,
                limit,
            };
            let output = note.search(&input)?;
            print_json(&output)
        }
        Command::Read { id, path } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let result = match (id, path) {
                (Some(id), None) => note.read_by_id(id.trim())?,
                (None, Some(path)) => note.read_by_path(path.trim())?,
                (Some(_), Some(_)) => {
                    return Err(CoreError::invalid_input(
                        "provide exactly one of --id or --path, not both",
                    ));
                }
                (None, None) => {
                    return Err(CoreError::invalid_input(
                        "provide exactly one of --id or --path",
                    ));
                }
            };
            print_json(&result)
        }
        Command::Create {
            title,
            body,
            body_file,
            summary,
            kind,
            folder,
            tags,
            aliases,
            applies_to,
            sources,
            verified,
            verification_basis,
            review_policy,
            review_after,
            expires_at,
            idempotency_key,
            path,
            origin,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let body = read_body_arg(body, body_file, false)?.unwrap_or_default();
            let kind = match kind {
                Some(value) => Some(NoteKind::from_str(&value).map_err(CoreError::invalid_input)?),
                None => None,
            };
            let input = CreateInput {
                title,
                body,
                summary,
                kind,
                folder,
                tags,
                aliases,
                applies_to,
                sources,
                verified,
                verification_basis,
                review_policy: parse_policy(review_policy)?,
                review_after: parse_optional_date(review_after)?,
                expires_at: parse_optional_date(expires_at)?,
                idempotency_key,
                path,
                origin: origin
                    .as_deref()
                    .map(NoteOrigin::from_str)
                    .transpose()
                    .map_err(CoreError::invalid_input)?,
            };
            let result = note.create(input, Actor::Human)?;
            print_json(&result)
        }
        Command::Update {
            id,
            expected_revision,
            title,
            body,
            body_file,
            append,
            append_file,
            summary,
            kind,
            folder,
            tags,
            aliases,
            applies_to,
            sources,
            review_after,
            expires_at,
            status,
            superseded_by,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let body = read_body_arg(body, body_file, true)?;
            let append = read_body_arg(append, append_file, true)?;
            let kind = match kind {
                Some(value) => Some(NoteKind::from_str(&value).map_err(CoreError::invalid_input)?),
                None => None,
            };
            let status = match status {
                Some(value) => {
                    Some(NoteStatus::from_str(&value).map_err(CoreError::invalid_input)?)
                }
                None => None,
            };
            let input = UpdateInput {
                title,
                body,
                append,
                summary,
                kind,
                folder: match folder {
                    Some(value) => Patch::Value(value),
                    None => Patch::Missing,
                },
                tags,
                aliases,
                applies_to,
                sources,
                review_after: parse_date_patch(review_after)?,
                expires_at: parse_date_patch(expires_at)?,
                status,
                superseded_by: parse_string_patch(superseded_by),
            };
            let context = WriteContext::human();
            let result = note.update(&id, &expected_revision, input, &context)?;
            print_json(&result)
        }
        Command::Verify {
            id,
            expected_revision,
            verification_basis,
            review_policy,
            review_after,
            expires_at,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let input = VerifyInput {
                verification_basis,
                review_policy: parse_policy(review_policy)?,
                review_after: parse_date_patch(review_after)?,
                expires_at: parse_date_patch(expires_at)?,
            };
            let result = note.verify(&id, &expected_revision, input, &WriteContext::human())?;
            print_json(&result)
        }
        Command::Trust {
            id,
            expected_revision,
            trusted,
            basis,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let input = TrustInput { trusted, basis };
            let result = note.trust(&id, &expected_revision, input, &WriteContext::human())?;
            print_json(&result)
        }
        Command::Move {
            id,
            expected_revision,
            new_path,
            update_backlinks,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let input = MoveInput {
                id,
                expected_revision,
                new_path,
                update_backlinks,
            };
            let result = note.move_note(input, &WriteContext::human())?;
            print_json(&result)
        }
        Command::Delete {
            id,
            expected_revision,
            idempotency_key,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let result = note.delete(
                &id,
                &expected_revision,
                &idempotency_key,
                &WriteContext::human(),
            )?;
            print_json(&result)
        }
        Command::Adopt { path, title } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let result = note.adopt(&path, title.as_deref())?;
            print_json(&result)
        }
        Command::Lease {
            action,
            id,
            lease_token,
            ttl_seconds,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            match action {
                LeaseAction::Acquire => print_json(&note.lease_acquire(&id, ttl_seconds)?),
                LeaseAction::Renew => {
                    let token = lease_token
                        .as_deref()
                        .ok_or_else(|| CoreError::invalid_input("lease renew requires --token"))?;
                    print_json(&note.lease_renew(&id, token, ttl_seconds)?)
                }
                LeaseAction::Release => {
                    let token = lease_token.as_deref().ok_or_else(|| {
                        CoreError::invalid_input("lease release requires --token")
                    })?;
                    print_json(&note.lease_release(&id, token)?)
                }
                LeaseAction::Takeover => print_json(&note.lease_takeover(&id)?),
                LeaseAction::Status => print_json(&note.lease_status(&id)?),
            }
        }
        Command::Config { command } => match command {
            ConfigCommand::Get => {
                let note = NoteService::open_system(&vault, cache_override)?;
                print_json(&note.config)
            }
            ConfigCommand::SetStdio {
                enabled,
                mode,
                allow_create,
                allow_modify,
                allow_delete,
            } => {
                let mut note = NoteService::open_system(&vault, cache_override)?;
                let current = note.config.mcp.stdio.effective_permissions();
                let mut permissions = current;
                if let Some(mode) = mode {
                    let mode = McpWriteMode::parse(mode.trim()).ok_or_else(|| {
                        CoreError::invalid_input(format!(
                            "invalid stdio mode `{mode}`; expected read-only, create-only or read-write"
                        ))
                    })?;
                    permissions = match mode {
                        McpWriteMode::ReadOnly => McpPermissions::NONE,
                        McpWriteMode::CreateOnly => McpPermissions::new(true, false, false),
                        McpWriteMode::ReadWrite => McpPermissions::new(true, true, current.delete),
                    };
                }
                for (permission, value) in [
                    (McpPermission::Create, allow_create),
                    (McpPermission::Modify, allow_modify),
                    (McpPermission::Delete, allow_delete),
                ] {
                    if let Some(value) = value {
                        permissions.set(permission, value);
                    }
                }
                let config = note.set_stdio_config(enabled, permissions)?;
                print_json(&config)
            }
        },
        Command::Doctor { check } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            let report = run_doctor(&note, check)?;
            print_json(&report)
        }
        Command::Reindex => {
            let note = NoteService::open_system(&vault, cache_override)?;
            print_json(&note.reindex()?)
        }
        Command::Index {
            command: IndexCommand::Status,
        } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            print_json(&note.index_status()?)
        }
        Command::Graph => {
            let note = NoteService::open_system(&vault, cache_override)?;
            print_json(&note.graph()?)
        }
        Command::Backlinks { id, block } => {
            let note = NoteService::open_system(&vault, cache_override)?;
            print_json(&note.backlinks(&id, block.as_deref())?)
        }
        Command::Secret { command } => run_secret(command, &vault, cache_override, &config_dir),
        Command::Mcp => {
            let note = NoteService::open_system(&vault, cache_override)?;
            if !note.config.mcp.stdio.enabled {
                return Err(CoreError::invalid_input(
                    "stdio MCP is disabled for this vault; enable it explicitly with `vein config set-stdio --enabled true`",
                ));
            }
            let access = vein_mcp::McpAccess::new(note.config.mcp.stdio.effective_permissions())
                .with_config_dir(Some(config_dir));
            let stdin = std::io::stdin();
            let stdout = std::io::stdout();
            vein_mcp::serve_stdio(&note, access, stdin.lock(), stdout.lock())
                .map_err(|_| CoreError::internal("stdio MCP transport failed"))?;
            Ok(())
        }
    }
}
