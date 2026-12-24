// lc67 D4: the words of a team card, one case per row of the truth table. Pure (no DOM): the card is a literal.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CardState as Truth, CardTask } from "../../../src/shared/cardstate.ts";
import { cardLine, tileFooter } from "./cardview.ts";

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const task = (o: Partial<CardTask> = {}): CardTask => ({ task: "t1", title: "Redesign the agent cards", assignedBy: "lead", recordedFor: false, since: NOW - 4 * MIN, kind: "task", more: 0, workerMade: false, ...o });
const card = (cs: Truth, label = "Ada") => ({ cs, label });
const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

test("current: label, the title, who assigned it and how long ago", () => {
  const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task() }), NOW, { leadName: "Milo" });
  assert.deepEqual(l, { label: "Current task", title: "Redesign the agent cards", sub: "Assigned by Milo · 4 min ago", tone: "work" });
});
test("current: the lead's name is 'the lead' when it is not known; a missing age is left out", () => {
  const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task({ since: NOW + 10 * MIN }) }), NOW);
  assert.equal(l.sub, "Assigned by the lead");
});
test("current: a task made by the worker itself says who by its role label, not the lead", () => {
  const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task({ workerMade: true, assignedBy: "secrev" }) }), NOW, { leadName: "Milo" });
  assert.equal(l.sub, "Assigned by Security reviewer · 4 min ago");
});
test("current: a task the lead recorded for another role: 'Recorded by <lead> for <role label>'", () => {
  const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task({ recordedFor: true, assignedBy: "reviewer" }) }), NOW, { leadName: "Milo" });
  assert.equal(l.sub, "Recorded by Milo for Reviewer · 4 min ago");
});
test("current: a lead self task says the age only (no 'Assigned by <lead>') and is always 'Current task'", () => {
  const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task({ leadSelf: true }) }), NOW, { leadName: "Milo" });
  assert.deepEqual(l, { label: "Current task", title: "Redesign the agent cards", sub: "4 min ago", tone: "work" });
  const idle = cardLine(card({ variant: "idle", line: "current", bucket: "idle", task: task({ leadSelf: true }) }), NOW, { leadName: "Milo" });
  assert.equal(idle.label, "Current task");
  assert.equal(idle.sub, "4 min ago");
  const fin = cardLine(card({ variant: "finished", line: "current", bucket: "finished", task: task({ leadSelf: true }) }), NOW, { leadName: "Milo" });
  assert.equal(fin.label, "Current task");
  assert.equal(fin.sub, "4 min ago");
});
test("current: more open tasks show as '+N open'; none shows nothing", () => {
  assert.equal(cardLine(card({ variant: "working", line: "current", bucket: "working", task: task({ more: 2 }) }), NOW).more, "+2 open");
  assert.equal("more" in cardLine(card({ variant: "working", line: "current", bucket: "working", task: task() }), NOW), false);
});
test("last: 'Last completed', the done summary beats the title, 'Result delivered' with the age of the done event", () => {
  const cs: Truth = { variant: "finished", line: "last", bucket: "finished", task: task({ doneSummary: "Cards done", doneAt: NOW - 60 * MIN }) };
  assert.deepEqual(cardLine(card(cs), NOW, { leadName: "Milo" }), { label: "Last completed", title: "Cards done", sub: "Result delivered · 1 h ago", tone: "done" });
  assert.equal(cardLine(card({ ...cs, task: task({ doneAt: NOW - 5 * MIN }) }), NOW).title, "Redesign the agent cards", "no summary: the title");
});
test("last: a recorded result is never also 'Reported done'; without a done event only the claim is shown", () => {
  const done: Truth = { variant: "finished", line: "last", bucket: "finished", reportedDone: true, task: task({ doneAt: NOW - MIN }) };
  assert.equal(cardLine(card(done), NOW).note, undefined);
  assert.equal(cardLine(card(done), NOW).sub, "Result delivered · 1 min ago");
  const claim: Truth = { variant: "finished", line: "current", bucket: "finished", reportedDone: true, task: task() };
  assert.equal(cardLine(card(claim), NOW).note, "Reported done (not recorded)");
  assert.equal(cardLine(card(claim), NOW).label, "Last task", "a finished agent never has a Current task box, and an unrecorded assignment is not called completed [fx7]");
  assert.equal(cardLine(card({ ...claim, variant: "working", bucket: "working" }), NOW).label, "Current task", "only the finished state is renamed");
});
test("paused with nothing to say about work: the pause line only, never 'Available for assignments' [fx7]", () => {
  const l = cardLine(card({ variant: "paused", line: "available", bucket: "waiting", paused: { until: NOW + 94 * MIN, kind: "waiting" } }), NOW);
  assert.equal(l.label, "Blocked");
  assert.equal(l.pause, "Waiting for quota reset in 1 h 34 min");
  assert.doesNotMatch(JSON.stringify(l), /Available/);
  assert.equal(cardLine(card({ variant: "idle", line: "available", bucket: "idle" }), NOW).label, "Available for assignments");
});
test("last: without a done time there is no 'Result delivered'", () => {
  const l = cardLine(card({ variant: "finished", line: "last", bucket: "finished", task: task() }), NOW);
  assert.equal(l.sub, undefined);
});
test("next: 'Next task', the title, who assigned it and that it waits to start", () => {
  const l = cardLine(card({ variant: "idle", line: "next", bucket: "idle", task: task({ since: NOW - 25 * MIN }) }), NOW, { leadName: "Milo" });
  assert.deepEqual(l, { label: "Next task", title: "Redesign the agent cards", sub: "Assigned by Milo · 25 min ago · waiting to start", tone: "quiet" });
});
test("waiting: names the role (label), the declared text and how long; never the word stuck", () => {
  const cs: Truth = { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor: { role: "backend", text: "the order API", since: NOW - 3 * MIN, via: "wait" } };
  const l = cardLine(card(cs), NOW);
  assert.deepEqual(l, { label: "Waiting for Backend developer", title: "the order API", sub: "Waiting for 3 min", tone: "wait" });
  const old = cardLine(card({ ...cs, waitingFor: { role: "backend", since: NOW - 40 * MIN, via: "dependsOn" } }), NOW);
  assert.equal(old.sub, "Waiting for 40 min");
  assert.equal("title" in old, false);
  assert.doesNotMatch(JSON.stringify([l, old]), /stuck/i);
  assert.equal(cardLine(card({ ...cs, waitingFor: { role: "backend", since: NOW - 5_000, via: "wait" } }), NOW).sub, "Just started waiting");
});
test("needs: ONE wording, 'Needs your approval' (as the status label, the briefing, the push alert's pane); the title is the task's when there is one [lc67 FX4 S7]", () => {
  assert.deepEqual(cardLine(card({ variant: "needs", line: "needs", bucket: "needs" }), NOW), { label: "Needs your approval", tone: "attn" });
  const r = cardLine(card({ variant: "needs", line: "needs", bucket: "needs", task: task({ kind: "review", title: "Review checkout" }) }), NOW);
  assert.deepEqual(r, { label: "Needs your approval", title: "Review checkout", tone: "attn" });
});
test("available: 'Available for assignments'", () => {
  assert.deepEqual(cardLine(card({ variant: "idle", line: "available", bucket: "idle" }), NOW), { label: "Available for assignments", tone: "quiet" });
});
test("unavailable: a working agent without an assignment says so; never 'In progress'", () => {
  const l = cardLine(card({ variant: "working", line: "unavailable", bucket: "working" }), NOW, { leadName: "Milo" });
  assert.deepEqual(l, { label: "Working", tone: "work" });
  assert.doesNotMatch(JSON.stringify(l), /in progress/i);
});
test("unavailable: the lc66 brief is only a small note, never a task", () => {
  const l = cardLine(card({ variant: "working", line: "unavailable", bucket: "working" }), NOW, { leadName: "Milo", brief: true });
  assert.equal(l.note, "Brief from Milo (not a recorded assignment)");
  assert.equal(l.title, undefined);
  assert.equal(l.label, "Working");
});
test("unavailable: a finished or unknown agent says nothing [lc76 L3]", () => {
  assert.equal(cardLine(card({ variant: "finished", line: "unavailable", bucket: "finished" }), NOW).label, "");
  assert.equal(cardLine(card({ variant: "unknown", line: "unavailable", bucket: "idle" }), NOW).label, "");
});
test("unavailable: a working lead with nothing recorded leads the team; the words 'Task details unavailable' are gone", () => {
  const cs: Truth = { variant: "working", line: "unavailable", bucket: "working" };
  assert.equal(cardLine(card(cs), NOW, { isLead: true }).label, "Leading the team");
  assert.equal(cardLine(card({ ...cs, variant: "idle" }), NOW, { isLead: true }).label, "");
});
test("paused (waiting): the reset time as a duration; the task line stays", () => {
  const cs: Truth = { variant: "paused", line: "next", bucket: "waiting", task: task(), paused: { until: NOW + 12 * MIN, kind: "waiting" } };
  const l = cardLine(card(cs), NOW, { leadName: "Milo" });
  assert.equal(l.pause, "Waiting for quota reset in 12 min");
  assert.equal(l.label, "Next task");
  assert.equal(l.tone, "pause");
  assert.equal(cardLine(card({ ...cs, paused: { until: NOW + 20_000, kind: "waiting" } }), NOW).pause, "Waiting for quota reset in under 1 min");
});
test("paused (neutral): any other variant gets a plain note with the clock time", () => {
  const until = NOW + 90 * MIN;
  const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task(), paused: { until, kind: "neutral" } }), NOW, { leadName: "Milo" });
  assert.equal(l.pause, `Provider paused until ${hhmm(until)}`);
  assert.equal(l.tone, "work", "the variant keeps its tone");
  assert.equal("pause" in cardLine(card({ variant: "working", line: "current", bucket: "working", task: task() }), NOW), false);
});
test("hostile and right-to-left titles pass through as plain strings; nothing is parsed", () => {
  for (const t of ["<img src=x onerror=alert(1)>", "\u05de\u05e2\u05e8\u05db\u05ea \u202eevil", "**bold** [x](http://e.x)", "a".repeat(500)]) {
    const l = cardLine(card({ variant: "working", line: "current", bucket: "working", task: task({ title: t }) }), NOW, { leadName: "<b>Milo</b>" });
    assert.equal(l.title, t);
    assert.equal(l.sub, "Assigned by <b>Milo</b> · 4 min ago");
  }
});
test("odd input never throws: a missing cs, a broken task", () => {
  assert.doesNotThrow(() => cardLine({ cs: undefined as unknown as Truth, label: "x" }, NOW));
  assert.equal(cardLine({ cs: undefined as unknown as Truth, label: "x" }, NOW).label, "");
  assert.doesNotThrow(() => cardLine(card({ variant: "working", line: "current", bucket: "working" }), NOW));
  assert.equal(cardLine(card({ variant: "working", line: "current", bucket: "working" }), NOW).label, "Working", "current without a task degrades to unavailable");
});

test("tile footer: the last activity, never a made-up time [lc76]", () => {
  const cs: Truth = { variant: "finished", line: "available", bucket: "finished" };
  assert.equal(tileFooter(cs, { at: NOW - 44 * MIN }, NOW), "Active 44 min ago");
  assert.equal(tileFooter(cs, { at: NOW - 10_000 }, NOW), "Active just now");
  assert.equal(tileFooter(cs, { at: NOW - 6 * 60 * MIN }, NOW), "Active 6 h ago");
  assert.equal(tileFooter(cs, {}, NOW), "No recent activity", "an item without a time");
  assert.equal(tileFooter(cs, { at: NOW + 10 * MIN }, NOW), "No recent activity", "a time in the future is no activity");
});
test("tile footer: unknown activity says nothing, it is not 'no activity' [lc76]", () => {
  assert.equal(tileFooter({ variant: "idle", line: "available", bucket: "idle" }, undefined, NOW), "");
});
test("tile footer: a pause replaces the activity [lc76 amendment 4]", () => {
  const cs: Truth = { variant: "paused", line: "available", bucket: "idle", paused: { until: NOW + 12 * MIN, kind: "waiting" } };
  assert.equal(tileFooter(cs, { at: NOW - MIN }, NOW), "Resets in 12 min");
  assert.equal(tileFooter({ ...cs, paused: { until: NOW + 20_000, kind: "waiting" } }, undefined, NOW), "Resets in under 1 min");
  assert.equal(tileFooter({ ...cs, paused: { until: NOW + 90 * MIN, kind: "neutral" } }, undefined, NOW), `Paused until ${hhmm(NOW + 90 * MIN)}`);
});

test("lc85: a review is headed 'Current review' / 'Last review'", () => {
  const review = task({ kind: "review", title: "Review checkout" });
  assert.equal(cardLine(card({ variant: "working", line: "current", bucket: "working", task: review }), NOW).label, "Current review");
  assert.equal(cardLine(card({ variant: "finished", line: "current", bucket: "finished", task: review }), NOW).label, "Last review");
});

test("lc85: without an assignment the lead's last message is a quote, never a title", () => {
  const l = cardLine(card({ variant: "working", line: "unavailable", bucket: "working" }), NOW, { leadName: "Milo", quote: "Fix the header" });
  assert.deepEqual(l, { label: "Working", tone: "work", note: "Last message from Milo: “\u2068Fix the header\u2069”" });
});
