// [lc90-t5b] the browser wire for switching a running agent's model (fake link service, no real sockets).
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, nap, type F, type Frame } from "./http-fixture.ts";
import type { ModelLinkService, ModelSetEvent, ModelGetResult } from "./modellink.ts";
import type { ModelList } from "../shared/models.ts";
import type { LinkRef } from "../shared/modellink.ts";

const S = "webui-test-1", P = "w1:p1", I = "inst-1", GEN = "0123abcd";
const TARGET = { session: S, pane: P, instance: I, gen: GEN };
const REF: LinkRef = { provider: "LocalAI", model: "llama-3" };
const TO: LinkRef = { provider: "claude-bridge", model: "claude-opus-5-5" };
const LIST: ModelList = Object.freeze({
  providers: Object.freeze([{ p: "LocalAI", name: "LocalAI", n: 1 }]),
  models: Object.freeze([{ p: "LocalAI", id: "llama-3", name: "Llama 3" }]),
});
const STATE = { link: "0123456789abcdef0123456789abcdef", session: "/s.jsonl", current: REF, thinking: "off" as const, busy: false, tokens: 10, list: LIST };

const auditEvents = (f: F, event: string) => f.auditLines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((x) => x.event === event);

function fakeLink(over: Partial<ModelLinkService> = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const svc: ModelLinkService = {
    get: async (fp, t) => { calls.push(["get", fp, t]); return over.get ? over.get(fp, t) : ({ ok: true, state: STATE } as ModelGetResult); },
    set: async (input, cb) => {
      calls.push(["set", input, cb.fp]);
      if (over.set) return over.set(input, cb);
      cb.onEvent({ kind: "applied", id: input.id, current: input.to, thinking: "medium" });
    },
    cancel: async (input, fp) => { calls.push(["cancel", input, fp]); return over.cancel ? over.cancel(input, fp) : "cancelled"; },
    pendingOf: over.pendingOf ?? (() => undefined),
    close: over.close ?? (() => {}),
  };
  return { calls, svc };
}

test("[lc90-t5b] model.get answers model.state with the list and any pending; get failures are not audited", async () => {
  const pending = { id: "r1", to: TO, when: "settled" as const, at: 1234 };
  const link2 = fakeLink({ get: async () => ({ ok: true, state: STATE, pending }) });
  const f = await start({ modelLink: link2.svc });
  const c = await wsOpen(f);
  c.send({ t: "model.get", ...TARGET });
  const fr = await c.waitFor((x: Frame) => x.t === "model.state");
  assert.deepEqual(fr, {
    t: "model.state", session: S, pane: P, current: REF, thinking: "off", busy: false, tokens: 10,
    pending, providers: LIST.providers, models: LIST.models,
  });
  const c2 = await wsOpen(f);
  c2.send({ t: "model.get", ...TARGET });
  const fr2 = await c2.waitFor((x: Frame) => x.t === "model.state");
  assert.deepEqual(fr2.pending, pending, "another login sees the pending switch");

  // a gate failure answers model.failed op get with the closed code; get is not audited
  const failF = await start({ modelLink: fakeLink({ get: async () => ({ ok: false, code: "not_loaded" }) }).svc });
  const cf = await wsOpen(failF);
  cf.send({ t: "model.get", ...TARGET });
  assert.deepEqual(await cf.waitFor((x: Frame) => x.t === "model.failed"), { t: "model.failed", session: S, pane: P, op: "get", code: "not_loaded" });
  assert.equal(auditEvents(failF, "model_switch").length, 0, "get failures are not audited");
});

test("[lc90-t5b] model.set forwards the exact request; pending then applied; audit without raw text and to=other for a bad shape", async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const link = fakeLink({
    set: async (input, cb) => {
      cb.onEvent({ kind: "pending", id: input.id, to: input.to, when: "settled", at: 555 });
      await hold;
      cb.onEvent({ kind: "applied", id: input.id, current: input.to, thinking: "high" });
    },
  });
  const f = await start({ modelLink: link.svc });
  const c = await wsOpen(f);
  c.send({ t: "model.set", ...TARGET, id: "r1", from: REF, to: TO, when: "settled" });
  const p = await c.waitFor((x: Frame) => x.t === "model.pending");
  assert.deepEqual(p, { t: "model.pending", session: S, pane: P, id: "r1", to: TO, when: "settled", at: 555 });
  release();
  const a = await c.waitFor((x: Frame) => x.t === "model.applied");
  assert.deepEqual(a, { t: "model.applied", session: S, pane: P, id: "r1", current: TO, thinking: "high" });
  const call = link.calls.find((x) => x[0] === "set");
  assert.ok(call);
  assert.deepEqual(call[1], { ...TARGET, id: "r1", from: REF, to: TO, when: "settled" });
  assert.equal(typeof call[2], "string");
  const lines = auditEvents(f, "model_switch");
  assert.deepEqual(lines.map((l) => l.result), ["pending", "ok"]);
  assert.ok(lines.every((l) => l.to === "claude-bridge/claude-opus-5-5" && l.when === "settled" && l.session === S && l.pane === P));
  assert.equal(JSON.stringify(lines).includes("Llama 3"), false, "no raw list text in audit");

  // a target that fails TEAM_MODEL_RE is logged as "other", never raw
  const weird = { provider: "LocalAI", model: "x".repeat(160) };
  const f2 = await start({ modelLink: link.svc });
  const c2 = await wsOpen(f2);
  c2.send({ t: "model.set", ...TARGET, id: "r2", from: REF, to: weird, when: "now" });
  await c2.waitFor((x: Frame) => x.t === "model.pending" || x.t === "model.applied" || x.t === "model.failed");
  const l2 = auditEvents(f2, "model_switch");
  assert.equal(l2[0]!.to, "other");
});

test("[lc90-t5b] model.set refusal from the link carries the closed code; malformed model.* is bad_request with the pane ref", async () => {
  const link = fakeLink({ set: async (input, cb) => cb.onEvent({ kind: "failed", id: input.id, code: "changed", current: TO }) });
  const f = await start({ modelLink: link.svc });
  const c = await wsOpen(f);
  c.send({ t: "model.set", ...TARGET, id: "r1", from: REF, to: TO, when: "now" });
  assert.deepEqual(await c.waitFor((x: Frame) => x.t === "model.failed"), {
    t: "model.failed", session: S, pane: P, op: "set", id: "r1", code: "changed", current: TO,
  });
  assert.equal(auditEvents(f, "model_switch")[0]!.result, "changed");
  c.send({ t: "model.set", ...TARGET, id: "bad id", from: REF, to: TO, when: "now" });
  assert.deepEqual(await c.waitFor((x: Frame) => x.t === "error"), { t: "error", code: "bad_request", ref: `model:${S}/${P}` });
  c.send({ t: "model.get", session: "bad session", pane: P, instance: I, gen: GEN });
  await until(() => c.frames.filter((x) => x.t === "error").length === 2, "second bad request");
  assert.equal(c.frames.filter((x) => x.t === "error")[1]!.ref, "model");
});

test("[lc90-t5b] model.cancel answers cancelled; a cancel failure answers model.failed op cancel", async () => {
  const ok = fakeLink();
  const f = await start({ modelLink: ok.svc });
  const c = await wsOpen(f);
  c.send({ t: "model.cancel", ...TARGET, id: "r1" });
  assert.deepEqual(await c.waitFor((x: Frame) => x.t === "model.cancelled"), { t: "model.cancelled", session: S, pane: P, id: "r1" });
  const call = ok.calls.find((x) => x[0] === "cancel");
  assert.deepEqual(call?.[1], { ...TARGET, id: "r1" });
  assert.equal(auditEvents(f, "model_switch")[0]!.result, "cancelled");

  const bad = fakeLink({ cancel: async () => "changed" });
  const f2 = await start({ modelLink: bad.svc });
  const c2 = await wsOpen(f2);
  c2.send({ t: "model.cancel", ...TARGET, id: "r1" });
  assert.deepEqual(await c2.waitFor((x: Frame) => x.t === "model.failed"), { t: "model.failed", session: S, pane: P, op: "cancel", id: "r1", code: "changed" });
  assert.equal(auditEvents(f2, "model_switch")[0]!.result, "changed");
});

test("[lc90-t5b] get is limited 1/s and 4 in flight per login and never audited", async () => {
  const held: Array<() => void> = [];
  const link = fakeLink({ get: async () => await new Promise((r) => { held.push(() => r({ ok: true, state: STATE })); }) });
  const f = await start({ modelLink: link.svc });
  const c = await wsOpen(f);
  // first four: advance the clock 1 s between them so 1/s passes while all four stay in flight
  for (let i = 0; i < 4; i++) {
    f.clock.t += 1001;
    c.send({ t: "model.get", ...TARGET });
    await nap(10);
  }
  f.clock.t += 1001;
  c.send({ t: "model.get", ...TARGET });
  assert.deepEqual(await c.waitFor((x: Frame) => x.t === "model.failed"), { t: "model.failed", session: S, pane: P, op: "get", code: "limit" });
  // immediate second ask is also limited but does not add a second limit audit in the same minute
  c.send({ t: "model.get", ...TARGET });
  await until(() => c.frames.filter((x) => x.t === "model.failed").length === 2, "second limit");
  assert.equal(auditEvents(f, "model_switch").length, 0, "get limits are not audited");
  for (const r of held) r();
  await until(() => c.frames.filter((x) => x.t === "model.state").length === 4, "held gets answer");
});

test("[lc90-t5b] set is limited 10/min per login; a second login keeps its own budget", async () => {
  const link = fakeLink();
  const f = await start({ modelLink: link.svc });
  const c = await wsOpen(f);
  for (let i = 0; i < 10; i++) {
    f.clock.t += 1001;
    c.send({ t: "model.set", ...TARGET, id: `r${i}`, from: REF, to: TO, when: "now" });
    await until(() => c.frames.filter((x) => x.t === "model.applied").length === i + 1, `applied ${i}`);
  }
  f.clock.t += 1001;
  c.send({ t: "model.set", ...TARGET, id: "r10", from: REF, to: TO, when: "now" });
  assert.deepEqual(await c.waitFor((x: Frame) => x.t === "model.failed"), { t: "model.failed", session: S, pane: P, op: "set", id: "r10", code: "limit" });
  const c2 = await wsOpen(f);
  // same server clock is already 10 s ahead; a new login has its own budget
  c2.send({ t: "model.set", ...TARGET, id: "other", from: REF, to: TO, when: "now" });
  assert.equal((await c2.waitFor((x: Frame) => x.t === "model.applied")).id, "other");
});
