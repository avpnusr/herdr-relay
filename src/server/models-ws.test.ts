// [lc90-t2] models.list over the real ws server + the solo session.new model field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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


test("[lc130-p1] models.list carries problem models_json when the probe reported a broken models.json", async () => {
  const p = fakeProbe({ state: "ok", at: 1234, problem: "models_json", list: OK_LIST });
  const f = await start({ models: p.service });
  const c = await wsOpen(f);
  c.send({ t: "models.list" });
  const fr = await c.waitFor((x: Frame) => x.t === "models.list");
  assert.deepEqual(fr, { t: "models.list", state: "ok", at: 1234, problem: "models_json", ...OK_LIST });
});

test("[lc130-p1/addition] solo session.new without a model is refused only under modelDefault mode model; pi and unset start", async () => {
  const f = await start();
  const c = await wsOpen(f);
  assert.equal(f.settings.put("modelDefault", { mode: "model", ref: "LocalAI/llama-3" }), "ok");
  c.send({ t: "session.new", name: "webui-test-7", cwd: "/home/u/dev" });
  const fr = await c.waitFor((x: Frame) => x.t === "session.progress" && x.name === "webui-test-7");
  assert.deepEqual(fr, { t: "session.progress", name: "webui-test-7", step: "failed", code: "bad_request", why: "model" });
  assert.equal(f.lifecycleF.calls.length, 0, "the lifecycle was not called");
  // "pi" (Pi's default) passes no model and must start
  assert.equal(f.settings.put("modelDefault", { mode: "pi" }), "ok");
  c.send({ t: "session.new", name: "webui-test-6", cwd: "/home/u/dev" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new-done" && x[1] === "webui-test-6"), "the pi-default solo new ran");
  assert.equal(f.lifecycleF.newModels.some((x) => x.name === "webui-test-6"), false, "no model was passed under pi default");
  // unset: no model is passed as before
  assert.equal(f.settings.put("modelDefault", { mode: "unset" }), "ok");
  c.send({ t: "session.new", name: "webui-test-5", cwd: "/home/u/dev" });
  await until(() => f.lifecycleF.calls.some((x) => x[0] === "new-done" && x[1] === "webui-test-5"), "the unset solo new ran");
  assert.equal(f.lifecycleF.newModels.some((x) => x.name === "webui-test-5"), false);
});

test("[lc130-p1/addition] main passes the live modelDefault getter into createLifecycle", () => {
  const src = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const at = src.indexOf("const lifecycle = createLifecycle({");
  assert.ok(at >= 0);
  const body = src.slice(at, src.indexOf("});", at));
  assert.match(body, /modelDefault: \(\) => settings\.get\(\)\.modelDefault/);
});
