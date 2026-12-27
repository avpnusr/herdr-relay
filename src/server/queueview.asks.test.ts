// lc67 p5 T3: server wiring of liveAsks (lead identity/facts, ask dir, none/container, clamp).
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneGen } from "./hub.ts";
import { createQueueView } from "./queueview.ts";
import { emptyAnswer, parseQueueAnswer } from "../shared/queueview.ts";
import { encodeQueueEvent, type QueueEvent } from "../shared/queue.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const uid = (): number => process.getuid?.() ?? 0;
const roots: string[] = [];
after(() => { for (const r of roots) { try { chmodSync(r, 0o700); } catch { /* gone */ } try { rmSync(r, { recursive: true, force: true }); } catch { /* gone */ } } });

type ViewOpts = {
  workedAt?: (s: string, p: string) => number | undefined;
  decided?: (s: string) => ReadonlySet<string>;
  container?: boolean;
};
type Fx = ReturnType<typeof mk>;

const mk = (o: { noState?: boolean } = {}) => {
  const root = realpathSync(tmpDir("qva-"));
  roots.push(root);
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  const state = { session: "s1", dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: {} };
  if (o.noState !== true) writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify(state), { mode: 0o600 });
  const pane = (paneId: string, agentName: string | undefined, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
    paneId, tabId: "t", workspaceId: "ws", agent: "pi", ...(agentName !== undefined ? { agentName } : {}), status: "idle", gen: paneGen(terminal),
    since: NOW - 120_000, cwd: "/x", title: paneId, ...over,
  });
  const tree: SessionTree = {
    name: "s1", instance: "I1", workspaces: [],
    // primary real-world fixture: the lead pane has NO agent name (recorded pane id + terminal gen only)
    panes: { "w1:p1": pane("w1:p1", undefined, "term_lead"), "w1:p5": pane("w1:p5", "backend", "term_b") },
  };
  const writeLog = (text: string): void => { writeFileSync(join(qdir, "s1.jsonl"), text, { mode: 0o600 }); };
  const view = (opts: ViewOpts = {}) => createQueueView({
    dir: qdir,
    hub: {
      sessions: () => [{ name: "s1", state: "running" }],
      tree: (n) => (n === "s1" ? tree : undefined),
      ...(opts.workedAt !== undefined ? { workedAt: opts.workedAt } : {}),
    },
    isContainer: () => opts.container === true,
    uid: uid(),
    now: () => NOW,
    ...(opts.decided !== undefined ? { decided: opts.decided } : {}),
  });
  const writeState = (over: Record<string, unknown> = {}): void => {
    writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({ ...state, ...over }), { mode: 0o600 });
  };
  return { root, qdir, dir, state, tree, pane, writeLog, view, writeState };
};

const ask = (over: Partial<Extract<QueueEvent, { t: "ask" }>> = {}): QueueEvent =>
  ({ t: "ask", id: "aaaaaa01", text: "Decisions needed?", dir: "/p", ts: NOW - 1000, ...over });
const askLine = (fx: Fx, over: Partial<Extract<QueueEvent, { t: "ask" }>> = {}): string =>
  encodeQueueEvent(ask({ dir: fx.dir, ...over }));

test("ask-only log with an idle lead -> state ok + asks; AskView has no dir/pane/terminal; parseQueueAnswer roundtrips", () => {
  const fx = mk();
  fx.writeLog(askLine(fx, { options: ["Take A", "Take B"], task: "lc67-x" }));
  const a = fx.view()("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.workers, []);
  assert.deepEqual(a.asks, [{
    id: "aaaaaa01", text: "Decisions needed?", options: ["Take A", "Take B"], task: "lc67-x", since: NOW - 1000,
  }]);
  assert.equal(Object.hasOwn(a, "waits"), false);
  assert.equal(Object.hasOwn(a, "assignments"), false);
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(a))), a);
  const text = JSON.stringify(a);
  assert.equal(text.includes(fx.dir), false, "no dir path");
  assert.equal(text.includes("w1:p"), false, "no pane id");
  assert.equal(text.includes("term_"), false, "no terminal id");
});

test("owner input and lead work clear nothing; a decided id closes only its own question", () => {
  const fx = mk();
  fx.writeLog(askLine(fx, { id: "aaaaaa01", text: "first", task: "t1", ts: NOW - 1000 }) + askLine(fx, { id: "bbbbbb02", text: "second", task: "t2", ts: NOW - 2000 }));
  const leadWork: Array<[string, string]> = [];
  const kept = fx.view({ workedAt: (s, p) => { leadWork.push([s, p]); return NOW + 11_000; } })("s1");
  assert.equal(kept.state, "ok");
  assert.deepEqual(kept.asks?.map((x) => x.id), ["aaaaaa01", "bbbbbb02"], "lead work after the ask clears nothing");
  assert.deepEqual(leadWork, [], "lead workedAt is no longer consulted for asks");

  const seen: string[] = [];
  const closed = fx.view({ decided: (s) => { seen.push(s); return new Set(["aaaaaa01"]); } })("s1");
  assert.deepEqual(seen, ["s1"], "decided called with the session");
  assert.deepEqual(closed.asks?.map((x) => x.id), ["bbbbbb02"], "only the decided id closes");
  const other = fx.view({ decided: () => new Set(["cccccc03"]) })("s1");
  assert.deepEqual(other.asks?.map((x) => x.id), ["aaaaaa01", "bbbbbb02"], "an unrelated id closes nothing");
  // a throwing or unreadable work log leaves the questions visible
  const failed = fx.view({ decided: () => { throw new Error("unreadable"); } })("s1");
  assert.deepEqual(failed.asks?.map((x) => x.id), ["aaaaaa01", "bbbbbb02"], "fail open: questions stay visible");
});

test("ask age ends at 72 h; older asks drop, the 72 h edge stays", () => {
  const fx = mk();
  fx.writeLog(askLine(fx, { id: "aaaaaa01", text: "edge", task: "t1", ts: NOW - 72 * 3_600_000 }) +
    askLine(fx, { id: "bbbbbb02", text: "old", task: "t2", ts: NOW - 72 * 3_600_000 - 1 }));
  const a = fx.view()("s1");
  assert.deepEqual(a.asks?.map((x) => x.id), ["aaaaaa01"]);
});

test("lead identity: unnamed and any-name lead work; gen mismatch / non-pi / absent -> none", () => {
  const fresh = (): Fx => { const fx = mk(); fx.writeLog(askLine(fx)); return fx; };
  assert.deepEqual(fresh().view()("s1").asks?.map((x) => x.id), ["aaaaaa01"], "primary fixture: UNNAMED lead works");
  const named = fresh();
  named.tree.panes["w1:p1"] = { ...named.tree.panes["w1:p1"]!, agentName: "chief" };
  assert.deepEqual(named.view()("s1").asks?.map((x) => x.id), ["aaaaaa01"], "lead named anything works");
  const twoNamed = fresh();
  twoNamed.tree.panes["w1:p9"] = twoNamed.pane("w1:p9", "lead", "term_other");
  twoNamed.tree.panes["w1:p10"] = twoNamed.pane("w1:p10", "lead", "term_other2");
  assert.deepEqual(twoNamed.view()("s1").asks?.map((x) => x.id), ["aaaaaa01"], "no exactly-one-lead-name count; recorded pane rules");

  const gone = fresh();
  delete gone.tree.panes["w1:p1"];
  assert.deepEqual(gone.view()("s1"), emptyAnswer("none"), "pane gone");

  const mismatch = fresh();
  mismatch.tree.panes["w1:p1"] = { ...mismatch.tree.panes["w1:p1"]!, gen: paneGen("term_other") };
  assert.deepEqual(mismatch.view()("s1"), emptyAnswer("none"), "terminal mismatch");

  const nonPi = fresh();
  nonPi.tree.panes["w1:p1"] = { ...nonPi.tree.panes["w1:p1"]!, agent: "claude" };
  assert.deepEqual(nonPi.view()("s1"), emptyAnswer("none"), "non-pi lead pane");

  const noTeam = mk({ noState: true });
  noTeam.writeLog(askLine(noTeam));
  assert.deepEqual(noTeam.view()("s1"), emptyAnswer("none"), "no team.json -> fail closed");
});

test("container path unchanged: ask log + container -> emptyAnswer(container)", () => {
  const fx = mk();
  fx.writeLog(askLine(fx));
  assert.deepEqual(fx.view({ container: true })("s1"), emptyAnswer("container"));
});

test("N3 team dir ignores a future-dated ask (ts > now + 60 s)", () => {
  const fx = mk();
  const proj2 = join(fx.root, "proj2");
  mkdirSync(join(proj2, ".herdr-team"), { recursive: true, mode: 0o700 });
  const dir2 = realpathSync(proj2);
  writeFileSync(join(dir2, ".herdr-team", "state.json"), JSON.stringify({
    ...fx.state, dir: dir2, lead_terminal: "term_other",
  }), { mode: 0o600 });
  // valid ask dir matches the tree (term_lead); the newer future ask's dir (term_other) would mismatch.
  fx.writeLog(askLine(fx, { id: "aaaaaa01", text: "real", task: "r1", dir: fx.dir, ts: NOW - 1000 }) +
    askLine(fx, { id: "bbbbbb02", text: "future", task: "f1", dir: dir2, ts: NOW + 60_001 }));
  const a = fx.view()("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.asks?.map((x) => x.text), ["real"], "future ask dropped and its dir ignored");
});

test("team dir from the newest ask dir; a tie keeps the earlier add dir (strict >)", () => {
  const fx = mk();
  const proj2 = join(fx.root, "proj2");
  mkdirSync(join(proj2, ".herdr-team"), { recursive: true, mode: 0o700 });
  const dir2 = realpathSync(proj2);
  writeFileSync(join(dir2, ".herdr-team", "state.json"), JSON.stringify({
    ...fx.state, dir: dir2, lead_terminal: "term_lead2",
  }), { mode: 0o600 });
  fx.tree.panes["w1:p1"] = { ...fx.tree.panes["w1:p1"]!, gen: paneGen("term_lead2") };
  const add = encodeQueueEvent({ t: "add", id: "aaaaaa01", worker: "backend", brief: `${fx.dir}/.herdr-team/briefs/t.md`, task: "t", dir: fx.dir, by: "lead", ts: NOW - 3000 });
  // add dir's lead terminal (term_lead) does not match the tree; ask dir's team (term_lead2) does.
  fx.writeLog(add + askLine(fx, { dir: dir2, ts: NOW - 1000 }));
  const a = fx.view()("s1");
  assert.equal(a.state, "ok");
  assert.deepEqual(a.asks?.map((x) => x.id), ["aaaaaa01"], "newer ask dir is used");
  // tie: ask ts equals the add ts -> add dir wins -> terminal mismatch -> no asks
  fx.writeLog(add + askLine(fx, { dir: dir2, ts: NOW - 3000 }));
  const tie = fx.view()("s1");
  assert.equal(tie.state, "ok");
  assert.equal(Object.hasOwn(tie, "asks"), false, "tie keeps the add dir");
});
