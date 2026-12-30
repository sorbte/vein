//! Read-only note listing for the CLI, built on the same core browse model as
//! the desktop library view.

use std::io::Write;

use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use vein_core::browse::{self, FreshnessFilter, ListQuery, SortKey, StatusFilter, TrustFilter};
use vein_core::folders::{DEFAULT_FOLDER, normalize_folder_name};
use vein_core::model::{NoteKind, NoteStatus};
use vein_core::{CoreError, NoteService};

use crate::print_json;

pub struct ListOptions {
    pub folder: Option<String>,
    pub kind: Option<NoteKind>,
    pub tags: Vec<String>,
    pub status: StatusFilter,
    pub include_archived: bool,
    pub limit: usize,
    pub sort: SortKey,
}

pub fn parse_status_filter(value: &str) -> Result<StatusFilter, CoreError> {
    match value.trim().to_ascii_lowercase().as_str() {
        "any" | "all" => Ok(StatusFilter::Any),
        "active" => Ok(StatusFilter::Active),
        "deprecated" => Ok(StatusFilter::Deprecated),
        "archived" => Ok(StatusFilter::Archived),
        other => Err(CoreError::invalid_input(format!(
            "invalid status `{other}`; expected any, active, deprecated or archived"
        ))),
    }
}

pub fn parse_sort_key(value: &str) -> Result<SortKey, CoreError> {
    match value.trim().to_ascii_lowercase().as_str() {
        "updated" | "updated-desc" => Ok(SortKey::UpdatedDesc),
        "created" | "created-desc" => Ok(SortKey::CreatedDesc),
        "title" | "title-asc" => Ok(SortKey::TitleAsc),
        other => Err(CoreError::invalid_input(format!(
            "invalid sort `{other}`; expected updated, created or title"
        ))),
    }
}

#[derive(Debug, Serialize)]
struct ListNote {
    id: Option<String>,
    title: String,
    path: String,
    folder: String,
    kind: Option<&'static str>,
    status: Option<&'static str>,
    tags: Vec<String>,
    summary: Option<String>,
    created_at: Option<DateTime<Utc>>,
    updated_at: Option<DateTime<Utc>>,
    revision: Option<String>,
    freshness: &'static str,
    trust: &'static str,
    verified_at: Option<NaiveDate>,
    review_after: Option<NaiveDate>,
    expires_at: Option<NaiveDate>,
    inactive_reason: Option<&'static str>,
    unmanaged: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
struct ListReport {
    total: usize,
    returned: usize,
    truncated: bool,
    limit: Option<usize>,
    warnings: Vec<String>,
    items: Vec<ListNote>,
}

fn effective_limit(limit: usize, total: usize) -> usize {
    if limit == 0 { total } else { limit.min(total) }
}

fn folder_for_item(
    note: &NoteService,
    item: &browse::NoteListItem,
    warnings: &mut Vec<String>,
) -> String {
    match note.read_by_path(&item.path) {
        Ok(read) => read
            .folder
            .filter(|folder| !folder.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_FOLDER.to_string()),
        Err(err) => {
            warnings.push(format!(
                "could not resolve folder for {}: {}",
                item.path, err.message
            ));
            DEFAULT_FOLDER.to_string()
        }
    }
}

fn single_line(text: &str) -> String {
    text.chars()
        .map(|ch| match ch {
            '\t' | '\n' | '\r' => ' ',
            other => other,
        })
        .collect()
}

fn format_updated(value: Option<&DateTime<Utc>>) -> String {
    value
        .map(|timestamp| timestamp.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_else(|| "-".to_string())
}

fn render_human(report: &ListReport) -> String {
    let mut out = String::new();
    out.push_str("UPDATED\tSTATUS\tFOLDER\tKIND\tTAGS\tID\tTITLE\tPATH\n");
    for item in &report.items {
        let tags = if item.tags.is_empty() {
            "-".to_string()
        } else {
            item.tags.join(",")
        };
        out.push_str(&format!(
            "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            format_updated(item.updated_at.as_ref()),
            item.status.unwrap_or("-"),
            single_line(&item.folder),
            item.kind.unwrap_or("-"),
            single_line(&tags),
            item.id.as_deref().unwrap_or("-"),
            single_line(&item.title),
            single_line(&item.path),
        ));
    }
    let limit_text = match report.limit {
        Some(limit) => format!("limit {limit}"),
        None => "no limit".to_string(),
    };
    out.push_str(&format!(
        "\n{} of {} matched note(s) shown ({}).",
        report.returned, report.total, limit_text
    ));
    if report.truncated {
        out.push_str(" Use --limit 0 or a larger --limit to see more.");
    }
    out.push('\n');
    out
}

pub fn run_list(
    note: &NoteService,
    options: &ListOptions,
    json_output: bool,
) -> Result<(), CoreError> {
    let folder_filter = match options.folder.as_deref() {
        Some(raw) => match normalize_folder_name(raw)? {
            Some(name) => Some(name),
            None => return Err(CoreError::invalid_input("--folder must not be empty")),
        },
        None => None,
    };
    let query = ListQuery {
        text: String::new(),
        tags: options.tags.clone(),
        kind: options.kind,
        status: options.status,
        freshness: FreshnessFilter::Any,
        trust: TrustFilter::All,
        review_mode: true,
        sort: options.sort,
    };
    let all = browse::collect_all_items(note);
    if let Some(error) = all.error {
        return Err(CoreError::internal(format!(
            "failed to list notes: {error}"
        )));
    }
    let mut warnings = all.warnings;
    let mut candidates = browse::filter_and_sort(all.items, &query, None);
    let include_archived = options.include_archived || options.status == StatusFilter::Archived;
    if !include_archived {
        candidates.retain(|item| item.status != Some(NoteStatus::Archived));
    }

    let (total, selected): (usize, Vec<(browse::NoteListItem, String)>) =
        if let Some(wanted) = folder_filter.as_deref() {
            let mut matched = Vec::new();
            for item in candidates {
                let folder = folder_for_item(note, &item, &mut warnings);
                if folder == wanted {
                    matched.push((item, folder));
                }
            }
            let total = matched.len();
            matched.truncate(effective_limit(options.limit, total));
            (total, matched)
        } else {
            let total = candidates.len();
            let limit = effective_limit(options.limit, total);
            let selected = candidates
                .into_iter()
                .take(limit)
                .map(|item| {
                    let folder = folder_for_item(note, &item, &mut warnings);
                    (item, folder)
                })
                .collect();
            (total, selected)
        };

    let items = selected
        .into_iter()
        .map(|(item, folder)| ListNote {
            id: item.id,
            title: item.title,
            path: item.path,
            folder,
            kind: item.kind.map(NoteKind::as_str),
            status: item.status.map(NoteStatus::as_str),
            tags: item.tags,
            summary: item.summary,
            created_at: item.created_at,
            updated_at: item.updated_at,
            revision: item.revision,
            freshness: item.freshness.as_str(),
            trust: item.trust.effective.as_str(),
            verified_at: item.verified_at,
            review_after: item.review_after,
            expires_at: item.expires_at,
            inactive_reason: item.inactive_reason.map(|reason| reason.as_str()),
            unmanaged: item.unmanaged,
            warnings: item.warnings,
        })
        .collect::<Vec<_>>();
    let returned = items.len();
    let report = ListReport {
        total,
        returned,
        truncated: returned < total,
        limit: (options.limit != 0).then_some(options.limit),
        warnings,
        items,
    };
    if json_output {
        return print_json(&report);
    }
    for warning in &report.warnings {
        eprintln!("warning: {warning}");
    }
    let rendered = render_human(&report);
    let mut stdout = std::io::stdout().lock();
    stdout
        .write_all(rendered.as_bytes())
        .and_then(|()| stdout.flush())
        .map_err(|_| CoreError::internal("failed to write the note list"))
}
