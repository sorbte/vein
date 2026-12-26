// @ts-nocheck -- run directly with `node --test src/lib/updateDisplay.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  autoCheckDue,
  formatLastChecked,
  formatUpdateBytes,
  updateChannelLabel,
  updateErrorTitle,
} from "./updateDisplay.ts";

test("auto update checks are due once per 24 hours", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  assert.equal(autoCheckDue(null, now), true);
  assert.equal(autoCheckDue("not-a-date", now), true);
  assert.equal(autoCheckDue("2026-12-26T11:00:00Z", now), false);
  assert.equal(autoCheckDue("2026-12-25T11:59:59Z", now), true);
});

test("update release size/date and error labels are concise", () => {
  assert.equal(formatUpdateBytes(60_817_408), "约 58.0 MB");
  assert.equal(formatUpdateBytes(0), "");
  const now = Date.parse("2026-12-26T12:00:30Z");
  assert.equal(formatLastChecked("2026-12-26T12:00:00Z", now), "刚刚");
  assert.equal(formatLastChecked(null, now), "尚未检查");
  assert.equal(updateChannelLabel("preview"), "预览版通道");
  assert.equal(updateChannelLabel("production"), "正式版通道");
  assert.equal(updateErrorTitle("check"), "无法检查更新");
  assert.equal(updateErrorTitle("download"), "下载更新失败");
  assert.equal(updateErrorTitle("install"), "无法启动安装程序");
});
