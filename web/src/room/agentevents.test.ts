// [lc74 T3] The Activity events of one agent: pure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentEvents } from "./agentevents.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { TimelineBar } from "../../../src/shared/timeline.ts";
import type { Handoff } from "./handoffmodel.ts";
import type { ThreadItem } from "./threadview.ts";

const base = { role: "frontend", session: "s", cards: [] };
const msg = (at: number, dir: "in" | "out" = "in"): ThreadItem => ({ kind: "msg", dir, at, id: `m${at}`, name: "lead", text: "# hello", truncated: false, unconfirmed: dir === "in" });
const tools = (at: number, ...names: string[]): ThreadItem => ({ kind: "tools", at, count: names.length, summary: "", items: names.map((name) => ({ name })) });
const bubble = (at: number, who: "you" | "assistant"): ThreadItem => ({ kind: "bubble", who, at, text: "text", truncated: false });
const bar = (s: number, model?: string, cancelled?: true): TimelineBar => ({ s, e: s + 5, n: 1, usd: 0, ...(model !== undefined ? { model } : {}), ...(cancelled ? { cancelled } : {}) });
const timeline = (bars: TimelineBar[]) => ({ from: 0, to: 1000, partial: false, reading: false, skipped: 0, links: [], lanes: [{ group: "s", role: "frontend", bars, marks: [{ ts: 7, kind: "blocked" as const }] }, { group: "other", role: "frontend", bars: [bar(1, "x", true)], marks: [] }] });
const assign: AssignmentView = { task: "t1", worker: "frontend", from: "lead", by: "lead", kind: "task", title: "Do it", dependsOn: [], at: 10, state: "done", sentAt: 20, doneAt: 30, doneSummary: "done it", recordedFor: false };

test("empty input is no event", () => {
  assert.deepEqual(agentEvents(base), []);
});

test("40 tool entries between two messages are ONE event, also with agent replies in between", () => {
  const items = [msg(1), ...Array.from({ length: 40 }, (_, i) => (i % 10 === 9 ? bubble(10 + i, "assistant") : tools(10 + i, "read"))), msg(100, "out")];
  const ev = agentEvents({ ...base, items });
  assert.deepEqual(ev.map((e) => e.kind), ["msg", "tools", "msg"]);
  assert.equal(ev[1]!.text, "36 tool calls: read ×36");
  assert.equal(ev[1]!.tools!.length, 36);
  assert.equal(ev[0]!.text, "Message to lead", "newest first");
  assert.equal(ev[2]!.unconfirmed, true);
  assert.equal(ev[2]!.detail, "hello", "one plain line, no markdown marks");
});

test("merged tool calls stay in the order they ran", () => {
  const ev = agentEvents({ ...base, items: [tools(1, "a"), bubble(2, "assistant"), tools(3, "b")] });
  assert.deepEqual(ev[0]!.tools!.map((t) => t.name), ["a", "b"]);
  assert.equal(ev[0]!.at, 3);
});

test("a model change only between two bars that differ, at the end of the bar that recorded it; marks keep the alert vocabulary; other sessions are ignored", () => {
  const ev = agentEvents({ ...base, timeline: timeline([bar(1, "claude-opus-4-6"), bar(2, "claude-opus-4-6"), bar(3), bar(4, "claude-sonnet-4-6"), bar(9, "claude-sonnet-4-6", true)]) });
  assert.deepEqual(ev.map((e) => [e.kind, e.at, e.text]), [
    ["cancelled", 14, "Last reply aborted or ended with an error"],
    ["model", 9, "Now using Sonnet 4.6"],
    ["blocked", 7, "Needs your input"],
  ]);
});

test("recorded status alerts use the fixed alert words: blocked means needs your input, finished means waiting for you", () => {
  const t = { ...timeline([]), lanes: [{ group: "s", role: "frontend", bars: [], marks: [{ ts: 3, kind: "blocked" as const }, { ts: 4, kind: "finished" as const }] }] };
  assert.deepEqual(agentEvents({ ...base, timeline: t }).map((e) => [e.kind, e.text]), [["finished", "Finished, waiting for you"], ["blocked", "Needs your input"]]);
});

test("a recorded progress update is an event at its own time with its counts; nothing is invented when there is none", () => {
  const open: AssignmentView = { task: "t1", worker: "frontend", from: "lead", by: "lead", kind: "task", title: "Do it", dependsOn: [], at: 10, state: "open", recordedFor: false, progress: { done: 3, total: 4, label: "Stage 2", at: 25 } };
  const ev = agentEvents({ ...base, assignments: [open] });
  assert.deepEqual(ev.map((e) => [e.kind, e.at, e.text, e.detail]), [
    ["progress", 25, "Progress: Do it", "\u2068Stage 2\u2069 · 3 of 4"],
    ["assigned", 10, "Assigned by lead: Do it", undefined],
  ]);
});

test("a handoff the queue did not record (a reported-done message) is left out: the message is already in the thread", () => {
  const h: Handoff = { id: "r", from: "frontend", to: "lead", subject: "Do it", state: "reported", at: 20, ref: { t: "assign", worker: "frontend", task: "t1", review: false } };
  assert.deepEqual(agentEvents({ ...base, handoffs: [h] }), []);
});

test("an assignment and its handoff are one event each step, never two; another agent's handoff is listed", () => {
  const h = (ref: Handoff["ref"], from: string, to: string): Handoff => ({ id: `${from}${to}`, from, to, subject: "Do it", state: ref.t === "wait" ? "waiting" : "assigned", at: 20, ref });
  const ev = agentEvents({ ...base, assignments: [assign, { ...assign, task: "t2", worker: "backend" }], handoffs: [
    h({ t: "assign", worker: "frontend", task: "t1", review: false }, "lead", "frontend"),
    h({ t: "wait", worker: "backend", on: "frontend" }, "frontend", "backend"),
    h({ t: "assign", worker: "tests", task: "t9", review: false }, "lead", "tests"),
  ] });
  assert.deepEqual(ev.map((e) => e.text), ["Completed: Do it", "backend waits for frontend: Do it", "Brief sent: Do it", "Assigned by lead: Do it"]);
  assert.equal(ev[0]!.detail, "done it");
});

test("a lead self task reads 'Started: <title>', not 'Assigned by <lead>'", () => {
  const own: AssignmentView = { task: "lc76-lead", worker: "lead", from: "lead", by: "lead", kind: "task", title: "Running the team", dependsOn: [], at: 10, state: "open", recordedFor: false };
  const ev = agentEvents({ role: "lead", session: "s", cards: [], assignments: [own] });
  assert.deepEqual(ev.map((e) => [e.kind, e.text]), [["assigned", "Started: Running the team"]]);
});

test("keys survive the thread window sliding and new tool calls joining a group (an opened row stays open)", () => {
  const before = agentEvents({ ...base, items: [msg(1), bubble(2, "you"), tools(5, "a"), bubble(6, "assistant"), tools(7, "b"), msg(8, "out")] });
  const after = agentEvents({ ...base, items: [bubble(2, "you"), tools(5, "a"), bubble(6, "assistant"), tools(7, "b"), msg(8, "out"), tools(9, "c")] });
  const keys = (ev: typeof before) => new Set(ev.map((e) => e.key));
  for (const e of before.filter((x) => x.at !== 1)) assert.ok(keys(after).has(e.key), e.key);
  assert.equal(keys(after).size, after.length, "unique");
});

test("an unchecked message keeps its tag in the events [lc74 fx3]", () => {
  const item: ThreadItem = { kind: "msg", dir: "in", at: 1, id: "m", name: "lead", text: "go", truncated: false, unconfirmed: false, unchecked: true };
  assert.equal(agentEvents({ role: "backend", session: "s", cards: [], items: [item] })[0]!.unchecked, true);
});

test("lc85: a progress report without counts is its label only", () => {
  const open: AssignmentView = { task: "t1", worker: "frontend", from: "lead", by: "lead", kind: "task", title: "Do it", dependsOn: [], at: 10, state: "open", recordedFor: false, progress: { label: "Implementing", at: 25 } };
  assert.equal(agentEvents({ ...base, assignments: [open] }).find((e) => e.kind === "progress")?.detail, "\u2068Implementing\u2069");
});
