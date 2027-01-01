import type { McpPermission } from "./backend";
import { t } from "../i18n/core.ts";

/** Capabilities selectable in the write-permission multi-select. */
export type WritePermission = McpPermission;

export interface WritePermissionOption {
  value: WritePermission;
  label: string;
  hint: string;
}

export const WRITE_PERMISSION_ORDER: WritePermission[] = [
  "create",
  "modify",
  "delete",
  "encrypt",
];

export const WRITE_PERMISSION_OPTIONS: WritePermissionOption[] = [
  { value: "create", label: "创建", hint: "新建笔记" },
  { value: "modify", label: "修改", hint: "更新、核实、信任、移动" },
  { value: "delete", label: "删除", hint: "永久删除" },
  { value: "encrypt", label: "加密", hint: "使用加密内容" },
];

/** Keep the independent selection in canonical option order, without adding or
 *  removing any other permission. Read/search/folders are always available. */
export function normalizePermissions(values: readonly string[]): WritePermission[] {
  const selected = new Set(values);
  return WRITE_PERMISSION_ORDER.filter((permission) => selected.has(permission));
}

/** Toggle only the chosen checkbox; all four capabilities are independent. */
export function toggleWritePermission(
  current: readonly WritePermission[],
  permission: WritePermission,
): WritePermission[] {
  const selected = new Set(normalizePermissions(current));
  if (selected.has(permission)) {
    selected.delete(permission);
  } else {
    selected.add(permission);
  }
  return normalizePermissions([...selected]);
}

/** Human-readable selected set; no selection means read-only. */
export function permissionSummary(permissions: readonly WritePermission[]): string {
  const normalized = normalizePermissions(permissions);
  if (normalized.length === 0) return t("只读");
  return WRITE_PERMISSION_OPTIONS.filter((option) => normalized.includes(option.value))
    .map((option) => t(option.label))
    .join(t("、"));
}

/** Compact label for badges, status lines and runtime descriptions. Every
 *  partial combination is named from the selected independent capabilities. */
export function accessLabel(permissions: readonly WritePermission[]): string {
  const normalized = normalizePermissions(permissions);
  if (normalized.length === 0) return t("只读");
  if (normalized.length === 1) {
    if (normalized[0] === "create") return t("仅创建");
    if (normalized[0] === "modify") return t("仅修改");
    if (normalized[0] === "delete") return t("仅删除");
    return t("仅加密");
  }
  // Only create+modify earns the compact "读写" family; every extra capability
  // is named explicitly so a three-item set is never mislabeled as full access.
  if (normalized.includes("create") && normalized.includes("modify")) {
    const canDelete = normalized.includes("delete");
    const canEncrypt = normalized.includes("encrypt");
    if (canDelete && canEncrypt) return t("读写·可删除·可加密");
    if (canDelete) return t("读写·可删除");
    if (canEncrypt) return t("读写·可加密");
    return t("读写");
  }
  return permissionSummary(normalized);
}

/** Multi-select trigger summary using the option order supplied by the menu. */
export function formatPermissionSelection(selected: readonly { label: string }[]): string {
  return selected.length
    ? selected.map((option) => t(option.label)).join(t("、"))
    : t("只读");
}
