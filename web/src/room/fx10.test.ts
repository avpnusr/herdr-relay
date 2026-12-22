// lc67 fx10: the two checkpoint decisions. (1) the live-collaboration panel shows at most 4 rows (stuck ones first) and "N more" opens the Messages view; its rows are compact, so the panel is not much taller than the working cards.
// (2) while the hero shows blocked agents, the team summary does not repeat the decision ("1 decision waiting for you"); it keeps the counts, the last result and the working line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { CardState as Truth } from "../../../src/shared/cardstate.ts";
import { stripComments } from "../colortest.ts";
import { briefingOf } from "./briefing.ts";

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const card = (role: string, label: string, variant: string, line: string, bucket: string, more: object = {}) => ({ role, label, cs: { variant, line, bucket, ...more } as unknown as Truth });
const task = { task: "t1", title: "Build the form", assignedBy: "lead", recordedFor: false, since: NOW - 4 * MIN, kind: "task", more: 0, workerMade: false };
const needs = card("backend", "Kit", "needs", "needs", "needs");
const working = card("frontend", "Ada", "working", "current", "working", { task });
const lead = card("lead", "Milo", "idle", "available", "idle");
const done = (): AssignmentView => ({ task: "t9", worker: "tests", from: "lead", by: "lead", kind: "task", title: "Run it", dependsOn: [], at: NOW - 60 * MIN, state: "done", doneAt: NOW - 4 * MIN, doneSummary: "All pass" } as unknown as AssignmentView);
const base = { assignments: [done()], now: NOW, leadName: "Milo" };

test("blocked hero: the summary drops the decision line and keeps the working line and the last result", () => {
  const b = briefingOf({ ...base, cards: [lead, needs, working], heroCount: 1, heroBlocked: 1 });
  assert.doesNotMatch(JSON.stringify(b), /decision/i);
  assert.equal(b.title, "Ada is working on “Build the form”", "[lc76] an old result is never the headline while somebody works");
  assert.match(b.lines.join("\n"), /^Last result: .* reported “All pass”/);
  assert.deepEqual(b.stats, { needs: 1, working: 1, waiting: 0, finished: 0, idle: 1 });
});
test("blocked hero with nothing else to say keeps the decision line (never 'The team is available' next to a blocked agent)", () => {
  const b = briefingOf({ ...base, assignments: [], cards: [lead, needs], heroCount: 1, heroBlocked: 1 });
  assert.equal(b.title, "1 decision waiting for you");
  assert.equal(b.tone, "attn");
});
test("a hero with a question (not all blocked) or no heroBlocked keeps the count", () => {
  assert.equal(briefingOf({ ...base, cards: [lead, needs, working], heroCount: 2, heroBlocked: 1 }).title, "2 decisions waiting for you");
  assert.equal(briefingOf({ ...base, cards: [lead, needs, working], heroCount: 1, heroBlocked: 0 }).title, "1 decision waiting for you");
  assert.equal(briefingOf({ ...base, cards: [lead, needs, working], heroCount: 1 }).title, "1 decision waiting for you");
});
test("wiring: the room counts the hero's blocked items and passes them to the briefing", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /const heroAll = useMemo\(\(\) => \(tree === undefined \? \[\] : heroItemsFor\(tree, now, qa, leadPane, last, DONE_WINDOW_MS, hidden\)\), \[tree, now, qa, leadPane, last, hidden\]\);/);
  assert.match(page, /const heroBlocked = heroAll\.filter\(\(i\) => i\.kind === "blocked"\)\.length;/);
  assert.match(page, /heroCount=\{heroAll\.length\} heroBlocked=\{heroBlocked\}/);
  const b = read("Briefing.tsx");
  assert.match(b, /heroBlocked/);
  assert.match(b, /briefingOf\(\{ cards, heroCount, heroBlocked,/);
});

const css = stripComments(read("room-collab.css")).replace(/\n[ \t]+/g, "\n");
const rule = (sel: string): string => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{([^}]*)}`).exec(css)?.[1] ?? "";
test("compact rows: no 3.5 rem floor, tighter padding, the actions fit one line (2 rem buttons, space-2 padding)", () => {
  assert.doesNotMatch(rule(".r-co-main"), /min-height:\s*3\.5rem/);
  assert.match(rule(".r-co-main"), /padding:\s*var\(--space-2\) var\(--space-1\)/);
  assert.match(rule(".r-co-act"), /min-height:\s*2rem/);
  assert.match(rule(".r-co-act"), /padding:\s*0 var\(--space-2\)/);
  assert.match(rule(".r-co"), /padding:\s*var\(--space-3\)/);
});
test("the 'View all activity' link: a plain link, as tall as the room's other links at every width [lc76]", () => {
  assert.match(rule(".r-co-more"), /display:\s*inline-flex/);
  assert.match(rule(".r-co-more"), /min-height:\s*2\.75rem/);
});
test("the panel shows three rows, however many cards work [lc76]", () => {
  const panel = read("CollabPanel.tsx");
  assert.match(panel, /const CAP = 3;/);
  assert.match(panel, /\.slice\(0, CAP\)/);
});
