// @ts-nocheck -- run directly with `node --test src/lib/patrolFilter.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import { patrolFilterPlan } from "./patrolFilter.ts";

test("patrol notification targets map to the matching library review category", () => {
  assert.deepEqual(patrolFilterPlan("patrol:link"), {
    category: "link",
    toast: "已在书库中筛选断链/引用笔记",
  });
  assert.deepEqual(patrolFilterPlan("patrol:expired"), {
    category: "expired",
    toast: "已在书库中筛选已过期笔记",
  });
  assert.deepEqual(patrolFilterPlan("patrol:review"), {
    category: "due",
    toast: "已在书库中筛选待复核笔记",
  });
  // Raw navigation names also arrive from older persisted notifications.
  assert.equal(patrolFilterPlan("broken_link").category, "link");
  assert.equal(patrolFilterPlan("review_due").category, "due");
  assert.equal(patrolFilterPlan("expired").category, "expired");
});

test("inspection targets without a review subcategory use the complete review view", () => {
  for (const target of ["patrol:inspect", "patrol:data", "other", ""]) {
    const plan = patrolFilterPlan(target);
    assert.equal(plan.category, null);
    assert.match(plan.toast, /评审相关笔记/);
  }
});
