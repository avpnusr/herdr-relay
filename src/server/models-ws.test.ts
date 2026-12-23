// [lc90-t2] models.list over the real ws server + the solo session.new model field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, login, start, until, wsOpen, type F, type Frame } from "./http-fixture.ts";
import type { ModelProbeReply } from "./modelprobe.ts";

type ProbeLike = { get(refresh?: boolean, maxAgeMs?: number): Promise<ModelProbeReply> };
const fakeProbe = (reply: ModelProbeReply | (() => ModelProbeReply)) => {
  const calls: Array<{ refresh?: boolean; maxAgeMs?: number }> = [];
  const service: ProbeLike = {
    async get(refresh, maxAgeMs) {
      calls.push({ ...(refresh !== undefined ? { refresh } : {}), ...(maxAgeMs !== undefined ? { maxAgeMs } : {}) });
      return typeof reply === "function" ? reply() : reply;
    },
  };
  return { service, calls };
};
const OK_LIST = {
  default: { p: "LocalAI", id: "llama-3" },
  providers: [{ p: "LocalAI", name: "LocalAI", n: 1 }],
  models: [{ p: "LocalAI", id: "llama-3", name: "Llama 3", ctx: 32768 }],
  dropped: 2,
};

test("[lc90-t2] models.list answers the probe list at the top level, including stale and dropped; refresh reaches the probe", async () => {
  const p = fakeProbe({ state: "ok", at: 1234, stale: true, list: OK_LIST });
  const f = await start({ models: p.service });
  const c = await wsOpen(f);
  c.send({ t: "models.list" });
  const fr = await c.waitFor((x: Frame) => x.t === "models.list");
  assert.deepEqual(fr, { t: "models.list", state: "ok", at: 1234, stale: true, ...OK_LIST });
  f.clock.t += 1001;
  c.send({ t: "models.list", refresh: true });
  await until(() => c.frames.filter((x: Frame) => x.t === "models.list").length === 2, "second answer");
  assert.deepEqual(p.calls, [{ refresh: false }, { refresh: true }], "refresh:true reaches the probe; absent is false");
});

test("[lc90-t2] a failed probe answers state failed with empty top-level lists; a throwing probe does too", async () => {
  const failed = fakeProbe({ state: "failed", at: 456 });
  const f = await start({ models: failed.service });
  const c = await wsOpen(f);
  c.send({ t: "models.list" });
  const fr = await c.waitFor((x: Frame) => x.t === "models.list");
  assert.deepEqual(fr, { t: "models.list", state: "failed", at: 456, providers: [], models: [] });

  const boom: ProbeLike = { get: async () => { throw new Error("boom"); } };
  const f2 = await start({ models: boom });
  const c2 = await wsOpen(f2);
  c2.send({ t: "models.list" });
  const fr2 = await c2.waitFor((x: Frame) => x.t === "models.list");
  assert.deepEqual(fr2, { t: "models.list", state: "failed", at: f2.clock.t, providers: [], models: [] });
  // malformed client messages are refused as bare bad_request
  c2.send('{"t":"models.list","refresh":false}');
  await c2.waitFor((x: Frame) => x.t === "error" && x.code === "bad_request");
});

test("[lc90-t2] models.list is limited to 1/s per login, shared across that login's sockets; another login is separate", async () => {
  const p = fakeProbe({ state: "ok", at: 1000, list: OK_LIST });
  const f = await start({ models: p.service });
  const cookie = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie });
  const b = await wsOpen(f, { cookie });
  a.send({ t: "models.list" });
  await a.waitFor((x: Frame) => x.t === "models.list");
  b.send({ t: "models.list" });
  const lim = await b.waitFor((x: Frame) => x.t === "error" && x.code === "limit");
  assert.equal(lim.ref, "models");
  assert.ok(!b.frames.some((x: Frame) => x.t === "models.list"), "the limited ask was not answered");
  const other = await wsOpen(f); // a separate login
  other.send({ t: "models.list" });
  await other.waitFor((x: Frame) => x.t === "models.list");
  f.clock.t += 1001;
  b.send({ t: "models.list" });
  await b.waitFor((x: Frame) => x.t === "models.list");
  assert.equal(p.calls.length, 3, "only the accepted asks reached the probe");
});

test("[lc90-t2] solo session.new model reaches the lifecycle; bad/team/container combinations are refused before it", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "session.new", name: "webui-test-9", cwd: "/home/u/dev", model: "LocalAI/llama-3:q4" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new-done" && x[1] === "webui-test-9"), "the solo new ran");
  assert.deepEqual(f.lifecycleF.newModels, [{ name: "webui-test-9", model: "LocalAI/llama-3:q4" }], "the model reached lifecycle.newSession");
  const before = f.lifecycleF.calls.length;
  for (const bad of [
    { t: "session.new", name: "webui-test-8", cwd: "/home/u/dev", model: "a b" },
    { t: "session.new", name: "webui-test-8", cwd: "/home/u/dev", model: "LocalAI/llama-3", team: { roles: ["backend"] } },
    { t: "session.new", name: "webui-test-8", cwd: "/home/u/dev", model: "LocalAI/llama-3", container: true },
  ]) {
    c.send(bad);
    await c.waitFor((x: Frame) => x.t === "error" && x.code === "bad_request");
  }
  assert.equal(f.lifecycleF.calls.length, before, "none reached the lifecycle");
  assert.equal(f.lifecycleF.newModels.length, 1);
});
