// The extension against a fake pi and real unix sockets in a temp dir.
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { linkPath, register } from "./model-switch.ts";
import { LINK_MESSAGE_MAX, parseLinkMessage } from "../../src/shared/modellink.ts";

const A = { provider: "fake", model: "a" };
const B = { provider: "fake", model: "b" };
const C = { provider: "fake", model: "c" };
const env = { HERDR_SESSION: "shop", HERDR_PANE_ID: "w1:p1" };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function harness(o: { mode?: string; env?: Record<string, string | undefined>; idleMs?: number; dir?: string; models?: any[]; setModel?: (m: any) => Promise<boolean>; withEvents?: boolean } = {}) {
  const root = tmpDir("hw-ms-");
  const dir = o.dir ?? join(root, "agent-links");
  const handlers = new Map<string, (e: any, ctx: any) => any>();
  const models = o.models ?? [A, B, C].map((r) => ({ provider: r.provider, id: r.model, name: r.model.toUpperCase(), contextWindow: 1000, reasoning: true, input: ["text", "image"], baseUrl: "http://secret", headers: { Authorization: "x" } }));
  const st = { hold: undefined as Promise<void> | undefined, model: models[0], idle: true, thinking: "high", sets: [] as string[], entries: [] as unknown[] };
  const ctx = {
    mode: o.mode ?? "tui",
    get model() { return st.model; },
    isIdle: () => st.idle,
    getContextUsage: () => ({ tokens: 180, contextWindow: 1000, percent: 18 }),
    sessionManager: { getSessionFile: () => "/sessions/x.jsonl" },
    modelRegistry: { find: (p: string, id: string) => models.find((m) => m.provider === p && m.id === id), getAvailable: () => models, getProviderDisplayName: (p: string) => `The ${p}` },
  };
  const emit = async (ev: string, e: unknown = {}) => { await handlers.get(ev)?.(e, ctx); };
  const bus = o.withEvents ? {
    on: (_channel: string, fn: (d: unknown) => void) => { memberHandlers.push(fn); return () => {}; },
  } : undefined;
  const memberHandlers: Array<(d: unknown) => void> = [];
  const fire = (channel: string, data: unknown) => { if (channel === "herdr:member") for (const fn of memberHandlers) fn(data); };
  const pi = {
    on: (ev: string, fn: any) => { handlers.set(ev, fn); },
    getThinkingLevel: () => st.thinking,
    setThinkingLevel: (l: string) => { st.thinking = l; },
    appendEntry: (type: string, data: unknown) => { st.entries.push({ type, data }); },
    async setModel(m: any) {
      if (o.setModel) return o.setModel(m);
      const hold = st.hold; st.hold = undefined; await hold; // pi awaits the auth before it switches
      const previousModel = st.model;
      st.sets.push(m.id);
      st.model = m;
      st.thinking = "medium"; // pi applies the per-model default, also for the same model
      if (previousModel.id !== m.id) await emit("model_select", { model: m, previousModel });
      return true;
    },
    ...(bus ? { events: { ...bus, emit: fire } } : {}),
  };
  register(pi, { paths: { links: dir }, env: o.env ?? env, ...(o.idleMs !== undefined ? { idleMs: o.idleMs } : {}) });
  const path = linkPath(dir, env.HERDR_SESSION, env.HERDR_PANE_ID);
  return { root, dir, path, st, emit, handlers, fire, start: () => emit("session_start"), end: async () => { await emit("session_shutdown"); rmSync(root, { recursive: true, force: true }); } };
}

/** A client of the socket: send(obj) and next() parsed answers. */
async function client(path: string) {
  const c = createConnection(path);
  await new Promise<void>((res, rej) => { c.once("connect", () => res()); c.once("error", rej); });
  const lines: string[] = [];
  const waiting: Array<(l: string) => void> = [];
  let buf = "";
  let closed = false;
  c.setEncoding("utf8");
  c.on("error", () => {});
  c.on("close", () => { closed = true; });
  c.on("data", (d: string) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      const w = waiting.shift(); if (w) w(l); else lines.push(l);
    }
  });
  const line = () => new Promise<string>((res, rej) => {
    const l = lines.shift();
    if (l !== undefined) return res(l);
    const t = setTimeout(() => rej(new Error("no answer")), 2000);
    waiting.push((x) => { clearTimeout(t); res(x); });
  });
  return {
    c, lines,
    closed: () => closed,
    send: (v: unknown) => c.write(`${JSON.stringify(v)}\n`),
    line,
    next: async (): Promise<any> => { const m = parseLinkMessage(await line(), (raw) => raw); assert.ok(m, "a valid answer"); return m; },
    close: () => c.destroy(),
  };
}
const get = async (path: string) => { const c = await client(path); c.send({ t: "get" }); const s = await c.next(); c.close(); return s; };
const set = (link: string, from = A, to = B, when = "now", id = "r1") => ({ t: "set", id, link, from, to, when });

async function up(o: Parameters<typeof harness>[0] = {}) {
  const h = harness(o);
  await h.start();
  const s = await get(h.path);
  return { h, s, link: s.link as string };
}

test("inactive outside tui, without a valid herdr pane, and without baked paths", async () => {
  for (const o of [{ mode: "print" }, { mode: "rpc" }, { mode: "json" }, { env: {} }, { env: { HERDR_SESSION: "shop" } }, { env: { HERDR_SESSION: "../x", HERDR_PANE_ID: "w1:p1" } }]) {
    const h = harness(o);
    await h.start();
    assert.equal(existsSync(h.dir), false, JSON.stringify(o));
    await h.end();
  }
  const seen: string[] = [];
  register({ on: (e: string) => seen.push(e) } as any, { paths: undefined });
  assert.deepEqual(seen, []);
});

test("get: whitelisted rows only, current, thinking, busy, tokens, link, session; dir 0700, socket 0600", async () => {
  const { h, s } = await up();
  assert.equal(lstatSync(h.dir).mode & 0o777, 0o700);
  assert.equal(lstatSync(h.path).mode & 0o777, 0o600);
  assert.match(s.link, /^[0-9a-f]{32}$/);
  assert.deepEqual([s.current, s.thinking, s.busy, s.tokens, s.session, s.pending], [A, "high", false, 180, "/sessions/x.jsonl", undefined]);
  assert.deepEqual(s.list.providers, [{ p: "fake", name: "The fake", n: 3 }]);
  assert.deepEqual(s.list.models[0], { p: "fake", id: "a", name: "A", ctx: 1000, reasoning: true, image: true });
  assert.equal(JSON.stringify(s).includes("secret"), false);
  await h.end();
  assert.equal(existsSync(h.path), false, "shutdown unlinks");
});

test("a new session_start makes a new link and listens again", async () => {
  const { h, link } = await up();
  await h.emit("session_shutdown");
  await h.start();
  assert.notEqual((await get(h.path)).link, link);
  await h.end();
});

test("set now, idle: exact model, applied, entry appended once, no re-set at agent_settled", async () => {
  const { h, link } = await up();
  const c = await client(h.path);
  c.send(set(link));
  assert.deepEqual(await c.next(), { t: "applied", id: "r1", current: B, thinking: "medium" });
  assert.deepEqual(h.st.entries, [{ type: "herdr-model-switch", data: B }]);
  await h.emit("agent_settled");
  await tick();
  assert.deepEqual(h.st.sets, ["b"]);
  c.close();
  await h.end();
});

test("set now during a run: applied at once; agent_settled sets the target again and keeps the thinking level", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link));
  assert.equal((await c.next()).t, "applied");
  c.close();
  await tick();
  h.st.thinking = "low"; // the owner changed it during the run
  await h.emit("agent_end");
  assert.deepEqual(h.st.sets, ["b"], "not at agent_end");
  h.st.idle = true;
  await h.emit("agent_settled");
  assert.deepEqual(h.st.sets, ["b", "b"]);
  assert.equal(h.st.thinking, "low");
  assert.equal(h.st.entries.length, 1, "no second history entry");
  await h.emit("agent_settled");
  assert.equal(h.st.sets.length, 2);
  await h.end();
});

test("[lc90-t5g] agent_settled does not repeat while another set is inside await setModel", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link, A, B, "now", "r1"));
  assert.equal((await c.next()).t, "applied");
  assert.deepEqual(h.st.sets, ["b"]);
  let release!: () => void;
  h.st.hold = new Promise<void>((r) => { release = r; });
  c.send(set(link, B, C, "now", "r2"));
  const end = Date.now() + 1000;
  while (h.st.hold !== undefined && Date.now() < end) await tick(5);
  assert.equal(h.st.hold, undefined, "the second set is inside setModel(C)");
  h.st.idle = true;
  await h.emit("agent_settled"); // must not start a repeat setModel(B) while applying
  release();
  assert.equal((await c.next()).t, "applied");
  assert.equal(h.st.model.id, "c");
  assert.deepEqual(h.st.sets, ["b", "c"], "no setModel(B) during the held set C");
  c.close();
  await h.end();
});

test("no re-set when the model moved on before agent_settled", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link));
  await c.next();
  h.st.model = { ...h.st.model, id: "c" };
  h.st.idle = true;
  await h.emit("agent_settled");
  assert.deepEqual(h.st.sets, ["b"]);
  c.close();
  await h.end();
});

test("a set during the repeat at agent_settled answers changed, so the repeat cannot undo a newer switch", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link));
  await c.next();
  h.st.idle = true;
  let release!: () => void;
  h.st.hold = new Promise<void>((r) => { release = r; });
  const settled = h.emit("agent_settled"); // the repeat is now waiting inside setModel
  c.send(set(link, B, C, "now", "r2"));
  assert.deepEqual(await c.next(), { t: "failed", id: "r2", code: "changed", current: B });
  release();
  await settled;
  assert.equal(h.st.model.id, "b");
  c.send(set(link, B, C, "now", "r3")); // and afterwards it works again
  assert.equal((await c.next()).t, "applied");
  c.close();
  await h.end();
});

for (const ev of ["session_compact", "session_compact_failed"]) {
  test(`asked during a manual compaction: applied one turn after ${ev}, only when pi is idle then`, async () => {
    const { h, link } = await up();
    h.st.idle = false; // compacting
    const c = await client(h.path);
    c.send(set(link, A, B, "settled"));
    await c.next();
    await h.emit(ev);
    assert.deepEqual(h.st.sets, [], "not inside the event: pi ends the compaction after its handlers");
    h.st.idle = true;
    assert.deepEqual(await c.next(), { t: "applied", id: "r1", current: B, thinking: "medium" });
    await h.emit("agent_settled");
    assert.deepEqual(h.st.sets, ["b"], "once, and no repeat: no run was active");
    c.close();
    await h.end();
  });
}

test("after a compaction nothing happens if a new run started, the connection closed or the model moved", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link, A, B, "settled"));
  await c.next();
  await h.emit("session_compact"); // and the next turn finds pi still busy: a new run
  await tick();
  assert.deepEqual([h.st.sets, (await get(h.path)).pending?.id], [[], "r1"], "stays pending for that run's end");

  h.st.model = { ...h.st.model, id: "c" };
  await h.emit("session_compact");
  h.st.idle = true;
  assert.equal((await c.next()).code, "changed", "from is no longer current");

  h.st.model = { ...h.st.model, id: "a" };
  h.st.idle = false;
  c.send(set(link, A, B, "settled", "r2"));
  await c.next();
  c.close();
  await tick();
  await h.emit("session_compact");
  h.st.idle = true;
  await tick();
  assert.deepEqual(h.st.sets, []);
  await h.end();
});

test("set settled while busy: pending, shown by get, applied at agent_settled and not before", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link, A, B, "settled"));
  assert.deepEqual(await c.next(), { t: "pending", id: "r1" });
  assert.deepEqual((await get(h.path)).pending, { id: "r1", to: B, when: "settled" });
  await h.emit("agent_end");
  assert.deepEqual(h.st.sets, []);
  h.st.idle = true;
  await h.emit("agent_settled");
  assert.deepEqual(await c.next(), { t: "applied", id: "r1", current: B, thinking: "medium" });
  assert.deepEqual(h.st.sets, ["b"]);
  c.close();
  await h.end();
});

test("set settled while idle applies at once", async () => {
  const { h, link } = await up();
  const c = await client(h.path);
  c.send(set(link, A, B, "settled"));
  assert.equal((await c.next()).t, "applied");
  c.close();
  await h.end();
});

test("changed: wrong from, wrong link, a foreign model_select while pending, a different model at apply time", async () => {
  const { h, link } = await up();
  const c = await client(h.path);
  c.send(set(link, C, B));
  assert.deepEqual(await c.next(), { t: "failed", id: "r1", code: "changed", current: A });
  c.send(set("f".repeat(32)));
  assert.equal((await c.next()).code, "changed");

  h.st.idle = false;
  c.send(set(link, A, B, "settled"));
  await c.next();
  await h.emit("model_select", { model: { provider: "fake", id: "c" } });
  assert.equal((await c.next()).code, "changed");
  await h.emit("agent_settled");
  assert.deepEqual(h.st.sets, []);

  c.send(set(link, A, B, "settled", "r2"));
  await c.next();
  h.st.model = { ...h.st.model, id: "c" }; // moved without an event
  await h.emit("agent_settled");
  assert.deepEqual([(await c.next()).code, h.st.sets], ["changed", []]);
  c.close();
  await h.end();
});

test("unknown (no fuzzy match), no_auth, failed (throw; model not switched)", async () => {
  const { h, link } = await up();
  const c = await client(h.path);
  c.send(set(link, A, { provider: "fake", model: "B" }));
  assert.equal((await c.next()).code, "unknown");
  c.send(set(link, A, { provider: "fake", model: "B" }, "settled"));
  assert.equal((await c.next()).code, "unknown");
  c.close();
  await h.end();
  for (const [setModel, code] of [[async () => false, "no_auth"], [async () => { throw new Error("token sk-x"); }, "failed"], [async () => true, "failed"]] as const) {
    const x = await up({ setModel });
    const cx = await client(x.h.path);
    cx.send(set(x.link));
    assert.deepEqual(await cx.next(), { t: "failed", id: "r1", code, current: A });
    assert.deepEqual(x.h.st.entries, []);
    cx.close();
    await x.h.end();
  }
});

test("cancel, replace, and a closed connection drop the pending request", async () => {
  const { h, link } = await up();
  h.st.idle = false;
  const c = await client(h.path);
  c.send(set(link, A, B, "settled", "r1"));
  await c.next();
  c.send({ t: "cancel", id: "r1", link });
  assert.equal((await c.next()).code, "cancelled");
  c.send({ t: "cancel", id: "r1", link });
  assert.equal((await c.next()).code, "changed", "nothing left to cancel");

  c.send(set(link, A, B, "settled", "r2"));
  await c.next();
  const other = await client(h.path);
  other.send(set(link, A, C, "settled", "r3"));
  assert.deepEqual([(await c.next()).code, (await other.next()).t], ["replaced", "pending"]);
  other.send({ t: "cancel", id: "r3", link: "f".repeat(32) });
  assert.equal((await other.next()).code, "changed", "cancel needs the link too");

  other.close();
  await tick();
  assert.equal((await get(h.path)).pending, undefined);
  h.st.idle = true;
  await h.emit("agent_settled");
  assert.deepEqual(h.st.sets, []);
  c.close();
  await h.end();
});

test("limits: over 4 KiB, a bad line, a fifth connection and idle connections are closed; pending ones stay", async () => {
  const { h, link } = await up({ idleMs: 100 });
  for (const data of ["x".repeat(5000), `${"x".repeat(5000)}\n`, "nonsense\n", '{"t":"get","x":1}\n']) {
    const c = await client(h.path);
    c.c.write(data);
    await tick();
    assert.equal(c.closed(), true, data.slice(0, 20));
    assert.equal(c.lines.length, 0);
  }
  h.st.idle = false;
  const keeper = await client(h.path);
  keeper.send(set(link, A, B, "settled"));
  await keeper.next();
  const three = [await client(h.path), await client(h.path), await client(h.path)];
  const fifth = await client(h.path);
  await tick();
  assert.equal(fifth.closed(), true, "max 4");
  await tick(200);
  assert.deepEqual(three.map((c) => c.closed()), [true, true, true], "idle");
  assert.equal(keeper.closed(), false, "a pending request keeps its connection");
  keeper.send({ t: "cancel", id: "r1", link });
  await keeper.next();
  await tick(200);
  assert.equal(keeper.closed(), true, "idle again after the request ended");
  await h.end();
});

test("a large list is cut to 512 KiB and counted", async () => {
  const models = Array.from({ length: 2500 }, (_, i) => ({ provider: i % 2 ? "p1" : "p2", id: `m${i}-${"x".repeat(150)}`, name: "n".repeat(100) }));
  const h = harness({ models });
  await h.start();
  const c = await client(h.path);
  c.send({ t: "get" });
  const raw = await c.line();
  assert.ok(Buffer.byteLength(raw) + 1 <= LINK_MESSAGE_MAX);
  const s: any = parseLinkMessage(raw, (l) => l);
  assert.ok(s.list.models.length > 1000 && s.list.models.length < 2000);
  assert.equal(s.dropped, 2500 - s.list.models.length);
  assert.equal(s.list.providers.reduce((n: number, p: any) => n + p.n, 0), s.list.models.length);
  c.close();
  await h.end();
});

test("socket files: a live one is left alone, a stale one replaced, a foreign file or an open dir is refused", async () => {
  const root = tmpDir("hw-ms-own-");
  const dir = join(root, "agent-links");
  mkdirSync(dir, { mode: 0o700 });
  const path = linkPath(dir, "shop", "w1:p1");

  const live = createServer((c) => { c.on("error", () => {}); c.end("live\n"); });
  await new Promise<void>((r) => live.listen(path, r));
  const h1 = harness({ dir });
  await h1.start();
  const c1 = await client(path);
  assert.equal(await c1.line(), "live");
  await h1.end();
  assert.equal(existsSync(path), true, "shutdown does not unlink someone else's socket");
  await new Promise((r) => live.close(r));

  // stale: a killed process leaves the file (node unlinks on close, so make one with a child)
  const { spawnSync } = await import("node:child_process");
  spawnSync(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", path]);
  assert.equal(lstatSync(path).isSocket(), true);
  const h2 = harness({ dir });
  await h2.start();
  assert.equal((await get(path)).t, "state");
  await h2.end();

  writeFileSync(path, "mine");
  const h3 = harness({ dir });
  await h3.start();
  assert.equal(lstatSync(path).isFile(), true);
  await h3.end();
  rmSync(path);

  chmodSync(dir, 0o755);
  const h4 = harness({ dir });
  await h4.start();
  assert.equal(existsSync(path), false, "group/world bits: no listener");
  await h4.end();

  chmodSync(dir, 0o700);
  const alias = join(root, "alias");
  symlinkSync(dir, alias);
  const h5 = harness({ dir: alias });
  await h5.start();
  assert.equal(existsSync(path), false, "a symlinked dir: no listener");
  await h5.end();
  rmSync(root, { recursive: true, force: true });
});

test("handlers never throw into pi", async () => {
  const h = harness();
  for (const ev of ["session_start", "model_select", "agent_settled", "session_compact", "session_compact_failed", "session_shutdown"]) await h.handlers.get(ev)!(null, null);
  await h.end();
});

test("[lc94-p2] state carries the last herdr:member report; absent without events, ignored when invalid, cleared on new session", async () => {
  const { h, s } = await up();
  assert.equal("member" in s, false, "no events bus: no member field");
  await h.end();

  const m = harness({ withEvents: true });
  await m.start();
  const first = await get(m.path);
  assert.equal("member" in first, false);
  m.fire("herdr:member", { key: "frontend", promptRev: 3, rosterRev: 7, applied: true });
  assert.deepEqual((await get(m.path)).member, { key: "frontend", promptRev: 3, rosterRev: 7, applied: true });
  m.fire("herdr:member", { key: "lead", promptRev: 0, rosterRev: 8, applied: false });
  assert.deepEqual((await get(m.path)).member, { key: "lead", promptRev: 0, rosterRev: 8, applied: false });
  for (const bad of [null, "x", [], {}, { key: "frontend", promptRev: 3, rosterRev: 7 }, { key: "Bad!", promptRev: 0, rosterRev: 0, applied: true }, { key: "frontend", promptRev: -1, rosterRev: 0, applied: true }, { key: "frontend", promptRev: 0, rosterRev: 0, applied: 1 }]) {
    m.fire("herdr:member", bad);
    assert.deepEqual((await get(m.path)).member, { key: "lead", promptRev: 0, rosterRev: 8, applied: false }, JSON.stringify(bad));
  }
  await m.emit("session_shutdown");
  await m.start();
  assert.equal("member" in (await get(m.path)), false, "cleared on a new session_start");
  await m.end();
});
