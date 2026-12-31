// w114e39fb-b8b: runtime composition over real sockets and temp dirs (design 7, A26, A39).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpDir } from "../testtmp.ts";
import { createWorkStore } from "../workstore.ts";
import { createAgentStore, AGENT_API_SUBDIR, INTEGRATIONS_FILE, LAST_USE_FILE, type IntegrationsFile } from "./store.ts";
import { writePrivateFile } from "../privatefile.ts";
import { createAgentRuntime, DEFAULT_AGENT_PORT, proxyFacts, wireGuardReaderFromSys, type RuntimeDeps } from "./runtime.ts";

const LOGIN = "a".repeat(64);
const roots: string[] = [];
const runtimes: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const r of runtimes) { try { await r.stop(); } catch { /* gone */ } }
  for (const r of roots) { try { chmodSync(r, 0o700); } catch { /* gone */ } try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ } }
});
// the parts a runtime needs and these tests never reach
const idle = {
  tree: () => undefined, prompt: async () => {}, pausedSessions: () => new Set<string>(), paused: () => false,
  isContainer: () => false, projectDir: () => undefined, reviewers: () => undefined, workFacts: () => undefined,
  results: { assigns: () => undefined, lookup: () => undefined, workDir: "/nonexistent" },
};
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const tryPort = (n: number): void => {
    if (n > 200) { reject(new Error("no free port")); return; }
    const p = 20000 + Math.floor(Math.random() * 10000);
    const s = netServer();
    s.once("error", () => tryPort(n + 1));
    s.listen(p, "127.0.0.1", () => s.close(() => resolve(p)));
  };
  tryPort(0);
});
const putFile = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, text);
  chmodSync(path, 0o600);
};
type Fx = { root: string; cfg: string; data: string; home: string; port: number; rt: ReturnType<typeof createAgentRuntime> };
const mk = async (port: number, on: boolean, loginFp = LOGIN, extra: Partial<RuntimeDeps> = {}): Promise<Fx> => {
  const root = realpathSync(tmpDir("w114-b8b-runtime-"));
  roots.push(root);
  const cfg = join(root, "cfg");
  mkdirSync(cfg, { mode: 0o700 });
  chmodSync(cfg, 0o700);
  const data = join(root, "data");
  mkdirSync(data, { mode: 0o700 });
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  const f: IntegrationsFile = {
    v: 1, on, remote: false, loginFp, listen: { port, proxies: [] }, sessions: [], integrations: [],
  };
  putFile(join(cfg, INTEGRATIONS_FILE), JSON.stringify(f) + "\n");
  const rt = createAgentRuntime({
    configDir: cfg, dataDir: data, home, uid: process.getuid?.() ?? 0,
    hostSessions: () => [],
    ...idle,
    loginFp: () => loginFp,
    work: createWorkStore({ dir: join(root, "work") }),
    ...extra,
  });
  runtimes.push(rt);
  return { root, cfg, data, home, port, rt };
};
const get = (port: number, path: string): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
  const r = httpRequest({ host: "127.0.0.1", port, method: "GET", path, headers: { host: `127.0.0.1:${port}` }, agent: false }, (res) => {
    let b = "";
    res.setEncoding("utf8");
    res.on("data", (c) => { b += c; });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
  });
  r.on("error", reject);
  r.end();
});

test("[w114e39fb-b8b] start while off loads the store, leaves no listener and takes no lock", async () => {
  const port = await freePort();
  const fx = await mk(port, false);
  await fx.rt.start();
  assert.equal(fx.rt.ready(), false);
  assert.equal(fx.rt.activeListener(), undefined);
  assert.equal(fx.rt.store.offReason(), undefined);
  assert.equal(fx.rt.state().on, false);
  await fx.rt.stop();
});

test("[w114e39fb-b8b] start while on binds the port and serves the REST handler", async () => {
  const port = await freePort();
  const fx = await mk(port, true);
  await fx.rt.start();
  assert.equal(fx.rt.ready(), true);
  assert.equal(fx.rt.activeListener()?.port, port);
  const r = await get(port, "/api/v1/sessions");
  assert.equal(r.status, 401);
  assert.match(r.body, /application\/problem\+json|"status":401|"code"/);
  await fx.rt.stop();
  assert.equal(fx.rt.ready(), false);
  await assert.rejects(get(port, "/api/v1/sessions"));
});

test("[w114e39fb-b8b] switch on/off follows A26 and login mismatch pauses", async () => {
  const port = await freePort();
  let fp = LOGIN;
  const fx = await mk(port, false, LOGIN, { loginFp: () => fp });
  await fx.rt.start();
  const on = await fx.rt.switch.on(LOGIN);
  assert.deepEqual(on, { ok: true });
  assert.equal(fx.rt.ready(), true);
  assert.equal((JSON.parse(readFileSync(join(fx.cfg, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile).on, true);
  fp = "b".repeat(64);
  assert.equal(fx.rt.ready(), false);
  assert.deepEqual(fx.rt.switch.paused(), { paused: "login_changed" });
  fp = LOGIN;
  assert.equal(fx.rt.ready(), true);
  const off = await fx.rt.switch.off();
  assert.deepEqual(off, { ok: true });
  assert.equal(fx.rt.ready(), false);
  await assert.rejects(get(port, "/api/v1/sessions"));
  await fx.rt.stop();
});

test("[w114e39fb-b8b] a slow listener start is timed out and cleaned up", async () => {
  const port = await freePort();
  const fx = await mk(port, false, LOGIN, {
    switchTimeoutMs: 20,
    listenerDeps: { loadStore: () => new Promise<void>((r) => setTimeout(r, 120)).then(() => { /* late store load */ }) },
  });
  await fx.rt.start();
  const on = await fx.rt.switch.on(LOGIN);
  assert.equal(on.ok, false);
  if (!on.ok) assert.equal(on.reason, "failed");
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(fx.rt.ready(), false);
  await fx.rt.stop();
});

test("[w114e39fb-b8b] A40: with no listen saved, Turn on uses the default port (8788), no proxies and saves it", async () => {
  const root = realpathSync(tmpDir("w114-b8b-a40-"));
  roots.push(root);
  const cfg = join(root, "cfg");
  mkdirSync(cfg, { mode: 0o700 });
  chmodSync(cfg, 0o700);
  const data = join(root, "data");
  mkdirSync(data, { mode: 0o700 });
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  assert.equal(DEFAULT_AGENT_PORT, 8788);
  const port = await freePort(); // never the real default: a live Relay may hold it
  const rt = createAgentRuntime({
    defaultPort: port,
    configDir: cfg, dataDir: data, home, uid: process.getuid?.() ?? 0,
    hostSessions: () => [], ...idle, loginFp: () => LOGIN, work: createWorkStore({ dir: join(root, "work") }),
  });
  runtimes.push(rt);
  await rt.start();
  assert.equal(rt.ready(), false);
  const on = await rt.switch.on(LOGIN);
  assert.deepEqual(on, { ok: true });
  assert.equal(rt.ready(), true);
  assert.equal(rt.activeListener()?.port, port);
  const saved = JSON.parse(readFileSync(join(cfg, INTEGRATIONS_FILE), "utf8")) as IntegrationsFile;
  assert.equal(saved.on, true);
  assert.deepEqual(saved.listen, { port, proxies: [] });
  assert.equal((await rt.switch.off()).ok, true);
  await rt.stop();
});

test("[w114e39fb-b8b] WireGuard reader and proxy facts use only injected /sys data", () => {
  const wg = wireGuardReaderFromSys({
    interfaces: () => ({ wg0: [{ address: "10.8.0.1", family: "IPv4", netmask: "255.255.255.255", mac: "", internal: false, cidr: "10.8.0.1/32" }] } as never),
    readUevent: (iface) => iface === "wg0" ? "INTERFACE=wg0\nDEVTYPE=wireguard\n" : "",
  });
  assert.equal(wg("10.8.0.1"), true);
  assert.equal(wg("10.8.0.2"), false);
  assert.deepEqual(proxyFacts("10.8.0.1", () => true), { address: "10.8.0.1", usable: true });
  assert.deepEqual(proxyFacts("0.0.0.0", () => true), { usable: false, why: "wildcard" });
  assert.deepEqual(proxyFacts("127.0.0.1", () => true), { usable: false, why: "loopback" });
  assert.deepEqual(proxyFacts("10.8.0.1", () => false), { usable: false, why: "not_wireguard" });
});

test("[w114e39fb-b8b] extLabel ignores malformed and unknown ids", async () => {
  const port = await freePort();
  const fx = await mk(port, false);
  await fx.rt.start();
  assert.equal(fx.rt.extLabel("bad"), undefined);
  assert.equal(fx.rt.extLabel("req_0000000000000000000000"), undefined);
  await fx.rt.stop();
});

// ---- w114e39fb-b10 A2: a taken port, a failed start, a port change while on --------------------------------------

const BROWSER = "1a2b3c4d";
type Rt = Fx["rt"];
const change = (rt: Rt, c: unknown) => rt.change(JSON.stringify({ loginToken: "the-login-token", change: c }), BROWSER);
const turnOff = async (rt: Rt): Promise<boolean> => {
  const r = await rt.message({ t: "agents.off", op: "00000000000000aa" }, BROWSER);
  return r.t === "agents.result" && r.ok;
};
const hold = (port: number): Promise<() => Promise<void>> => new Promise((resolve, reject) => {
  const s = netServer();
  s.once("error", reject);
  s.listen(port, "127.0.0.1", () => resolve(() => new Promise<void>((r) => s.close(() => r()))));
});
const portIsFree = async (port: number): Promise<boolean> => {
  try { await (await hold(port))(); return true; } catch { return false; }
};
const fileOf = (fx: Fx): string => readFileSync(join(fx.cfg, INTEGRATIONS_FILE), "utf8");
const saved = (fx: Fx): IntegrationsFile => JSON.parse(fileOf(fx)) as IntegrationsFile;
const owner = { verifyLoginToken: () => true };

test("[w114e39fb-b10] A2: port changes while on are saved and served, more than once", async () => {
  const [port, second, third] = [await freePort(), await freePort(), await freePort()];
  const fx = await mk(port, false, LOGIN, owner);
  await fx.rt.start();
  assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: true });
  for (const next of [second, third]) {
    assert.deepEqual(await change(fx.rt, { kind: "listen", port: next, proxies: [] }), { ok: true });
    assert.equal(saved(fx).listen.port, next);
    assert.equal(fx.rt.activeListener()?.port, next);
    assert.equal(fx.rt.ready(), true);
  }
  assert.equal(await portIsFree(port), true);
  assert.equal(await portIsFree(second), true);
});

test("[w114e39fb-b10] A2: a taken port at the first Turn on leaves no pause; another port and Turn on work", async () => {
  const [taken, other] = [await freePort(), await freePort()];
  const fx = await mk(taken, false, LOGIN, { ...owner, defaultPort: taken });
  rmSync(join(fx.cfg, INTEGRATIONS_FILE)); // never turned on
  const release = await hold(taken);
  try {
    await fx.rt.start();
    assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: false, reason: "port_in_use" });
    assert.equal(fx.rt.state().paused, undefined, "an owner who never had it on is not paused");
    assert.equal(fx.rt.state().on, false);
    assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: false, reason: "port_in_use" }, "still the real reason");
    assert.deepEqual(await change(fx.rt, { kind: "listen", port: other, proxies: [] }), { ok: true });
    assert.equal(saved(fx).on, false);
    assert.equal(await portIsFree(other), true, "off: the lock is given back");
    assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: true });
    assert.equal(fx.rt.activeListener()?.port, other);
  } finally { await release(); }
});

test("[w114e39fb-b10] A2: port taken at start with the file on: on and paused, Turn off fails and writes nothing, another port is the way out", async () => {
  const [taken, other] = [await freePort(), await freePort()];
  const fx = await mk(taken, true, LOGIN, owner);
  const before = fileOf(fx);
  const release = await hold(taken);
  try {
    await fx.rt.start();
    assert.equal(fx.rt.state().on, true);
    assert.equal(fx.rt.state().paused, "port_in_use");
    assert.equal(fx.rt.state().listen?.port, taken);
    assert.equal(fx.rt.configured(), true);
    assert.equal(await turnOff(fx.rt), false, "never done without the port");
    assert.equal((await fx.rt.off(BROWSER)).ok, false);
    assert.equal(fileOf(fx), before, "A2: without the port nothing is written");
    assert.deepEqual(await change(fx.rt, { kind: "listen", port: other, proxies: [] }), { ok: true });
    assert.equal(saved(fx).listen.port, other);
    assert.equal(fx.rt.ready(), true);
    assert.equal(fx.rt.state().paused, undefined);
    assert.equal(await turnOff(fx.rt), true);
    assert.equal(saved(fx).on, false);
  } finally { await release(); }
});

test("[w114e39fb-b10] A2: once the port is free again, Turn off works and Continue starts listening", async () => {
  for (const how of ["off", "continue"] as const) {
    const port = await freePort();
    const fx = await mk(port, true, LOGIN, owner);
    const release = await hold(port);
    await fx.rt.start();
    await release();
    if (how === "off") {
      assert.equal(await turnOff(fx.rt), true);
      assert.equal(saved(fx).on, false);
    } else {
      assert.deepEqual(await change(fx.rt, { kind: "continue" }), { ok: true });
      assert.equal(fx.rt.ready(), true);
      await fx.rt.stop();
    }
  }
});

test("[w114e39fb-b10] A2: a proxy address missing at start: Turn off writes on:false", async () => {
  const port = await freePort();
  const fx = await mk(port, true, LOGIN, owner);
  putFile(join(fx.cfg, INTEGRATIONS_FILE), JSON.stringify({ ...saved(fx), listen: { port, proxies: ["10.8.0.2"] } }) + "\n");
  await fx.rt.start();
  assert.equal(fx.rt.state().on, true);
  assert.equal(fx.rt.state().paused, "proxy_unavailable");
  assert.notEqual(fx.rt.store.integrations(), undefined, "the port is ours, so the store is read for the page");
  assert.equal(await portIsFree(port), true);
  assert.equal(await turnOff(fx.rt), true);
  assert.equal(saved(fx).on, false);
});

test("[w114e39fb-b10] A2: a subscriber from before start() is told why the start failed", async () => {
  for (const how of ["port", "files"] as const) {
    const port = await freePort();
    const fx = await mk(port, true, LOGIN, owner);
    if (how === "files") chmodSync(join(fx.cfg, INTEGRATIONS_FILE), 0o644);
    const release = how === "port" ? await hold(port) : undefined;
    const seen: (string | undefined)[] = [];
    fx.rt.subscribe((st) => seen.push(st.paused));
    await fx.rt.start();
    assert.equal(seen.at(-1), how === "port" ? "port_in_use" : "files", how);
    if (how === "files") {
      assert.equal(fx.rt.configured(), true, "a file that cannot be trusted is not \"never set up\"");
      assert.equal((await fx.rt.off(BROWSER)).ok, false);
    }
    await release?.();
  }
});

test("[w114e39fb-b10] A2: never set up is not configured", async () => {
  const fx = await mk(await freePort(), false);
  rmSync(join(fx.cfg, INTEGRATIONS_FILE));
  await fx.rt.start();
  assert.equal(fx.rt.configured(), false);
});

// ---- w114e39fb-b10 A4 ---------------------------------------------------------------------------------------------

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const lateStart = (seen: { stores: number }): Partial<RuntimeDeps> => ({
  switchTimeoutMs: 20,
  listenerDeps: { loadStore: () => sleep(120) },
  // the spread into the store's options reads this once per store
  storeOptions: Object.defineProperty({}, "maxRequests", { enumerable: true, get: () => { seen.stores++; return undefined; } }),
});

test("[w114e39fb-b10] A4: a start that was given up does not replace the store when it gets there late", async () => {
  const seen = { stores: 0 };
  const fx = await mk(await freePort(), false, LOGIN, lateStart(seen));
  await fx.rt.start();
  assert.equal(seen.stores, 1);
  assert.equal((await fx.rt.switch.on(LOGIN)).ok, false);
  await sleep(180);
  assert.equal(seen.stores, 1);
});

test("[w114e39fb-b10] A4: a start that took too long is called that, not damaged files", async () => {
  const fx = await mk(await freePort(), true, LOGIN, lateStart({ stores: 0 }));
  await fx.rt.start();
  assert.equal(fx.rt.state().paused, "not_started");
  await sleep(180);
});

test("[w114e39fb-b10] A4: the store and the owner surface write to the journal", async () => {
  const lines: string[] = [];
  const fx = await mk(await freePort(), true, LOGIN, { verifyLoginToken: () => false, log: (e) => lines.push(e) });
  const api = join(fx.data, AGENT_API_SUBDIR);
  mkdirSync(api, { mode: 0o700 });
  putFile(join(api, LAST_USE_FILE), "not json");
  await fx.rt.start();
  await change(fx.rt, { kind: "continue" });
  assert.ok(lines.includes("agent_store_last_use_reset"), lines.join());
  assert.ok(lines.includes("agent_owner_change"), lines.join());
});

test("[w114e39fb-b10] A4: the session list is asked one at a time and no more after Turn off", async () => {
  let running = 0, most = 0, calls = 0;
  const fx = await mk(await freePort(), true, LOGIN, {
    ...owner, hostSessions: undefined, hostSessionsRefreshMs: 5,
    loadHostSessions: async () => { calls++; most = Math.max(most, ++running); await sleep(30); running--; return []; },
  });
  await fx.rt.start();
  await sleep(100);
  assert.equal(most, 1);
  assert.equal(await turnOff(fx.rt), true);
  await sleep(40);
  const after = calls;
  await sleep(80);
  assert.equal(calls, after);
  assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: true });
  await sleep(40);
  assert.ok(calls > after, "Turn on asks again");
});

test("[w114e39fb-b10] A4: \"changed outside Relay\" goes away with the owner's next saved change", async () => {
  const fx = await mk(await freePort(), true, LOGIN, owner);
  await fx.rt.start();
  putFile(join(fx.cfg, INTEGRATIONS_FILE), fileOf(fx) + "\n"); // edited by hand
  assert.equal(await turnOff(fx.rt), true);
  assert.equal(fx.rt.state().notice, "foreign_change", "the change that found it still shows it");
  assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: true });
  assert.equal(fx.rt.state().notice, undefined);
});

// ---- w114e39fb-b11 -----------------------------------------------------------------------------------------------

test("[w114e39fb-b11] a failed Turn off leaves no pause behind: once the disk takes it, Turn on works", async () => {
  const port = await freePort();
  let wg = false;
  const fx = await mk(port, true, LOGIN, { ...owner, proxyHost: "127.0.0.2", isWireGuard: () => wg });
  putFile(join(fx.cfg, INTEGRATIONS_FILE), JSON.stringify({ ...saved(fx), listen: { port, publicName: "relay.example", proxies: ["10.8.0.2"] } }) + "\n");
  await fx.rt.start();
  assert.equal(fx.rt.state().paused, "proxy_unavailable");
  chmodSync(fx.cfg, 0o500);
  try { await turnOff(fx.rt); } finally { chmodSync(fx.cfg, 0o700); }
  assert.equal(saved(fx).on, true, "the write failed: off in memory only");
  wg = true;
  assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: true });
  assert.equal(fx.rt.state().paused, undefined);
});

test("[w114e39fb-b11] after a Turn off that failed for a taken port, the way out reads the session list again", async () => {
  for (const how of ["listen", "continue"] as const) {
    const [taken, other] = [await freePort(), await freePort()];
    let calls = 0;
    const fx = await mk(taken, true, LOGIN, {
      ...owner, hostSessions: undefined, hostSessionsRefreshMs: 5, loadHostSessions: async () => { calls++; return []; },
    });
    const release = await hold(taken);
    try {
      await fx.rt.start();
      assert.equal(await turnOff(fx.rt), false);
      if (how === "continue") await release();
      assert.deepEqual(await change(fx.rt, how === "listen" ? { kind: "listen", port: other, proxies: [] } : { kind: "continue" }), { ok: true }, how);
      const before = calls;
      await sleep(40);
      assert.ok(calls > before, how);
    } finally { if (how === "listen") await release(); await fx.rt.stop(); }
  }
});

test("[w114e39fb-b11] no session list calls while off, also after a start", async () => {
  let calls = 0;
  const fx = await mk(await freePort(), false, LOGIN, {
    ...owner, hostSessions: undefined, hostSessionsRefreshMs: 5, loadHostSessions: async () => { calls++; return []; },
  });
  await fx.rt.start();
  await sleep(40);
  assert.equal(calls, 0);
  assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: true });
  await sleep(40);
  assert.ok(calls > 0);
});

test("[w114e39fb-b11] with the port still taken, Continue and Turn on say so", async () => {
  const port = await freePort();
  const fx = await mk(port, true, LOGIN, owner);
  const release = await hold(port);
  try {
    await fx.rt.start();
    assert.deepEqual(await change(fx.rt, { kind: "continue" }), { ok: false, reason: "port_in_use" });
    assert.deepEqual(await change(fx.rt, { kind: "on" }), { ok: false, reason: "port_in_use" });
  } finally { await release(); }
});

test("[w114e39fb-b11] saving the same port and proxy starts a paused API once the cause is gone", async () => {
  for (const cause of ["port_in_use", "proxy_unavailable", "not_started"] as const) {
    const port = await freePort();
    let wg = false, slow = 300;
    // an IPv4-mapped loopback address: not "loopback" to the page's proxy check, and it can be bound here
    const listen = cause === "proxy_unavailable" ? { port, publicName: "relay.example", proxies: ["10.8.0.2"] } : { port, proxies: [] as string[] };
    const fx = await mk(port, true, LOGIN, {
      ...owner, proxyHost: "::ffff:127.0.0.2", isWireGuard: () => wg,
      ...(cause === "not_started" ? { switchTimeoutMs: 100, listenerDeps: { loadStore: () => sleep(slow) } } : {}),
    });
    putFile(join(fx.cfg, INTEGRATIONS_FILE), JSON.stringify({ ...saved(fx), listen }) + "\n");
    const release = cause === "port_in_use" ? await hold(port) : undefined;
    await fx.rt.start();
    assert.equal(fx.rt.state().paused, cause);
    await release?.();
    wg = true;
    slow = 0;
    await sleep(cause === "not_started" ? 350 : 0);
    assert.deepEqual(await change(fx.rt, { kind: "listen", ...listen }), { ok: true }, cause);
    assert.equal(fx.rt.ready(), true, cause);
    assert.equal(fx.rt.state().paused, undefined, cause);
    await fx.rt.stop();
  }
});

test("[w114e39fb-b15] a settings file swapped in just before the store is read again is not loaded", async () => {
  let swap: (() => void) | undefined;
  const fx = await mk(await freePort(), true, LOGIN, { ...owner, listenerDeps: { loadStore: () => swap?.() } });
  await fx.rt.start();
  const next = await freePort();
  swap = () => { putFile(join(fx.cfg, INTEGRATIONS_FILE), JSON.stringify({ ...saved(fx), remote: true }) + "\n"); };
  assert.deepEqual(await change(fx.rt, { kind: "listen", port: next, proxies: [] }), { ok: true });
  assert.equal(saved(fx).remote, false);
  assert.equal(fx.rt.state().notice, "foreign_change");
});

// [lc135] rev2 P2-1: the save of new port settings fails and so does the way back: the page must say why nothing is served
for (const way of ["cannot be written either", "does not start"] as const) {
  test(`[lc135] a failed port save whose way back ${way} shows a pause, and Continue serves again`, async () => {
    const [port, next] = [await freePort(), await freePort()];
    let disk: "ok" | "failing" | "broken" = "ok";
    let noStart = false;
    const fx = await mk(port, true, LOGIN, {
      ...owner,
      listenerDeps: { loadStore: () => { if (noStart) { noStart = false; throw new Error("no start"); } } },
      storeOptions: {
        writePrivate: (dir, base, text, o) => {
          // the first write to fail is the one that records the new port
          if (base === INTEGRATIONS_FILE && disk === "failing" && text.includes(`"port":${next}`)) {
            if (way === "does not start") { disk = "ok"; noStart = true; throw new Error("full"); }
            disk = "broken";
          }
          if (base === INTEGRATIONS_FILE && disk === "broken") throw new Error("full");
          writePrivateFile(dir, base, text, o);
        },
      },
    });
    await fx.rt.start();
    disk = "failing";
    assert.deepEqual(await change(fx.rt, { kind: "listen", port: next, proxies: [] }), { ok: false, reason: "write_failed" });
    assert.equal(saved(fx).listen.port, port);
    assert.equal(fx.rt.state().paused, way === "does not start" ? "not_started" : "write_failed");
    disk = "ok";
    assert.deepEqual(await change(fx.rt, { kind: "continue" }), { ok: true });
    assert.equal(fx.rt.state().paused, undefined);
    assert.equal((await get(port, "/api/v1/sessions")).status, 401);
    assert.equal(await portIsFree(next), true);
  });
}
