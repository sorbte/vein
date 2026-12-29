// @ts-nocheck -- run directly with `node --test src/lib/secretPrune.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import { runPendingSecretPrune } from "./secretPrune.ts";

test("deferred pruning skips while another note is dirty or nothing is pending", async () => {
  let calls = 0;
  const prune = async () => {
    calls += 1;
    return [];
  };
  const pending = new Set(["sec_a"]);
  const dirty = await runPendingSecretPrune(pending, () => 1, prune);
  assert.equal(dirty.attempted, false);
  assert.equal(calls, 0);
  assert.deepEqual([...dirty.pending], ["sec_a"]);

  const empty = await runPendingSecretPrune(new Set(), () => {
    throw new Error("the dirty count must not be consulted for an empty pending set");
  }, prune);
  assert.equal(empty.attempted, false);
  assert.equal(calls, 0);
  assert.equal(empty.pending.size, 0);
});

test("a successful prune retires the whole requested batch; returned ids are informational only", async () => {
  const pending = new Set(["sec_a", "sec_b"]);
  const requested: string[][] = [];
  const first = await runPendingSecretPrune(pending, () => 0, async (ids) => {
    requested.push(ids);
    return ["sec_a", "sec_unknown"];
  });
  assert.deepEqual(first.requested, ["sec_a", "sec_b"]);
  assert.deepEqual(first.cleared, ["sec_a"]);
  assert.equal(first.pending.size, 0, "sec_b may still be referenced, but it is not retried on every save");

  // After a successful scan the pending batch is empty, so the next save does
  // not trigger another full-vault prune. A later explicit removal of the same
  // id enqueues it again.
  const second = await runPendingSecretPrune(first.pending, () => 0, async (ids) => {
    requested.push(ids);
    return ids;
  });
  assert.equal(second.attempted, false);
  assert.deepEqual(requested, [["sec_a", "sec_b"]]);
  // The helper never mutates the caller's Set.
  assert.deepEqual([...pending], ["sec_a", "sec_b"]);
});

test("a prune failure keeps the pending set intact and reports the error instead of throwing", async () => {
  const pending = new Set(["sec_a", "sec_b"]);
  const outcome = await runPendingSecretPrune(pending, () => 0, async () => {
    throw "无法读取密钥库";
  });
  assert.equal(outcome.attempted, true);
  assert.deepEqual(outcome.requested, ["sec_a", "sec_b"]);
  assert.deepEqual(outcome.cleared, []);
  assert.deepEqual([...outcome.pending], ["sec_a", "sec_b"]);
  assert.equal(outcome.error, "无法读取密钥库");
  assert.deepEqual([...pending], ["sec_a", "sec_b"]);
});

test("a successful empty or malformed returned list still retires the requested batch", async () => {
  const pending = new Set(["sec_a"]);
  const empty = await runPendingSecretPrune(pending, () => 0, async () => []);
  assert.equal(empty.attempted, true);
  assert.deepEqual(empty.cleared, []);
  assert.equal(empty.pending.size, 0);
  const noRepeat = await runPendingSecretPrune(empty.pending, () => 0, async () => ["unexpected"]);
  assert.equal(noRepeat.attempted, false);

  const malformed = await runPendingSecretPrune(pending, () => 0, async () => null);
  assert.deepEqual(malformed.cleared, []);
  assert.equal(malformed.pending.size, 0);
});

test("ids added while the prune invoke is in flight survive the live-set merge", async () => {
  const live = new Set(["sec_a"]);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const outcomePromise = runPendingSecretPrune(live, () => 0, async () => {
    await gate;
    return ["sec_a"];
  });
  live.add("sec_b");
  release();
  const outcome = await outcomePromise;
  assert.equal(outcome.attempted, true);
  assert.deepEqual(outcome.cleared, ["sec_a"]);
  // App removes only the cleared ids from the current live set.
  const next = new Set(live);
  for (const id of outcome.cleared) next.delete(id);
  assert.deepEqual([...next], ["sec_b"]);
  assert.deepEqual([...outcome.pending], []);
});

test("all ids returned by the backend are cleared", async () => {
  const pending = new Set(["sec_a", "sec_b"]);
  const outcome = await runPendingSecretPrune(pending, () => 0, async (ids) => [...ids]);
  assert.deepEqual(outcome.cleared, ["sec_a", "sec_b"]);
  assert.equal(outcome.pending.size, 0);
});
