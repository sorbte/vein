// @ts-nocheck -- run directly with `node --test src/lib/writePermissions.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  WRITE_PERMISSION_OPTIONS,
  accessLabel,
  formatPermissionSelection,
  normalizePermissions,
  permissionSummary,
  toggleWritePermission,
} from "./writePermissions.ts";

test("create, modify and delete are independent when toggled", () => {
  assert.deepEqual(toggleWritePermission([], "create"), ["create"]);
  assert.deepEqual(toggleWritePermission([], "modify"), ["modify"]);
  assert.deepEqual(toggleWritePermission([], "delete"), ["delete"]);
  assert.deepEqual(toggleWritePermission(["create"], "delete"), ["create", "delete"]);
  assert.deepEqual(toggleWritePermission(["modify"], "delete"), ["modify", "delete"]);
  assert.deepEqual(toggleWritePermission(["create", "modify"], "create"), ["modify"]);
  assert.deepEqual(toggleWritePermission(["create", "delete"], "delete"), ["create"]);
  assert.deepEqual(toggleWritePermission(["modify", "delete"], "modify"), ["delete"]);
  assert.deepEqual(toggleWritePermission(["create", "modify", "delete"], "delete"), ["create", "modify"]);
  assert.deepEqual(toggleWritePermission(["create", "modify", "delete"], "modify"), ["create", "delete"]);
  assert.deepEqual(toggleWritePermission(["create", "modify", "delete"], "create"), ["modify", "delete"]);
  assert.deepEqual(toggleWritePermission(["create"], "create"), []);
  assert.deepEqual(toggleWritePermission(["modify"], "create"), ["create", "modify"]);
  assert.deepEqual(toggleWritePermission(["delete"], "modify"), ["modify", "delete"]);
  assert.deepEqual(toggleWritePermission(["delete"], "create"), ["create", "delete"]);
  // Normalization only orders/deduplicates; it never invents dependencies.
  assert.deepEqual(normalizePermissions(["delete", "modify", "delete"]), ["modify", "delete"]);
  assert.deepEqual(normalizePermissions(["delete"]), ["delete"]);
  assert.deepEqual(normalizePermissions(["modify"]), ["modify"]);
});

test("permission summaries describe the selected capabilities and read-only default", () => {
  assert.equal(permissionSummary([]), "只读");
  assert.equal(permissionSummary(["create"]), "创建");
  assert.equal(permissionSummary(["modify"]), "修改");
  assert.equal(permissionSummary(["delete"]), "删除");
  assert.equal(permissionSummary(["create", "modify"]), "创建、修改");
  assert.equal(permissionSummary(["create", "delete"]), "创建、删除");
  assert.equal(permissionSummary(["modify", "delete"]), "修改、删除");
  assert.equal(permissionSummary(["delete", "create", "modify"]), "创建、修改、删除");
  assert.equal(accessLabel([]), "只读");
  assert.equal(accessLabel(["create"]), "仅创建");
  assert.equal(accessLabel(["modify"]), "仅修改");
  assert.equal(accessLabel(["delete"]), "仅删除");
  assert.equal(accessLabel(["create", "modify"]), "读写");
  assert.equal(accessLabel(["create", "modify", "delete"]), "读写·可删除");
  assert.equal(accessLabel(["create", "delete"]), "创建、删除");
  assert.equal(accessLabel(["modify", "delete"]), "修改、删除");
  assert.deepEqual(
    WRITE_PERMISSION_OPTIONS.map((option) => option.value),
    ["create", "modify", "delete"],
  );
  assert.equal(
    formatPermissionSelection(WRITE_PERMISSION_OPTIONS.filter((option) => option.value !== "delete")),
    "创建、修改",
  );
  assert.equal(formatPermissionSelection([]), "只读");
});
