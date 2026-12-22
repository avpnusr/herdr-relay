// lc76 design C + secrules 11-20: the progress of an open assignment. No report = nothing; a future or old time is muted; the label is data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { progressOf, progressView } from "./progressview.ts";

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const p = (at: number) => ({ done: 305, total: 400, label: "end-to-end tests", at });

test("no report, no bar", () => assert.equal(progressView(undefined, NOW), undefined));

test("a report says its age; older than 15 min is muted; more than 60 s in the future is stale", () => {
  assert.deepEqual(progressView(p(NOW - 4 * MIN), NOW), { done: 305, total: 400, label: "end-to-end tests", reported: "reported 4 min ago", old: false });
  assert.equal(progressView(p(NOW - 15 * MIN), NOW)!.old, false);
  assert.equal(progressView(p(NOW - 15 * MIN - 1), NOW)!.old, true);
  assert.equal(progressView(p(NOW + MIN), NOW)!.old, false, "clock skew up to 60 s");
  assert.deepEqual([progressView(p(NOW + MIN + 1), NOW)!.reported, progressView(p(NOW + MIN + 1), NOW)!.old], ["report time unknown", true]);
});

test("progressOf: only the OPEN assignment of this worker and task", () => {
  const a = (o: Partial<AssignmentView>): AssignmentView => ({ task: "t1", worker: "tests", from: "lead", by: "lead", kind: "task", title: "T", dependsOn: [], at: NOW, state: "open", recordedFor: true, progress: p(NOW), ...o });
  assert.deepEqual(progressOf([a({})], " Tests ", "t1"), p(NOW));
  assert.equal(progressOf([a({ state: "done" })], "tests", "t1"), undefined);
  assert.equal(progressOf([a({ worker: "backend" })], "tests", "t1"), undefined);
  assert.equal(progressOf([a({ task: "t2" })], "tests", "t1"), undefined);
  assert.equal(progressOf([a({})], "tests", undefined), undefined);
  assert.equal(progressOf(undefined, "tests", "t1"), undefined);
});
