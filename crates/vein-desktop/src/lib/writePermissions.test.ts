// @ts-nocheck -- run directly with `node --test src/lib/writePermissions.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  WRITE_PERMISSION_OPTIONS,
  accessFromPermissions,
  accessLabel,
  formatPermissionSelection,
  normalizePermissions,
  permissionSummary,
  permissionSummaryFromAccess,
  permissionsFromAccess,
  toggleWritePermission,
} from "./writePermissions.ts";

test("persisted write mode plus delete capability maps to and from selected options", () => {
  assert.deepEqual(permissionsFromAccess("read-only", false), []);
  assert.deepEqual(permissionsFromAccess("read-only", true), []);
  assert.deepEqual(permissionsFromAccess("create-only", false), ["create"]);
  assert.deepEqual(permissionsFromAccess("create-only", true), ["create"]);
  assert.deepEqual(permissionsFromAccess("read-write", false), ["create", "modify"]);
  assert.deepEqual(permissionsFromAccess("read-write", true), ["create", "modify", "delete"]);

  assert.deepEqual(accessFromPermissions([]), { writeMode: "read-only", allowDelete: false });
  assert.deepEqual(accessFromPermissions(["create"]), { writeMode: "create-only", allowDelete: false });
  assert.deepEqual(accessFromPermissions(["create", "modify"]), {
    writeMode: "read-write",
    allowDelete: false,
  });
  assert.deepEqual(accessFromPermissions(["create", "modify", "delete"]), {
    writeMode: "read-write",
    allowDelete: true,
  });
});

test("permission selection stays dependency-closed when toggled", () => {
  assert.deepEqual(toggleWritePermission([], "create"), ["create"]);
  assert.deepEqual(toggleWritePermission([], "modify"), ["create", "modify"]);
  assert.deepEqual(toggleWritePermission([], "delete"), ["create", "modify", "delete"]);
  assert.deepEqual(toggleWritePermission(["create"], "delete"), ["create", "modify", "delete"]);
  assert.deepEqual(toggleWritePermission(["create", "modify", "delete"], "delete"), ["create", "modify"]);
  assert.deepEqual(toggleWritePermission(["create", "modify", "delete"], "modify"), ["create"]);
  assert.deepEqual(toggleWritePermission(["create", "modify", "delete"], "create"), []);
  assert.deepEqual(toggleWritePermission(["create"], "create"), []);
  // Hand-edited/incomplete sets are closed before toggling.
  assert.deepEqual(normalizePermissions(["delete"]), ["create", "modify", "delete"]);
  assert.deepEqual(accessFromPermissions(["modify"]), { writeMode: "read-write", allowDelete: false });
  assert.deepEqual(accessFromPermissions(["delete"]), { writeMode: "read-write", allowDelete: true });
});

test("permission summaries describe the selected capabilities and read-only default", () => {
  assert.equal(permissionSummary([]), "只读");
  assert.equal(permissionSummary(["create"]), "创建");
  assert.equal(permissionSummary(["create", "modify"]), "创建、修改");
  assert.equal(permissionSummary(["delete", "create", "modify"]), "创建、修改、删除");
  assert.equal(permissionSummaryFromAccess("read-only", true), "只读");
  assert.equal(permissionSummaryFromAccess("create-only", false), "创建");
  assert.equal(permissionSummaryFromAccess("read-write", false), "创建、修改");
  assert.equal(permissionSummaryFromAccess("read-write", true), "创建、修改、删除");
  assert.equal(accessLabel("read-only", false), "只读");
  assert.equal(accessLabel("create-only", false), "仅创建");
  assert.equal(accessLabel("read-write", false), "读写");
  assert.equal(accessLabel("read-write", true), "读写·可删除");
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
