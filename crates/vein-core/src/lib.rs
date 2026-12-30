//! Core domain, storage, indexing and application services for Vein.

pub mod browse;
pub mod clock;
pub mod config;
pub mod diagnostics;
pub mod display;
pub mod doctor;
pub mod error;
mod fault;
pub mod folders;
mod id_cache;
pub mod index;
pub mod lease;
pub mod links;
pub mod links_store;
pub mod lock;
pub mod markdown;
pub mod model;
pub mod path_safety;
pub mod platform;
pub mod search;
pub mod secret;
pub mod service;
pub mod store;

pub use error::{CoreError, ErrorCode, Result};
pub use service::NoteService;
