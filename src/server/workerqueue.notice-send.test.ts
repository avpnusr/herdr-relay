// lc58 N3b: the lead notice send: every gate of D3 on its own, batching, accounting and the audit. Fake hub, fake input log,
// ONE fake clock. The real home and herdr are never touched.
import { tmpDir } from "./testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { createNoticeState } from "./noticestate.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { parseRecord, type Member, type TeamRecord } from "../shared/members.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NOW0 = 1_765_950_000_000;
const MIN = 60_000;
const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const PANES: Record<string, [string, string]> = {
  backend: ["w1:p5", "term_b"], frontend: ["w1:p6", "term_f"], tests: ["w1:p7", "term_t"], debugger: ["w1:p8", "term_d"],
};

/** A fake project: briefs a-d.md (+ `extra`) and a valid state.json (lead w1:p1). */
const mkProj = (root: string, session: string, extra: string[] = []) => {
  const dir = join(root, `proj-${session}`);
  mkdirSync(join(dir, ".herdr-team", "briefs"), { recursive: true, mode: 0o700 });
  for (const t of ["a", "b", "c", "d", ...extra]) writeFileSync(join(dir, ".herdr-team", "briefs", `${t}.md`), `# ${t}\n`, { mode: 0o664 });
  const roles = Object.fromEntries(Object.entries(PANES).map(([w, [pane, terminal]]) => [w, { pane, terminal }]));
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({ session, dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles }), { mode: 0o600 });
  return { dir, brief: (task: string) => join(dir, ".herdr-team", "briefs", `${task}.md`) };
};

/** ONE fake clock (`now`) serves the service AND the fake input log. */
const mk = (sessions: string[] = ["s1"], extra: string[] = []) => {
  const root = tmpDir("wq-nsend-");
  roots.push(root);
  const qdir = join(root, "queue");
  assert.equal(ensureQueueDir(qdir), "ok");
  return {
    root, qdir, now: NOW0, ns: createNoticeState(),
    projs: Object.fromEntries(sessions.map((s) => [s, mkProj(root, s, extra)])) as Record<string, ReturnType<typeof mkProj>>,
    prompts: [] as { name: string; pane: string; instance: string; gen: string; text: string }[],
    audits: [] as { event: string; fields: Record<string, string | number> }[],
    states: new Map<string, string>(sessions.map((s) => [s, "running"])),
    trees: new Map<string, SessionTree | undefined>(), // an explicit entry (even undefined) wins over the built tree
    containers: new Set<string>(),
    paused: new Set<string>() as Set<string> | undefined,
    inputs: new Map<string, number>(),
    inputLog: true,
    instance: "I1",
    leadOver: {} as Partial<PaneNode>,
    workerOver: {} as Record<string, Partial<PaneNode>>,
    screenText: "──────────\n\n──────────" as unknown,
    screenThrows: false,
    screenCalls: [] as { name: string; pane: string; instance: string }[],
    onScreen: undefined as (() => void) | undefined,
    onPrompt: undefined as (() => void) | undefined,
    promptReject: undefined as unknown,
    promptHold: undefined as Promise<void> | undefined,
    closeQueue: undefined as (() => void) | undefined,
  };
};
type Fx = ReturnType<typeof mk>;

const pane = (id: string, agentName: string, terminal: string, over: Partial<PaneNode> = {}): PaneNode => ({
  paneId: id, tabId: "t", workspaceId: "ws", agent: "pi", agentName,
  status: "idle", gen: paneGen(terminal), since: NOW0 - 700_000, cwd: "/x", title: id, ...over,
});
/** the lead is idle since NOW0 - 120 000 (exactly the threshold at NOW0); workers are idle since NOW0 - 700 000 */
const build = (fx: Fx, name: string): SessionTree => {
  const panes = [
    pane("w1:p1", "lead", "term_lead", { since: NOW0 - 120_000, ...fx.leadOver }),
    ...Object.entries(PANES).map(([w, [p, t]]) => pane(p, w, t, fx.workerOver[w] ?? {})),
  ];
  return { name, instance: fx.instance, workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) };
};

const depsOf = (fx: Fx, over: Partial<WorkerQueueDeps> = {}): WorkerQueueDeps => {
  const hub: QueueHub = {
    sessions: () => [...fx.states].map(([name, state]) => ({ name, state })),
    tree: (name: string) => (fx.trees.has(name) ? fx.trees.get(name) : build(fx, name)),
    prompt: async (name, p, instance, gen, text) => {
      fx.prompts.push({ name, pane: p, instance, gen, text });
      fx.onPrompt?.();
      if (fx.promptReject !== undefined) throw fx.promptReject;
      if (fx.promptHold !== undefined) await fx.promptHold;
    },
    screen: async (name, p, instance) => {
      fx.screenCalls.push({ name, pane: p, instance });
      fx.onScreen?.();
      if (fx.screenThrows) throw new Error("failed");
      return fx.screenText as string;
    },
  };
  return {
    dir: fx.qdir, hub, now: () => fx.now, noticeState: fx.ns,
    ...(fx.inputLog ? { inputLog: { at: (s: string, p: string) => fx.inputs.get(`${s}|${p}`) ?? -Infinity } } : {}),
    isContainer: (s: string) => fx.containers.has(s), pausedSessions: () => fx.paused,
    audit: (event, fields) => fx.audits.push({ event, fields }), ...over,
  };
};

const ok = (r: string): void => assert.equal(r, "ok");
const add = (fx: Fx, session: string, task: string, worker = "backend"): string => {
  const r = addEntry({ dir: fx.qdir, session, worker, briefPath: fx.projs[session]!.brief(task), pane: "w1:p1", by: "lead", now: fx.now });
  if (!r.ok) throw new Error(r.why);
  return r.id;
};
const sent = (fx: Fx, session: string, id: string): void => ok(appendQueue(fx.qdir, session, { t: "sent", id, ts: fx.now }));
const done = (fx: Fx, session: string, task: string, worker = "backend"): void =>
  ok(appendQueue(fx.qdir, session, { t: "done", task, worker, by: "worker", ts: fx.now }));
/** an entry that was sent and never acked: the worker is `stuck` once idle >= 10 min (the workers are idle since NOW0 - 700 000) */
const stuck = (fx: Fx, session = "s1", worker = "backend", task = "a"): string => { const id = add(fx, session, task, worker); sent(fx, session, id); return id; };
const notices = (fx: Fx) => fx.prompts.filter((p) => p.text.startsWith("[queue]"));
const NOTICE_A = "[queue] backend: no done for a, idle 11 min. Run herdr-queue list.";

// ---------------------------------------------------------------- baseline

test("baseline: all gates open -> ONE prompt to the lead pane with the exact line, listed, attempt set, audit shape", async () => {
  const fx = mk();
  const id = stuck(fx);
  let atPrompt: { attempt: number | undefined; listed: boolean } | undefined;
  fx.onPrompt = () => { atPrompt = { attempt: fx.ns.lastAttempt("s1"), listed: fx.ns.isListed("s1", `backend|sent:${id}`) }; };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.deepEqual(fx.prompts, [{ name: "s1", pane: "w1:p1", instance: "I1", gen: paneGen("term_lead"), text: NOTICE_A }]);
  assert.deepEqual(atPrompt, { attempt: NOW0, listed: true }); // both written BEFORE the prompt
  assert.deepEqual(fx.audits, [{ event: "queue_notice", fields: { session: "s1", kinds: "stuck", result: "ok" } }]);
  assert.equal(fx.screenCalls.length, 1);
});

test("a lead in status done is as good as idle", async () => {
  const fx = mk();
  stuck(fx);
  fx.leadOver = { status: "done" };
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
});

// ---------------------------------------------------------------- each gate alone, every other gate open

const closedGate: [string, (fx: Fx) => void][] = [
  ["lead working", (fx) => { fx.leadOver = { status: "working" }; }],
  ["lead blocked", (fx) => { fx.leadOver = { status: "blocked" }; }],
  ["lead idle 119 999 ms", (fx) => { fx.leadOver = { since: NOW0 - 119_999 }; }],
  ["input at the idle start", (fx) => { fx.inputs.set("s1|w1:p1", NOW0 - 120_000); }],
  ["input after the idle start", (fx) => { fx.inputs.set("s1|w1:p1", NOW0 - 1_000); }],
  ["gap 599 999 ms", (fx) => { fx.ns.setAttempt("s1", NOW0 - 599_999); }],
  // paused / unknown / container are closed earlier by tickOnce; the gates() copy is covered by the notice-screen DURING tests
  ["paused", (fx) => { fx.paused = new Set(["s1"]); }],
  ["pause state unknown", (fx) => { fx.paused = undefined; }],
  ["container", (fx) => { fx.containers.add("s1"); }],
  ["lead gen mismatch", (fx) => { fx.leadOver = { gen: paneGen("term_other") }; }],
  ["lead gen missing", (fx) => { fx.leadOver = { gen: undefined }; }],
  ["lead not pi", (fx) => { fx.leadOver = { agent: "claude" }; }],
  ["lead agent missing", (fx) => { fx.leadOver = { agent: undefined }; }],
  ["no inputLog dep", (fx) => { fx.inputLog = false; }],
  ["lead pane missing", (fx) => { fx.trees.set("s1", { name: "s1", instance: "I1", workspaces: [], panes: {} }); }],
];
for (const [name, close] of closedGate) {
  test(`gate alone: ${name} -> no screen read, no prompt, no attempt, nothing listed, no audit`, async () => {
    const fx = mk();
    const id = stuck(fx);
    close(fx);
    if (name === "lead pane missing") {
      fx.trees.set("s1", { name: "s1", instance: "I1", workspaces: [], panes: { "w1:p5": pane("w1:p5", "backend", "term_b") } });
    }
    const before = fx.ns.lastAttempt("s1");
    await createWorkerQueue(depsOf(fx)).tick();
    assert.equal(fx.prompts.length, 0);
    assert.equal(fx.screenCalls.length, 0); // the read is the LAST gate
    assert.equal(fx.ns.lastAttempt("s1"), before);
    assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), false);
    assert.deepEqual(fx.audits, []);
  });
}

test("boundaries: lead idle exactly 120 000 ms and gap exactly 600 000 ms are open", async () => {
  const fx = mk();
  stuck(fx);
  fx.ns.setAttempt("s1", NOW0 - 600_000);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
});

// ---------------------------------------------------------------- the input gate: a draft typed mid-turn

/** observe the lead working at NOW0, then idle since NOW0 + 60 000 (the idle period of the notice) */
const turnThenIdle = async (fx: Fx, q: ReturnType<typeof createWorkerQueue>, typedAt: number | undefined): Promise<void> => {
  fx.leadOver = { status: "working", since: NOW0 - 30_000 };
  if (typedAt !== undefined) fx.inputs.set("s1|w1:p1", typedAt);
  await q.tick(); // the working tick is observed at NOW0
  fx.now = NOW0 + 60_000;
  fx.leadOver = { status: "idle", since: fx.now };
};

test("input one ms before the observed working period (a turn followed): open; at its start: closed", async () => {
  for (const [typedAt, expected] of [[NOW0 - 1, 1], [NOW0, 0]] as const) {
    const fx = mk();
    stuck(fx);
    const q = createWorkerQueue(depsOf(fx));
    await turnThenIdle(fx, q, typedAt);
    fx.now += 120_000;
    await q.tick();
    assert.equal(notices(fx).length, expected, String(typedAt));
  }
});

test("input typed DURING the working turn (a draft), then idle for 10 minutes: no prompt", async () => {
  const fx = mk();
  stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  await turnThenIdle(fx, q, undefined);
  fx.inputs.set("s1|w1:p1", NOW0 + 30_000); // after the turn began, before it ended
  fx.now += 600_000;
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.screenCalls.length, 0);
});

test("input before the working period, then idle 2 minutes: prompt", async () => {
  const fx = mk();
  stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  await turnThenIdle(fx, q, NOW0 - 10_000);
  fx.now += 120_000;
  await q.tick();
  assert.equal(notices(fx).length, 1);
});

test("input logged but the lead was never observed working: no prompt", async () => {
  const fx = mk();
  stuck(fx);
  fx.inputs.set("s1|w1:p1", NOW0 - 3_600_000);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
});

test("no input at all and the lead never observed working (a restart): prompt", async () => {
  const fx = mk();
  stuck(fx);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
});

test("a lead restart (new terminal, new gen) resets the observed turn: an old input closes the gate", async () => {
  const fx = mk();
  stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  await turnThenIdle(fx, q, NOW0 - 10_000); // would be open for the old lead
  writeFileSync(join(fx.projs["s1"]!.dir, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: fx.projs["s1"]!.dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead2",
    roles: Object.fromEntries(Object.entries(PANES).map(([w, [pane, terminal]]) => [w, { pane, terminal }])),
  }), { mode: 0o600 });
  fx.leadOver = { status: "idle", since: fx.now, gen: paneGen("term_lead2") };
  fx.now += 120_000;
  await q.tick();
  assert.equal(fx.prompts.length, 0);
});

test("a firstSeen-clocked lead (no since): closed at 119 999 ms, open at 120 000 ms", async () => {
  const fx = mk();
  stuck(fx);
  fx.leadOver = { since: undefined };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // t0: the clock starts, idle 0
  fx.now += 119_999;
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  fx.now += 1;
  await q.tick();
  assert.equal(notices(fx).length, 1);
});

test("no reason left: no screen read, no prompt", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.ns.list("s1", [`backend|sent:${id}`]);
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.screenCalls.length, 0);
  assert.equal(fx.prompts.length, 0);
});

// ---------------------------------------------------------------- batching, same-tick delivery

test("several workers in ONE line, ordered by QUEUE_WORKERS, all listed", async () => {
  const fx = mk();
  const ids = [stuck(fx, "s1", "tests", "c"), stuck(fx, "s1", "backend", "a")];
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
  assert.equal(notices(fx)[0]!.text, "[queue] backend: no done for a, idle 11 min; tests: no done for c, idle 11 min. Run herdr-queue list.");
  assert.deepEqual([fx.ns.isListed("s1", `backend|sent:${ids[1]}`), fx.ns.isListed("s1", `tests|sent:${ids[0]}`)], [true, true]);
  assert.equal(fx.audits[0]!.fields.kinds, "stuck");
});

test("a delivery and a notice candidate in one tick give ONE prompt (the GO); the next tick may notice", async () => {
  const fx = mk();
  stuck(fx); // backend stuck
  add(fx, "s1", "b", "frontend"); // frontend gets a delivery
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 1);
  assert.match(fx.prompts[0]!.text, /^GO b:/);
  assert.deepEqual(fx.screenCalls, [{ name: "s1", pane: "w1:p6", instance: "I1" }], "the delivery gate reads the worker's screen, not the lead's");
  assert.equal(fx.ns.lastAttempt("s1"), undefined);
  await q.tick();
  assert.equal(fx.prompts.length, 2);
  // frontend now has an unacked sent entry too (idle since long ago): both are stuck
  assert.equal(fx.prompts[1]!.text, "[queue] backend: no done for a, idle 11 min; frontend: no done for b, idle 11 min. Run herdr-queue list.");
});

// ---------------------------------------------------------------- an abandoned draft

test("abandoned draft: input at t, lead idle since t-5 min, now t+30 min -> nothing; input, status change, idle 120 s -> notice", async () => {
  const fx = mk();
  stuck(fx);
  const t = NOW0;
  fx.inputs.set("s1|w1:p1", t);
  fx.leadOver = { since: t - 5 * MIN };
  fx.now = t + 30 * MIN;
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(fx.prompts.length, 0);
  fx.leadOver = { status: "working", since: fx.now };
  fx.now += MIN;
  await q.tick();
  fx.leadOver = { status: "idle", since: fx.now };
  fx.now += 120_000;
  await q.tick();
  assert.equal(notices(fx).length, 1);
});

// ---------------------------------------------------------------- flaps and episodes

test("flaps: stuck is listed once; the worker working and idle again, a done by the lead, one undefined tree: no second line", async () => {
  const fx = mk();
  const id = stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(notices(fx).length, 1);
  for (const status of ["working", "idle"] as const) {
    fx.workerOver = { backend: { status, since: fx.now } };
    fx.now += 700_000; // past the 10-minute gap and the stuck threshold again
    await q.tick();
  }
  fx.trees.set("s1", undefined); // one failed tree read
  fx.now += 700_000;
  await q.tick();
  fx.trees.delete("s1");
  done(fx, "s1", "a"); // the lead runs done: the worker is now `free` under the SAME key
  fx.workerOver = {};
  fx.now += 700_000;
  await q.tick();
  assert.equal(notices(fx).filter((p) => !p.text.includes(" open (")).length, 1);
  assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), true);
});

test("a new last sent id is a new episode and is announced again after the gap", async () => {
  const fx = mk();
  stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  done(fx, "s1", "a");
  stuck(fx, "s1", "backend", "b");
  fx.now += 700_000;
  await q.tick();
  assert.equal(notices(fx).length, 2);
  // [lc109 r2 d] the remind line replaces the stuck line for the same worker
  assert.match(notices(fx)[1]!.text, /backend: 1 open \(b\), idle /);
  assert.doesNotMatch(notices(fx)[1]!.text, /no done for b/);
});

// ---------------------------------------------------------------- accounting

test("a definite refusal (blocked/not_found/bad_request) unlists, counts as an attempt, retries after the gap, result refused", async () => {
  for (const code of ["blocked", "not_found", "bad_request"]) {
    const fx = mk();
    const id = stuck(fx);
    fx.promptReject = new Error(code);
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), false, code);
    assert.equal(fx.ns.lastAttempt("s1"), NOW0);
    assert.equal(fx.audits[0]!.fields.result, "refused");
    await q.tick(); // same instant: the gap holds
    assert.equal(fx.prompts.length, 1);
    fx.promptReject = undefined;
    fx.now += 600_000;
    await q.tick();
    assert.equal(fx.prompts.length, 2, code);
    assert.equal(fx.audits[1]!.fields.result, "ok");
    assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), true);
  }
});

test("unconfirmed and failed keep the listing and count as an attempt; never retried", async () => {
  for (const [err, result] of [[new Error("unconfirmed"), "unconfirmed"], [new Error("something else"), "failed"], ["not an Error", "failed"]] as const) {
    const fx = mk();
    const id = stuck(fx);
    fx.promptReject = err;
    const q = createWorkerQueue(depsOf(fx));
    await q.tick();
    assert.equal(fx.audits[0]!.fields.result, result);
    assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), true);
    assert.equal(fx.ns.lastAttempt("s1"), NOW0);
    fx.now += 3_600_000;
    await q.tick();
    assert.equal(notices(fx).filter((p) => !p.text.includes(" open (")).length, 1);
  }
});

test("fitNotice throwing (forged data): nothing listed, no attempt, no prompt, audit result failed", async () => {
  const fx = mk();
  const id = stuck(fx);
  fx.workerOver = { backend: { since: -1e300 } }; // minutes is not a safe integer: noticeText refuses it
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(fx.prompts.length, 0);
  assert.equal(fx.ns.lastAttempt("s1"), NOW0); // the gap bounds the failure
  assert.equal(fx.ns.isListed("s1", `backend|sent:${id}`), false);
  assert.deepEqual(fx.audits, [{ event: "queue_notice", fields: { session: "s1", kinds: "stuck", result: "failed" } }]);
});

test("fitNotice throwing in two consecutive ticks: exactly ONE audit line (the gap)", async () => {
  const fx = mk();
  stuck(fx);
  fx.workerOver = { backend: { since: -1e300 } };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.now += 5_000;
  await q.tick();
  assert.equal(fx.audits.length, 1);
  assert.equal(fx.prompts.length, 0);
});

test("over-length: as many roles as fit are sent and listed, the rest follow after the gap", async () => {
  const names = ["a", "b", "c", "d"].map((c) => c.repeat(60));
  const fx = mk(["s1"], names);
  const ids = (["backend", "frontend", "tests", "debugger"] as const).map((w, i) => stuck(fx, "s1", w, names[i]!));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(notices(fx).length, 1);
  assert.ok(notices(fx)[0]!.text.length <= 400);
  assert.match(notices(fx)[0]!.text, /^\[queue\] backend: no done for a{60}, idle 11 min; frontend: no done for b{60}, idle 11 min; tests: no done for c{60}, idle 11 min\. Run herdr-queue list\.$/);
  assert.deepEqual(["backend", "frontend", "tests", "debugger"].map((w, i) => fx.ns.isListed("s1", `${w}|sent:${ids[i]}`)), [true, true, true, false]);
  for (let i = 0; i < 4 && !fx.ns.isListed("s1", `tests|open:${ids[2]}`); i++) {
    fx.now += 600_000;
    await q.tick();
    for (const n of notices(fx)) assert.ok(n.text.length <= 400);
  }
  assert.ok(notices(fx).some((n) => new RegExp(`tests: 1 open \\(c{60}\\)`).test(n.text)), notices(fx).map((n) => n.text).join(" || "));
  assert.equal(fx.ns.isListed("s1", `debugger|sent:${ids[3]}`), true);
  assert.equal(fx.ns.isListed("s1", `tests|open:${ids[2]}`), true);
});

test("audit: exactly session, kinds, result; result in the allowed set; no task, path or text", async () => {
  const fx = mk();
  stuck(fx);
  await createWorkerQueue(depsOf(fx)).tick();
  const a = fx.audits[0]!;
  assert.equal(a.event, "queue_notice");
  assert.deepEqual(Object.keys(a.fields).sort(), ["kinds", "result", "session"]);
  assert.ok(["ok", "unconfirmed", "failed", "refused"].includes(String(a.fields.result)));
  assert.doesNotMatch(JSON.stringify(a), /"a"|herdr-queue|\/|brief/);
});

test("an audit that throws does not break the tick", async () => {
  const fx = mk();
  stuck(fx);
  await createWorkerQueue(depsOf(fx, { audit: () => { throw new Error("audit down"); } })).tick();
  assert.equal(notices(fx).length, 1);
});

test("kinds are sorted unique names, comma-joined (stuck + blocked)", async () => {
  const fx = mk();
  stuck(fx);
  add(fx, "s1", "b", "frontend");
  rmSync(fx.projs["s1"]!.brief("b")); // frontend's head fails the recheck
  fx.workerOver = { frontend: { status: "working" } };
  fx.leadOver = { status: "working", since: NOW0 };
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // blocked clock starts; the lead is busy
  fx.now += 120_000;
  fx.leadOver = { status: "idle", since: NOW0 };
  await q.tick();
  assert.equal(notices(fx).length, 1);
  assert.equal(fx.audits.at(-1)!.fields.kinds, "blocked,stuck");
  assert.match(notices(fx)[0]!.text, /backend: no done for a, idle 13 min; frontend: next brief cannot be delivered\./);
});

// ---------------------------------------------------------------- concurrency, sessions, blips

test("two overlapping ticks give ONE prompt", async () => {
  const fx = mk();
  stuck(fx);
  let release!: () => void;
  fx.promptHold = new Promise<void>((r) => { release = r; });
  const q = createWorkerQueue(depsOf(fx));
  const a = q.tick();
  const b = q.tick();
  await new Promise((r) => setTimeout(r, 20));
  release();
  await Promise.all([a, b]);
  assert.equal(fx.prompts.length, 1);
});

test("two sessions never share state: each gets its own line and its own gap", async () => {
  const fx = mk(["s1", "s2"]);
  stuck(fx, "s1");
  stuck(fx, "s2");
  fx.inputs.set("s2|w1:p1", NOW0 - 1_000); // s2's owner typed: only s2 is closed
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.deepEqual(notices(fx).map((p) => p.name), ["s1"]);
  assert.equal(fx.ns.lastAttempt("s2"), undefined);
  fx.inputs.delete("s2|w1:p1");
  await q.tick(); // s1 is in its gap, s2 is open
  assert.deepEqual(notices(fx).map((p) => p.name), ["s1", "s2"]);
});

test("lastAttempt survives a not-running blip and is dropped for a vanished session", async () => {
  const fx = mk();
  stuck(fx);
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.states.set("s1", "stopped");
  fx.now += 1_000;
  await q.tick();
  assert.equal(fx.ns.lastAttempt("s1"), NOW0);
  fx.states.delete("s1");
  await q.tick();
  assert.equal(fx.ns.lastAttempt("s1"), undefined);
});

test("a throwing hub in one session (the g2 tree read) reaches the outer catch and never stops the next session", async () => {
  const fx = mk(["s1", "s2"]);
  stuck(fx, "s1");
  stuck(fx, "s2");
  const base = depsOf(fx);
  let calls = 0;
  const hub = { ...base.hub, tree: (name: string) => {
    if (name === "s1" && ++calls === 3) throw new Error("boom"); // the 3rd s1 read is g2, after the screen await
    return base.hub.tree(name);
  } };
  await createWorkerQueue({ ...base, hub }).tick();
  assert.ok(calls >= 3);
  assert.deepEqual(notices(fx).map((p) => p.name), ["s2"]);
});


// ---------------------------------------------------------------- [lc109] A1 reminder covers all open work

let aidSeq = 0;
const aid = (): string => (0xa0000000 + ++aidSeq).toString(16).padStart(8, "0");
const assignEvent = (fx: Fx, task: string, worker: string, o: { dir?: string; ts?: number; dependsOn?: string[]; id?: string } = {}): string => {
  const id = o.id ?? aid();
  const r = appendQueue(fx.qdir, "s1", {
    t: "assign", id, task, worker, from: "lead", by: "lead", kind: "task", title: "T",
    ...(o.dependsOn !== undefined ? { dependsOn: o.dependsOn } : {}),
    dir: o.dir ?? fx.projs["s1"]!.dir, ts: o.ts ?? NOW0 - 700_000,
  });
  assert.equal(r, "ok");
  return id;
};
const archFx = (): Fx => {
  const fx = mk();
  const p = fx.projs["s1"]!;
  writeFileSync(join(p.dir, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: p.dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead",
    roles: { architect: { pane: "w1:p9", terminal: "term_a" }, backend: { pane: "w1:p5", terminal: "term_b" } },
  }), { mode: 0o600 });
  const t = build(fx, "s1");
  t.panes["w1:p9"] = pane("w1:p9", "architect", "term_a");
  fx.trees.set("s1", t);
  return fx;
};
const archLine = (n = 1, task = "rev", mins = 11): string =>
  `[queue] architect: ${n} open (${task}), idle ${mins} min. Close finished work with herdr-queue done <task> --for <role>.`;

test("[lc109] assign-only read-only role with no record is reminded (no entries in the log)", async () => {
  const fx = archFx();
  assignEvent(fx, "rev", "architect");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
  assert.equal(notices(fx)[0]!.text, archLine());
});

test("[lc109] closed, dropped, other-project and queued work is not reminded", async () => {
  // closed
  let fx = archFx();
  assignEvent(fx, "rev", "architect");
  ok(appendQueue(fx.qdir, "s1", { t: "done", task: "rev", worker: "architect", by: "worker", ts: NOW0 - 1000 }));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 0, "closed");
  // queued (entry with a title, never sent) plus dropped unsent
  fx = archFx();
  const p = fx.projs["s1"]!;
  ok(appendQueue(fx.qdir, "s1", { t: "add", id: "b0000001", worker: "architect", brief: `${p.dir}/.herdr-team/briefs/a.md`, task: "a", dir: p.dir, by: "lead", ts: NOW0 - 700_000, title: "T" }));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 0, "queued");
  ok(appendQueue(fx.qdir, "s1", { t: "drop", id: "b0000001" }));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 0, "dropped");
  // other project dir is not the team dir
  fx = archFx();
  const other = join(p.dir, "..", "other");
  assignEvent(fx, "old", "architect", { dir: other, ts: NOW0 - 800_000 });
  assignEvent(fx, "new", "architect", { ts: NOW0 - 700_000 });
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
  assert.ok(notices(fx)[0]!.text.includes("1 open (new)"), notices(fx)[0]!.text);
  assert.ok(!notices(fx)[0]!.text.includes("old"));
});

test("[lc109] an open dependency is skipped; a role with a fresh declared wait is skipped", async () => {
  let fx = archFx();
  assignEvent(fx, "dep", "architect", { ts: NOW0 - 700_000, id: "a0000010" });
  assignEvent(fx, "blocked", "architect", { ts: NOW0 - 600_000, id: "a0000011", dependsOn: ["dep"] });
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1);
  assert.ok(notices(fx)[0]!.text.includes("1 open (dep)"), notices(fx)[0]!.text);
  assert.ok(!notices(fx)[0]!.text.includes("blocked"));
  // a fresh declared wait (younger than 30 min) skips the role
  fx = archFx();
  const p = fx.projs["s1"]!;
  assignEvent(fx, "rev", "architect");
  ok(appendQueue(fx.qdir, "s1", { t: "wait", worker: "architect", on: "x", text: "waiting", dir: p.dir, by: "lead", ts: NOW0 - 29 * MIN }));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 0, "fresh wait");
  // an old wait no longer skips
  ok(appendQueue(fx.qdir, "s1", { t: "resume", worker: "architect" }));
  ok(appendQueue(fx.qdir, "s1", { t: "wait", worker: "architect", on: "x", text: "waiting", dir: p.dir, by: "lead", ts: NOW0 - 31 * MIN }));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 1, "old wait");
});

test("[lc109] down also counts open assigns (assign-only role without a pane)", async () => {
  const fx = archFx();
  const t = fx.trees.get("s1")!;
  delete t.panes["w1:p9"];
  assignEvent(fx, "rev", "architect");
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  fx.now += 120_000;
  await q.tick();
  assert.equal(notices(fx).length, 1);
  assert.match(notices(fx)[0]!.text, /architect: not running or duplicated/);
});

test("[lc109] reminder repeats after 30, 60, 120, 240 min then stops", async () => {
  const fx = archFx();
  assignEvent(fx, "rev", "architect");
  const q = createWorkerQueue(depsOf(fx));
  const sentAt: number[] = [];
  fx.onPrompt = () => sentAt.push(fx.now);
  await q.tick();
  assert.equal(notices(fx).length, 1);
  for (const [before, at] of [[29, 30], [59, 60], [119, 120], [239, 240]] as const) {
    const n0 = notices(fx).length;
    fx.now += before * MIN;
    await q.tick();
    assert.equal(notices(fx).length, n0, `no prompt at ${before} min`);
    fx.now += MIN;
    await q.tick();
    assert.equal(notices(fx).length, n0 + 1, `prompt at ${at} min`);
  }
  assert.equal(sentAt.length, 5);
  fx.now += 600 * MIN;
  await q.tick();
  assert.equal(notices(fx).length, 5, "stopped after 240 min until the key changes");
});

test("[lc109] a new open id changes the key and resets the schedule", async () => {
  const fx = archFx();
  assignEvent(fx, "one", "architect", { id: "a0000020" });
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(notices(fx).length, 1);
  fx.now += 10 * MIN;
  assignEvent(fx, "two", "architect", { id: "a0000021", ts: NOW0 });
  await q.tick();
  assert.equal(notices(fx).length, 2, "a changed key sends without waiting for the old 30 min");
  assert.ok(notices(fx)[1]!.text.includes("2 open (one, two)"), notices(fx)[1]!.text);
  assert.ok(notices(fx)[1]!.text.includes("idle 21 min"), notices(fx)[1]!.text);
});

test("[lc109] 24 roles stay under 400 characters and all get their turn", async () => {
  const fx = mk();
  const p = fx.projs["s1"]!;
  const roles: Record<string, { pane: string; terminal: string }> = {};
  const t = build(fx, "s1");
  for (let i = 1; i <= 24; i++) {
    const w = `role${String(i).padStart(2, "0")}`;
    roles[w] = { pane: `w1:p${20 + i}`, terminal: `term_r${i}` };
    t.panes[`w1:p${20 + i}`] = pane(`w1:p${20 + i}`, w, `term_r${i}`);
    assignEvent(fx, `task${String(i).padStart(2, "0")}`, w, { ts: NOW0 - 700_000 });
  }
  writeFileSync(join(p.dir, ".herdr-team", "state.json"), JSON.stringify({
    session: "s1", dir: p.dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles,
  }), { mode: 0o600 });
  fx.trees.set("s1", t);
  const q = createWorkerQueue(depsOf(fx));
  const seen = new Set<string>();
  for (let i = 0; i < 6 && seen.size < 24; i++) {
    if (i > 0) fx.now += 10 * MIN;
    await q.tick();
  }
  for (const n of notices(fx)) {
    assert.ok(n.text.length <= 400, `length ${n.text.length}`);
    for (const m of n.text.matchAll(/role\d{2}:/g)) seen.add(m[0].slice(0, -1));
  }
  assert.equal(seen.size, 24, `all roles got a turn, saw ${seen.size}`);
});


test("[lc109 r2 a] closing a newer task does not restart an older row's reminder schedule", async () => {
  const fx = archFx();
  assignEvent(fx, "one", "architect", { id: "a0000020" });
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(notices(fx).length, 1);
  fx.now += 1 * MIN;
  assignEvent(fx, "two", "architect", { id: "a0000021", ts: fx.now });
  await q.tick(); // newest open is two, too young: no prompt, but one's key must stay relevant
  assert.equal(notices(fx).length, 1);
  fx.now += 1 * MIN;
  ok(appendQueue(fx.qdir, "s1", { t: "done", task: "two", worker: "architect", by: "worker", ts: fx.now }));
  fx.now = NOW0 + 11 * MIN;
  await q.tick();
  assert.equal(notices(fx).length, 1, "role idle 11 min, past the notice gap, but no reminder before one's own 30 min repeat");
  fx.now = NOW0 + 30 * MIN;
  await q.tick();
  assert.equal(notices(fx).length, 2, "one's own repeat time is unchanged");
  assert.ok(notices(fx)[1]!.text.includes("architect: 1 open (one)"), notices(fx)[1]!.text);
});

test("[lc109 r2 b] free survives an old open assign; only down counts it", async () => {
  const fx = archFx();
  const p = fx.projs["s1"]!;
  const id = "a0000031";
  ok(appendQueue(fx.qdir, "s1", {
    t: "add", id, worker: "architect", brief: p.brief("a"), task: "a", dir: p.dir, by: "lead", ts: NOW0 - 700_000, title: "T",
  }));
  sent(fx, "s1", id);
  assignEvent(fx, "old", "architect", { id: "a0000030" });
  fx.trees.get("s1")!.panes["w1:p9"] = pane("w1:p9", "architect", "term_a", { since: NOW0 - 2 * MIN });
  const q = createWorkerQueue(depsOf(fx));
  await q.tick(); // first tick: last brief still unacked, so the episode is not seeded
  assert.equal(notices(fx).length, 0);
  done(fx, "s1", "a", "architect");
  await q.tick();
  assert.equal(notices(fx).length, 1);
  assert.equal(notices(fx)[0]!.text, "[queue] architect: free, queue empty. Run herdr-queue list.");
});

test("[lc109 r2 c] due repeats share one line once the session's last reminder is 30 min old", async () => {
  const fx = archFx();
  assignEvent(fx, "rev", "architect", { id: "a0000040" });
  assignEvent(fx, "api", "backend", { id: "a0000041" });
  fx.trees.get("s1")!.panes["w1:p5"] = pane("w1:p5", "backend", "term_b", { since: NOW0 - 5 * MIN }); // idle 5 min at NOW0; 16 min at +11
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(notices(fx).length, 1, "only architect is idle enough at first");
  assert.ok(notices(fx)[0]!.text.includes("architect: 1 open (rev)"));
  fx.now = NOW0 + 11 * MIN;
  await q.tick();
  assert.equal(notices(fx).length, 2, "backend's first reminder");
  assert.ok(notices(fx)[1]!.text.includes("backend: 1 open (api)"));
  fx.now = NOW0 + 30 * MIN;
  await q.tick();
  assert.equal(notices(fx).length, 2, "architect's repeat waits: the session's last reminder is only 19 min old");
  fx.now = NOW0 + 41 * MIN;
  await q.tick();
  assert.equal(notices(fx).length, 3, "both due repeats arrive together in one line");
  assert.ok(notices(fx)[2]!.text.includes("architect: 1 open (rev)"), notices(fx)[2]!.text);
  assert.ok(notices(fx)[2]!.text.includes("backend: 1 open (api)"), notices(fx)[2]!.text);
});

test("[lc109 r2 e] unusable or other-project record gets no reminder from extra state.json roles", async () => {
  const member = (key: string): Member => ({
    key, name: `N ${key}`, avatar: "kit", role: "Dev", access: "write", model: "a/b", thinking: "low",
    prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 1,
  });
  const writeRec = (fx: Fx, dir: string, text: string): void => {
    const recDir = join(fx.root, "teams", "s1");
    mkdirSync(recDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(recDir, "record.json"), text, { mode: 0o600 });
  };
  // other project: a valid record whose dir is not the latest entry's project dir
  let fx = archFx();
  const p = fx.projs["s1"]!;
  assignEvent(fx, "rev", "architect");
  add(fx, "s1", "a", "backend"); // an entry names the project dir for readRecord
  const rec = {
    v: 1, session: "s1", dir: join(fx.root, "other-proj"), prefix: "team", rev: 1, order: ["backend"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, members: [member("backend")], former: [], history: [],
  } as unknown as TeamRecord;
  assert.notEqual(parseRecord(JSON.parse(JSON.stringify(rec))), null, "fixture record valid");
  writeRec(fx, p.dir, JSON.stringify(rec));
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 0, "other project record");
  // unusable record: corrupt JSON
  fx = archFx();
  assignEvent(fx, "rev", "architect");
  add(fx, "s1", "a", "backend");
  writeRec(fx, p.dir, "{corrupt");
  await createWorkerQueue(depsOf(fx)).tick();
  assert.equal(notices(fx).length, 0, "unusable record");
});
