// [lc85 d1] Collaboration lifecycles: one row per piece of work and its reviews, joined only by the same (worker, task) or a review's dependsOn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { buildHandoffs2 } from "./handoffall.ts";
import { liveRows } from "./collabview.ts";
import { rowView } from "./collabrow.ts";
import { handoffLabel, handoffSentence } from "./handoffsentence.ts";
import { lifecycles } from "./lifecycle.ts";

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const asg = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  task: "w1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Login form", dependsOn: [], at: NOW - 60 * MIN, state: "open", recordedFor: false, ...over,
});
const done = (over: Partial<AssignmentView>): AssignmentView => asg({ state: "done", doneAt: (over.at ?? NOW - 60 * MIN) + 5 * MIN, ...over });
const review = (over: Partial<AssignmentView>): AssignmentView => done({ task: "r1", worker: "reviewer", kind: "review", title: "Review login", dependsOn: ["w1"], ...over });
const build = (assignments: AssignmentView[]) => buildHandoffs2({ session: "acme", now: NOW, waits: [], assignments });

const story = (): AssignmentView[] => [
  done({ at: NOW - 60 * MIN }),
  review({ at: NOW - 50 * MIN, verdict: "changes" }),
  done({ at: NOW - 40 * MIN }),
  review({ at: NOW - 30 * MIN, verdict: "approved" }),
];

test("a task, its reviews and the second round are ONE row, named by the work, in the newest state", () => {
  const rows = build(story());
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.subject, "Login form");
  assert.equal(handoffLabel(rows[0]!), "Approved after changes");
  assert.equal(handoffSentence(rows[0]!, "Remy", "Milo"), "Remy approved the review: \u2068Login form\u2069");
  assert.deepEqual(rows[0]!.life!.steps.map((s) => [s.kind, s.who]), [
    ["assigned", "backend"], ["delivered", "backend"], ["review", "reviewer"], ["changes", "reviewer"],
    ["again", "backend"], ["delivered", "backend"], ["review", "reviewer"], ["approved", "reviewer"],
  ]);
});

test("approved without an earlier recorded 'changes' is just approved", () => {
  const rows = build([done({}), review({ at: NOW - 30 * MIN, verdict: "approved" })]);
  assert.equal(rows.length, 1);
  assert.equal(handoffLabel(rows[0]!), "Review approved");
});

test("changes requested is one row, not green, and ranks above active work; the next round takes it over", () => {
  const two = [done({}), review({ at: NOW - 50 * MIN, verdict: "changes" })];
  const rows = build([...two, asg({ task: "w9", worker: "frontend", title: "Other", at: NOW - MIN })]);
  const live = liveRows(rows, NOW, new Set(), 20).rows;
  assert.deepEqual(live.map((h) => h.subject), ["Login form", "Other"]);
  const v = rowView(live[0]!, [], NOW, false);
  assert.equal(v.changes, true);
  assert.equal(v.icon, "circle");
  assert.equal(v.label, "Changes requested");
  const next = build([...two, asg({ at: NOW - 10 * MIN })]);
  assert.deepEqual(next.map((h) => [h.state, h.subject]), [["assigned", "Login form"]]);
});

test("a review waiting on open work does not hide that work; a queued next round leaves the verdict standing", () => {
  const open = build([asg({}), asg({ task: "r1", worker: "reviewer", kind: "review", title: "Review login", dependsOn: ["w1"], at: NOW - MIN })]);
  assert.deepEqual(open.map((h) => [h.state, h.to]), [["assigned", "backend"]]);
  const queued = build([done({}), review({ at: NOW - 50 * MIN, verdict: "changes" }), asg({ at: NOW - MIN, state: "queued" })]);
  assert.deepEqual(queued.map((h) => handoffLabel(h)), ["Changes requested"]);
});

test("nothing else is joined: no dependsOn or an ambiguous one keeps rows apart, however alike the titles", () => {
  const loose = build([done({ title: "Same" }), review({ dependsOn: [], title: "Same", at: NOW - 30 * MIN })]);
  assert.equal(loose.length, 2);
  const twice = build([done({}), done({ worker: "frontend" }), review({ at: NOW - 30 * MIN })]);
  assert.equal(twice.length, 3, "two workers hold task w1: which one is reviewed is not recorded");
});

test("the rounds are folded before the 3-per-worker cap", () => {
  const rounds = [1, 2, 3, 4, 5].map((i) => done({ at: NOW - (100 - i) * MIN }));
  const others = ["a", "b"].map((t, i) => done({ task: t, title: t, at: NOW - (200 + i) * MIN }));
  assert.deepEqual(build([...others, ...rounds]).map((h) => h.subject), ["Login form", "a", "b"]);
});

test("20 finished tasks in the answer: the history says older steps are not shown", () => {
  const many = Array.from({ length: 20 }, (_, i) => done({ task: `t${i}`, at: NOW - (i + 1) * MIN * 10 }));
  assert.equal(build(many)[0]!.life!.older, true);
  assert.equal(build([done({})])[0]!.life!.older, undefined);
});

test("rowView history: one plain line per recorded step with its time and names; a single recorded step offers none", () => {
  const v = rowView(build(story())[0]!, [], NOW, false);
  assert.equal(v.history!.length, 8);
  assert.match(v.history![0]!, /^\d\d:\d\d · Assigned to \u2068backend\u2069$/);
  assert.match(v.history![3]!, /\u2068reviewer\u2069 requested changes$/);
  assert.equal(rowView(build([asg({})])[0]!, [], NOW, false).history, undefined);
});

test("junk in the list never throws and is left to the model", () => {
  const l = lifecycles([null, 3, "x", { worker: 1 }, asg({})], NOW);
  assert.equal(l.hide.size, 0);
});

test("CollabPanel and CSS: a history button beside the row, and changes requested is not green", () => {
  const panel = readFileSync(new URL("CollabPanel.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("room-collab.css", import.meta.url), "utf8");
  assert.match(panel, /<button type="button" class="r-co-hist" data-testid=\{`room-collab-history-\$\{n\}`\} aria-expanded=\{p\.expanded\}/);
  assert.match(panel, /Older steps are not shown/);
  assert.match(panel, /v\.changes \? " is-changes" : ""/);
  const at = (s: string): number => { const i = css.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at(".r-co-row.is-result .r-co-line") < at(".r-co-row.is-changes .r-co-line"), "declared after, so it wins");
  assert.match(css, /\.r-co-row\.is-changes \.r-co-state\s*{\s*color:\s*var\(--attn\)/);
  assert.match(css, /\.r-co-hist\s*{[^}]*min-height:\s*2\.75rem/);
});

// lc85 d3f: review findings
test("a waiting row keeps the dependency's title as its subject", () => {
  const [row] = build([asg({ task: "api", worker: "backend", title: "Build the API", state: "queued" }), asg({ task: "ui", worker: "frontend", title: "Build the page", dependsOn: ["api"] })]);
  assert.equal(row!.state, "waiting");
  assert.equal(row!.subject, "Build the API");
});

test("an event's time is doneAt, else sentAt, else the queue time: a review or rework queued early and sent late speaks", () => {
  const early = build([done({}), asg({ task: "r1", worker: "reviewer", kind: "review", title: "Review login", dependsOn: ["w1"], at: NOW - 58 * MIN, sentAt: NOW - 30 * MIN })]);
  assert.deepEqual(early.map((h) => [h.state, h.to]), [["assigned", "reviewer"]]);
  const rework = build([done({}), review({ at: NOW - 50 * MIN, doneAt: NOW - 30 * MIN, verdict: "changes" }), asg({ at: NOW - 40 * MIN, sentAt: NOW - 20 * MIN })]);
  assert.deepEqual(rework.map((h) => [h.state, h.to]), [["assigned", "backend"]]);
  assert.deepEqual(rework[0]!.life!.steps.map((s) => s.kind), ["assigned", "delivered", "review", "changes", "again"]);
});

test("two reviewers do not hide each other: the most urgent of each one's latest verdict speaks", () => {
  const changes = review({ task: "r1", worker: "reviewer", at: NOW - 50 * MIN, verdict: "changes" });
  const approved = review({ task: "r2", worker: "security", at: NOW - 30 * MIN, verdict: "approved" });
  assert.deepEqual(build([done({}), changes, approved]).map((h) => handoffLabel(h)), ["Changes requested"]);
  const open = asg({ task: "r1", worker: "reviewer", kind: "review", title: "Review login", dependsOn: ["w1"], at: NOW - 50 * MIN });
  assert.deepEqual(build([done({}), open, approved]).map((h) => [h.state, h.to]), [["assigned", "reviewer"]]);
});

test("'after changes' needs the same reviewer's earlier changes, or a delivery between the two verdicts", () => {
  const first = review({ task: "r1", worker: "reviewer", at: NOW - 50 * MIN, verdict: "changes" });
  const other = review({ task: "r2", worker: "security", at: NOW - 30 * MIN, verdict: "approved" });
  const redone = build([done({}), first, done({ at: NOW - 40 * MIN }), other]);
  assert.equal(handoffLabel(redone[0]!), "Approved after changes");
  const again = build([done({}), first, review({ task: "r1", worker: "reviewer", at: NOW - 30 * MIN, verdict: "approved" })]);
  assert.equal(handoffLabel(again[0]!), "Approved after changes", "the same reviewer took it back");
  const unrelated = build([done({}), review({ task: "r0", worker: "security", at: NOW - 50 * MIN, verdict: "approved" }), first, review({ task: "r1", worker: "reviewer", at: NOW - 30 * MIN, verdict: "approved" })]);
  assert.equal(unrelated.length, 1);
  const stranger = build([done({}), other]);
  assert.equal(handoffLabel(stranger[0]!), "Review approved");
});

test("an open item of a relaunched worker is not a candidate: the row stays", () => {
  const roles = [{ role: "backend", pane: "ok" as const, started: NOW - 10 * MIN }];
  const list = [done({}), asg({ at: NOW - 20 * MIN })];
  const rows = buildHandoffs2({ session: "acme", now: NOW, waits: [], assignments: list, roles });
  assert.deepEqual(rows.map((h) => [h.state, h.subject]), [["result", "Login form"]]);
});

test("history names and a review's subject are isolated from our words", () => {
  const v = rowView(build(story())[0]!, [], NOW, false);
  assert.match(v.history![0]!, /· Assigned to \u2068backend\u2069$/);
  assert.equal(v.sentence, "reviewer approved the review: \u2068Login form\u2069");
});

test("[lc85 d5f] a running review sent before the work finished speaks", () => {
  const work = asg({ state: "done", doneAt: NOW - 30 * MIN });
  const running = asg({ task: "r1", worker: "reviewer", kind: "review", title: "Review login", dependsOn: ["w1"], at: NOW - 40 * MIN, sentAt: NOW - 40 * MIN });
  assert.deepEqual(build([work, running]).map((h) => [h.state, h.to]), [["assigned", "reviewer"]]);
});

test("[lc89] the same reviewer's finished review does not hide their running one", () => {
  const work = asg({ task: "w1", worker: "backend", state: "done", at: NOW - 60 * MIN, sentAt: NOW - 60 * MIN, doneAt: NOW - 30 * MIN });
  const review = { worker: "reviewer", kind: "review" as const, title: "Review login", dependsOn: ["w1"], at: NOW - 20 * MIN, sentAt: NOW - 20 * MIN };
  const rows = build([work, asg({ ...review, task: "r1" }), asg({ ...review, task: "r2", state: "done", doneAt: NOW - 5 * MIN, verdict: "approved" })]);
  assert.deepEqual(rows.map((h) => [h.state, h.to]), [["assigned", "reviewer"]]);
});

test("[lc85 d5f] an item the model drops as too old cannot speak and take the whole row with it", () => {
  const DAY = 24 * 60 * MIN;
  const work = done({ at: NOW - 30 * 60 * MIN });
  const fine = review({ task: "r2", worker: "security", at: NOW - 2 * 60 * MIN, verdict: "approved" });
  const oldChanges = review({ at: NOW - DAY - 60 * MIN, verdict: "changes" });
  const staleOpen = asg({ task: "r1", worker: "reviewer", kind: "review", dependsOn: ["w1"], at: NOW - DAY - 60 * MIN });
  for (const dropped of [oldChanges, staleOpen]) assert.deepEqual(build([work, dropped, fine]).map((h) => handoffLabel(h)), ["Review approved"]);
});

test("[lc85 d5f] requested changes are kept beyond the 3-per-worker cap", () => {
  const changes = review({ at: NOW - 200 * MIN, verdict: "changes" });
  const newer = [1, 2, 3].map((i) => review({ task: `r${i + 1}`, title: `Other ${i}`, dependsOn: [], at: NOW - i * 10 * MIN, verdict: "approved" }));
  const rows = build([done({ at: NOW - 210 * MIN }), changes, ...newer]);
  assert.equal(rows.filter((h) => handoffLabel(h) === "Changes requested").length, 1);
  assert.equal(rows.length, 4);
});
