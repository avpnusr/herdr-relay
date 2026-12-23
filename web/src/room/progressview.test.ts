// lc76 design C + secrules 11-20: the progress of an open assignment. No report = nothing; a future or old time is muted; the label is data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { countText, progressOf, progressView } from "./progressview.ts";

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

const bare = { label: "Implementing the phone sheet", at: NOW };

test("lc85: a report without counts is shown, without counts", () => {
  assert.deepEqual(progressView(bare, NOW), { label: bare.label, reported: "reported just now", old: false });
  const half = progressView({ ...bare, done: 1 }, NOW)!;
  assert.deepEqual([half.done, half.total], [undefined, undefined], "a half pair is no count");
});

test("lc85: failed, stages, next and who reported come through", () => {
  const extra = { failed: 14, stages: [{ name: "Build", state: "ok" as const }, { name: "Report", state: "now" as const }], next: "Report", by: "lead" as const };
  assert.deepEqual(progressView({ ...p(NOW), ...extra }, NOW), { done: 305, total: 400, label: "end-to-end tests", reported: "reported just now", old: false, ...extra });
});

test("lc85: an agent that is not working has a muted, 'last reported' report", () => {
  const v = progressView(p(NOW - 4 * MIN), NOW, false)!;
  assert.deepEqual([v.old, v.reported], [true, "last reported 4 min ago"]);
  assert.equal(progressView(p(NOW - 20 * MIN), NOW)!.reported, "last reported 20 min ago");
});

test("lc85: countText", () => {
  assert.equal(countText({ done: 222, total: 400, failed: 14 }), "222 of 400, 14 failed");
  assert.equal(countText({ done: 222, total: 400, failed: 0 }), "222 of 400");
  assert.equal(countText({}), undefined);
  assert.equal(countText({ done: 1 }), undefined);
});
