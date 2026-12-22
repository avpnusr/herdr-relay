// lc67 fx3: S3 relaunch, S4 dependency/merge, N6 queue result window, N7 reported from any assigner, N4 cleanup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { buildHandoffModel, RESULT_WINDOW_MS } from "./handoffmodel.ts";
import { buildHandoffs2 } from "./handoffall.ts";
import { handoffSentence } from "./handoffsentence.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { EntryView, QueueAnswer, QueueWaitView, QueueWorkerView } from "../../../src/shared/queueview.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";

const NOW = 1_700_000_000_000;
const asg = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Title",
  dependsOn: [], at: NOW - 20_000, state: "open", recordedFor: false, ...over,
});
const wait = (worker: string, on: string, text: string, since: number): QueueWaitView => ({ worker, on, text, by: "worker", since });
const feed = (over: Partial<FeedEntry> = {}): FeedEntry => ({
  id: "m1", at: NOW - 5000, from: "herdr-relay.backend", to: "herdr-relay.lead", fromPane: "w1:p5", toPane: "w1:p1",
  text: "DONE t1", state: "confirmed", ...over,
});
const entry = (id: string, task: string, over: Partial<EntryView> = {}): EntryView => ({ id, task, by: "lead", addedAt: NOW - 50_000, ...over });
const wv = (worker: string, over: Partial<QueueWorkerView> = {}): QueueWorkerView =>
  ({ worker, held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...over });
const qa = (workers: QueueWorkerView[]): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers });
const base = (over: Record<string, unknown> = {}) => ({ session: "acme", now: NOW, waits: [] as QueueWaitView[], ...over });

test("S3 relaunch: role started hides OLD open assigns of that worker; future started ignored; done unaffected", () => {
  const old = asg({ at: NOW - 10_000, worker: "backend" });
  const hidden = buildHandoffModel(base({ assignments: [old], roles: [{ role: "backend", started: NOW - 5000 }] }));
  assert.deepEqual(hidden, []);
  const future = buildHandoffModel(base({ assignments: [old], roles: [{ role: "backend", started: NOW + 60_001 }] }));
  assert.equal(future.length, 1, "future started (> now+60s) ignored -> row stays");
  const edge = buildHandoffModel(base({ assignments: [old], roles: [{ role: "backend", started: NOW + 60_000 }] }));
  assert.deepEqual(edge, [], "now+60s started kept -> hides older assign");
  const fresh = buildHandoffModel(base({ assignments: [old], roles: [{ role: "backend", started: NOW - 20_000 }] }));
  assert.equal(fresh.length, 1, "started <= at keeps the assign");
  const done = asg({ state: "done", doneAt: NOW - 1000, at: NOW - 10_000 });
  assert.equal(buildHandoffModel(base({ assignments: [done], roles: [{ role: "backend", started: NOW - 5000 }] })).length, 1, "done assign is not skipped");
});

test("S4 dependency: self dependency ignored; subject is the dependency's title; declared wait merged renders wait form", () => {
  const cur = asg({ task: "t1", worker: "backend", title: "My title", dependsOn: ["dep1"], at: NOW - 8000 });
  const selfDep = asg({ task: "dep1", worker: "backend", title: "Dep title" });
  const selfRows = buildHandoffModel(base({ assignments: [cur, selfDep] }));
  assert.equal(selfRows.find((h) => h.id.startsWith("a|backend|t1|"))!.state, "assigned", "self dependency ignored");
  const dep = asg({ task: "dep1", worker: "frontend", title: "Dep title" });
  const rows = buildHandoffModel(base({ assignments: [cur, dep] }));
  const wr = rows.find((h) => h.id.startsWith("a|backend|t1|"))!;
  assert.equal(wr.state, "waiting");
  assert.equal(wr.subject, "Dep title", "subject is the other agent's title");
  assert.equal(handoffSentence(wr, "Kit", "Remy"), "Remy waits for Kit to finish Dep title");
  const merged = buildHandoffModel(base({
    assignments: [cur, dep],
    waits: [wait("backend", "frontend", "my own words", NOW - 3000)],
  }));
  const m = merged.find((h) => h.state === "waiting")!;
  assert.equal(m.subject, "my own words");
  assert.equal(m.at, NOW - 3000);
  assert.deepEqual(m.ref, { t: "wait", worker: "backend", on: "frontend" }, "merged wait renders the wait form");
  assert.equal(handoffSentence(m, "Kit", "Remy"), "Remy waits for Kit: my own words");
  assert.equal(merged.filter((h) => h.state === "waiting").length, 1, "still ONE row");
});

test("N6 queue-fallback results use the same 24 h window as assign results", () => {
  const qOld = qa([wv("backend", { done: [entry("d1", "OLD", { sentAt: NOW - RESULT_WINDOW_MS - 2000, doneAt: NOW - RESULT_WINDOW_MS - 1000 })] })]);
  assert.deepEqual(buildHandoffModel(base({ queue: qOld })), []);
  const qEdge = qa([wv("backend", { done: [entry("d2", "EDGE", { doneAt: NOW - RESULT_WINDOW_MS })] })]);
  assert.equal(buildHandoffModel(base({ queue: qEdge })).length, 1, "exact 24 h kept");
  const qRun = qa([wv("backend", { running: entry("r1", "RUN", { sentAt: NOW - RESULT_WINDOW_MS - 5000 }) })]);
  assert.equal(buildHandoffModel(base({ queue: qRun })).length, 1, "assigned rows have no 24 h result window");
});

test("N7 reported no longer requires a.from === lead; confirmed worker->lead DONE still needed", () => {
  const roleAssigned = asg({ from: "architect", worker: "backend", at: NOW - 10_000, task: "t1" });
  const opts = { assignments: [roleAssigned], leadPane: "w1:p1", paneOf: new Map([["backend", "w1:p5"]]), feed: [feed()] };
  const out = buildHandoffModel(base(opts));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    id: `a|backend|t1|${roleAssigned.at}`, from: "backend", to: "lead", subject: "Title", state: "reported", at: NOW - 5000,
    ref: { t: "assign", worker: "backend", task: "t1", review: false },
  });
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed({ state: "unconfirmed" })] }))[0]!.state, "assigned");
  assert.equal(buildHandoffModel(base({ ...opts, feed: [feed({ at: roleAssigned.at - 1 })] }))[0]!.state, "assigned");
});

test("N4 cleanup: old handoffs/handoffview files and dead exports are gone", () => {
  assert.equal(existsSync(new URL("./handoffs.ts", import.meta.url)), false, "handoffs.ts deleted");
  assert.equal(existsSync(new URL("./handoffview.ts", import.meta.url)), false, "handoffview.ts deleted");
  const src = readFileSync(new URL("./handoffsentence.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\bnewKeys\b/, "newKeys removed");
  assert.doesNotMatch(src, /\bstripOf\b/, "the strip view is gone with the strip");
  assert.match(src, /handoff/);
});

test("roomstrips e2e literals over buildHandoffs2 still produce the four exact sentences", () => {
  const q = qa([wv("backend", {
    running: entry("r1", "run-one", { sentAt: NOW - 5000 }),
    done: [entry("d1", "done-one", { sentAt: NOW - 8000, doneAt: NOW - 6000 })],
  })]);
  const w = wait("backend", "lead", "need the api shape", NOW - 4000);
  assert.equal(handoffSentence(buildHandoffs2(base({ queue: q }))[0]!, "Milo", "Kit"), "Milo → Kit: run-one");
  assert.equal(handoffSentence(buildHandoffs2(base({ queue: q }))[1]!, "Milo", "Kit"), "Milo → Kit: done-one");
  assert.equal(handoffSentence({ id: "m|lead|backend|1", from: "lead", to: "backend", state: "message", at: NOW - 3000, ref: { t: "messages", n: 1 } }, "Milo", "Kit"), "Milo sent a message to Kit");
  const waitRow = buildHandoffs2(base({ waits: [w] }))[0]!;
  assert.equal(handoffSentence(waitRow, "Milo", "Kit"), "Kit waits for Milo: need the api shape");
});
