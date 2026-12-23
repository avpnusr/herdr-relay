// lc67 e2: sentences and labels over Handoff, old parity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handoffLabel, handoffSentence } from "./handoffsentence.ts";
import type { Handoff, HandoffRef, HandoffState } from "./handoffmodel.ts";
import { buildHandoffs2 } from "./handoffall.ts";
import type { QueueAnswer, EntryView, QueueWaitView, QueueWorkerView } from "../../../src/shared/queueview.ts";
import type { TimelineAnswer, TimelineLane } from "../../../src/shared/timeline.ts";

const NOW = 1_700_000_000_000;
const h = (state: HandoffState, from: string, to: string, ref: HandoffRef, subject?: string): Handoff =>
  ({ id: `a|${from}|${to}|1`, from, to, ...(subject !== undefined ? { subject } : {}), state, at: NOW - 5000, ref });
const assignRef = (worker: string, task = "t1", review = false, verdict?: "approved" | "changes"): HandoffRef =>
  ({ t: "assign", worker, task, review, ...(verdict !== undefined ? { verdict } : {}) });

test("handoffLabel: every label exactly as specified", () => {
  assert.equal(handoffLabel(h("assigned", "lead", "backend", { t: "queue", worker: "backend", task: "t1" }, "T")), "Assigned");
  assert.equal(handoffLabel(h("assigned", "lead", "backend", assignRef("backend"), "T")), "Assigned");
  assert.equal(handoffLabel(h("assigned", "lead", "backend", assignRef("backend", "t1", true), "T")), "Review requested");
  assert.equal(handoffLabel(h("waiting", "backend", "reviewer", assignRef("reviewer"), "T")), "Waiting for dependency");
  assert.equal(handoffLabel(h("waiting", "backend", "reviewer", { t: "wait", worker: "reviewer", on: "backend" }, "T")), "Waiting for dependency");
  assert.equal(handoffLabel(h("reported", "backend", "lead", assignRef("backend"), "T")), "Reported done (not recorded)");
  assert.equal(handoffLabel(h("result", "backend", "lead", { t: "queue", worker: "backend", task: "t1" }, "T")), "Result delivered · recorded");
  assert.equal(handoffLabel(h("result", "backend", "lead", assignRef("backend"), "T")), "Result delivered · recorded");
  assert.equal(handoffLabel(h("result", "backend", "lead", assignRef("backend", "t1", true, "approved"), "T")), "Review approved");
  assert.equal(handoffLabel(h("result", "backend", "lead", assignRef("backend", "t1", true, "changes"), "T")), "Changes requested");
  assert.equal(handoffLabel(h("result", "backend", "lead", assignRef("backend", "t1", true), "T")), "Review completed");
  assert.equal(handoffLabel(h("message", "lead", "backend", { t: "messages", n: 1 })), "Message");
});

test("handoffSentence: exact sentences for every kind/state (incl. review verdicts, wait, messages)", () => {
  assert.equal(handoffSentence(h("assigned", "lead", "backend", { t: "queue", worker: "backend", task: "t1" }, "Task one"), "Milo", "Kit"), "Milo → Kit: Task one");
  assert.equal(handoffSentence(h("result", "backend", "lead", { t: "queue", worker: "backend", task: "t1" }, "Task one"), "Kit", "Milo"), "Kit → Milo: Task one");
  assert.equal(handoffSentence(h("assigned", "lead", "backend", assignRef("backend"), "Fix login"), "Milo", "Kit"), "Milo → Kit: Fix login");
  assert.equal(handoffSentence(h("assigned", "lead", "backend", assignRef("backend", "t1", true), "Fix login"), "Milo", "Kit"), "Milo asked Kit to review Fix login");
  assert.equal(handoffSentence(h("result", "backend", "lead", assignRef("backend"), "Fix login"), "Kit", "Milo"), "Kit delivered the result to Milo");
  assert.equal(handoffSentence(h("reported", "backend", "lead", assignRef("backend"), "Fix login"), "Kit", "Milo"), "Kit reported done to Milo (not recorded)");
  assert.equal(handoffSentence(h("waiting", "backend", "reviewer", assignRef("reviewer"), "Dep title"), "Kit", "Remy"), "Remy waits for Kit to finish Dep title");
  assert.equal(handoffSentence(h("waiting", "backend", "reviewer", { t: "wait", worker: "reviewer", on: "backend" }, "need the api shape"), "Kit", "Remy"), "Remy waits for Kit: need the api shape");
  assert.equal(handoffSentence(h("message", "lead", "backend", { t: "messages", n: 1 }), "Milo", "Kit"), "Milo sent a message to Kit");
  assert.equal(handoffSentence(h("message", "lead", "backend", { t: "messages", n: 3 }), "Milo", "Kit"), "Milo sent 3 messages to Kit");
  assert.equal(handoffSentence(h("result", "reviewer", "lead", assignRef("reviewer", "r1", true, "approved"), "R"), "Remy", "Milo"), "Remy approved the review: \u2068R\u2069");
  assert.equal(handoffSentence(h("result", "reviewer", "lead", assignRef("reviewer", "r1", true, "changes"), "R"), "Remy", "Milo"), "Remy requested changes: \u2068R\u2069");
  assert.equal(handoffSentence(h("result", "reviewer", "lead", assignRef("reviewer", "r1", true), "R"), "Remy", "Milo"), "Remy completed the review: \u2068R\u2069");
});

test("subject is capped at 80 chars in sentences; missing subject falls back like old queue text", () => {
  const long = "x".repeat(100);
  const cap = "x".repeat(80);
  assert.equal(handoffSentence(h("assigned", "lead", "backend", assignRef("backend"), long), "Milo", "Kit"), `Milo → Kit: ${cap}`);
  assert.equal(handoffSentence(h("waiting", "backend", "reviewer", { t: "wait", worker: "reviewer", on: "backend" }, long), "Kit", "Remy"), `Remy waits for Kit: ${cap}`);
  assert.equal(handoffSentence(h("assigned", "lead", "backend", assignRef("backend", "t1", true), long), "Milo", "Kit"), `Milo asked Kit to review ${cap}`);
  assert.equal(handoffSentence(h("assigned", "lead", "backend", { t: "queue", worker: "backend", task: "t1" }), "Milo", "Kit"), "Milo → Kit: a task");
});

test("handoffSentence/handoffLabel never throw on junk input", () => {
  for (const bad of [null, 5, {}, { state: "weird", ref: {} }, { state: "result", from: "a", to: "b", ref: { t: "assign", review: true } }] as unknown[]) {
    assert.doesNotThrow(() => handoffSentence(bad as never, "A", "B"));
    assert.doesNotThrow(() => handoffLabel(bad as never));
    assert.equal(typeof handoffSentence(bad as never, "A", "B"), "string");
    assert.equal(typeof handoffLabel(bad as never), "string");
  }
});

test("literal roomstrips e2e rows over buildHandoffs2 (four exact sentences)", () => {
  const entry = (id: string, task: string, o: Partial<EntryView> = {}): EntryView => ({ id, task, by: "lead", addedAt: NOW - 100_000, ...o });
  const wv: QueueWorkerView = { worker: "backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 1, done: [entry("d1", "done-one", { sentAt: NOW - 8000, doneAt: NOW - 6000 })] as EntryView[], running: entry("r1", "run-one", { sentAt: NOW - 5000 }) };
  const q: QueueAnswer = { state: "ok", holdAll: false, skipped: 0, workers: [wv] };
  const wait: QueueWaitView = { worker: "backend", on: "lead", text: "need the api shape", by: "worker", since: NOW - 4000 };
  const lanes: TimelineLane[] = [{ group: "acme", role: "lead", bars: [], marks: [] }, { group: "acme", role: "backend", bars: [], marks: [] }];
  const links: TimelineAnswer = { from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes, links: [{ a: 0, as: NOW - 3500, b: 1, bs: NOW - 3000 }] as TimelineAnswer["links"] };
  const names: Record<string, string> = { lead: "Milo", backend: "Kit" };
  const rows = buildHandoffs2({ session: "acme", now: NOW, queue: q, links, waits: [wait] });
  assert.deepEqual(rows, [
    { id: `m|lead|backend|${NOW - 3000}`, from: "lead", to: "backend", state: "message", at: NOW - 3000, ref: { t: "messages", n: 1 } },
    { id: `w|backend|lead|${NOW - 4000}`, from: "lead", to: "backend", subject: "need the api shape", state: "waiting", at: NOW - 4000, ref: { t: "wait", worker: "backend", on: "lead" } },
    { id: `q|backend|run-one|${NOW - 5000}`, from: "lead", to: "backend", subject: "run-one", state: "assigned", at: NOW - 5000, ref: { t: "queue", worker: "backend", task: "run-one" } },
    { id: `q|backend|done-one|${NOW - 6000}`, from: "lead", to: "backend", subject: "done-one", state: "result", at: NOW - 6000, ref: { t: "queue", worker: "backend", task: "done-one" } },
  ]);
  const body = rows.map((r) => handoffSentence(r, names[r.from]!, names[r.to]!));
  assert.deepEqual(body, [
    "Milo sent a message to Kit",
    "Kit waits for Milo: need the api shape",
    "Milo → Kit: run-one",
    "Milo → Kit: done-one",
  ]);
  const lines = body.map((t, i) => (rows[i]!.state === "result" || rows[i]!.state === "message" ? `Done: ${t} ✓` : t));
  assert.deepEqual(lines, [
    "Done: Milo sent a message to Kit ✓",
    "Kit waits for Milo: need the api shape",
    "Milo → Kit: run-one",
    "Done: Milo → Kit: done-one ✓",
  ]);
});

test("source pin: no forbidden words in the three new files", () => {
  for (const f of ["handoffmsgs.ts", "handoffall.ts", "handoffsentence.ts"]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /stuck|acknowledged/i, f);
    assert.doesNotMatch(src, /Date\.now|document\.|window\.|setTimeout|setInterval/, f);
  }
});
