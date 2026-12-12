import assert from "node:assert/strict";
import test from "node:test";
import { applyJobs } from "../bin/t3-group-client.mjs";

const group = { id: "bedrock", name: "Bedrock" };
const active = { projectId: "work", settled: false, snoozed: false, pinned: false, group };

function apply(action, ...states) {
  const calls = [];
  const job = { action, projectId: "work", threadId: "a", group };
  const result = applyJobs([job], function* () { return states.shift(); },
    function* (tool, args) { calls.push([tool, args.action]); return true; }).next();
  assert.ok(result.done);
  return calls;
}

test("flatten only the intended settled group", () => {
  const settled = { ...active, settled: true };
  assert.deepEqual(apply("flatten", settled), [["t3_thread_group", "ungroup"]]);
  assert.deepEqual(apply("flatten", active), []);
  assert.deepEqual(apply("flatten", { ...settled, group: { id: "another" } }), []);
  assert.deepEqual(apply("flatten", { ...settled, projectId: "elsewhere" }), []);
});

test("reopen restores once, with user choices taking priority", () => {
  assert.deepEqual(apply("restore", { ...active, group: null }), [["t3_thread_group", "group"]]);
  assert.deepEqual(apply("restore", { ...active, group: { id: "another" } }), []);
  assert.deepEqual(apply("restore", { ...active, group: null, snoozed: true }), []);
  assert.deepEqual(apply("restore", { ...active, group: null, settled: true }), []);
});

test("only a live member of the expected group can take a pin", () => {
  assert.deepEqual(apply("pin", active), [["t3_thread_organize", "pin"]]);
  for (const changed of [{ settled: true }, { snoozed: true }, { pinned: true },
    { group: null }, { group: { id: "elsewhere" } }, { projectId: "other" }]) {
    assert.deepEqual(apply("pin", { ...active, ...changed }), []);
  }
});

test("recheck state between unpin and pin", () => {
  const pinned = { ...active, pinned: true };
  const unpin = ["t3_thread_organize", "unpin"];
  assert.deepEqual(apply("raise", pinned, active), [unpin, ["t3_thread_organize", "pin"]]);
  for (const next of [null, { ...active, settled: true }, { ...active, snoozed: true },
    { ...active, group: null }, { ...active, projectId: "other" }]) {
    assert.deepEqual(apply("raise", pinned, next), [unpin]);
  }
});
