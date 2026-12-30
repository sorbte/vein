//! Opt-in development diagnostics.
//!
//! Diagnostics are compiled out of release builds (`debug_assertions` off).
//! In debug builds they stay silent unless explicitly enabled with
//! `VEIN_DIAGNOSTICS=1` (JSON lines to stderr) or
//! `VEIN_DIAGNOSTICS_FILE=<path>` (JSON lines appended to a file). Callers can
//! only record a compile-time event/field name plus numeric, boolean or
//! compile-time code values, so note bodies, paths, queries, tokens, keys and
//! encrypted payloads cannot be passed through this API by accident.

#[cfg(debug_assertions)]
use std::fmt::Write as _;
#[cfg(debug_assertions)]
use std::fs::OpenOptions;
#[cfg(debug_assertions)]
use std::io::Write as _;
#[cfg(debug_assertions)]
use std::sync::{Arc, RwLock};

#[cfg(debug_assertions)]
use chrono::{SecondsFormat, Utc};

#[derive(Debug, Clone, Copy)]
pub enum DiagValue {
    Count(u64),
    Bytes(u64),
    Millis(f64),
    Boolean(bool),
    Code(&'static str),
}

impl DiagValue {
    pub fn count(value: usize) -> Self {
        Self::Count(u64::try_from(value).unwrap_or(u64::MAX))
    }

    pub fn bytes(value: usize) -> Self {
        Self::Bytes(u64::try_from(value).unwrap_or(u64::MAX))
    }
}

/// Record one structured diagnostic event. Never fails and never alters the
/// caller's result, including when the log path is unwritable.
pub fn record(event: &'static str, fields: &[(&'static str, DiagValue)]) {
    #[cfg(not(debug_assertions))]
    {
        let _ = (event, fields);
    }
    #[cfg(debug_assertions)]
    {
        let Some(sink) = sink() else {
            return;
        };
        let mut line = String::with_capacity(160);
        line.push_str("{\"ts\":\"");
        let _ = write!(
            line,
            "{}",
            Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
        );
        let _ = write!(line, "\",\"pid\":{},\"event\":", std::process::id());
        push_json_string(&mut line, event);
        for (key, value) in fields {
            line.push(',');
            push_json_string(&mut line, key);
            line.push(':');
            match value {
                DiagValue::Count(number) => {
                    let _ = write!(line, "{number}");
                }
                DiagValue::Bytes(number) => {
                    let _ = write!(line, "{number}");
                }
                DiagValue::Millis(value) => {
                    let safe = if value.is_finite() {
                        value.max(0.0)
                    } else {
                        0.0
                    };
                    let _ = write!(line, "{safe:.3}");
                }
                DiagValue::Boolean(value) => {
                    let _ = write!(line, "{value}");
                }
                DiagValue::Code(value) => push_json_string(&mut line, value),
            }
        }
        line.push_str("}\n");
        sink.write_line(&line);
    }
}

/// Whether diagnostics are active in this process. Always false in release
/// builds; callers can use this to skip expensive measurement/serialization.
pub fn enabled() -> bool {
    #[cfg(debug_assertions)]
    {
        sink().is_some()
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

#[cfg(debug_assertions)]
enum Sink {
    Stderr,
    File(std::sync::Mutex<std::fs::File>),
}

#[cfg(debug_assertions)]
impl Sink {
    fn write_line(&self, line: &str) {
        match self {
            Self::Stderr => {
                let _ = std::io::stderr().lock().write_all(line.as_bytes());
            }
            Self::File(file) => {
                if let Ok(mut guard) = file.lock() {
                    let _ = guard.write_all(line.as_bytes());
                }
            }
        }
    }
}

#[cfg(debug_assertions)]
enum SinkSpec {
    Disabled,
    Stderr,
    File(std::path::PathBuf),
}

#[cfg(debug_assertions)]
enum Cache {
    Uninitialized,
    Disabled,
    Enabled(Arc<Sink>),
}

#[cfg(debug_assertions)]
static CACHE: RwLock<Cache> = RwLock::new(Cache::Uninitialized);

#[cfg(debug_assertions)]
fn sink_from_spec(spec: SinkSpec) -> Option<Arc<Sink>> {
    match spec {
        SinkSpec::Disabled => None,
        SinkSpec::Stderr => Some(Arc::new(Sink::Stderr)),
        SinkSpec::File(path) => OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .ok()
            .map(|file| Arc::new(Sink::File(std::sync::Mutex::new(file)))),
    }
}

#[cfg(debug_assertions)]
fn configured_spec() -> SinkSpec {
    match std::env::var_os("VEIN_DIAGNOSTICS_FILE") {
        Some(path) if !path.is_empty() => SinkSpec::File(path.into()),
        _ => match std::env::var("VEIN_DIAGNOSTICS") {
            Ok(value)
                if matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                ) =>
            {
                SinkSpec::Stderr
            }
            _ => SinkSpec::Disabled,
        },
    }
}

#[cfg(debug_assertions)]
fn cached_sink(spec: SinkSpec) -> Option<Arc<Sink>> {
    if let Ok(guard) = CACHE.read() {
        match &*guard {
            Cache::Enabled(sink) => return Some(Arc::clone(sink)),
            Cache::Disabled => return None,
            Cache::Uninitialized => {}
        }
    }

    let configured = sink_from_spec(spec);

    let mut guard = CACHE
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match (&*guard, configured) {
        (Cache::Enabled(sink), _) => Some(Arc::clone(sink)),
        (_, Some(sink)) => {
            *guard = Cache::Enabled(Arc::clone(&sink));
            Some(sink)
        }
        (_, None) => {
            *guard = Cache::Disabled;
            None
        }
    }
}

#[cfg(debug_assertions)]
fn sink() -> Option<Arc<Sink>> {
    cached_sink(configured_spec())
}

#[cfg(debug_assertions)]
fn push_json_string(out: &mut String, value: &str) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if ch.is_control() => {
                let _ = write!(out, "\\u{:04x}", ch as u32);
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(debug_assertions)]
    fn clear_cache() {
        if let Ok(mut guard) = CACHE.write() {
            *guard = Cache::Uninitialized;
        }
    }

    #[test]
    fn debug_diagnostics_are_opt_in_structured_and_do_not_log_secret_text() {
        #[cfg(not(debug_assertions))]
        {
            // Release builds compile `record` to a no-op; nothing can be observed.
            return;
        }

        #[cfg(debug_assertions)]
        {
            let path = std::env::temp_dir().join(format!(
                "vein-diagnostics-{}-{}.jsonl",
                std::process::id(),
                Utc::now().timestamp_nanos_opt().unwrap_or_default()
            ));
            let _ = std::fs::remove_file(&path);

            // Explicitly disabled: no sink, no file.
            let _ = cached_sink(SinkSpec::Disabled);
            record("test.off", &[("count", DiagValue::Count(1))]);
            assert!(!path.exists());

            clear_cache();
            let _ = cached_sink(SinkSpec::File(path.clone()));
            record(
                "test.done",
                &[
                    ("elapsed_ms", DiagValue::Millis(1.25)),
                    ("files", DiagValue::count(3)),
                    ("code", DiagValue::Code("READ_ONLY")),
                    ("changed", DiagValue::Boolean(true)),
                ],
            );
            let text = std::fs::read_to_string(&path).expect("diagnostic file was written");
            let lines: Vec<&str> = text.lines().collect();
            assert_eq!(
                lines.len(),
                1,
                "no unrelated event should be present: {text}"
            );
            let value: serde_json::Value =
                serde_json::from_str(lines[0]).expect("diagnostic line is valid JSON");
            assert_eq!(value["event"], "test.done");
            assert_eq!(value["elapsed_ms"], 1.25);
            assert_eq!(value["files"], 3);
            assert_eq!(value["code"], "READ_ONLY");
            assert_eq!(value["changed"], true);
            assert!(value["pid"].as_u64().is_some());
            assert!(value["ts"].as_str().is_some());

            let _ = cached_sink(SinkSpec::Disabled);
            let _ = std::fs::remove_file(&path);
        }
    }
}
