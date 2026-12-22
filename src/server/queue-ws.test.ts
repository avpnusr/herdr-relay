// lc59 Q6: the queue.get ws surface: the ask answers ONE queue frame { t, session, ...answer }
// under its OWN 4/s window (never shared with budget.get); a malformed queue.get is
// attributable (ref: "queue.get"); a server without the dep stays silent and usable; a
// throwing dep answers nothing and never crashes the connection.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Client, type Frame } from "./http-fixture.ts";
import { parseQueueAnswer, type QueueAnswer } from "../shared/queueview.ts";
import type { BudgetAnswer } from "../shared/budgets.ts";
import { tmpDir } from "./testtmp.ts";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createQueueView } from "./queueview.ts";
import { encodeQueueEvent } from "../shared/queue.ts";
import { paneGen } from "./hub.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const fakeAnswer = (): QueueAnswer => ({
  state: "ok", holdAll: false, skipped: 0,
  workers: [{
    worker: "backend", held: false, pane: "ok", status: "idle", relaunched: false,
    queued: [], queuedCount: 0, doneCount: 0, done: [],
  }],
});

const fakeBudget = (): BudgetAnswer => ({ month: "2026-12", reading: false, partial: false, rows: [] });

const isQueue = (x: Frame) => x.t === "queue";
const isQueueLimit = (x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "queue.get";
const isBudget = (x: Frame) => x.t === "budget";
const queueFrames = (c: Client): Frame[] => c.frames.filter(isQueue);

const askQueueN = async (c: Client, n: number): Promise<void> => {
  const before = c.frames.length;
  for (let i = 0; i < n; i++) c.send({ t: "queue.get", session: "alpha" });
  await until(() => c.frames.slice(before).filter(isQueue).length >= n, `the ${n} queue.get answers`);
};

test("queue.get answers { t: queue, session, ...answer }; the body passes parseQueueAnswer", async () => {
  const seen: string[] = [];
  const f = await start({ queue: (session) => { seen.push(session); return fakeAnswer(); } });
  const c = await wsOpen(f);
  c.send({ t: "queue.get", session: "alpha" });
  await until(() => queueFrames(c).length >= 1, "the queue answer");
  const frame = queueFrames(c)[0]!;
  assert.equal(frame.t, "queue");
  assert.equal(frame.session, "alpha");
  assert.deepEqual(seen, ["alpha"], "the dep received the session name");
  const { t, session, ...answer } = frame;
  assert.equal(t, "queue");
  assert.equal(session, "alpha");
  assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(answer))), answer, "the body is a valid QueueAnswer");
  assert.deepEqual(answer, fakeAnswer(), "the dep's answer arrives untouched");
});

test("the answer carries the session name of THAT ask", async () => {
  const f = await start({ queue: (session) => ({ ...fakeAnswer(), skipped: session === "beta" ? 7 : 0 }) });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "queue.get", session: "beta" });
  await until(() => c.frames.slice(before).filter(isQueue).length >= 1, "the beta answer");
  const frame = queueFrames(c)[0]!;
  assert.equal(frame.session, "beta");
  assert.equal(frame.skipped, 7);
});

test("no queue dep answers nothing; the same connection still serves budget.get", async () => {
  const f = await start({ budget: async () => fakeBudget() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "queue.get", session: "alpha" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.slice(before).length, 0, "silent: the surface is off");
  c.send({ t: "budget.get" });
  await until(() => c.frames.slice(before).some(isBudget), "budget.get still answers on the same connection");
});

test("a throwing queue dep answers nothing and the next ask on the same connection answers", async () => {
  let calls = 0;
  const f = await start({ queue: (session) => { calls++; if (calls === 1) throw new Error("boom"); return fakeAnswer(); }, budget: async () => fakeBudget() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "queue.get", session: "alpha" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.slice(before).length, 0, "the throw answers nothing");
  c.send({ t: "queue.get", session: "alpha" }); // the next queue ask answers
  await until(() => c.frames.slice(before).filter(isQueue).length >= 1, "the next queue ask answers");
  assert.equal(queueFrames(c)[0]!.session, "alpha");
  // and the connection still serves another surface
  c.send({ t: "budget.get" });
  await until(() => c.frames.slice(before).some(isBudget), "budget.get still answers");
});

test("5th queue.get within one second gets the limit error with ref queue.get; budget.get is unaffected", async () => {
  const f = await start({
    queue: () => fakeAnswer(),
    budget: async () => fakeBudget(),
  });
  const c = await wsOpen(f);
  await askQueueN(c, 4);
  const before = c.frames.length;
  c.send({ t: "queue.get", session: "alpha" });
  await until(() => c.frames.slice(before).some(isQueueLimit), "the limit error for the 5th ask");
  assert.equal(c.frames.filter(isQueueLimit).length, 1);
  c.send({ t: "queue.get", session: "alpha" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.filter(isQueueLimit).length, 1, "the limit error is sent once per window");
  // positive control: the budget window is untouched by the queue asks
  const bBefore = c.frames.length;
  c.send({ t: "budget.get" });
  await until(() => c.frames.slice(bBefore).some(isBudget), "budget.get still answers after the queue window is full");
});

test("four budget.get do not use up the queue window (the queue window is its OWN)", async () => {
  const f = await start({ queue: () => fakeAnswer(), budget: async () => fakeBudget() });
  const c = await wsOpen(f);
  const bBefore = c.frames.length;
  for (let i = 0; i < 4; i++) c.send({ t: "budget.get" });
  await until(() => c.frames.slice(bBefore).filter(isBudget).length >= 4, "the 4 budget answers");
  await askQueueN(c, 4);
  assert.equal(c.frames.filter(isQueueLimit).length, 0, "the 4 queue asks are all allowed");
});

test("malformed queue.get asks are refused with ref queue.get", async () => {
  const f = await start({ queue: () => fakeAnswer() });
  const c = await wsOpen(f);
  for (const raw of [
    { t: "queue.get", session: "alpha", x: 1 },
    { t: "queue.get", session: "../x" },
    { t: "queue.get" },
  ]) {
    const before = c.frames.length;
    c.send(raw as never);
    await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the attributable error");
    const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
    assert.deepEqual(e, { t: "error", code: "bad_request", ref: "queue.get" }, JSON.stringify(raw));
  }
  await askQueueN(c, 1); // the clean ask still answers afterwards
});

test("a queue.getx stays a bare bad_request (no ref)", async () => {
  const f = await start({ queue: () => fakeAnswer() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "queue.getx", x: 1 } as never);
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the plain bad_request");
  const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref?: string };
  assert.ok(e.ref === undefined, `queue.getx is not remapped: got ref ${e.ref ?? "none"}`);
});

test("the answer goes through send: a connection closed before the answer is a no-op", async () => {
  let calls = 0;
  const f = await start({ queue: () => { if (++calls === 1) f.server.closeWebSockets(); return fakeAnswer(); } });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "queue.get", session: "alpha" }); // the dep closes the connection mid-ask, then returns the answer
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls, 1);
  assert.equal(c.frames.slice(before).filter(isQueue).length, 0, "no answer reaches the closed connection");
  // the server never threw: a fresh connection answers
  const c2 = await wsOpen(f);
  const b2 = c2.frames.length;
  c2.send({ t: "queue.get", session: "alpha" });
  await until(() => c2.frames.slice(b2).filter(isQueue).length >= 1, "a fresh connection answers");
});

test("[lc67] queue.get with the real queue view carries assignments, parses, and leaks no dir/home path", async () => {
  const root = realpathSync(tmpDir("qw-assign-"));
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const session = "webui-test-1";
  const fixtureDir = "/home/example/proj";
  const log = encodeQueueEvent({ t: "assign", id: "0a000001", task: "t1", worker: "backend", from: "lead", by: "lead",
    kind: "task", title: "Task", dir: fixtureDir, ts: 1000 });
  writeFileSync(join(qdir, `${session}.jsonl`), log, { mode: 0o600 });
  try {
    const view = createQueueView({
      dir: qdir, isContainer: () => false, uid: process.getuid?.() ?? 0,
      hub: { sessions: () => [{ name: session, state: "running" }], tree: (n) => (n === session ? { name: session, instance: "I1", workspaces: [], panes: {} } : undefined) },
    });
    const f = await start({ queue: view });
    const c = await wsOpen(f);
    c.send({ t: "queue.get", session });
    await until(() => queueFrames(c).length >= 1, "the queue frame with assignments");
    const frame = queueFrames(c)[0]!;
    assert.equal(frame.t, "queue");
    assert.equal(frame.session, session);
    const { t: _t, session: _s, ...answer } = frame;
    assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(answer))), answer);
    assert.equal((answer as { assignments?: unknown[] }).assignments?.length, 1);
    const text = JSON.stringify(frame);
    assert.equal(text.includes('"dir"'), false);
    assert.equal(text.includes(fixtureDir), false);
    assert.equal(text.includes("/home"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("[lc67 p5] queue.get with a real ask log carries asks, parses, and leaks no path/pane/terminal", async () => {
  const root = realpathSync(tmpDir("qw-ask-"));
  const qdir = join(root, "queue");
  mkdirSync(qdir, { mode: 0o700 });
  const session = "webui-test-1";
  const proj = join(root, "proj");
  mkdirSync(join(proj, ".herdr-team"), { recursive: true, mode: 0o700 });
  const dir = realpathSync(proj);
  const NOW = 1_766_000_000_000;
  writeFileSync(join(dir, ".herdr-team", "state.json"), JSON.stringify({
    session, dir, prefix: "team", lead_pane: "w1:p1", lead_terminal: "term_lead", roles: {},
  }), { mode: 0o600 });
  const log = encodeQueueEvent({
    t: "ask", id: "0a000002", text: "Decisions needed?", options: ["Take A", "Take B"], task: "t1", dir, ts: NOW - 1000,
  });
  writeFileSync(join(qdir, `${session}.jsonl`), log, { mode: 0o600 });
  const pane: PaneNode = {
    paneId: "w1:p1", tabId: "t", workspaceId: "ws", agent: "pi", status: "idle",
    gen: paneGen("term_lead"), since: NOW - 120_000, cwd: "/x", title: "w1:p1",
  };
  const tree: SessionTree = { name: session, instance: "I1", workspaces: [], panes: { "w1:p1": pane } };
  try {
    const view = createQueueView({
      dir: qdir, isContainer: () => false, uid: process.getuid?.() ?? 0, now: () => NOW,
      hub: { sessions: () => [{ name: session, state: "running" }], tree: (n) => (n === session ? tree : undefined) },
    });
    const f = await start({ queue: view });
    const c = await wsOpen(f);
    c.send({ t: "queue.get", session });
    await until(() => queueFrames(c).length >= 1, "the queue frame with asks");
    const frame = queueFrames(c)[0]!;
    assert.equal(frame.t, "queue");
    assert.equal(frame.session, session);
    const { t: _t, session: _s, ...answer } = frame;
    assert.deepEqual(parseQueueAnswer(JSON.parse(JSON.stringify(answer))), answer);
    assert.deepEqual((answer as { asks?: unknown[] }).asks, [{
      id: "0a000002", text: "Decisions needed?", options: ["Take A", "Take B"], task: "t1", since: NOW - 1000,
    }]);
    const text = JSON.stringify(frame);
    assert.equal(text.includes('"dir"'), false);
    assert.equal(text.includes(dir), false);
    assert.equal(text.includes("w1:p"), false);
    assert.equal(text.includes("term_"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
