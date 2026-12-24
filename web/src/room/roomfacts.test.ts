// lc67 D3b: the facts of a card (assignments, role facts, reported done, provider pause, timeline model) through buildCards and cardsFor; `state` derived from the truth table in ONE place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCards, STATE_OF, statusLabel, waitingOn, type Card, type CardFacts } from "./roomview.ts";
import { cardsFor } from "./roomcards.ts";
import { chipText } from "./roomchip.ts";
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import type { CardVariant } from "../../../src/shared/cardstate.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { QueueAnswer, QueueWorkerView } from "../../../src/shared/queueview.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import type { Usage } from "../../../src/shared/usage.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
let seq = 0;
const pane = (name: string | undefined, status: AgentStatus, over: Partial<PaneNode> = {}): PaneNode => { const n = ++seq; return { paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(name !== undefined ? { agentName: name } : {}), ...over }; };
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const assign = (worker: string, task: string, over: Partial<AssignmentView> = {}): AssignmentView => ({ task, worker, from: "lead", by: "lead", kind: "task", title: `Do ${task}`, dependsOn: [], at: NOW - 30 * MIN, state: "open", recordedFor: false, ...over });
const worker = (w: string, over: Partial<QueueWorkerView> = {}): QueueWorkerView => ({ worker: w, held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 0, done: [], ...over });
const queue = (over: Partial<QueueAnswer> = {}): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [], ...over });
const one = (p: PaneNode, a: { queue?: QueueAnswer; facts?: CardFacts; waits?: { worker: string; on: string; text: string; since: number }[] } = {}): Card => buildCards({ tree: tree(p), now: NOW, ...a })[0]!;

test("STATE_OF is the one table: every variant of the truth table has exactly one legacy state", () => {
  const want: Record<CardVariant, string> = { working: "working", finished: "done", waiting: "waiting", needs: "blocked", paused: "paused", idle: "idle", unknown: "unknown" };
  assert.deepEqual({ ...STATE_OF }, want);
  for (const [st, v] of [["working", "working"], ["done", "finished"], ["blocked", "needs"], ["idle", "idle"], ["unknown", "unknown"]] as const) {
    const c = one(pane("backend", st as AgentStatus, { since: NOW }));
    assert.equal(c.cs.variant, v, st);
    assert.equal(c.state, STATE_OF[c.cs.variant], st);
  }
});

test("without a queue answer or facts: cs comes from the herdr status alone, with no task and no throw", () => {
  const c = one(pane("backend", "working"));
  assert.deepEqual(c.cs, { variant: "working", line: "unavailable", bucket: "working" });
  assert.equal(one(pane("tests", "idle"), { queue: queue({ state: "none" }) }).cs.line, "available");
  assert.doesNotThrow(() => one(pane("tests", "idle"), { facts: { assigns: [null, 5, {}] as never, roles: ["x", null, { role: 5 }] as never } }));
  assert.doesNotThrow(() => one(pane("tests", "idle"), { facts: { assigns: "x" as never, roles: 5 as never } }));
});

test("the assignments of the queue answer reach the card: working + assign = its task; idle + open assign = `next`, never queued", () => {
  const q = queue({ assignments: [assign("backend", "t1"), assign("tests", "t2")] });
  const w = one(pane("backend", "working"), { queue: q });
  assert.equal(w.cs.line, "current");
  assert.equal(w.cs.task?.task, "t1");
  assert.equal(w.cs.task?.assignedBy, "lead");
  const i = one(pane("tests", "idle"), { queue: q });
  assert.equal(i.state, "idle");
  assert.deepEqual([i.cs.line, i.cs.task?.task], ["next", "t2"]);
  assert.equal(one(pane("reviewer", "idle"), { queue: q }).cs.line, "available", "another role's assignment is not mine");
});

test("role match is by lower-case trimmed text: backend, tests, secrev, reviewer, with a mixed-case or padded agent name", () => {
  const q = queue({ assignments: ["backend", "tests", "secrev", "reviewer"].map((r) => assign(r, `t-${r}`)) });
  for (const [name, role] of [["Backend", "backend"], ["TESTS", "tests"], ["SecRev", "secrev"], ["reviewer", "reviewer"], [" Reviewer ", "reviewer"]] as const) {
    const c = one(pane(name, "working"), { queue: q });
    assert.equal(c.cs.task?.task, `t-${role}`, name);
  }
  const mixedWorker = queue({ assignments: [assign("Backend", "t9")] });
  assert.equal(one(pane("backend", "working"), { queue: mixedWorker }).cs.task?.task, "t9", "a mixed-case worker on the wire matches too");
  assert.equal(one(pane("backendx", "working"), { queue: q }).cs.line, "unavailable", "no prefix match");
});

test("facts.assigns win over the queue answer's (the caller's list is the list)", () => {
  const q = queue({ assignments: [assign("backend", "from-queue")] });
  assert.equal(one(pane("backend", "working"), { queue: q, facts: { assigns: [assign("backend", "from-facts")] } }).cs.task?.task, "from-facts");
});

test("the running task: it decides between assignments sent at the same time, and not after a relaunch; the worker row is found by the lower-case role", () => {
  const run = { id: "e1", task: "t1", by: "lead" as const, addedAt: 1, sentAt: 2 };
  const as = [assign("backend", "t1", { at: NOW - 40 * MIN }), assign("backend", "t2", { at: NOW - 40 * MIN })];
  const q = (relaunched: boolean) => queue({ assignments: as, workers: [worker("backend", { running: run, relaunched })] });
  assert.equal(one(pane("backend", "working"), { queue: queue({ assignments: as }) }).cs.task?.task, "t2", "without a running entry the later one of a tie");
  const c = one(pane("Backend", "working"), { queue: q(false) });
  assert.equal(c.cs.task?.task, "t1");
  assert.equal(c.task, "t1", "the legacy field stays");
  const re = one(pane("backend", "working"), { queue: q(true) });
  assert.equal(re.task, undefined);
  assert.equal(re.cs.task?.task, "t2", "the running entry no longer decides");
});

test("role facts: `started` filters assignments older than the relaunch; `workedAt` is the shown start (only when not before the assignment)", () => {
  const as = [assign("backend", "old", { at: NOW - 3 * 60 * MIN })];
  const roles = [{ role: "Backend", started: NOW - 60 * MIN, workedAt: NOW - 20 * MIN }];
  assert.equal(one(pane("backend", "working"), { queue: queue({ assignments: as, roles }) }).cs.line, "unavailable", "assigned before the relaunch: not current");
  const fresh = [assign("backend", "new", { at: NOW - 30 * MIN })];
  const c = one(pane("backend", "working"), { queue: queue({ assignments: fresh, roles }) });
  assert.equal(c.cs.task?.task, "new");
  assert.equal(c.cs.task?.startedAt, NOW - 20 * MIN);
  assert.equal(one(pane("backend", "working"), { queue: queue({ assignments: fresh, roles: [{ role: "tests", started: NOW }] }) }).cs.task?.task, "new", "another role's fact is not mine");
});

test("a dependency makes the card waiting; the label and chip name the role, `card.waiting` stays the declared wait only", () => {
  const as = [assign("tests", "t2", { dependsOn: ["t1"] }), assign("backend", "t1")];
  const c = one(pane("tests", "idle"), { queue: queue({ assignments: as }) });
  assert.equal(c.state, "waiting");
  assert.equal(c.waiting, undefined);
  assert.equal(waitingOn(c), "backend");
  assert.equal(statusLabel(c, NOW), "Waiting for Backend developer");
  assert.equal(chipText(c), "Waiting for Backend developer");
  const d = one(pane("tests", "idle"), { waits: [{ worker: "Tests", on: "kit", text: "x", since: NOW - MIN }] });
  assert.deepEqual(d.waiting, { on: "kit", text: "x", since: NOW - MIN }, "a wait of a role with another case still matches");
});

test("reportedDone: asked with the card's pane id; the match against the real assignment is cardState's (task must be equal)", () => {
  const p = pane("backend", "working");
  const asked: string[] = [];
  const as = [assign("backend", "t1")];
  const f = (rd: { task: string; at: number } | undefined): CardFacts => ({ reportedDone: (id) => { asked.push(id); return rd; } });
  assert.equal(one(p, { queue: queue({ assignments: as }), facts: f({ task: "t1", at: NOW - MIN }) }).cs.reportedDone, true);
  assert.deepEqual(asked, [p.paneId]);
  assert.equal(one(p, { queue: queue({ assignments: as }), facts: f({ task: "my", at: NOW - MIN }) }).cs.reportedDone, undefined, "a loose \"DONE my task\" (task `my`) matches no assignment");
  assert.equal(one(p, { queue: queue({ assignments: as }), facts: f({ task: "t1", at: NOW - 31 * MIN }) }).cs.reportedDone, undefined, "older than the assignment");
});

test("the model comes from the timeline as before (facts.timeline wins over the top-level one)", () => {
  const tl = (model: string): TimelineAnswer => ({ from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes: [{ group: "team", role: "backend", bars: [{ s: 1, e: 2, n: 1, usd: 0, model }], marks: [] }], links: [] });
  const p = pane("backend", "idle");
  assert.equal(buildCards({ tree: tree(p), now: NOW, timeline: tl("a") })[0]!.model, "a");
  assert.equal(buildCards({ tree: tree(p), now: NOW, timeline: tl("a"), facts: { timeline: tl("b") } })[0]!.model, "b");
});

// ---- cardsFor ----
const claudeUsage = (util: number): Usage => ({ ollama: { state: "unconfigured" }, claude: { state: "ok", updatedAt: Math.floor(NOW / 1000) - 60, windows: { "5h": { utilization: util, resetsAt: Math.floor(NOW / 1000) + 3600, readAt: Math.floor(NOW / 1000) - 60 } } } });
const TL: TimelineAnswer = { from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes: [{ group: "team", role: "backend", bars: [{ s: 1, e: 2, n: 1, usd: 0, model: "claude-sonnet-5-5" }], marks: [] }, { group: "team", role: "tests", bars: [{ s: 1, e: 2, n: 1, usd: 0, model: "ollama-cloud/glm-5.3" }], marks: [] }], links: [] };
const T = tree(pane(undefined, "idle", { paneId: "w1:p1" }), pane("backend", "idle", { paneId: "w1:p2" }), pane("tests", "idle", { paneId: "w1:p3" }));
const guard = { on: true, percent: 97 } as const;

test("cardsFor with the extras: a Claude model over the threshold pauses an idle card; another model and an unknown one do not", () => {
  const cards = cardsFor(T, undefined, "team", NOW, { timeline: TL, usage: claudeUsage(0.99), guard });
  const by = Object.fromEntries(cards.map((c) => [c.role, c]));
  assert.equal(by.backend!.state, "paused");
  assert.equal(by.backend!.cs.paused?.until, (Math.floor(NOW / 1000) + 3600) * 1000);
  assert.equal(by.tests!.state, "idle", "an Ollama model: no pause");
  assert.equal(by.lead!.state, "idle", "no model: no pause");
  assert.equal(cardsFor(T, undefined, "team", NOW, { timeline: TL, usage: claudeUsage(0.5), guard })[1]!.state, "idle");
  assert.equal(cardsFor(T, undefined, "team", NOW, { timeline: TL, usage: claudeUsage(0.99) })[1]!.state, "idle", "no guard setting, no verdict");
  assert.equal(cardsFor(T, undefined, "team", NOW, { timeline: TL, guard })[1]!.state, "idle", "no usage, no verdict");
});

test("cardsFor with a feed: a confirmed DONE of the pane to the lead pane shows on a working card with that task; the feed's lead pane is the one used", () => {
  const T2 = tree(pane(undefined, "idle", { paneId: "w1:p1" }), pane("backend", "working", { paneId: "w1:p2" }));
  const q = { a: queue({ assignments: [assign("backend", "t1")] }), session: "team" };
  const e = (text: string, state: FeedEntry["state"] = "confirmed"): FeedEntry => ({ id: "m1", at: NOW - MIN, from: "team.backend", to: "team.lead", fromPane: "w1:p2", toPane: "w1:p1", text, state });
  const rd = (feed: { entries: FeedEntry[]; leadPane?: string }) => cardsFor(T2, q, "team", NOW, { feed })[1]!.cs.reportedDone;
  assert.equal(rd({ entries: [e("DONE t1 | abc")], leadPane: "w1:p1" }), true);
  assert.equal(rd({ entries: [e("DONE t1 | abc", "unconfirmed")], leadPane: "w1:p1" }), undefined);
  assert.equal(rd({ entries: [e("DONE t1")] }), undefined, "no lead pane known");
  assert.equal(rd({ entries: [e("DONE t1")], leadPane: "w1:p9" }), undefined);
  assert.equal(rd({ entries: [e("DONE my task")], leadPane: "w1:p1" }), undefined, "task `my` is no assignment");
});

test("cardsFor keeps its 4-argument form (the sidebar): assignments of the queue answer are used, no extras needed", () => {
  const q = { a: queue({ assignments: [assign("backend", "t1")] }), session: "team" };
  const c = cardsFor(T, q, "team", NOW)[1]!;
  assert.equal(c.cs.task?.task, "t1");
  assert.deepEqual(cardsFor(T, q, "team", NOW), cardsFor(T, q, "team", NOW, {}));
  assert.deepEqual(cardsFor(T, { a: q.a, session: "other" }, "team", NOW).map((x) => x.cs.line), ["available", "available", "available"], "another session's queue is ignored");
});
