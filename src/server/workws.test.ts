// lc98-w4e: the ws surface of the work messages (writes, reads, sub/unsub, limiters, ask answers).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, login, req, start, until, wsOpen, type Client, type Frame } from "./http-fixture.ts";
import type { WorkService } from "./workservice.ts";
import type { WorkClientMsg, WorkServerMsg } from "../shared/workproto.ts";
import type { ServerMsg } from "../shared/protocol.ts";

const OP = "0123456789abcdef";
const CREATE = {
  t: "assign.create", session: "shop", op: OP, title: "Ship it", text: "Do it",
  to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
};
const EMPTY_MISSIONS: WorkServerMsg = { t: "work.missions", session: "shop", missions: [], assignments: [] };

function fakeWorks(o: { known?: (s: string) => boolean; failRead?: boolean; failWrite?: boolean; leadPane?: string } = {}) {
  const calls = {
    writes: [] as { msg: WorkClientMsg; ctx?: { login?: string } }[],
    reads: [] as WorkClientMsg[],
    subs: [] as string[],
    unsubs: 0,
    decisions: [] as { session: string; ask: string; text: string; login?: string; pane?: string }[],
    closed: [] as { ask: string; text: string }[],
  };
  const subs = new Map<string, (m: Extract<WorkServerMsg, { t: "work.head" }>) => void>();
  const needsCbs = new Set<(m: Extract<ServerMsg, { t: "needs" }>) => void>();
  let needsSubs = 0;
  let needsUnsubs = 0;
  const w: WorkService = {
    known: (s) => (o.known ? o.known(s) : s === "shop"),
    requestFacts: () => undefined,
    read: async (msg) => {
      calls.reads.push(msg as WorkClientMsg);
      if (o.failRead) throw new Error("boom");
      return EMPTY_MISSIONS;
    },
    write: async (msg, ctx) => {
      calls.writes.push({ msg: msg as WorkClientMsg, ...(ctx !== undefined ? { ctx } : {}) });
      if (o.failWrite) throw new Error("boom");
      return { t: "work.result", op: (msg as { op: string }).op, ok: true };
    },
    handle: async () => undefined,
    subscribe: (session, cb) => {
      calls.subs.push(session);
      subs.set(session, cb);
      cb({ t: "work.head", session, rev: 1 });
      return () => { calls.unsubs++; subs.delete(session); };
    },
    rev: () => 1,
    bump: () => {},
    recordDecision: (session, ask, text, ctx) => {
      calls.decisions.push({
        session, ask, text,
        ...(ctx?.login !== undefined ? { login: ctx.login } : {}),
        ...(ctx?.pane !== undefined ? { pane: ctx.pane } : {}),
      });
      if (o.leadPane !== undefined && ctx?.pane !== o.leadPane) return false;
      calls.closed.push({ ask, text });
      return true;
    },
    decided: () => new Set<string>(),
    tick: () => {},
    assigns: () => undefined,
    briefCheck: () => undefined,
    artifactLookup: () => undefined,
    subscribeNeeds: (cb) => {
      needsSubs += 1;
      needsCbs.add(cb);
      cb({ t: "needs", sessions: [] });
      return () => { needsUnsubs += 1; needsCbs.delete(cb); };
    },
  };
  return { w, calls, subs, needsCbs, needsStats: () => ({ subs: needsSubs, unsubs: needsUnsubs }) };
}

const results = (c: Client): Frame[] => c.frames.filter((x) => x.t === "work.result");
const missions = (c: Client): Frame[] => c.frames.filter((x) => x.t === "work.missions");
const errOf = (c: Client, ref: string) => c.frames.find((x) => x.t === "error" && x.ref === ref);

test("[lc98-w4e] without a work service: writes answer work.result failed, reads/sub answer error failed; the connection stays usable", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(CREATE);
  const r = await c.waitFor((x) => x.t === "work.result");
  assert.deepEqual(r, { t: "work.result", op: OP, ok: false, code: "failed" });
  c.send({ t: "work.missions", session: "shop" });
  await c.waitFor((x) => x.t === "error" && x.ref === "work.missions");
  assert.equal(errOf(c, "work.missions")!.code, "failed");
  c.send({ t: "work.sub", session: "shop" });
  await c.waitFor((x) => x.t === "error" && x.ref === "work.sub");
  assert.equal(errOf(c, "work.sub")!.code, "failed");
  // another surface still answers on the same connection
  c.send({ t: "budget.get" });
  // no budget dep is injected by default? use list.sub instead
  c.send({ t: "list.sub" });
  await c.waitFor((x) => x.t === "list");
});

test("[lc98-w4e] with a work service: reads answer, sub gets an immediate head, a second sub replaces, unsub stops heads", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  c.send({ t: "work.missions", session: "shop" });
  const ans = await c.waitFor((x) => x.t === "work.missions");
  assert.deepEqual(ans, EMPTY_MISSIONS);
  assert.equal(fx.calls.reads.length, 1);

  c.send({ t: "work.sub", session: "shop" });
  await c.waitFor((x) => x.t === "work.head" && x.rev === 1);
  assert.deepEqual(fx.calls.subs, ["shop"]);
  const headCount = () => c.frames.filter((x) => x.t === "work.head").length;
  assert.equal(headCount(), 1, "the immediate head");
  fx.subs.get("shop")!({ t: "work.head", session: "shop", rev: 2 });
  await until(() => headCount() === 2, "bumped head arrives");
  assert.equal(c.frames.filter((x) => x.t === "work.head").at(-1)!.rev, 2);
  // a second sub replaces the first
  c.send({ t: "work.sub", session: "shop" });
  await until(() => headCount() === 3, "replacement immediate head");
  assert.equal(fx.calls.unsubs, 1);
  // a bumped head from the old (unsubscribed) callback is not sent; new callback is
  fx.subs.get("shop")!({ t: "work.head", session: "shop", rev: 3 });
  await until(() => headCount() === 4, "new head");
  c.send({ t: "work.unsub", session: "shop" });
  await until(() => fx.calls.unsubs === 2, "unsub");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(headCount(), 4, "no head after unsub");

  c.send({ t: "work.sub", session: "ghost" });
  await c.waitFor((x) => x.t === "error" && x.ref === "work.sub" && x.code === "not_found");
  assert.deepEqual(fx.calls.subs, ["shop", "shop"], "unknown session was never subscribed");
});

test("[lc98-w4e] writes reach the service with the login fingerprint; a read failure is error failed; throwing write is work.result failed", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  c.send(CREATE);
  const r = await c.waitFor((x) => x.t === "work.result");
  assert.deepEqual(r, { t: "work.result", op: OP, ok: true });
  assert.equal(fx.calls.writes.length, 1);
  assert.equal(fx.calls.writes[0]!.msg.t, "assign.create");
  assert.equal(typeof fx.calls.writes[0]!.ctx!.login, "string");
  assert.ok(fx.calls.writes[0]!.ctx!.login!.length > 0);

  // malformed write is refused by the protocol parser before the handler
  c.send({ ...CREATE, extra: 1 });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(fx.calls.writes.length, 1);

  const fx2 = fakeWorks({ failRead: true, failWrite: true });
  const f2 = await start({ works: fx2.w });
  const c2 = await wsOpen(f2);
  c2.send({ t: "work.missions", session: "shop" });
  await c2.waitFor((x) => x.t === "error" && x.ref === "work.missions");
  assert.equal(errOf(c2, "work.missions")!.code, "failed");
  c2.send({ ...CREATE, op: "1111222233334444" });
  const rr = await c2.waitFor((x) => x.t === "work.result");
  assert.deepEqual(rr, { t: "work.result", op: "1111222233334444", ok: false, code: "failed" });
});

test("[lc98-w4e] write limiter: 2 per second per login (third answers rate), shared across connections; a new second allows again", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const cookie = cookieOf(await login(f));
  const c1 = await wsOpen(f, { cookie });
  const c2 = await wsOpen(f, { cookie });
  c1.send(CREATE);
  await c1.waitFor((x) => x.t === "work.result" && x.ok === true);
  c1.send({ ...CREATE, op: "1111222233334444" });
  await until(() => results(c1).length === 2, "two writes accepted");
  // a different connection of the same login is over the shared per-login budget
  c2.send({ ...CREATE, op: "2222333344445555" });
  const rate = await c2.waitFor((x) => x.t === "work.result");
  assert.deepEqual(rate, { t: "work.result", op: "2222333344445555", ok: false, code: "rate" });
  assert.equal(fx.calls.writes.length, 2, "the rate-limited write never reached the service");
  f.clock.t += 1000;
  c2.send({ ...CREATE, op: "3333444455556666" });
  await until(() => results(c2).some((x) => x.op === "3333444455556666" && x.ok === true), "after the window a write is accepted");
});

test("[lc98-w4e] read limiter: 8 reads per second per connection, 9th answers error limit with the read name; a new second resets", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  for (let i = 0; i < 8; i++) c.send({ t: "work.missions", session: "shop" });
  await until(() => missions(c).length === 8, "eight read answers");
  c.send({ t: "work.members", session: "shop" });
  await c.waitFor((x) => x.t === "error" && x.ref === "work.members" && x.code === "limit");
  assert.equal(fx.calls.reads.length, 8, "the 9th did not reach the service");
  f.clock.t += 1000;
  c.send({ t: "work.missions", session: "shop" });
  await until(() => missions(c).length === 9, "after a second reads work again");
});

test("[lc98-w4e] pane.prompt with ask records the decision only after a successful send; no text in the audit line", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  const ask = "abcdef12";
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Option A", ask });
  await c.waitFor((x) => x.t === "prompt.result");
  await until(() => fx.calls.decisions.length === 1, "decision recorded");
  assert.equal(fx.calls.decisions[0]!.session, "webui-test-1");
  assert.equal(fx.calls.decisions[0]!.ask, ask);
  assert.equal(fx.calls.decisions[0]!.text, "Option A");
  assert.equal(fx.calls.decisions[0]!.pane, "w1:p1", "the pane travels to recordDecision");
  assert.equal(typeof fx.calls.decisions[0]!.login, "string");
  const lines = f.auditLines.filter((l) => l.includes("prompt_sent"));
  assert.ok(lines.length >= 1);
  assert.equal(lines.some((l) => l.includes("Option A")), false, "the text never reaches the audit");
  // without ask nothing is recorded
  f.clock.t += 2000;
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Plain" });
  await until(() => c.frames.filter((x) => x.t === "prompt.result").length === 2, "second prompt");
  assert.equal(fx.calls.decisions.length, 1);
  // a failed send records nothing
  f.clock.t += 2000;
  f.hubF.promptOutcome = "bad_request";
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Will fail", ask: "11112222" });
  await c.waitFor((x) => x.t === "error" && typeof x.ref === "string" && x.ref.startsWith("prompt"));
  assert.equal(fx.calls.decisions.length, 1, "no decision when the prompt failed");
});

test("[lc113-a1] pane.prompt records each line-anchored answer and closes only the ids it names", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Answer to t1 (aaaaaaaa): First\nAnswer to t2 (bbbbbbbb): Second" });
  await c.waitFor((x) => x.t === "prompt.result");
  await until(() => fx.calls.decisions.length === 2, "two decisions recorded");
  assert.deepEqual(fx.calls.decisions.map((d) => [d.ask, d.text, d.pane]), [
    ["aaaaaaaa", "First", "w1:p1"],
    ["bbbbbbbb", "Second", "w1:p1"],
  ]);
  // one answer in the text closes only that one question
  f.clock.t += 2000;
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Answer to t1 (aaaaaaaa): Because" });
  await until(() => fx.calls.decisions.length === 3, "the single answer recorded");
  assert.equal(fx.calls.decisions[2]!.ask, "aaaaaaaa");
  assert.equal(fx.calls.decisions[2]!.text, "Because");
  // a 201+ character answer still reaches recordDecision (clipped there)
  f.clock.t += 2000;
  const long = "x".repeat(201);
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: `Answer to t1 (aaaaaaaa): ${long}` });
  await until(() => fx.calls.decisions.length === 4, "the long answer recorded");
  assert.equal(fx.calls.decisions[3]!.ask, "aaaaaaaa");
  assert.equal(fx.calls.decisions[3]!.text, long);
  // the legacy ask field is recorded only when the text did not name it
  f.clock.t += 2000;
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Answer to t1 (aaaaaaaa): Same", ask: "aaaaaaaa" });
  await until(() => fx.calls.decisions.length === 5, "one decision, not two");
  assert.equal(fx.calls.decisions[4]!.ask, "aaaaaaaa");
  assert.equal(fx.calls.decisions[4]!.text, "Same");
});

test("[lc113-a1] a refused, failed or unconfirmed prompt records nothing", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  f.hubF.promptGateResult = { ok: false, code: "not_found", why: "gone" };
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "Answer to t1 (aaaaaaaa): yes" });
  await c.waitFor((x) => x.t === "error" && typeof x.ref === "string" && x.ref.startsWith("prompt"));
  assert.equal(fx.calls.decisions.length, 0, "refused prompt records nothing");
  f.hubF.promptGateResult = undefined;
  f.clock.t += 2000;
  for (const outcome of ["failed", "unconfirmed"] as const) {
    f.hubF.promptOutcome = outcome;
    c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: `Answer to t1 (aaaaaaaa): ${outcome}` });
    await c.waitFor((x) => x.t === "error" && x.code === outcome);
    assert.equal(fx.calls.decisions.length, 0, `${outcome} prompt records nothing`);
    f.clock.t += 2000;
  }
  assert.equal(fx.calls.decisions.length, 0, "both questions stay open");
});

test("[lc113-a1] a prompt to a worker pane closes nothing", async () => {
  const fx = fakeWorks({ leadPane: "w1:p1" });
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p2", instance: "inst-1", gen: "0a1b2c3d", text: "Answer to t1 (aaaaaaaa): yes" });
  await c.waitFor((x) => x.t === "prompt.result");
  await until(() => fx.calls.decisions.length === 1, "recordDecision called with the worker pane");
  assert.equal(fx.calls.decisions[0]!.pane, "w1:p2");
  assert.equal(fx.calls.closed.length, 0, "the worker pane closes no question");
});

// ---------------------------------------------------------------- [lc130-n] needs push over ws

test("[lc130-n] needs.sub without a work service answers error failed and the connection stays usable", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "needs.sub" });
  await c.waitFor((x) => x.t === "error" && x.ref === "needs.sub");
  assert.equal(errOf(c, "needs.sub")!.code, "failed");
  c.send({ t: "list.sub" });
  await c.waitFor((x) => x.t === "list");
});

test("[lc130-n] needs.sub: immediate answer, one subscription per connection (re-sub replaces), pushes from the service arrive, close and logout-all remove it", async () => {
  const fx = fakeWorks();
  const f = await start({ works: fx.w });
  const c = await wsOpen(f);
  c.send({ t: "needs.sub" });
  await c.waitFor((x) => x.t === "needs");
  assert.equal(fx.needsStats().subs, 1);
  assert.equal(fx.needsCbs.size, 1);
  const needsCount = () => c.frames.filter((x) => x.t === "needs").length;
  assert.equal(needsCount(), 1, "the immediate answer");
  // a push from the service reaches the subscribed socket
  const cb = [...fx.needsCbs][0]!;
  cb({ t: "needs", sessions: [{ session: "shop", state: "ok", asks: 1, results: 0, askSince: 5 }] });
  await until(() => needsCount() === 2, "push arrives");
  assert.equal((c.frames.filter((x) => x.t === "needs").at(-1)!.sessions as unknown[]).length, 1);
  // a re-sub replaces the old subscription: the old callback no longer sends
  c.send({ t: "needs.sub" });
  await until(() => needsCount() === 3, "replacement immediate answer");
  assert.equal(fx.needsStats().unsubs, 1);
  assert.equal(fx.needsCbs.size, 1);
  assert.equal(fx.needsCbs.has(cb), false, "the replaced callback is unsubscribed");
  const nextCb = [...fx.needsCbs][0]!;
  nextCb({ t: "needs", sessions: [] });
  await until(() => needsCount() === 4, "the new callback still sends");
  // malformed needs.sub (extra key) is refused by the parser and changes nothing
  c.send({ t: "needs.sub", session: "shop" });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(fx.needsStats().subs, 2, "malformed message never reached the handler");

  // connection close removes the subscription
  const c2 = await wsOpen(f);
  c2.send({ t: "needs.sub" });
  await c2.waitFor((x) => x.t === "needs");
  assert.equal(fx.needsStats().subs, 3);
  assert.equal(fx.needsCbs.size, 2);
  c2.ws.close();
  await until(() => fx.needsStats().unsubs === 2, "close path unsubscribes");
  assert.equal(fx.needsCbs.size, 1);
  // logout-all kill path removes it too
  const cookie = cookieOf(await login(f));
  await req(f, "POST", "/api/logout-all", { cookie });
  await until(() => fx.needsStats().unsubs === 3, "kill path unsubscribes");
  assert.equal(fx.needsCbs.size, 0);
});
