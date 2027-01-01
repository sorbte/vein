import { t } from "../i18n/core.ts";

export type NoteKind = "knowledge" | "project" | "log";
export type NoteStatus = "active" | "deprecated" | "archived";
export type TrustState = "trusted" | "review" | "untrusted";
export type ReviewActor = "human" | "ai" | "none";

/** Frontmatter-facing metadata edited by the note-information modal. */
export interface DocumentMetadata {
  summary: string;
  kind: NoteKind;
  status: NoteStatus;
  /** Explicit library folder; empty/undefined falls back to the legacy tag mapping. */
  folder?: string;
  tags: string[];
  appliesTo: string[];
  sources: string[];
  reviewAfter: string;
  expiresAt: string;
  supersededBy: string;
  /** Kept with the draft so archive-by-status can restore the prior grouping. */
  archiveReturnLabel?: string;
}

/** Human/AI verification and trust review shown by the read-only and review modals. */
export interface VerificationRecord {
  trust: TrustState;
  reviewRequired: boolean;
  verifiedBy: ReviewActor;
  verifiedAt: string;
  verificationBasis: string;
  nextReview: string;
  reviewedBy: ReviewActor;
  reviewedAt: string;
  reviewBasis: string;
  bodyChanged: boolean;
  staleReason: string;
  /** Metadata-first bootstrap could not check the body digest yet. */
  provisional?: boolean;
}

export const NOTE_KIND_OPTIONS: Array<{ value: NoteKind; label: string }> = [
  { value: "knowledge", label: "知识" },
  { value: "project", label: "项目" },
  { value: "log", label: "日志" },
];

export const NOTE_STATUS_OPTIONS: Array<{ value: NoteStatus; label: string }> = [
  { value: "active", label: "活跃" },
  { value: "deprecated", label: "已弃用" },
  { value: "archived", label: "已归档" },
];

export const emptyMetadata = (tag: string, reviewAfter = ""): DocumentMetadata => ({
  summary: "",
  kind: tag === "项目" ? "project" : tag === "记录" ? "log" : "knowledge",
  status: "active",
  folder: "",
  tags: tag ? [tag] : [],
  appliesTo: [],
  sources: [],
  reviewAfter,
  expiresAt: "",
  supersededBy: "",
});

export const emptyVerification = (reviewAfter = ""): VerificationRecord => ({
  trust: "review",
  reviewRequired: false,
  verifiedBy: "none",
  verifiedAt: "",
  verificationBasis: "",
  nextReview: reviewAfter,
  reviewedBy: "none",
  reviewedAt: "",
  reviewBasis: "",
  bodyChanged: false,
  staleReason: "",
});

export const verifiedRecord = (
  basis: string,
  reviewAfter = "2027-03-18",
  verifiedAt = "2026-12-18 10:12",
): VerificationRecord => ({
  trust: "trusted",
  reviewRequired: false,
  verifiedBy: "human",
  verifiedAt,
  verificationBasis: basis,
  nextReview: reviewAfter,
  reviewedBy: "human",
  reviewedAt: verifiedAt,
  reviewBasis: basis,
  bodyChanged: false,
  staleReason: "",
});

export const localIsoDate = (date = new Date()): string => {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
};

export const addDaysIso = (days: number, from = new Date()): string => {
  const next = new Date(from);
  next.setDate(next.getDate() + days);
  return localIsoDate(next);
};

export const parseIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
};

export const splitTags = (value: string): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of value.split(/[,，]+/)) {
    const tag = part.trim();
    if (!tag || seen.has(tag.toLocaleLowerCase())) continue;
    seen.add(tag.toLocaleLowerCase());
    result.push(tag);
  }
  return result;
};

export const splitLines = (value: string): string[] =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export const formatLocalTimestamp = (date = new Date()): string => {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const actorLabel = (actor: ReviewActor): string =>
  actor === "human" ? t("本人（人工核实）") : actor === "ai" ? t("AI 核实") : t("未记录");

export const trustReviewActorLabel = (actor: ReviewActor): string =>
  actor === "human" ? t("人工（human）") : actor === "ai" ? t("AI（ai）") : t("未评审");

export const trustStateLabel = (record: VerificationRecord): string => {
  if (record.trust === "trusted") return t("有效可信（trusted）");
  if (record.trust === "untrusted") return t("未信任（untrusted）");
  return t("需要重新评审（review）");
};
