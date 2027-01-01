// Library folder resolution shared by the notes UI and the pure logic tests.
//
// A note's folder comes from its explicit frontmatter `folder` field first;
// notes without one keep the legacy tag mapping (the same order as
// `vein_core::folders::legacy_folder_for_tags`); everything else is 草稿.
// Custom folders are represented in the UI by an encoded id so arbitrary
// labels never leak into DOM ids or CSS selectors.

import type { DocumentMetadata } from "../types/documents";
import { t } from "../i18n/core.ts";

export interface FolderDescriptor {
  id: string;
  label: string;
  /** Whether the backend reports this as a built-in folder (always listed, even when empty). */
  builtIn?: boolean;
  /** Non-archived note count reported by the backend folder listing. */
  noteCount?: number;
}

/** One folder from the desktop backend's `vein_folders` listing. */
export interface BackendFolderInfo {
  name: string;
  noteCount?: number;
  builtIn?: boolean;
}

export const WELCOME_FOLDER_ID = "getting-started";
export const SHOWCASE_FOLDER_ID = "showcase";
export const DRAFT_FOLDER_ID = "drafts";
export const FOLDER_NAME_MAX_CHARS = 60;

/** Core built-ins: `vein_core::folders::folders_result` always lists these, even when empty. */
export const CORE_STANDARD_FOLDER_LABELS: readonly string[] = ["原则", "工作方式", "项目", "草稿"];

const CUSTOM_PREFIX = "folder:";

const BUILTIN_LABELS: Record<string, string> = {
  [WELCOME_FOLDER_ID]: "入门",
  [SHOWCASE_FOLDER_ID]: "全功能展示",
  principles: "原则",
  craft: "工作方式",
  projects: "项目",
  [DRAFT_FOLDER_ID]: "草稿",
};

const BUILTIN_IDS: Record<string, string> = {
  入门: WELCOME_FOLDER_ID,
  全功能展示: SHOWCASE_FOLDER_ID,
  原则: "principles",
  工作方式: "craft",
  项目: "projects",
  草稿: DRAFT_FOLDER_ID,
};

const BUILTIN_ORDER = [
  WELCOME_FOLDER_ID,
  SHOWCASE_FOLDER_ID,
  "principles",
  "craft",
  "projects",
  DRAFT_FOLDER_ID,
];

/** Every built-in label the desktop UI knows, including the two legacy tag groups. */
export const BUILTIN_FOLDER_LABELS: readonly string[] = Object.values(BUILTIN_LABELS);

export function customFolderId(label: string): string {
  return `${CUSTOM_PREFIX}${encodeURIComponent(label)}`;
}

export function customFolderLabel(folderId: string): string | null {
  if (!folderId.startsWith(CUSTOM_PREFIX)) return null;
  try {
    const label = decodeURIComponent(folderId.slice(CUSTOM_PREFIX.length)).trim();
    return label || null;
  } catch {
    return null;
  }
}

/** Resolve any folder id (built-in, custom, or unknown legacy) to a descriptor. */
export function folderForId(folderId: string): FolderDescriptor {
  if (BUILTIN_LABELS[folderId]) return { id: folderId, label: BUILTIN_LABELS[folderId] };
  const custom = customFolderLabel(folderId);
  if (custom) return { id: folderId, label: custom };
  return { id: DRAFT_FOLDER_ID, label: BUILTIN_LABELS[DRAFT_FOLDER_ID] };
}

export function folderLabelForId(folderId: string): string {
  return folderForId(folderId).label;
}

/** Built-in folder ids are stable UI identities; custom ids are encoded labels. */
export function isBuiltinFolderId(folderId: string): boolean {
  return Object.prototype.hasOwnProperty.call(BUILTIN_LABELS, folderId);
}

/**
 * Display name for a folder in the current interface language. Only built-in
 * folders are translated; a custom user folder keeps its exact label even if
 * that label happens to match an English catalog key (e.g. "通知").
 */
export function folderDisplayName(folder: { id?: string; label?: string }): string {
  const id = (folder.id ?? "").trim();
  if (id && isBuiltinFolderId(id)) return t(BUILTIN_LABELS[id]);
  const raw = (folder.label ?? "").trim();
  if (!id && raw && Object.prototype.hasOwnProperty.call(BUILTIN_IDS, raw)) {
    return t(BUILTIN_LABELS[BUILTIN_IDS[raw]]);
  }
  if (raw) return raw;
  if (id) {
    const decoded = customFolderLabel(id);
    if (decoded) return decoded;
    const fallbackId = folderForId(id).id;
    const fallback = folderForId(id).label;
    return isBuiltinFolderId(fallbackId) ? t(fallback) : fallback;
  }
  return t(BUILTIN_LABELS[DRAFT_FOLDER_ID]);
}

/** Legacy tag → folder id mapping for notes without an explicit `folder`. */
export function legacyFolderIdForTags(tags: string[]): string {
  if (tags.includes("入门")) return WELCOME_FOLDER_ID;
  if (tags.some((tag) => tag === "编辑器" || tag === "全功能对照" || tag === "全功能展示")) {
    return SHOWCASE_FOLDER_ID;
  }
  if (tags.includes("设计原则")) return "principles";
  if (tags.includes("工作方式")) return "craft";
  if (tags.includes("项目") || tags.includes("记录")) return "projects";
  return DRAFT_FOLDER_ID;
}

function explicitFolderId(label: string): string {
  return BUILTIN_IDS[label] ?? customFolderId(label);
}

/** Folder id for a stored folder name: built-in labels keep their stable ids. */
export function folderIdForLabel(label: string): string {
  return explicitFolderId(label.trim());
}

/** True for the four folders the core always lists as built-in. */
export function isCoreStandardFolderLabel(label: string): boolean {
  return CORE_STANDARD_FOLDER_LABELS.includes(label.trim());
}

/**
 * Leading tag used when the user creates a note from a folder's "+" button.
 * Built-in folders keep the historical tags; a custom folder uses its own
 * label and is additionally stored as an explicit `folder` by the caller.
 */
export function defaultTagForFolderId(folderId: string): string {
  switch (folderId) {
    case WELCOME_FOLDER_ID:
      return "入门";
    case SHOWCASE_FOLDER_ID:
      return "编辑器";
    case "principles":
      return "设计原则";
    case "craft":
      return "工作方式";
    case "projects":
      return "项目";
    default:
      return customFolderLabel(folderId) ?? "草稿";
  }
}

/** Folder id for a note's metadata (explicit `folder` wins over legacy tags). */
export function folderIdForMetadata(metadata: Pick<DocumentMetadata, "tags" | "folder">): string {
  const explicit = (metadata.folder ?? "").trim();
  if (explicit) return explicitFolderId(explicit);
  return legacyFolderIdForTags(metadata.tags);
}

export function folderForMetadata(metadata: Pick<DocumentMetadata, "tags" | "folder">): FolderDescriptor {
  return folderForId(folderIdForMetadata(metadata));
}

/** Built-ins in their canonical order, then custom folders sorted by label. */
export function sortFolderDescriptors(folders: readonly FolderDescriptor[]): FolderDescriptor[] {
  return [...folders].sort((left, right) => {
    const leftIndex = BUILTIN_ORDER.indexOf(left.id);
    const rightIndex = BUILTIN_ORDER.indexOf(right.id);
    const leftBuiltIn = leftIndex !== -1;
    const rightBuiltIn = rightIndex !== -1;
    if (leftBuiltIn !== rightBuiltIn) return leftBuiltIn ? -1 : 1;
    if (leftBuiltIn && rightBuiltIn) return leftIndex - rightIndex;
    return left.label.localeCompare(right.label, "zh-Hans-CN");
  });
}

/**
 * Ordered unique folders needed to display the given notes: built-in folders
 * in their canonical order, then custom folders sorted by label.
 */
export function foldersForMetadata(
  metadataList: ReadonlyArray<Pick<DocumentMetadata, "tags" | "folder">>,
): FolderDescriptor[] {
  const byId = new Map<string, FolderDescriptor>();
  for (const metadata of metadataList) {
    const folder = folderForMetadata(metadata);
    if (!byId.has(folder.id)) byId.set(folder.id, folder);
  }
  return sortFolderDescriptors([...byId.values()]);
}

/**
 * Convert the backend listing into UI descriptors. Built-in names map back to
 * their stable ids; everything else becomes an encoded custom folder id.
 */
export function foldersFromBackendListing(
  listing: ReadonlyArray<BackendFolderInfo> | null | undefined,
): FolderDescriptor[] {
  const byId = new Map<string, FolderDescriptor>();
  for (const info of listing ?? []) {
    const name = String(info?.name ?? "").trim();
    if (!name) continue;
    const id = folderIdForLabel(name);
    if (byId.has(id)) continue;
    const descriptor: FolderDescriptor = { id, label: folderForId(id).label };
    if (info.builtIn !== undefined) descriptor.builtIn = info.builtIn;
    if (info.noteCount !== undefined) descriptor.noteCount = info.noteCount;
    byId.set(id, descriptor);
  }
  return sortFolderDescriptors([...byId.values()]);
}

/**
 * Folders shown for a vault: note-derived folders merged with the backend
 * listing, which also carries empty built-ins and persisted empty custom
 * folders. Derived-only groups such as 入门 / 全功能展示 are kept.
 */
export function foldersForVault(
  metadataList: ReadonlyArray<Pick<DocumentMetadata, "tags" | "folder">>,
  backendFolders: ReadonlyArray<BackendFolderInfo> = [],
): FolderDescriptor[] {
  const byId = new Map<string, FolderDescriptor>();
  for (const folder of foldersForMetadata(metadataList)) byId.set(folder.id, folder);
  for (const listed of foldersFromBackendListing(backendFolders)) {
    const existing = byId.get(listed.id);
    byId.set(
      listed.id,
      existing ? { ...existing, ...listed, label: existing.label || listed.label } : listed,
    );
  }
  return sortFolderDescriptors([...byId.values()]);
}

/** Client-side validation matching `vein_core::folders::normalize_folder_name`. */
export function folderInputProblem(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  if (Array.from(value).length > FOLDER_NAME_MAX_CHARS) {
    return t("文件夹名称不能超过 {count} 个字符。", { count: FOLDER_NAME_MAX_CHARS });
  }
  if (/[\/\\\u0000-\u001f\u007f]/.test(value)) {
    return t("文件夹名称不能包含 /、\\ 或控制字符。");
  }
  return "";
}

/**
 * Validation shown under the create-folder input: syntax first (matching the
 * core write-side rules), then duplicates against the given folder labels.
 * Empty input is not an error here; the submit button is simply disabled.
 */
export function folderNameProblem(raw: string, existingLabels: Iterable<string> = []): string {
  const value = raw.trim();
  if (!value) return "";
  const syntax = folderInputProblem(value);
  if (syntax) return syntax;
  for (const label of existingLabels) {
    if (label.trim() === value) return t("已有同名文件夹「{name}」，请换一个名称。", { name: value });
  }
  return "";
}

/** Names a new folder may not reuse: every built-in label plus visible folders. */
export function knownFolderNames(folders: ReadonlyArray<{ label: string }>): string[] {
  const names = [...BUILTIN_FOLDER_LABELS];
  for (const folder of folders) {
    const label = folder.label.trim();
    if (label && !names.includes(label)) names.push(label);
  }
  return names;
}

/** Translate create-folder backend errors into the modal's input message. */
export function folderCreateErrorText(rawError: string, rawName: string): string {
  const name = rawName.trim();
  if (rawError.includes("TARGET_EXISTS")) {
    return t("已有同名文件夹「{name}」，请换一个名称。", { name });
  }
  if (rawError.includes("INVALID_INPUT")) {
    return folderInputProblem(name) || t("文件夹名称无效，请检查后重试。");
  }
  return rawError.trim() || t("创建文件夹失败，请稍后重试。");
}
