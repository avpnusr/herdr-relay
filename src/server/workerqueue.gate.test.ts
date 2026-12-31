// w114e39fb-b5: the delivery tick asks the agent gate for outside work (design 1.6, 9.2; A6, A9, A10, A14, A25).
// Existing tick tests stay untouched; this file pins only the B5 gate and brief-check order.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addEntry, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, OUTSIDE_WAIT_DROP_MS, type QueueHub, type WorkerQueueDeps, type OutsideGate, type GateRefusal } from "./workerqueue.ts";
import { OUTSIDE_GATE_WHY } from "./workwrites.ts";
import { paneGen } from "./hub.ts";
import { encodeQueueEvent, foldQueue, goLeadText, goOutsideText, type QueueEntry } from "../shared/queue.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const NOW = 1_766_000_000_000;
const REQ = "req_A2345678901234567890_-";
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const member = (key: string): Member => ({
  key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
  prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
});

const mk = () => {
  const root = realpathSync(tmpDir("b5-wq-"));
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  const tasks = ["wext1", "wext2", "wext3", "wext4", "wown1", "wown2", "wown3", "wown4", "wown5", "wback1"];
  for (const t of tasks) writeFileSync(join(proj, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o600 });
  writeFileSync(join(proj, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: proj, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { backend: { pane: "w1:p5", terminal: "term_b" }, frontend: { pane: "w1:p6", terminal: "term_f" } },
  }), { mode: 0o600 });
  const recDir = join(root, "teams", "s1");
  mkdirSync(recDir, { recursive: true, mode: 0o700 });
  const members = [member("backend"), member("frontend")];
  const rec = {
    v: 1, session: "s1", dir: proj, prefix: "team", rev: 1, order: members.map((m) => m.key), sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members, former: [], history: [],
  } as unknown as TeamRecord;
  assert.notEqual(parseRecord(JSON.parse(JSON.stringify(rec))), null, "fixture record valid");
  writeFileSync(join(recDir, "record.json"), JSON.stringify(rec), { mode: 0o600 });

  const pane = (id: string, agentName: string | undefined, terminal: string): PaneNode => ({
    paneId: id, tabId: "t", workspaceId: "ws", agent: "pi",
    ...(agentName !== undefined ? { agentName } : {}),
    status: "idle", gen: paneGen(terminal), since: NOW - 120_000, cwd: proj, title: id,
  });
  const tree: SessionTree = {
    name: "s1", instance: "I1", workspaces: [],
    panes: {
      "w1:p1": pane("w1:p1", "lead", "term_lead"),
      "w1:p5": pane("w1:p5", "backend", "term_b"),
      "w1:p6": pane("w1:p6", "frontend", "term_f"),
    },
  };
  const fx = {
    root, qdir, proj, now: NOW, tree,
    prompts: [] as { name: string; pane: string; text: string }[],
    promptPaused: [] as (boolean | undefined)[],
    screens: [] as string[],
    screenText: "──────────\n\n──────────",
    onScreen: undefined as (() => void) | undefined,
    onPromptStart: undefined as (() => void) | undefined,
    promptError: undefined as Error | undefined,
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    briefCalls: [] as string[],
    briefCheck: (s: string, e: QueueEntry): string | undefined => e.ext !== undefined ? OUTSIDE_GATE_WHY : undefined,
  };
  return fx;
};
type Fx = ReturnType<typeof mk>;

const brief = (fx: Fx, task: string): string => join(fx.proj, ".herdr-team", "briefs", `${task}.md`);
const logText = (fx: Fx): string => { try { return readFileSync(join(fx.qdir, "s1.jsonl"), "utf8"); } catch { return ""; } };
const qOf = (fx: Fx) => foldQueue(logText(fx));
const entryOf = (fx: Fx, id: string) => qOf(fx).entries.find((e) => e.id === id);

const hubOf = (fx: Fx): QueueHub => ({
  sessions: () => [{ name: "s1", state: "running" }],
  tree: () => fx.tree,
  screen: async (_n, p) => {
    fx.screens.push(p);
    fx.onScreen?.();
    return fx.screenText;
  },
  prompt: async (name, pane, instance, gen, text, opts) => {
    fx.onPromptStart?.();
    const paused = opts?.paused?.();
    fx.promptPaused.push(paused);
    if (paused === true) throw new Error("busy");
    fx.prompts.push({ name, pane, text });
    if (fx.promptError !== undefined) throw fx.promptError;
  },
});

const depsOf = (fx: Fx, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => ({
  dir: fx.qdir, hub: hubOf(fx), now: () => fx.now,
  isContainer: () => false, pausedSessions: () => new Set<string>(),
  audit: (event, fields) => fx.audits.push({ event, fields }),
  briefCheck: (s, e) => { fx.briefCalls.push(e.id); return fx.briefCheck(s, e); },
  ...over,
});

const addOutside = (fx: Fx, task: string, over: Record<string, unknown> = {}): string => {
  const r = addEntry({
    dir: fx.qdir, session: "s1", worker: "lead", briefPath: brief(fx, task), caller: { outside: REQ },
    by: "lead", now: fx.now, title: `Outside ${task}`, ...over,
  } as never);
  if (!r.ok) throw new Error(`${r.code}:${r.why}`);
  return r.id;
};
const addOwner = (fx: Fx, worker: string, task: string, over: Record<string, unknown> = {}): string => {
  const r = addEntry({
    dir: fx.qdir, session: "s1", worker, briefPath: brief(fx, task), caller: { owner: true },
    by: "lead", now: fx.now, title: `Owner ${task}`, ...over,
  } as never);
  if (!r.ok) throw new Error(`${r.code}:${r.why}`);
  return r.id;
};

interface GateState {
  ready: boolean; throwReady?: boolean;
  refusal: GateRefusal | null; allowStill: boolean; onCommit?: (entry: QueueEntry) => void;
  throwCommit?: boolean; throwStill?: boolean; rawCommit?: () => unknown;
  allowReview?: boolean; throwReview?: boolean;
}
const mkGate = (over: Partial<GateState> = {}) => {
  const state: GateState = { ready: true, refusal: null, allowStill: true, ...over };
  const calls = {
    ready: 0,
    commits: [] as { session: string; id: string; ext: string | undefined }[],
    stills: [] as string[],
    outcomes: [] as { session: string; id: string; outcome: string }[],
    dropped: [] as { session: string; id: string; refusal: string }[],
    reviews: [] as { session: string; requestId: string }[],
  };
  const gate: OutsideGate = {
    ready() {
      calls.ready++;
      if (state.throwReady) throw new Error("ready boom");
      return state.ready;
    },
    commit(session, entry) {
      calls.commits.push({ session, id: entry.id, ext: entry.ext });
      state.onCommit?.(entry);
      if (state.throwCommit) throw new Error("gate boom");
      if (state.rawCommit !== undefined) return state.rawCommit() as never;
      if (state.refusal === "end") return { ok: false, refusal: "end" };
      if (state.refusal === "wait") return { ok: false, refusal: "wait" };
      if (state.refusal === "skip") return { ok: false, refusal: "skip" };
      return { ok: true };
    },
    stillAllowed(entry) {
      calls.stills.push(entry.id);
      if (state.throwStill) throw new Error("still boom");
      return state.allowStill;
    },
    outcome(session, entry, outcome) { calls.outcomes.push({ session, id: entry.id, outcome }); },
    dropped(session, entry, refusal) { calls.dropped.push({ session, id: entry.id, refusal }); },
    reviewAllowed(session, requestId) {
      calls.reviews.push({ session, requestId });
      if (state.throwReview) throw new Error("review boom");
      return state.allowReview !== false;
    },
  };
  return { gate, state, calls };
};

test("[w114e39fb-b5] outside lead entry: commit before sent, outside GO text really typed, outcome typed", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext1");
  const g = mkGate();
  let sawSent = false;
  fx.onPromptStart = () => { sawSent = logText(fx).includes(`"t":"sent"`) && logText(fx).includes(`"id":"${id}"`); };
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(sawSent, true, "sent exists before the prompt");
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.pane, "w1:p1");
  assert.equal(fx.prompts[0]!.text, goOutsideText({ task: "wext1", brief: brief(fx, "wext1") }));
  assert.equal(fx.prompts[0]!.text.includes("a connected assistant asked for this and the owner approved it"), true);
  assert.notEqual(fx.prompts[0]!.text, goLeadText({ task: "wext1", brief: brief(fx, "wext1") }));
  assert.deepEqual(g.calls.commits, [{ session: "s1", id, ext: REQ }], "gate.commit(session, entry) called synchronously");
  assert.deepEqual(g.calls.outcomes, [{ session: "s1", id, outcome: "typed" }]);
  assert.deepEqual(g.calls.dropped, []);
  assert.deepEqual(fx.briefCalls, [id, id], "briefCheck asked before the screen read and repeated before typing");
});

test("[w114e39fb-b5] paused prompt hook asks gate.stillAllowed; a denied hook sends no prompt and records outcome unsent", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext2");
  const g = mkGate({ allowStill: false });
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(fx.prompts.length, 0, "paused hook refused the prompt");
  assert.equal(fx.promptPaused[0], true, "the prompt was called with a paused hook that returned true");
  assert.deepEqual(g.calls.stills, [id], "stillAllowed(entry) was asked by the hook");
  assert.match(logText(fx), /"t":"unsent"/);
  assert.deepEqual(g.calls.outcomes, [{ session: "s1", id, outcome: "unsent" }], "a busy/unsent prompt outcome is reported as unsent");
});

test("[w114e39fb-b5] prompt failure after sent reports unconfirmed and never sends unsent", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext3");
  const g = mkGate();
  fx.promptError = new Error("unconfirmed");
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(fx.prompts.length, 1);
  assert.match(logText(fx), /"t":"sent"/);
  assert.doesNotMatch(logText(fx), /"t":"unsent"/);
  assert.deepEqual(g.calls.outcomes, [{ session: "s1", id, outcome: "unconfirmed" }]);
});

test("[w114e39fb-b5] revoke during the awaited screen read: no sent line, no prompt, entry dropped; next owner entry is delivered", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext4");
  const ownId = addOwner(fx, "lead", "wown1");
  const g = mkGate();
  fx.onScreen = () => { g.state.refusal = "end"; };
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  assert.equal(fx.prompts.length, 0, "no prompt after revoke during screen read");
  assert.equal(logText(fx).includes(`"t":"sent"`), false, "no sent line");
  assert.equal(entryOf(fx, outId)?.dropped, true, "refused outside entry was dropped");
  assert.deepEqual(g.calls.dropped, [{ session: "s1", id: outId, refusal: "end" }]);
  const afterFirst = logText(fx);
  await q.tick();
  assert.equal(fx.prompts.length, 1, "the owner's next lead entry is not blocked");
  assert.equal(fx.prompts[0]!.text, goLeadText({ task: "wown1", brief: brief(fx, "wown1") }));
  assert.notEqual(afterFirst, logText(fx));
  assert.notEqual(entryOf(fx, ownId)?.dropped, true);
});

test("[w114e39fb-b5] Wait refusal keeps the entry; it is dropped after 10 minutes and the owner's next entry then delivers", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext4");
  const ownId = addOwner(fx, "lead", "wown2");
  const g = mkGate({ refusal: "wait" });
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.notEqual(entryOf(fx, outId)?.dropped, true, "Wait leaves the entry open");
  assert.equal(logText(fx).includes(`"t":"sent"`), false);
  assert.deepEqual(g.calls.dropped, []);
  fx.now += OUTSIDE_WAIT_DROP_MS - 1;
  await q.tick();
  assert.notEqual(entryOf(fx, outId)?.dropped, true, "still inside 10 minutes");
  assert.deepEqual(g.calls.dropped, []);
  fx.now += 1;
  await q.tick();
  assert.equal(entryOf(fx, outId)?.dropped, true, "dropped after 10 minutes of waiting");
  assert.deepEqual(g.calls.dropped, [{ session: "s1", id: outId, refusal: "wait" }]);
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.text, goLeadText({ task: "wown2", brief: brief(fx, "wown2") }));
  assert.notEqual(entryOf(fx, ownId)?.dropped, true);
});

test("[w114e39fb-b5f] no gate wired skips outside entries and passes over them in both head choices", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext4");
  const ownId = addOwner(fx, "lead", "wown3");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(entryOf(fx, outId)?.dropped, undefined, "a skipped entry is left open");
  assert.equal(fx.prompts.length, 1, "the owner entry behind it is delivered in the same tick");
  assert.equal(fx.prompts[0]!.text, goLeadText({ task: "wown3", brief: brief(fx, "wown3") }));
  assert.notEqual(entryOf(fx, ownId)?.dropped, true);
  assert.equal(entryOf(fx, outId)?.sentAt, undefined, "the skipped entry was not sent");
  assert.doesNotMatch(logText(fx), new RegExp(`"t":"sent","id":"${outId}"`));
});

test("[w114e39fb-b5] owner briefCheck is repeated after the awaited screen read; a change there sends nothing", async () => {
  const fx = mk();
  addOwner(fx, "backend", "wback1");
  let blocked = false;
  fx.briefCheck = () => blocked ? "brief changed" : undefined;
  fx.onScreen = () => { blocked = true; };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0, "the brief check after the screen refused it");
  assert.equal(logText(fx).includes(`"t":"sent"`), false);
  assert.ok(fx.audits.some((a) => a.event === "queue_skipped" && a.fields.reason === "brief changed"));
});

test("[w114e39fb-b5f] no await between the repeated briefCheck, gate.commit, the sent line and the prompt", async () => {
  const fx = mk();
  addOutside(fx, "wext3");
  let ran = false;
  let atPrompt: boolean | undefined;
  let briefCalls = 0;
  fx.briefCheck = (_s, e) => {
    if (++briefCalls === 2) queueMicrotask(() => { ran = true; });
    return e.ext !== undefined ? OUTSIDE_GATE_WHY : undefined;
  };
  const g = mkGate({ onCommit: () => { queueMicrotask(() => { ran = true; }); } });
  fx.onPromptStart = () => { atPrompt = ran; };
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(briefCalls, 2);
  assert.equal(fx.prompts.length, 1);
  assert.equal(atPrompt, false, "microtasks queued in the repeated briefCheck and gate.commit had not run at the prompt");
  assert.equal(ran, true, "the microtask only ran after the synchronous block reached the prompt await");
});

test("[w114e39fb-b5] an outside rework with owner proof is delivered with the outside GO text and does not ask the gate", async () => {
  const fx = mk();
  const id = addOwner(fx, "lead", "wown4", { ext: REQ });
  fx.briefCheck = () => undefined; // valid owner proof and matching brief, as ownerBriefCheck returns for a rework
  const g = mkGate();
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(fx.prompts.length, 1);
  const entry = entryOf(fx, id)!;
  assert.equal(entry.ext, REQ);
  assert.equal(fx.prompts[0]!.text, goOutsideText({ task: "wown4", brief: brief(fx, "wown4") }));
  assert.deepEqual(g.calls.commits, [], "owner proof means no gate.commit");
  assert.deepEqual(g.calls.outcomes, []);
});

test("[w114e39fb-b5f] a blocked owner entry still notifies the lead after 2 minutes, with no screen read for that pane", async () => {
  const fx = mk();
  addOwner(fx, "backend", "wback1");
  fx.briefCheck = () => "brief changed";
  // the lead is working on the first tick so no notice is attempted against the 10-minute gap
  fx.tree.panes["w1:p1"] = { ...fx.tree.panes["w1:p1"]!, status: "working", since: fx.now - 10_000 };
  const q = createWorkerQueue(depsOf(fx, { inputLog: { at: () => -Infinity } }));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.screens.includes("w1:p5"), false, "no screen read for the blocked worker pane");
  assert.ok(fx.audits.some((a) => a.event === "queue_skipped" && a.fields.reason === "brief changed"));
  fx.now += 120_000;
  fx.tree.panes["w1:p1"] = { ...fx.tree.panes["w1:p1"]!, status: "idle", since: fx.now - 130_000 };
  await q.tick();
  const notice = fx.prompts.find((p) => p.pane === "w1:p1");
  assert.ok(notice !== undefined && notice.text.includes("backend: next brief cannot be delivered"), "blocked notice after 2 min");
  assert.equal(fx.screens.includes("w1:p5"), false, "still no screen read for the blocked worker pane");
});

test("[w114e39fb-b5f] the Wait mark stays while the entry is open, even in ticks that do not ask the gate", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext4");
  const g = mkGate({ refusal: "wait" });
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  assert.equal(g.calls.commits.length, 1);
  fx.tree.panes["w1:p1"] = { ...fx.tree.panes["w1:p1"]!, status: "working", since: fx.now };
  fx.now += OUTSIDE_WAIT_DROP_MS - 60_000;
  await q.tick();
  assert.notEqual(entryOf(fx, outId)?.dropped, true, "still open inside 10 minutes");
  assert.equal(g.calls.commits.length, 1, "the working lead kept the gate from being asked");
  fx.tree.panes["w1:p1"] = { ...fx.tree.panes["w1:p1"]!, status: "idle", since: fx.now - 130_000 };
  fx.now += 60_000;
  await q.tick();
  assert.equal(entryOf(fx, outId)?.dropped, true, "dropped 10 minutes after the first Wait");
  assert.deepEqual(g.calls.dropped, [{ session: "s1", id: outId, refusal: "wait" }]);
  const drops = fx.audits.filter((a) => a.event === "queue_skipped" && a.fields.reason === "outside gate waited");
  assert.equal(drops.length, 1, "one audit line for the successful drop");
});

test("[w114e39fb-b5f] an outside entry with a missing brief and no owner proof is ended; the owner's next entry is delivered", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext1");
  const ownId = addOwner(fx, "lead", "wown4");
  rmSync(brief(fx, "wext1"));
  const g = mkGate();
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  assert.equal(entryOf(fx, outId)?.dropped, true, "the brief failure ended the entry");
  assert.deepEqual(g.calls.dropped, [{ session: "s1", id: outId, refusal: "end" }]);
  assert.deepEqual(g.calls.commits, [], "the gate was not asked for a broken brief");
  assert.equal(fx.prompts.length, 0);
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.text, goLeadText({ task: "wown4", brief: brief(fx, "wown4") }));
  assert.notEqual(entryOf(fx, ownId)?.dropped, true);
});

test("[w114e39fb-b5f] an outside entry with a team failure is waited on, dropped after 10 minutes, then the owner's entry delivers", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext2");
  addOwner(fx, "lead", "wown5");
  const statePath = join(fx.proj, ".herdr-team", "state.json");
  const stateText = readFileSync(statePath, "utf8");
  writeFileSync(statePath, "not json", { mode: 0o600 });
  const g = mkGate();
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  assert.notEqual(entryOf(fx, outId)?.dropped, true, "a team failure is a Wait, not an End");
  assert.deepEqual(g.calls.dropped, []);
  assert.ok(fx.audits.some((a) => a.event === "queue_skipped" && a.fields.reason === "team"));
  fx.now += OUTSIDE_WAIT_DROP_MS;
  await q.tick();
  assert.equal(entryOf(fx, outId)?.dropped, true, "dropped after 10 minutes of waiting");
  assert.deepEqual(g.calls.dropped, [{ session: "s1", id: outId, refusal: "wait" }]);
  writeFileSync(statePath, stateText, { mode: 0o600 });
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.text, goLeadText({ task: "wown5", brief: brief(fx, "wown5") }));
});

test("[w114e39fb-b5f] a throwing, boolean, async or malformed gate answer counts as Wait, never End", async () => {
  const cases: { name: string; over: Partial<GateState> }[] = [
    { name: "throw", over: { throwCommit: true } },
    { name: "boolean true", over: { rawCommit: () => true } },
    { name: "async ok", over: { rawCommit: () => Promise.resolve({ ok: true }) } },
    { name: "unknown refusal", over: { rawCommit: () => ({ ok: false, refusal: "bogus" }) } },
    { name: "missing refusal", over: { rawCommit: () => ({ ok: false }) } },
  ];
  for (const c of cases) {
    const fx = mk();
    const id = addOutside(fx, "wext3");
    const g = mkGate(c.over);
    const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
    await q.tick();
    assert.equal(entryOf(fx, id)?.dropped, undefined, `${c.name}: left open`);
    assert.deepEqual(g.calls.dropped, [], `${c.name}: no drop yet`);
    assert.equal(fx.prompts.length, 0, `${c.name}: nothing typed`);
    assert.doesNotMatch(logText(fx), /"t":"sent"/, `${c.name}: no sent line`);
    fx.now += OUTSIDE_WAIT_DROP_MS;
    await q.tick();
    assert.equal(entryOf(fx, id)?.dropped, true, `${c.name}: dropped as Wait after 10 minutes`);
    assert.deepEqual(g.calls.dropped, [{ session: "s1", id, refusal: "wait" }], `${c.name}: gate told Wait`);
  }
});

test("[w114e39fb-b5f] a throwing stillAllowed refuses the prompt as unsent", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext2");
  const g = mkGate({ throwStill: true });
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.promptPaused[0], true);
  assert.match(logText(fx), /"t":"unsent"/);
  assert.deepEqual(g.calls.outcomes, [{ session: "s1", id, outcome: "unsent" }]);
});

test("[w114e39fb-b5f] a failed sent append after a commit tells the gate unsent and prompts nothing", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext1");
  const g = mkGate();
  const logPath = join(fx.qdir, "s1.jsonl");
  const target = 2 * 1024 * 1024;
  const size = statSync(logPath).size;
  appendFileSync(logPath, `${"x".repeat(target - 27 - size)}\n`);
  await createWorkerQueue(depsOf(fx, { gate: g.gate, rotate: () => ({ result: "below" }) })).tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(g.calls.commits.length, 1);
  assert.deepEqual(g.calls.outcomes, [{ session: "s1", id, outcome: "unsent" }]);
  assert.doesNotMatch(logText(fx), /"t":"sent"/);
});

test("[w114e39fb-b5f] after a restart a sent outside entry is not typed again", async () => {
  const fx = mk();
  addOutside(fx, "wext1");
  const g = mkGate();
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(fx.prompts.length, 1);
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(fx.prompts.length, 1, "no second prompt after restart");
  assert.equal(g.calls.commits.length, 1);
  assert.equal(g.calls.outcomes.length, 1);
});

test("[w114e39fb-b5f] a skipped gate answer leaves the entry open and the owner's next entry goes past it", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext3");
  const ownId = addOwner(fx, "lead", "wown2");
  const g = mkGate({ refusal: "skip" });
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  assert.equal(entryOf(fx, outId)?.dropped, undefined, "skipped entry stays open");
  assert.equal(fx.prompts.length, 0);
  assert.deepEqual(g.calls.dropped, []);
  assert.deepEqual(g.calls.outcomes, []);
  assert.ok(fx.audits.some((a) => a.event === "queue_skipped" && a.fields.reason === "outside gate skipped"));
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.equal(fx.prompts[0]!.text, goLeadText({ task: "wown2", brief: brief(fx, "wown2") }));
  assert.equal(g.calls.commits.length, 1, "the skipped entry is not asked again");
  assert.notEqual(entryOf(fx, ownId)?.dropped, true);
});

test("[w114e39fb-b5f] a failed unsent append after an untyped prompt tells the gate unconfirmed", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext2");
  const g = mkGate({ allowStill: false });
  const logPath = join(fx.qdir, "s1.jsonl");
  const sentLen = Buffer.byteLength(encodeQueueEvent({ t: "sent", id, ts: fx.now }));
  const unsentLen = Buffer.byteLength(encodeQueueEvent({ t: "unsent", id }));
  const size = statSync(logPath).size;
  const target = 2 * 1024 * 1024 - sentLen - unsentLen + 1; // sent fits, unsent does not
  appendFileSync(logPath, `${"x".repeat(target - size - 1)}\n`);
  await createWorkerQueue(depsOf(fx, { gate: g.gate, rotate: () => ({ result: "below" }) })).tick();
  assert.equal(fx.prompts.length, 0);
  assert.match(logText(fx), /"t":"sent"/);
  assert.doesNotMatch(logText(fx), /"t":"unsent"/);
  assert.deepEqual(g.calls.outcomes, [{ session: "s1", id, outcome: "unconfirmed" }]);
});

test("[w114e39fb-b5g] a skipped entry is asked again later, so a gate that became ready delivers it", async () => {
  const fx = mk();
  const id = addOutside(fx, "wext4");
  const g = mkGate({ refusal: "skip" });
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  g.state.refusal = null; // the API is ready now
  await q.tick();
  assert.equal(g.calls.commits.length, 1, "not asked again at once");
  fx.now += 60_000;
  await q.tick();
  assert.equal(g.calls.commits.length, 2);
  assert.equal(fx.prompts.length, 1);
  assert.equal(entryOf(fx, id)?.dropped, undefined);
});


// ---------- w114e39fb-b6b item 6: gate.ready and audit dedupe ----------

test("[w114e39fb-b6b] a not ready gate counts like no gate: a deleted brief does not drop the entry, the owner's next entry delivers", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext1");
  const ownId = addOwner(fx, "lead", "wown1");
  rmSync(brief(fx, "wext1"));
  for (const over of [{ ready: false }, { throwReady: true }] as Partial<GateState>[]) {
    const g = mkGate(over);
    await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
    assert.equal(entryOf(fx, outId)?.dropped, undefined, JSON.stringify(over));
    assert.deepEqual(g.calls.dropped, [], JSON.stringify(over));
    assert.deepEqual(g.calls.commits, [], JSON.stringify(over));
    assert.equal(fx.prompts.length, 1, "the owner entry behind it is delivered");
    assert.equal(fx.prompts[0]!.pane, "w1:p1");
    assert.notEqual(entryOf(fx, ownId)?.dropped, true);
  }
});

test("[w114e39fb-b6b] a not ready gate also turns a team failure into a skip, not a Wait drop", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext2");
  addOwner(fx, "lead", "wown2");
  writeFileSync(join(fx.proj, ".herdr-team", "state.json"), "not json", { mode: 0o600 });
  for (const over of [{ ready: false }, { throwReady: true }] as Partial<GateState>[]) {
    const g = mkGate(over);
    const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
    await q.tick();
    fx.now += OUTSIDE_WAIT_DROP_MS;
    await q.tick();
    assert.notEqual(entryOf(fx, outId)?.dropped, true, JSON.stringify(over));
    assert.deepEqual(g.calls.dropped, [], JSON.stringify(over));
    assert.deepEqual(g.calls.commits, [], JSON.stringify(over));
  }
});

test("[w114e39fb-b6b] no gate wired writes one queue_skipped line per passed-over entry, not one per tick", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext3");
  addOwner(fx, "lead", "wown3");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  await q.tick();
  await q.tick();
  const lines = fx.audits.filter((a) => a.event === "queue_skipped" && a.fields.id === undefined && a.fields.task === "wext3");
  assert.equal(lines.length, 1, "exactly one line for the missing gate");
  assert.equal(entryOf(fx, outId)?.dropped, undefined);
  assert.equal(fx.prompts.length, 1, "the owner entry still goes first each tick");
});

test("[w114e39fb-b6b] a skipped entry writes one audit line and keeps it while passed over", async () => {
  const fx = mk();
  addOutside(fx, "wext4");
  addOwner(fx, "lead", "wown4");
  const g = mkGate({ refusal: "skip" });
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick();
  await q.tick();
  fx.now += 60_000;
  await q.tick();
  await q.tick();
  const lines = fx.audits.filter((a) => a.event === "queue_skipped" && a.fields.task === "wext4" && a.fields.reason === "outside gate skipped");
  assert.equal(lines.length, 1, "no repeated audit line while passed over");
});

test("[w114e39fb-b6b] an end from commit writes one refusal line, not two", async () => {
  const fx = mk();
  const outId = addOutside(fx, "wext1");
  const g = mkGate({ refusal: "end" });
  await createWorkerQueue(depsOf(fx, { gate: g.gate })).tick();
  assert.equal(entryOf(fx, outId)?.dropped, true);
  const lines = fx.audits.filter((a) => a.event === "queue_skipped" && a.fields.task === "wext1" && a.fields.reason === "outside gate refused");
  assert.equal(lines.length, 1);
});

test("[w114e39fb-b6b] the unsent text mark follows the owner's next entry behind a skipped outside entry", async () => {
  const fx = mk();
  addOutside(fx, "wext4");
  addOwner(fx, "lead", "wown5");
  const g = mkGate({ refusal: "skip" });
  const q = createWorkerQueue(depsOf(fx, { gate: g.gate }));
  await q.tick(); // skips the outside entry
  assert.equal(q.waitingOf("s1", "lead"), undefined, "skip tick did not read a screen");
  fx.screenText = "──────────\nhello world\n──────────";
  await q.tick(); // owner entry now head; screen has a draft
  assert.equal(q.waitingOf("s1", "lead"), "draft", "the owner entry's waiting mark survives the skipped entry");
});
