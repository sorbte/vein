import type { McpWriteMode } from "./backend";

/** Capabilities selectable in the write-permission multi-select. */
export type WritePermission = "create" | "modify" | "delete";

export interface WritePermissionOption {
  value: WritePermission;
  label: string;
  hint: string;
}

export const WRITE_PERMISSION_ORDER: WritePermission[] = ["create", "modify", "delete"];

export const WRITE_PERMISSION_OPTIONS: WritePermissionOption[] = [
  { value: "create", label: "创建", hint: "新建笔记" },
  { value: "modify", label: "修改", hint: "更新、核实、信任、移动" },
  { value: "delete", label: "删除", hint: "永久删除" },
];

/**
 * Keep the multi-select canonical: modifying or deleting implies creation,
 * and deleting implies modifying. Read/search/folders are always available.
 */
export function normalizePermissions(values: readonly string[]): WritePermission[] {
  const selected = new Set(values);
  if (selected.has("modify") || selected.has("delete")) selected.add("create");
  if (selected.has("delete")) selected.add("modify");
  return WRITE_PERMISSION_ORDER.filter((permission) => selected.has(permission));
}

/** Toggle one checkbox in the dependency-closed multi-select. */
export function toggleWritePermission(
  current: readonly WritePermission[],
  permission: WritePermission,
): WritePermission[] {
  const selected = new Set(normalizePermissions(current));
  if (selected.has(permission)) {
    selected.delete(permission);
    if (permission === "create") selected.clear();
    else if (permission === "modify") selected.delete("delete");
  } else {
    selected.add(permission);
    if (permission === "modify" || permission === "delete") selected.add("create");
    if (permission === "delete") selected.add("modify");
  }
  return normalizePermissions([...selected]);
}

/** Map the persisted write mode + delete capability to selected options. */
export function permissionsFromAccess(
  writeMode: McpWriteMode,
  allowDelete: boolean,
): WritePermission[] {
  if (writeMode === "read-only") return [];
  if (writeMode === "create-only") return ["create"];
  return allowDelete ? ["create", "modify", "delete"] : ["create", "modify"];
}

/** Map selected options back to the persisted access fields. */
export function accessFromPermissions(permissions: readonly WritePermission[]): {
  writeMode: McpWriteMode;
  allowDelete: boolean;
} {
  const normalized = normalizePermissions(permissions);
  if (normalized.length === 0) return { writeMode: "read-only", allowDelete: false };
  if (!normalized.includes("modify")) return { writeMode: "create-only", allowDelete: false };
  return { writeMode: "read-write", allowDelete: normalized.includes("delete") };
}

/** Human-readable selected set; no selection means read-only. */
export function permissionSummary(permissions: readonly WritePermission[]): string {
  const normalized = normalizePermissions(permissions);
  if (normalized.length === 0) return "只读";
  return WRITE_PERMISSION_OPTIONS.filter((option) => normalized.includes(option.value))
    .map((option) => option.label)
    .join("、");
}

export function permissionSummaryFromAccess(
  writeMode: McpWriteMode,
  allowDelete: boolean,
): string {
  return permissionSummary(permissionsFromAccess(writeMode, allowDelete));
}

/** Compact label for badges, status lines and runtime descriptions. */
export function accessLabel(writeMode: McpWriteMode, allowDelete: boolean): string {
  if (writeMode === "read-only") return "只读";
  if (writeMode === "create-only") return "仅创建";
  return allowDelete ? "读写·可删除" : "读写";
}

/** Multi-select trigger summary using the option order supplied by the menu. */
export function formatPermissionSelection(selected: readonly { label: string }[]): string {
  return selected.length ? selected.map((option) => option.label).join("、") : "只读";
}
