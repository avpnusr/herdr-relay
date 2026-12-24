// lc58 N3b: the lead notice send: every gate of D3 on its own, batching, accounting and the audit. Fake hub, fake input log,
// ONE fake clock. The real home and herdr are never touched.
import { tmpDir } from "./testtmp.ts";
import { addEntry, appendQueue, ensureQueueDir } from "./queuefile.ts";
import { createWorkerQueue, type QueueHub, type WorkerQueueDeps } from "./workerqueue.ts";
import { createNoticeState } from "./noticestate.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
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
  assert.equal(fx.prompts.length, 1);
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
  assert.match(notices(fx)[1]!.text, /no done for b/);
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
    assert.equal(fx.prompts.length, 1);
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

test("over-length: only the first worker's items are sent and listed, the rest follow after the gap", async () => {
  const names = ["a", "b", "c", "d"].map((c) => c.repeat(60));
  const fx = mk(["s1"], names);
  const ids = (["backend", "frontend", "tests", "debugger"] as const).map((w, i) => stuck(fx, "s1", w, names[i]!));
  const q = createWorkerQueue(depsOf(fx));
  await q.tick();
  assert.equal(notices(fx).length, 1);
  assert.ok(notices(fx)[0]!.text.length <= 400);
  assert.match(notices(fx)[0]!.text, /^\[queue\] backend: no done for a{60}, idle 11 min\. Run herdr-queue list\.$/);
  assert.deepEqual(["backend", "frontend", "tests", "debugger"].map((w, i) => fx.ns.isListed("s1", `${w}|sent:${ids[i]}`)), [true, false, false, false]);
  fx.now += 600_000;
  await q.tick();
  assert.equal(notices(fx).length, 2);
  assert.match(notices(fx)[1]!.text, /^\[queue\] frontend: .*; tests: .*; debugger: /);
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
