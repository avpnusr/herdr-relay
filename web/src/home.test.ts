import { test } from "node:test";
import assert from "node:assert/strict";
import { homeModel, type HomeInput } from "./home.ts";
import type { AgentStatus, NeedsRow, PaneNode, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";

const NOW = 1_000_000_000;
const MIN = 60_000;
const sum = (name: string, state: SessionState = "running", c: Partial<Record<AgentStatus, number>> = {}, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({ name, state, directory: "/secret/herdr", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0, ...c }, ...extra });
const pane = (id: string, status: AgentStatus | undefined, extra: Partial<PaneNode> = {}): PaneNode =>
  ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/home/x/shop", title: "SECRET PROMPT", ...(status ? { status, agent: "pi" } : {}), ...extra });
const tree = (name: string, ...panes: PaneNode[]): SessionTree =>
  ({ name, instance: "i1", panes: Object.fromEntries(panes.map((p) => [p.paneId, p])), workspaces: [] });
const trees = (...t: SessionTree[]) => new Map(t.map((x) => [x.name, x]));
const model = (o: Partial<HomeInput>) => homeModel({ sessions: [], order: [], trees: new Map(), progress: new Map(), now: NOW, query: "", filter: "all", ...o });

test("counts: all sessions, the running ones, their working agents and their blocked agents", () => {
  const m = model({ sessions: [sum("a", "running", { working: 2, blocked: 1 }), sum("b", "running", { working: 1 }), sum("c", "stopped"), sum("d", "disconnected", { working: 5, blocked: 4 })] });
  assert.deepEqual([m.total, m.running, m.working, m.needs], [4, 2, 3, 1]);
  assert.equal(m.unchecked, 1, "the disconnected one was not read");
});

test("needs: one item per blocked agent, longest waiting first, unknown age last, linked to its pane; no terminal title", () => {
  const t = trees(
    tree("a", pane("w1:p1", "blocked", { agentName: "backend", since: NOW - 3 * MIN }), pane("w1:p2", "blocked", { agentName: "tests" }), pane("w1:p3", "working"), pane("w1:p4", undefined)),
    tree("b", pane("w2:p1", "blocked", { since: NOW - 20 * MIN })),
  );
  const m = model({ sessions: [sum("a", "running", { blocked: 2 }), sum("b", "running", { blocked: 1 })], trees: t });
  assert.deepEqual(m.items.map((i) => [i.session, i.agent, i.age]), [["b", "lead", "20 min"], ["a", "backend", "3 min"], ["a", "tests", undefined]]);
  assert.equal(m.items[1]!.href, "#/s/a/t/w1%3At1/p/w1%3Ap1");
  assert.doesNotMatch(JSON.stringify(m), /SECRET|\/secret/);
  assert.equal(m.needs, 3);
});

test("needs: a session whose tree has not arrived (or is the server's empty one) still counts, as one item to its room", () => {
  const s = [sum("a", "running", { blocked: 2 }), sum("b", "running", { blocked: 1 })];
  const m = model({ sessions: s, trees: trees({ name: "b", instance: "", panes: {}, workspaces: [] }) });
  assert.equal(m.needs, 3);
  assert.deepEqual(m.items.map((i) => [i.session, i.agent, i.reason, i.href]), [["a", undefined, "2 agents blocked", "#/s/a/room"], ["b", undefined, "Blocked, waiting in the terminal", "#/s/b/room"]]);
});

test("rows: the owner's order; a room link and a Terminals link only for running and disconnected; Start only for stopped", () => {
  const sessions = [sum("a", "stopped"), sum("b", "running", { working: 2, blocked: 1 }), sum("c", "disconnected"), sum("d", "incompatible", {}, { version: "9.9" })];
  const m = model({ sessions, order: ["d", "c", "b", "a"] });
  assert.deepEqual(m.rows.map((r) => r.name), ["d", "c", "b", "a"]);
  const by = Object.fromEntries(m.rows.map((r) => [r.name, r]));
  assert.deepEqual([by.b!.room, by.b!.terminals, by.b!.start, by.b!.summary, by.b!.needs], ["#/s/b/room", "#/s/b/terminals", false, "2 working · 1 blocked", 1]);
  assert.deepEqual([by.c!.room, by.c!.terminals], ["#/s/c/room", "#/s/c/terminals"]);
  assert.match(by.c!.note!, /connection to this session was lost/i);
  assert.equal(by.c!.diagnostics, true);
  assert.deepEqual([by.a!.room, by.a!.terminals, by.a!.start, by.a!.summary], [undefined, undefined, true, undefined]);
  assert.deepEqual([by.d!.room, by.d!.start, by.d!.diagnostics], [undefined, false, true]);
  assert.match(by.d!.note!, /herdr 9\.9, which this app cannot read/);
  assert.match(model({ sessions: [sum("e", "incompatible")] }).rows[0]!.note!, /a herdr version this app cannot read/);
});

test("rows: the agents line of a running session without working or blocked agents", () => {
  const m = model({ sessions: [sum("a"), sum("b", "running", { idle: 2 })], order: ["a", "b"] });
  assert.deepEqual(m.rows.map((r) => r.summary), ["no agents", "no agent working"]);
});

test("rows: project (the lead's working directory, last part) and the newest agent activity, both omitted when unknown", () => {
  const t = trees(
    tree("a", pane("w1:p1", "working", { agentName: "backend", cwd: "/home/x/other", since: NOW - 10 * MIN }), pane("w1:p2", "done", { since: NOW - 3 * MIN, cwd: "/home/x/dev/shop/" })),
    tree("b", pane("w2:p1", "idle", { agentName: "w", cwd: "" })),
  );
  const m = model({ sessions: [sum("a"), sum("b"), sum("c", "stopped")], order: ["a", "b", "c"], trees: t });
  assert.deepEqual(m.rows.map((r) => [r.project, r.latest]), [["shop", "lead finished · 3 min"], [undefined, undefined], [undefined, undefined]]);
});

test("filters and search: running, working, needs; the search matches name and project; counts stay those of all sessions", () => {
  const sessions = [sum("alpha", "running", { working: 1 }), sum("beta", "running", { blocked: 1 }), sum("gamma", "stopped"), sum("delta", "disconnected")];
  const t = trees(tree("alpha", pane("w1:p1", "working", { cwd: "/x/Webshop" })));
  const names = (o: Partial<HomeInput>) => model({ sessions, trees: t, order: ["alpha", "beta", "gamma", "delta"], ...o }).rows.map((r) => r.name);
  assert.deepEqual(names({ filter: "running" }), ["alpha", "beta"]);
  assert.deepEqual(names({ filter: "working" }), ["alpha"]);
  assert.deepEqual(names({ filter: "needs" }), ["beta"]);
  assert.deepEqual(names({ query: " SHOP " }), ["alpha"]);
  assert.deepEqual(names({ query: "amm" }), ["gamma"]);
  assert.deepEqual(names({ query: "a", filter: "needs" }), ["beta"]);
  assert.equal(model({ sessions, query: "zzz", filter: "needs" }).total, 4);
});

test("progress: a starting session shows its step and no second Start; a failed start offers Start again; a new session not yet listed is pending", () => {
  const sessions = [sum("a", "stopped"), sum("b", "stopped")];
  const progress = new Map([["a", { step: "server" as const }], ["b", { step: "failed" as const, code: "failed" }], ["new", { step: "workspace" as const }]]);
  const m = model({ sessions, order: ["a", "b"], progress: progress as HomeInput["progress"] });
  assert.ok(m.rows[0]!.step);
  assert.deepEqual([m.rows[0]!.start, m.rows[1]!.start, m.rows[1]!.step], [false, true, undefined]);
  assert.deepEqual(m.pending.map((p) => p.name), ["new"]);
});

test("names from herdr are sanitized text", () => {
  const m = model({ sessions: [sum("a‮b")], trees: trees(tree("a‮b", pane("w1:p1", "blocked", { agentName: "x‮y" }))) });
  assert.equal(m.rows[0]!.label.includes("‮"), false);
  assert.equal(m.items[0]!.agent!.includes("‮"), false);
});

const need = (session: string, o: Partial<NeedsRow> = {}): NeedsRow => ({ session, state: "ok", asks: 0, results: 0, ...o });

test("needs answer: one question item and one result item per session, with lead face, count, age and link", () => {
  const sessions = [sum("a"), sum("b")];
  const m = model({ sessions, order: ["a", "b"], needs: [
    need("a", { asks: 2, results: 1, askSince: NOW - 5 * MIN, resultSince: NOW - 2 * MIN, resultId: "m-0123abcd", lead: { name: "Milo", avatar: "milo" } }),
    need("b", { results: 3, more: true }),
  ] });
  assert.deepEqual(m.items.map((i) => [i.session, i.kind, i.agent, i.reason, i.age, i.face, i.href]), [
    ["a", "question", "Milo", "2 questions", "5 min", "milo", "#/s/a/room/decisions"],
    ["a", "result", "Milo", "1 result to review", "2 min", "milo", "#/s/a/deliverables/m-0123abcd"],
    ["b", "result", undefined, "3+ results to review", undefined, undefined, "#/s/b/room/decisions"],
  ]);
  assert.deepEqual([m.needs, m.check, m.unchecked, m.clear], [3, "done", 1, false]); // b has `more`: not fully checked
  assert.deepEqual(m.rows.map((r) => r.waiting), ["3 waiting", "3+ waiting"]);
});

test("needs order: blocked, then questions, then results; longest waiting first, unknown age last", () => {
  const t = trees(tree("z", pane("w1:p1", "blocked", { agentName: "tests" })));
  const m = model({ sessions: [sum("a"), sum("b"), sum("z", "running", { blocked: 1 })], order: ["a", "b", "z"], trees: t, needs: [
    need("a", { asks: 1, results: 1, resultSince: NOW - 90 * MIN }),
    need("b", { asks: 1, askSince: NOW - 9 * MIN }),
    need("z"),
  ] });
  assert.deepEqual(m.items.map((i) => [i.session, i.kind]), [["z", "blocked"], ["b", "question"], ["a", "question"], ["a", "result"]]);
  assert.equal(m.items[0]!.reason, "Blocked, waiting in the terminal");
});

test("a blocked lead with a question is one item; a blocked worker stays its own", () => {
  const t = trees(tree("a", pane("w1:p1", "blocked", { since: NOW - MIN }), pane("w1:p2", "blocked", { agentName: "tests" })));
  const m = model({ sessions: [sum("a", "running", { blocked: 2 })], trees: t, needs: [need("a", { asks: 1 })] });
  assert.deepEqual(m.items.map((i) => [i.kind, i.agent, i.reason]), [["blocked", "tests", "Blocked, waiting in the terminal"], ["question", undefined, "1 question · also waits in the terminal"]]);
  assert.deepEqual([m.needs, m.rows[0]!.waiting], [2, "2 waiting"]);
});

test("totals come only from rows with state ok; every other session counts as not checked, once", () => {
  const sessions = [sum("ok"), sum("bad"), sum("box"), sum("missing"), sum("lost", "disconnected")];
  const m = model({ sessions, needs: [need("ok"), need("bad", { state: "unreadable", asks: 7 }), need("box", { state: "container" }), need("lost", { state: "unreadable" }), need("gone", { asks: 1 })] });
  assert.deepEqual([m.needs, m.items.length, m.check, m.unchecked, m.clear], [0, 0, "done", 4, false]);
});

test("clear only when everything was read and nothing waits; before the answer and on an old server nothing is claimed", () => {
  const s = [sum("a")];
  const done = model({ sessions: s, needs: [need("a")] });
  assert.deepEqual([done.check, done.clear], ["done", true]);
  const pending = model({ sessions: s });
  assert.deepEqual([pending.check, pending.clear], ["pending", false]);
  const cannot = model({ sessions: s, needsFailed: true, needs: [need("a", { asks: 1 })] });
  assert.deepEqual([cannot.check, cannot.clear, cannot.items.length], ["cannot", false, 0]);
});

test("a stopped session's request has no link and says to start it; an incompatible one has none either", () => {
  const sessions = [sum("s", "stopped"), sum("i", "incompatible")];
  const m = model({ sessions, order: ["s", "i"], needs: [need("s", { asks: 1 }), need("i", { results: 1, resultId: "0123abcd" })] });
  assert.deepEqual(m.items.map((i) => [i.session, i.href, i.note]), [["s", undefined, "Start it to answer."], ["i", undefined, "This app cannot read the session."]]);
});

test("[r1w] a row with more:true is not fully checked: never clear, counted as unchecked once", () => {
  const m = model({ sessions: [sum("a")], needs: [need("a", { more: true })] });
  assert.deepEqual([m.check, m.clear, m.unchecked, m.needs], ["done", false, 1, 0]);
  assert.equal(model({ sessions: [sum("a", "disconnected")], needs: [need("a", { more: true })] }).unchecked, 1);
});

test("[r1w] current work is not shown for a session without a working agent: the task may be long dead", () => {
  const running = { title: "Fix the cart", member: "backend" };
  const m = model({ sessions: [sum("a", "running", { idle: 2, blocked: 1 })], needs: [need("a", { running })] });
  assert.equal(m.rows[0]!.current, undefined);
});

test("current work: the running task and its member, only for a running session, as sanitized text", () => {
  const running = { title: "Fix the\u202e cart", member: "backend" };
  const m = model({ sessions: [sum("a", "running", { working: 1 }), sum("s", "stopped")], order: ["a", "s"], needs: [need("a", { running }), need("s", { running })] });
  assert.deepEqual(m.rows.map((r) => r.current), ["backend: Fix the cart", undefined]);
});

test("the needs filter keeps every session with a request", () => {
  const sessions = [sum("a"), sum("b"), sum("s", "stopped")];
  const m = model({ sessions, order: ["a", "b", "s"], filter: "needs", needs: [need("a"), need("b", { results: 1 }), need("s", { asks: 1 })] });
  assert.deepEqual(m.rows.map((r) => r.name), ["b", "s"]);
});
