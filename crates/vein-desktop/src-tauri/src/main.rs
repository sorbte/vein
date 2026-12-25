#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! `vein-desktop` binary entry point for the Tauri shell.
//!
//! Parses the existing CLI flags, supplies the stable per-user default vault
//! for the unpacked desktop build, and starts the Tauri window. All note I/O
//! runs through `vein-core`; see `docs/ARCHITECTURE.md` and the archived
//! `docs/archive/TAURI_DESKTOP.md` for implementation history.

use std::process::ExitCode;

use vein_desktop::args::{
    ParsedCli, USAGE, desktop_default_vault, parse_args, uses_desktop_default_vault,
};

fn main() -> ExitCode {
    let mut raw_args: Vec<String> = std::env::args().skip(1).collect();
    let env_vault = std::env::var("VEIN_VAULT").ok();
    let default_vault = uses_desktop_default_vault(&raw_args, env_vault.as_deref());
    if default_vault {
        raw_args.push(format!(
            "--vault={}",
            desktop_default_vault().to_string_lossy()
        ));
    }
    match parse_args(raw_args) {
        Ok(ParsedCli::Help) => {
            print!("{USAGE}");
            ExitCode::SUCCESS
        }
        Ok(ParsedCli::Run(cli)) => match vein_desktop::run(cli, default_vault) {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("vein-desktop: {message}");
                ExitCode::FAILURE
            }
        },
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
