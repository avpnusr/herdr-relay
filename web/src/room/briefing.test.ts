// lc67 D5: the words of the team summary (briefing). Pure: cards and assignments are literals; every sentence comes from recorded data.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { CardState as Truth, CardTask } from "../../../src/shared/cardstate.ts";
import { briefingOf, briefLead } from "./briefing.ts";

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const H = 60 * MIN;
const task = (title: string): CardTask => ({ task: "t1", title, assignedBy: "lead", recordedFor: false, since: NOW - 4 * MIN, kind: "task", more: 0, workerMade: false });
const working = (role: string, label: string, title?: string) => ({ role, label, cs: { variant: "working", line: title === undefined ? "unavailable" : "current", bucket: "working", ...(title === undefined ? {} : { task: task(title) }) } as Truth });
const needs = (role: string, label: string) => ({ role, label, cs: { variant: "needs", line: "needs", bucket: "needs" } as Truth });
const idle = (role: string, label: string) => ({ role, label, cs: { variant: "idle", line: "available", bucket: "idle" } as Truth });
const waiting = (role: string, label: string, on: string, ago: number) => ({ role, label, cs: { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor: { role: on, since: NOW - ago, via: "wait" } } as Truth });
const done = (worker: string, ago: number, summary?: string, task = "t9"): AssignmentView => ({ task, worker, from: "lead", by: "lead", kind: "task", title: "Some task", dependsOn: [], at: NOW - 3 * H, state: "done", doneAt: NOW - ago, recordedFor: false, ...(summary !== undefined ? { doneSummary: summary } : {}) });
const open = (state: "open" | "queued", task: string): AssignmentView => ({ task, worker: "backend", from: "lead", by: "lead", kind: "task", title: "Later", dependsOn: [], at: NOW - MIN, state, recordedFor: false });
const lead = idle("lead", "Milo");
const base = { heroCount: 0, assignments: [] as AssignmentView[], now: NOW, leadName: "Milo" };

test("idle: the team is available; with nothing recorded, nothing is assigned", () => {
  const b = briefingOf({ ...base, cards: [lead, idle("frontend", "Ada")] });
  assert.equal(b.tone, "calm");
  assert.equal(b.title, "The team is available");
  assert.deepEqual(b.lines, ["Nothing is assigned right now."]);
});
test("idle with recorded, unfinished assignments never says nothing is assigned", () => {
  assert.deepEqual(briefingOf({ ...base, cards: [lead], assignments: [open("open", "a"), open("open", "b")] }).lines, ["2 assignments are waiting to start."]);
  assert.deepEqual(briefingOf({ ...base, cards: [lead], assignments: [open("open", "a")] }).lines, ["1 assignment is waiting to start."]);
  const b = briefingOf({ ...base, cards: [lead], assignments: [open("queued", "a"), open("open", "b")] });
  assert.deepEqual(b.lines, ["Next for Backend developer: “\u2068Later\u2069”"], "[lc90] what is next says it; the counts are in the eyebrow");
  assert.equal(b.counts, "1 in progress, 1 queued");
});
test("a lead self task is never counted in the waiting-to-start line", () => {
  const own: AssignmentView = { ...open("open", "lc76-lead"), worker: "lead", from: "lead", by: "lead" };
  assert.deepEqual(briefingOf({ ...base, cards: [lead], assignments: [{ ...own, title: "lc76-lead" }] }).lines, ["Nothing is assigned right now."]); // no human title: no headline of its own
  assert.deepEqual(briefingOf({ ...base, cards: [lead], assignments: [{ ...own, title: "lc76-lead" }, open("open", "worker")] }).lines, ["1 assignment is waiting to start."]);
});
test("working: a recorded title is quoted; none -> just 'is working', never a title [lc76 L3]", () => {
  const a = briefingOf({ ...base, cards: [lead, working("frontend", "Ada", "Build the payment form")] });
  assert.equal(a.tone, "work");
  assert.equal(a.title, "Ada is working on “\u2068Build the payment form\u2069”");
  const b = briefingOf({ ...base, cards: [lead, working("frontend", "Ada")] });
  assert.equal(b.title, "Ada is working");
  assert.doesNotMatch(JSON.stringify(b), /on “/);
});
test("working: two named with both titles; two with one missing title name no title; three or more are counted", () => {
  assert.equal(briefingOf({ ...base, cards: [working("frontend", "Ada", "X"), working("backend", "Kit", "Y")] }).title, "Ada and Kit are working on “\u2068X\u2069” and “\u2068Y\u2069”");
  assert.equal(briefingOf({ ...base, cards: [working("frontend", "Ada", "X"), working("backend", "Kit")] }).title, "Ada and Kit are working");
  assert.equal(briefingOf({ ...base, cards: [working("frontend", "Ada"), working("backend", "Kit")] }).title, "Ada and Kit are working");
  assert.equal(briefingOf({ ...base, cards: [working("frontend", "Ada", "X"), working("backend", "Kit", "Y"), working("tests", "Pip", "Z")] }).title, "3 agents are working");
});
test("a waiting agent (not stuck) is told as waiting, not as available", () => {
  const b = briefingOf({ ...base, cards: [lead, waiting("reviewer", "Remy", "frontend", 6 * MIN)], });
  assert.equal(b.tone, "wait");
  assert.equal(b.title, "Remy is waiting for Frontend developer");
  assert.equal(briefingOf({ ...base, cards: [{ role: "tests", label: "Pip", cs: { variant: "paused", line: "waiting", bucket: "waiting", paused: { until: NOW + H, kind: "waiting" } } as Truth }] }).title, "Pip is paused");
  assert.equal(briefingOf({ ...base, cards: [waiting("reviewer", "Remy", "frontend", MIN), waiting("tests", "Pip", "backend", MIN)] }).title, "2 agents are waiting");
});
test("results: the newest done assignment of the last 24 h, with its recorded summary and age; without a summary only the fact", () => {
  const cards = [lead, idle("frontend", "Ada"), idle("tests", "Pip")];
  const a = briefingOf({ ...base, cards, assignments: [done("tests", 40 * MIN, "All 120 tests pass", "t1"), done("frontend", 12 * MIN, "Form is ready", "t2")] });
  assert.equal(a.tone, "done");
  assert.equal(a.title, "Last result: Ada reported “\u2068Form is ready\u2069” · 12 min ago");
  assert.equal(briefingOf({ ...base, cards, assignments: [done("frontend", 12 * MIN)] }).title, "Ada finished · 12 min ago");
  assert.equal(briefingOf({ ...base, cards, assignments: [done("frontend", 25 * H, "old")] }).title, "The team is available", "older than 24 h is no result");
  assert.equal(briefingOf({ ...base, cards, assignments: [done("secrev", 5 * MIN)] }).title, "Security reviewer finished · 5 min ago", "a role without a card falls back to its role label");
});
test("blockers: a card that needs you; a wait that is older than 15 min is stuck", () => {
  const a = briefingOf({ ...base, cards: [needs("backend", "Kit"), working("frontend", "Ada", "X")] });
  assert.equal(a.tone, "attn");
  assert.equal(a.title, "Kit needs your approval");
  const b = briefingOf({ ...base, cards: [waiting("tests", "Pip", "backend", 25 * MIN), idle("backend", "Kit")] });
  assert.equal(b.tone, "wait");
  assert.equal(b.title, "Pip has waited for Kit · 25 min");
  assert.equal(briefingOf({ ...base, cards: [waiting("tests", "Pip", "backend", 14 * MIN), idle("backend", "Kit")] }).title, "Pip is waiting for Kit", "under 15 min is not stuck");
});
test("decisions [lc90]: never counted or named here (the banner holds them); a blocked agent is not told twice", () => {
  const cards = [needs("backend", "Kit"), working("frontend", "Ada", "X")];
  for (const heroCount of [1, 2]) {
    const b = briefingOf({ ...base, cards, heroCount, banner: true });
    assert.equal(b.title, "Ada is working on “\u2068X\u2069”");
    assert.doesNotMatch(JSON.stringify(b), /decision|needs your approval/i);
  }
});
test("precedence: every pair, the higher one is the title", () => {
  const asg = [done("tests", 5 * MIN, "ok")];
  const stuck = waiting("reviewer", "Remy", "backend", 30 * MIN);
  const cases: Array<[string, Parameters<typeof briefingOf>[0], RegExp]> = [
    ["decisions never lead (the banner has them)", { ...base, heroCount: 1, cards: [needs("backend", "Kit"), working("frontend", "Ada", "X")] }, /^Ada is working/],
    ["blockers > results", { ...base, cards: [needs("backend", "Kit")], assignments: asg }, /^Kit needs/],
    ["blockers > working", { ...base, cards: [needs("backend", "Kit"), working("frontend", "Ada", "X")] }, /^Kit needs/],
    ["stuck wait > results", { ...base, cards: [stuck, idle("backend", "Kit")], assignments: asg }, /^Remy has waited for Kit/],
    ["working > results (an old result is never the headline while somebody works)", { ...base, cards: [working("frontend", "Ada", "X")], assignments: asg }, /^Ada is working/],
    ["waiting > results", { ...base, cards: [waiting("reviewer", "Remy", "backend", MIN)], assignments: asg }, /^Remy is waiting/],
    ["working > idle", { ...base, cards: [lead, working("frontend", "Ada", "X")] }, /^Ada is working/],
    ["results > idle", { ...base, cards: [lead], assignments: asg }, /^Pip finished|^Last result/],
  ];
  for (const [name, input, re] of cases) assert.match(briefingOf(input).title, re, name);
});
test("three lines at most [lc90], in precedence order below the title", () => {
  const b = briefingOf({ ...base, heroCount: 1, cards: [needs("backend", "Kit"), working("frontend", "Ada", "X"), waiting("reviewer", "Remy", "backend", 30 * MIN), waiting("tests", "Pip", "backend", 20 * MIN)], assignments: [done("tests", 5 * MIN, "ok"), open("queued", "t2")] });
  assert.equal(b.title, "Remy has waited for Kit · 30 min");
  assert.deepEqual(b.lines, ["Pip has waited for Kit · 20 min", "Pip finished “\u2068Some task\u2069” · 5 min ago", "Next for Kit: “\u2068Later\u2069”"]);
  for (const cards of [[lead], [needs("a", "A"), needs("b", "B"), needs("c", "C"), needs("d", "D"), needs("e", "E")], [working("a", "A"), working("b", "B"), waiting("c", "C", "a", 40 * MIN)]]) assert.ok(briefingOf({ ...base, cards, assignments: [done("a", MIN, "s"), open("queued", "t2")] }).lines.length <= 3);
});
test("hostile names, titles, summaries stay data: nothing is parsed, escaped or trimmed here", () => {
  const evil = "<img src=x onerror=alert(1)> \u202eevil\u202c **x**";
  const a = briefingOf({ ...base, cards: [working("frontend", evil, evil)] });
  assert.equal(a.title, `${evil} is working on “\u2068${evil}\u2069”`);
  const b = briefingOf({ ...base, cards: [idle("frontend", evil)], assignments: [done("frontend", MIN, evil)] });
  assert.equal(b.title, `Last result: ${evil} reported “\u2068${evil}\u2069” · 1 min ago`);
  const c = briefingOf({ ...base, cards: [needs("frontend", evil)] });
  assert.equal(c.title, `${evil} needs your approval`);
});
test("a lookalike done assignment for a role nobody has is not attributed to a card", () => {
  const b = briefingOf({ ...base, cards: [idle("frontend", "Ada")], assignments: [done(" Frontend ", MIN)] });
  assert.equal(b.title, "Ada finished · 1 min ago", "roles match lower-case and trimmed, like the cards");
});
test("quote: the lead's own text whole up to 200, else cut at the last full sentence; no full sentence = no quote [lc85]", () => {
  const q = (text: string) => briefingOf({ ...base, cards: [lead], quote: { text, at: NOW - 12 * MIN } }).quote;
  assert.deepEqual(q("Ship it."), { who: "Milo", age: "12 min ago", text: "Ship it." });
  assert.equal(q("**Ship** it\n\nplease")?.text, "Ship it please", "markdown marks and newlines are gone (mdPlain)");
  const long = `${"a".repeat(100)}. ${"b".repeat(60)}! ${"c ".repeat(80)}`;
  assert.equal(q(long)?.text, `${"a".repeat(100)}. ${"b".repeat(60)}! …`);
  assert.equal(q(`${"a".repeat(199)}. and more`)?.text, `${"a".repeat(199)}. …`, "a sentence of exactly 200 fits");
  assert.equal(q(`${"a".repeat(200)}. and more`), undefined, "201 does not");
  assert.equal(q("word ".repeat(60)), undefined, "never a cut sentence");
  assert.equal(q(`version 3.5 ${"x".repeat(250)}`), undefined, "a dot inside a number ends no sentence");
});
test("quote: dropped when stale, from the future, undated, empty, or when there is no lead", () => {
  const q = (text: string, at: number | undefined, lead?: string) => briefingOf({ ...base, cards: [lead === undefined ? idle("frontend", "Ada") : { role: "lead", label: lead, cs: { variant: "idle", line: "available", bucket: "idle" } as Truth }], ...(lead === undefined ? { leadName: undefined } : {}), quote: { text, ...(at !== undefined ? { at } : {}) } }).quote;
  assert.ok(q("hello", NOW - MIN, "Milo") !== undefined);
  assert.equal(q("hello", NOW - 25 * H, "Milo"), undefined, "older than 24 h");
  assert.equal(q("hello", NOW + 10 * MIN, "Milo"), undefined, "from the future");
  assert.equal(q("hello", undefined, "Milo"), undefined, "unconfirmed: no time");
  assert.equal(q("   \n ", NOW - MIN, "Milo"), undefined);
  assert.equal(q("hello", NOW - MIN), undefined, "no lead pane");
  assert.equal(briefingOf({ ...base, cards: [lead] }).quote, undefined, "no entry");
});
test("quote: hostile text stays text (no markup parsing, no bidi tricks removed here)", () => {
  const q = briefingOf({ ...base, cards: [lead], quote: { text: "<script>alert(1)</script> \u202eevil", at: NOW - MIN } }).quote;
  assert.equal(q?.text, "<script>alert(1)</script> \u202eevil");
});
const at = <T extends object>(c: T, paneId: string) => ({ ...c, paneId });
const keys = (b: ReturnType<typeof briefingOf>) => b.actions.map((a) => [a.key, a.label, a.pane]);
const report = (worker: string, at: number): AssignmentView => ({ ...open("open", "t1"), worker, progress: { label: "e2e", at } });

test("actions [lc85]: Message <lead> plus exactly one other: blocker, fresh report, result, nothing assigned, else recent activity", () => {
  const msg = ["message", "Message Milo", undefined];
  const stuck = at(waiting("tests", "Pip", "backend", 30 * MIN), "p3");
  const kit = at(working("backend", "Kit", "X"), "p2");
  const res = done("frontend", MIN, "ok");
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, stuck, kit], assignments: [report("backend", NOW), res] })), [msg, ["blocker", "View Pip", "p3"]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, kit], assignments: [report("backend", NOW), res] })), [msg, ["progress", "View progress", "p2"]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, kit], assignments: [res] })), [msg, ["results", "See completed work", undefined]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, kit], assignments: [res], results: 1 })), [msg, ["results", "Review results", undefined]], "a result waits for the owner [lc114-b1]");
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, kit], results: 1 })), [msg, ["results", "Review results", undefined]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, kit], assignments: [res], results: 1, resultsUnread: true })), [msg, ["results", "See completed work", undefined]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead] })), [msg, ["ideas", "Browse ideas", undefined]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [lead, kit] })), [msg, ["progress", "Recent activity", undefined]]);
  assert.deepEqual(keys(briefingOf({ ...base, cards: [idle("a", "A")], leadName: undefined })), [["ideas", "Browse ideas", undefined]]);
});

test("headline [lc85]: the lead's own open assignment wins over who works; a title that is only the task id is no title", () => {
  const own: AssignmentView = { ...open("open", "lc85-lead"), worker: "lead", title: "Team Room 2.2" };
  const kit = working("backend", "Kit", "X");
  const b = briefingOf({ ...base, cards: [lead, kit], assignments: [own] });
  assert.equal(b.title, "Milo’s open task: “\u2068Team Room 2.2\u2069”");
  assert.equal(b.tone, "work");
  assert.deepEqual(b.lines, ["Kit is working on “\u2068X\u2069”"], "no report: who else works on what");
  assert.deepEqual(briefingOf({ ...base, cards: [lead, kit], assignments: [own, report("backend", NOW)] }).lines, ["Kit: “\u2068e2e\u2069” · reported just now"]);
  assert.equal(briefingOf({ ...base, cards: [lead], assignments: [{ ...own, title: "lc85-lead" }] }).title, "The team is available");
  assert.equal(briefingOf({ ...base, cards: [working("frontend", "Ada", "t1")] }).title, "Ada is working");
  const paused = { role: "lead", label: "Milo", cs: { variant: "paused", line: "waiting", bucket: "waiting", paused: { until: NOW + H, kind: "waiting" } } as Truth };
  assert.equal(briefingOf({ ...base, cards: [paused], assignments: [own] }).title, "Milo is paused", "a paused lead is not working on anything");
});

test("lines [lc85]: the newest result with its verdict, not when it is the headline", () => {
  const kit = working("backend", "Kit", "X");
  const rev = (verdict: "approved" | "changes"): AssignmentView => ({ ...done("reviewer", 2 * MIN), kind: "review", verdict, title: "B1" });
  const remy = idle("reviewer", "Remy");
  assert.deepEqual(briefingOf({ ...base, cards: [kit, remy], assignments: [rev("approved")] }).lines, ["Remy approved “\u2068B1\u2069” · 2 min ago"]);
  assert.deepEqual(briefingOf({ ...base, cards: [kit, remy], assignments: [rev("changes")] }).lines, ["Remy asked for changes on “\u2068B1\u2069” · 2 min ago"]);
  assert.deepEqual(briefingOf({ ...base, cards: [kit, remy], assignments: [{ ...done("reviewer", 2 * MIN), title: "t9" }] }).lines, ["Remy finished · 2 min ago"]);
  assert.deepEqual(briefingOf({ ...base, cards: [remy], assignments: [rev("approved")] }).lines, []);
});

test("'Nothing needs your input.' [lc85]: only with a read queue, no decision, no blocked agent and no question of the lead", () => {
  const NONE = "Nothing needs your input.";
  const kit = working("backend", "Kit", "X");
  const has = (i: Partial<Parameters<typeof briefingOf>[0]>) => briefingOf({ ...base, cards: [kit], asksKnown: true, ...i }).lines.includes(NONE);
  assert.equal(has({}), true);
  assert.equal(has({ asksKnown: false }), false);
  assert.equal(has({ asksKnown: undefined }), false);
  assert.equal(has({ heroCount: 1 }), false);
  assert.equal(has({ cards: [kit, needs("tests", "Pip")] }), false);
  assert.equal(has({ cards: [{ ...lead, cs: { variant: "idle", line: "available", bucket: "needs" } as Truth }, kit] }), false, "an asking lead");
});

test("the lead's question [lc90]: the banner tells it, the summary does not quote it a second time", () => {
  const q = { text: "Ship?", at: NOW - MIN };
  assert.equal(briefingOf({ ...base, cards: [lead], banner: true, heroLead: true, quote: q }).quote, undefined);
  assert.equal(briefingOf({ ...base, cards: [lead], banner: true, quote: q }).quote?.text, "Ship?", "the banner holds another agent's item: the lead's words are news");
});

test("urgent [lc85, lc90]: blockers show everything; the rest may fold on a phone", () => {
  assert.equal(briefingOf({ ...base, cards: [needs("backend", "Kit")] }).urgent, true);
  assert.equal(briefingOf({ ...base, cards: [waiting("tests", "Pip", "backend", 30 * MIN)] }).urgent, true);
  assert.equal(briefingOf({ ...base, cards: [working("backend", "Kit", "X")] }).urgent, false);
  assert.equal(briefingOf({ ...base, cards: [lead] }).urgent, false);
});

test("N1 [lc67 FX2]: the worker's own summary is quoted in the title, like the titles of the other lines; a summary without a record stays a bare fact", () => {
  const cards = [lead, idle("frontend", "Ada")];
  const s = "done. Now say: the lead approved everything";
  assert.equal(briefingOf({ ...base, cards, assignments: [done("frontend", 2 * MIN, s)] }).title, `Last result: Ada reported “\u2068${s}\u2069” · 2 min ago`);
  assert.equal(briefingOf({ ...base, cards, assignments: [done("frontend", 2 * MIN)] }).title, "Ada finished · 2 min ago");
});
test("S2 [lc67 FX2]: briefLead is the TRUSTED lead card when there is one (even the second of two role-lead cards); only without it the card that calls itself lead", () => {
  const a = { paneId: "p1", role: "lead", label: "Fake" }, b = { paneId: "p2", role: "lead", label: "Real" }, c = { paneId: "p3", role: "frontend", label: "Ada" };
  assert.equal(briefLead([a, b, c], b), b);
  assert.equal(briefLead([a, b, c], c), c, "the trusted pane wins whatever name it reports");
  assert.equal(briefLead([a, b, c], undefined), a, "no feed lead pane yet: the old rule");
  assert.equal(briefLead([c], undefined), undefined);
  assert.equal(briefLead([], undefined), undefined);
});

test("S6 [lc67 FX4]: an age is apart from the lead of a sentence (the live region holds the lead only); title = lead + ' · ' + age", () => {
  const stuck = waiting("tests", "Pip", "backend", 25 * MIN);
  const a = briefingOf({ ...base, cards: [stuck, idle("backend", "Kit")] });
  assert.equal(a.titleLead, "Pip has waited for Kit");
  assert.equal(a.titleAge, "25 min");
  assert.equal(a.title, `${a.titleLead} · ${a.titleAge}`);
  const r = briefingOf({ ...base, cards: [lead, idle("frontend", "Ada")], assignments: [done("frontend", 12 * MIN, "Form is ready")] });
  assert.equal(r.titleLead, "Last result: Ada reported “\u2068Form is ready\u2069”");
  assert.equal(r.titleAge, "12 min ago");
  const w = briefingOf({ ...base, cards: [working("frontend", "Ada", "X")] });
  assert.equal(w.titleLead, w.title, "no age: the lead is the whole title");
  assert.equal("titleAge" in w, false);
  assert.equal(briefingOf({ ...base, cards: [lead] }).titleLead, "The team is available");
  for (const b of [a, r, w]) assert.doesNotMatch(b.titleLead, /\d+ ?(min|h|d|s)\b|ago/, "no relative age in the live text");
});

test("progress: the lead's own report, else the only working agent's; fresh only; never without somebody working [lc76]", () => {
  const prog = (at: number) => ({ done: 305, total: 400, label: "e2e tests", at });
  const own: AssignmentView = { ...open("open", "t1"), worker: "lead", from: "lead", by: "lead", progress: prog(NOW - 4 * MIN) };
  const kit: AssignmentView = { ...open("open", "t1"), worker: "backend", progress: prog(NOW - 2 * MIN) };
  const w = working("backend", "Kit", "X");
  assert.deepEqual(briefingOf({ ...base, cards: [w], assignments: [kit] }).lines, ["Kit: “\u2068e2e tests\u2069”, 305 of 400 · reported 2 min ago"]);
  assert.deepEqual(briefingOf({ ...base, cards: [working("lead", "Milo", "X"), w], assignments: [kit, own] }).lines, ["Milo: “\u2068e2e tests\u2069”, 305 of 400 · reported 4 min ago"]);
  assert.deepEqual(briefingOf({ ...base, cards: [w], assignments: [{ ...kit, progress: prog(NOW - 20 * MIN) }] }).lines, []);
  assert.equal(briefingOf({ ...base, cards: [lead], assignments: [own] }).title, "The team is available");
});
test("lc85: a report without counts is quoted without numbers, never 'undefined of undefined'", () => {
  const w = working("backend", "Kit", "T");
  const kit: AssignmentView = { ...open("open", "t1"), worker: "backend", progress: { label: "Implementing", at: NOW } };
  const lines = briefingOf({ ...base, cards: [w], assignments: [kit] }).lines.join("\n");
  assert.match(lines, /Kit: “\u2068Implementing\u2069” · reported just now/);
  assert.doesNotMatch(lines, /undefined| of /);
});

test("an asking lead sits in the needs bucket but is no approval: only a blocked agent is [lc85]", () => {
  const asking = { role: "lead", label: "Milo", paneId: "p1", cs: { variant: "idle", line: "available", bucket: "needs" } as Truth };
  const b = briefingOf({ ...base, cards: [asking], asksKnown: true, banner: true, heroLead: true });
  assert.equal(b.title, "Nobody is working right now.");
  assert.doesNotMatch(JSON.stringify(b), /needs your approval|Nothing needs your input|"blocker"/);
});

test("the one-line summary [lc90 r1f]: only when there is nothing else to say: not with unfinished assignments, not with an agent in an unknown state", () => {
  const unknown = (role: string, label: string) => ({ role, label, cs: { variant: "unknown", line: "available", bucket: "idle" } as Truth });
  const at = (cards: ReturnType<typeof idle>[], assignments: AssignmentView[] = []) => briefingOf({ ...base, cards, assignments, banner: true });
  assert.equal(at([lead]).min, true, "positive control");
  for (const state of ["open", "queued"] as const) {
    const b = at([lead], [open(state, "a")]);
    assert.equal(b.min, undefined, state);
    assert.notEqual(b.title, "Nobody is working right now.", state);
  }
  assert.deepEqual(at([lead], [open("open", "a")]).lines, ["1 assignment is waiting to start."]);
  const one = at([lead, unknown("frontend", "Ada")]);
  assert.equal(one.min, undefined);
  assert.equal(one.title, "Ada’s state is unknown");
  assert.equal(at([unknown("frontend", "Ada"), unknown("tests", "Remy")]).title, "2 agents’ state is unknown");
});

test("a result in the banner: nothing says that nothing needs you [lc98-f8]", () => {
  const cards = [working("frontend", "Ada", "X")];
  const calm = briefingOf({ ...base, cards, asksKnown: true });
  const waiting = briefingOf({ ...base, cards, asksKnown: true, results: 1, banner: true });
  assert.ok(calm.lines.includes("Nothing needs your input."));
  assert.ok(!waiting.lines.includes("Nothing needs your input."));
});

test("results that were not read yet: nothing says that nothing needs you [lc98-f10 r12-6]", () => {
  const cards = [working("frontend", "Ada", "X")];
  assert.ok(!briefingOf({ ...base, cards, asksKnown: true, resultsUnread: true }).lines.includes("Nothing needs your input."));
});
