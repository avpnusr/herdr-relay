// w114e39fb-b7: listener tests over real sockets on 127.0.0.1 (design 7; A1-A3, A26, A33).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import { connect, createServer as netServer, type Server as NetServer } from "node:net";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "../testtmp.ts";
import { PROBLEM_SCHEMA, PROBLEM_STATUS, validateValue, type ProblemCode } from "../../shared/agentapi.ts";
import { INTEGRATIONS_FILE, readListen, type AgentListen, type IntegrationsFile } from "./store.ts";
import { listenerRefusal, startAgentListener, type ListenerDeps, type ListenerStart, type TransportConfig } from "./listener.ts";

const LOGIN_FP = "a".repeat(64);
const roots: string[] = [];
const blockers: Server[] = [];
const listeners: { close(): Promise<void> }[] = [];
after(async () => {
  for (const l of listeners) { try { await l.close(); } catch { /* gone */ } }
  for (const s of blockers) { try { s.closeAllConnections?.(); await new Promise<void>((r) => s.close(() => r())); } catch { /* gone */ } }
  for (const r of roots) {
    try { chmodSync(r, 0o700); } catch { /* gone */ }
    try { rmSync(r, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
const putFile = (path: string, text: string): void => {
  const dir = join(path, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, text);
  chmodSync(path, 0o600);
};
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const tryPort = (attempt: number): void => {
    if (attempt > 200) { reject(new Error("no free port")); return; }
    const p = 20000 + Math.floor(Math.random() * 10000);
    const s = netServer();
    s.once("error", () => { tryPort(attempt + 1); });
    s.listen(p, "127.0.0.1", () => { s.close(() => resolve(p)); });
  };
  tryPort(0);
});
const mkConfigDir = (port: number, listen: Partial<AgentListen> & { on?: boolean } = {}): { root: string; cfgDir: string; port: number } => {
  const root = realpathSync(tmpDir("w114-b7-listener-"));
  roots.push(root);
  const cfgDir = join(root, "cfg");
  mkdirSync(cfgDir, { mode: 0o700 });
  chmodSync(cfgDir, 0o700);
  const listenObj: AgentListen = {
    port, proxies: listen.proxies ?? [],
    ...(listen.publicName !== undefined ? { publicName: listen.publicName } : {}),
  };
  const fixture: IntegrationsFile = {
    v: 1, on: listen.on ?? true, remote: false, loginFp: LOGIN_FP, listen: listenObj, sessions: [], integrations: [],
  };
  putFile(join(cfgDir, INTEGRATIONS_FILE), JSON.stringify(fixture) + "\n");
  return { root, cfgDir, port };
};
const writeListen = (cfgDir: string, port: number, listen: Partial<AgentListen> & { on?: boolean } = {}): void => {
  const fixture: IntegrationsFile = {
    v: 1, on: listen.on ?? true, remote: false, loginFp: LOGIN_FP,
    listen: { port, proxies: listen.proxies ?? [], ...(listen.publicName !== undefined ? { publicName: listen.publicName } : {}) },
    sessions: [], integrations: [],
  };
  writeFileSync(join(cfgDir, INTEGRATIONS_FILE), JSON.stringify(fixture) + "\n");
  chmodSync(join(cfgDir, INTEGRATIONS_FILE), 0o600);
};
const mkHandler = () => {
  const called: { url: string; headers: IncomingHttpHeaders }[] = [];
  const handler = (req: IncomingMessage, res: import("node:http").ServerResponse): void => {
    called.push({ url: req.url ?? "", headers: req.headers });
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  };
  return { called, handler };
};
const start = async (cfgDir: string, port: number, o: Partial<ListenerDeps> & { listen?: Partial<AgentListen> } = {}): Promise<{ result: ListenerStart; called: { url: string; headers: IncomingHttpHeaders }[] }> => {
  const h = mkHandler();
  const result = await startAgentListener({
    configDir: cfgDir, uid: process.getuid?.() ?? 0, handler: h.handler,
    isWireGuard: () => false,
    ...o,
  });
  if (result.ok) listeners.push(result);
  return { result, called: h.called };
};
const req = (port: number, o: { method?: string; path?: string; host?: string; address?: string; headers?: Record<string, string | string[]> } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> =>
  new Promise((resolve, reject) => {
    const headers: Record<string, string | string[]> = { ...(o.headers ?? {}) };
    if (headers.host === undefined) headers.host = o.host ?? `127.0.0.1:${port}`;
    const r = httpRequest({ host: o.address ?? "127.0.0.1", port, method: o.method ?? "GET", path: o.path ?? "/api/v1/sessions", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject);
    r.end();
  });
const rawHttp = (port: number, text: string, timeoutMs = 2_000, address = "127.0.0.1"): Promise<string> =>
  new Promise((resolve, reject) => {
    const sock = connect({ host: address, port });
    const chunks: Buffer[] = [];
    const t = setTimeout(() => { sock.destroy(); reject(new Error("raw timeout")); }, timeoutMs);
    sock.on("connect", () => sock.write(text));
    sock.on("data", (c: Buffer) => chunks.push(c));
    sock.on("end", () => { clearTimeout(t); resolve(Buffer.concat(chunks).toString("utf8")); });
    sock.on("close", () => { clearTimeout(t); resolve(Buffer.concat(chunks).toString("utf8")); });
    sock.on("error", (e) => { clearTimeout(t); reject(e); });
  });
const parseRaw = (text: string): { status: number; headers: Record<string, string>; body: string } => {
  const i = text.indexOf("\r\n\r\n");
  assert.ok(i >= 0, "response has headers");
  const lines = text.slice(0, i).split("\r\n");
  const status = Number(/^HTTP\/1\.1 (\d+)/.exec(lines[0] ?? "")?.[1]);
  const headers: Record<string, string> = {};
  for (const l of lines.slice(1)) {
    const k = l.indexOf(":");
    if (k > 0) headers[l.slice(0, k).toLowerCase()] = l.slice(k + 1).trim();
  }
  return { status, headers, body: text.slice(i + 4) };
};
const expectProblem = (r: { status: number; headers: IncomingHttpHeaders | Record<string, string>; body: string }, code: ProblemCode): void => {
  assert.equal(r.status, PROBLEM_STATUS[code]);
  const ctype = (r.headers as IncomingHttpHeaders)["content-type"];
  assert.equal(ctype, "application/problem+json");
  const p = JSON.parse(r.body) as Record<string, unknown>;
  assert.equal(p.code, code);
  assert.equal(p.status, PROBLEM_STATUS[code]);
  assert.deepEqual(validateValue(PROBLEM_SCHEMA, p), []);
};
const bindBlock = (port: number, host = "127.0.0.1"): Promise<Server> => new Promise((resolve, reject) => {
  const s = createServer((_req, res) => { res.end(); });
  s.once("error", reject);
  s.listen(port, host, () => resolve(s));
});
const canBind = (port: number, host = "127.0.0.1"): Promise<boolean> => new Promise((resolve) => {
  const s = netServer();
  s.once("error", () => resolve(false));
  s.listen(port, host, () => { s.close(() => resolve(true)); });
});

test("[w114-b7] A26: read listen, bind, read again, then loadStore; start/stop leaves no socket", async () => {
  const port = await freePort();
  const { cfgDir } = mkConfigDir(port);
  const order: string[] = [];
  let reads = 0;
  const realRead = readListen;
  const h = mkHandler();
  const result = await startAgentListener({
    configDir: cfgDir, uid: process.getuid?.() ?? 0, handler: h.handler, isWireGuard: () => false,
    readListen: (cfg, uid) => { reads++; order.push(`read${reads}`); return realRead(cfg, uid); },
    loadStore: async () => {
      order.push("load");
      const bound = await new Promise<boolean>((resolve) => {
        const s = connect({ host: "127.0.0.1", port });
        s.once("connect", () => { s.destroy(); resolve(true); });
        s.once("error", () => resolve(false));
      });
      assert.equal(bound, true, "the port is bound before loadStore runs");
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  listeners.push(result);
  assert.deepEqual(order, ["read1", "read2", "load"]);
  assert.equal(reads, 2);
  assert.equal(result.port, port);
  assert.equal(result.proxy, false);
  const r = await req(port, { path: "/api/v1/sessions" });
  assert.equal(r.status, 200);
  assert.equal(r.body, "ok");
  assert.equal(h.called.length, 1);
  await result.close();
  await result.close(); // idempotent
  assert.equal(await canBind(port), true, "no listening socket left after close");
});

test("[w114-b7] off, missing config, port taken (reported, no file written), change between reads", async () => {
  const portOff = await freePort();
  const offCfg = mkConfigDir(portOff, { on: false });
  let loaded = false;
  const off = await start(offCfg.cfgDir, portOff, { loadStore: () => { loaded = true; } });
  assert.equal(off.result.ok, false);
  if (!off.result.ok) assert.equal(off.result.reason, "off");
  assert.equal(loaded, false);
  assert.equal(await canBind(portOff), true);

  const root = realpathSync(tmpDir("w114-b7-empty-"));
  roots.push(root);
  const emptyCfg = join(root, "cfg");
  mkdirSync(emptyCfg, { mode: 0o700 }); chmodSync(emptyCfg, 0o700);
  const missing = await start(emptyCfg, 0);
  assert.equal(missing.result.ok, false);
  if (!missing.result.ok) assert.equal(missing.result.reason, "unavailable");

  const port = await freePort();
  const { cfgDir } = mkConfigDir(port);
  const blocker = await bindBlock(port);
  blockers.push(blocker);
  const file = join(cfgDir, INTEGRATIONS_FILE);
  const before = { entries: readdirSync(cfgDir), content: readFileSync(file, "utf8"), mtime: statSync(file).mtimeMs };
  let loaded2 = false;
  const taken = await start(cfgDir, port, { loadStore: () => { loaded2 = true; } });
  assert.equal(taken.result.ok, false);
  if (!taken.result.ok) assert.equal(taken.result.reason, "port_in_use");
  assert.equal(loaded2, false);
  assert.deepEqual(readdirSync(cfgDir), before.entries);
  assert.equal(readFileSync(file, "utf8"), before.content);
  assert.equal(statSync(file).mtimeMs, before.mtime);

  // The second read can turn the switch off or change the port: the just-bound socket is closed.
  for (const second of ["off", "changed"] as const) {
    const p = await freePort();
    const c = mkConfigDir(p);
    const real = readListen;
    let n = 0;
    const r = await start(c.cfgDir, p, {
      readListen: (dir, uid) => {
        n++;
        if (n === 1) return real(dir, uid);
        const first = real(dir, uid);
        if (!first.ok) return first;
        if (second === "off") return { ok: true, value: { on: false, listen: first.value.listen } };
        return { ok: true, value: { on: true, listen: { ...first.value.listen, port: p + 1 } } };
      },
    });
    assert.equal(r.result.ok, false);
    if (!r.result.ok) assert.equal(r.result.reason, second === "off" ? "off" : "listen_changed");
    assert.equal(await canBind(p), true, "closed after the second read refused");
  }
});

test("[w114-b7] loopback rules (section 7): local hosts, no forwarded headers, public name + XFP https, secret query, huge header", async () => {
  const port = await freePort();
  const { cfgDir } = mkConfigDir(port, { publicName: "relay.example.test" });
  const { result, called } = await start(cfgDir, port);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
    const r = await req(port, { host });
    assert.equal(r.status, 200, host);
  }
  assert.equal(called.length, 3);

  expectProblem(await req(port, { host: "evil.example" }), "misdirected");
  expectProblem(await req(port, { host: `127.0.0.1:${port + 1}` }), "misdirected");
  for (const [name, value] of [["forwarded", "for=1.2.3.4"], ["via", "1.1 proxy"], ["x-forwarded-proto", "https"], ["x-forwarded-for", "1.2.3.4"]] as const) {
    expectProblem(await req(port, { headers: { [name]: value } }), "secure-transport-required");
  }
  // Local TLS proxy: the one public name plus exactly one X-Forwarded-Proto: https.
  assert.equal((await req(port, { host: "relay.example.test", headers: { "x-forwarded-proto": "https" } })).status, 200);
  expectProblem(await req(port, { host: "relay.example.test" }), "secure-transport-required");
  expectProblem(await req(port, { host: "relay.example.test", headers: { "x-forwarded-proto": "http" } }), "secure-transport-required");
  const dup = parseRaw(await rawHttp(port, `GET /api/v1/sessions HTTP/1.1\r\nHost: relay.example.test\r\nX-Forwarded-Proto: https\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n`));
  expectProblem(dup, "secure-transport-required");
  // Section 7 rule 1: secret-looking query names and over-long URLs are refused before the handler.
  expectProblem(await req(port, { path: "/api/v1/sessions?token=x" }), "bad-request");
  const longUrl = `/api/v1/sessions?cursor=${"a".repeat(2100)}`;
  const long = parseRaw(await rawHttp(port, `GET ${longUrl} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
  expectProblem(long, "bad-request");
  // Node's header size limit (8192) rejects an oversized header before the handler.
  const huge = await rawHttp(port, `GET /api/v1/sessions HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Big: ${"a".repeat(9000)}\r\nConnection: close\r\n\r\n`);
  assert.match(huge, /^HTTP\/1\.1 431 /);
  assert.equal(called.length, 4, "refused requests never reached the REST handler");
});

test("[w114-b7] non-loopback peer is refused before the handler even on the loopback listener", () => {
  const fake = {
    rawHeaders: ["Host", "127.0.0.1:20000"],
    headers: { host: "127.0.0.1:20000" },
    url: "/api/v1/sessions",
    socket: { remoteAddress: "10.0.0.5", localAddress: "127.0.0.1" },
  } as unknown as IncomingMessage;
  assert.equal(listenerRefusal(fake, { mode: "loopback", port: 20000 }), "secure-transport-required");
});

test("[w114-b7] A3 proxy mode: listed peer, WireGuard local address, one public Host, XFP https once; every refusal is before the handler", async () => {
  const port = await freePort();
  const { cfgDir } = mkConfigDir(port, { proxies: ["127.0.0.1"], publicName: "relay.example.test" });
  let wg = true;
  const wgSeen: string[] = [];
  const h = mkHandler();
  const result = await startAgentListener({
    configDir: cfgDir, uid: process.getuid?.() ?? 0, handler: h.handler,
    proxyHost: "127.0.0.2",
    isWireGuard: (a) => { wgSeen.push(a); return wg && a === "127.0.0.2"; },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  listeners.push(result);
  assert.equal(result.proxy, true);
  // Loopback still works on 127.0.0.1:port.
  assert.equal((await req(port, { host: `127.0.0.1:${port}` })).status, 200);
  // Proxy socket accepts exactly one row: listed peer 127.0.0.1, local 127.0.0.2 WG, Host public, XFP https once.
  const good = await req(port, { address: "127.0.0.2", host: "relay.example.test", headers: { "x-forwarded-proto": "https" } });
  assert.equal(good.status, 200);
  assert.equal(h.called.length, 2);
  expectProblem(await req(port, { address: "127.0.0.2", host: "other.example.test", headers: { "x-forwarded-proto": "https" } }), "misdirected");
  expectProblem(await req(port, { address: "127.0.0.2", host: "127.0.0.1:" + port, headers: { "x-forwarded-proto": "https" } }), "misdirected");
  expectProblem(await req(port, { address: "127.0.0.2", host: "relay.example.test" }), "secure-transport-required");
  expectProblem(await req(port, { address: "127.0.0.2", host: "relay.example.test", headers: { "x-forwarded-proto": "http" } }), "secure-transport-required");
  const dup = parseRaw(await rawHttp(port, `GET /api/v1/sessions HTTP/1.1\r\nHost: relay.example.test\r\nX-Forwarded-Proto: https\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n`, 2_000, "127.0.0.2"));
  expectProblem(dup, "secure-transport-required");
  // The WireGuard check is asked again per request, not only at start.
  wg = false;
  expectProblem(await req(port, { address: "127.0.0.2", host: "relay.example.test", headers: { "x-forwarded-proto": "https" } }), "secure-transport-required");
  wg = true;
  assert.equal(wgSeen.includes("127.0.0.2"), true);
  assert.equal(h.called.length, 2);
  await result.close();
  assert.equal(await canBind(port, "127.0.0.1"), true);
  assert.equal(await canBind(port, "127.0.0.2"), true);

  // Unlisted peer: proxy socket refuses before the handler.
  const port2 = await freePort();
  const c2 = mkConfigDir(port2, { proxies: ["10.9.9.9"], publicName: "relay.example.test" });
  const r2 = await start(c2.cfgDir, port2, { proxyHost: "127.0.0.2", isWireGuard: (a) => a === "127.0.0.2" });
  assert.equal(r2.result.ok, true);
  if (!r2.result.ok) return;
  assert.equal(r2.result.proxy, true);
  await assert.rejects(req(port2, { address: "127.0.0.2", host: "relay.example.test", headers: { "x-forwarded-proto": "https" } }), /hang up|ECONNRESET/);
  assert.equal(r2.called.length, 0);
  // also one that sends nothing: it does not wait for the header timeout
  const silent = connect({ host: "127.0.0.2", port: port2 });
  silent.on("error", () => {});
  silent.resume();
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => { silent.destroy(); reject(new Error("still connected")); }, 1_000);
    silent.on("close", () => { clearTimeout(t); resolve(); });
  });
});

test("[w114-b7] A3/A33 proxy start failures close the loopback port and bind nothing: WG false, no name, bad address, proxy port taken", async () => {
  const cases: { listen: Partial<AgentListen>; proxyHost?: string; wg: boolean; reason: string; detail?: string }[] = [
    { listen: { proxies: ["127.0.0.1"], publicName: "relay.example.test" }, proxyHost: "127.0.0.2", wg: false, reason: "proxy_unavailable", detail: "not_wireguard" },
    { listen: { proxies: ["127.0.0.1"] }, proxyHost: "127.0.0.2", wg: true, reason: "proxy_unavailable", detail: "no_public_name" },
    { listen: { proxies: ["127.0.0.1"], publicName: "relay.example.test" }, proxyHost: "0.0.0.0", wg: true, reason: "proxy_unavailable", detail: "bad_address" },
    { listen: { proxies: ["127.0.0.1"], publicName: "relay.example.test" }, proxyHost: "relay.example.test", wg: true, reason: "proxy_unavailable", detail: "bad_address" },
  ];
  for (const c of cases) {
    const port = await freePort();
    const cfg = mkConfigDir(port, c.listen);
    const r = await start(cfg.cfgDir, port, { ...(c.proxyHost !== undefined ? { proxyHost: c.proxyHost } : {}), isWireGuard: () => c.wg });
    assert.equal(r.result.ok, false);
    if (!r.result.ok) {
      assert.equal(r.result.reason, c.reason);
      assert.equal(r.result.detail, c.detail);
    }
    assert.equal(await canBind(port), true, "loopback socket closed on proxy refusal");
    assert.equal(await canBind(port, "127.0.0.2"), true, "no proxy socket");
  }
  const port = await freePort();
  const cfg = mkConfigDir(port, { proxies: ["127.0.0.1"], publicName: "relay.example.test" });
  const blocker = await bindBlock(port, "127.0.0.2");
  blockers.push(blocker);
  const taken = await start(cfg.cfgDir, port, { proxyHost: "127.0.0.2", isWireGuard: () => true });
  assert.equal(taken.result.ok, false);
  if (!taken.result.ok) assert.equal(taken.result.reason, "port_in_use");
  assert.equal(await canBind(port), true, "loopback socket closed when the proxy bind failed");

  // Proxy mode key but no proxies listed: only the loopback socket is bound.
  const p3 = await freePort();
  const c3 = mkConfigDir(p3, { publicName: "relay.example.test", proxies: [] });
  const r3 = await start(c3.cfgDir, p3, { proxyHost: "127.0.0.2", isWireGuard: () => true });
  assert.equal(r3.result.ok, true);
  if (!r3.result.ok) return;
  assert.equal(r3.result.proxy, false);
  assert.equal(await canBind(p3, "127.0.0.2"), true, "no proxy socket when proxies is empty");
});

// ---- w114e39fb-b7f: review findings -------------------------------------------------------------

const PUBLIC = "relay.example.test";
const snapshot = (cfgDir: string) => {
  const entries = readdirSync(cfgDir);
  return { entries, files: entries.map((e) => [readFileSync(join(cfgDir, e), "utf8"), statSync(join(cfgDir, e)).mtimeMs]) };
};
const emptyDir = (): string => {
  const root = realpathSync(tmpDir("w114-b7f-empty-"));
  roots.push(root);
  const cfgDir = join(root, "cfg");
  mkdirSync(cfgDir, { mode: 0o700 }); chmodSync(cfgDir, 0o700);
  return cfgDir;
};
const startWith = async (cfgDir: string, o: Parameters<typeof startAgentListener>[1], over: Partial<ListenerDeps> = {}) => {
  const h = mkHandler();
  const result = await startAgentListener({ configDir: cfgDir, uid: process.getuid?.() ?? 0, handler: h.handler, isWireGuard: () => false, ...over }, o);
  if (result.ok) listeners.push(result);
  return { result, called: h.called };
};
const reason = (r: ListenerStart): string => (r.ok ? "ok" : r.reason);

test("[w114e39fb-b7f] turning on: binds with the given listen block while the file says off or does not exist", async () => {
  for (const kind of ["off", "missing"] as const) {
    const port = await freePort();
    const cfgDir = kind === "off" ? mkConfigDir(port + 1, { on: false }).cfgDir : emptyDir();
    const before = snapshot(cfgDir);
    let loads = 0;
    let boundAtLoad = false;
    const { result } = await startWith(cfgDir, { turnOn: { port, proxies: [] } }, {
      loadStore: async () => { loads++; boundAtLoad = !(await canBind(port)); },
    });
    assert.equal(reason(result), "ok", kind);
    assert.deepEqual([loads, boundAtLoad], [1, true]);
    assert.equal((await req(port)).status, 200);
    assert.deepEqual(snapshot(cfgDir), before, "the listener writes nothing");
  }
  // port taken: nothing is loaded
  const port = await freePort();
  blockers.push(await bindBlock(port));
  let loaded = false;
  const taken = await startWith(emptyDir(), { turnOn: { port, proxies: [] } }, { loadStore: () => { loaded = true; } });
  assert.deepEqual([reason(taken.result), loaded], ["port_in_use", false]);
  // already on, damaged file, bad port
  const p2 = await freePort();
  assert.equal(reason((await startWith(mkConfigDir(p2).cfgDir, { turnOn: { port: p2, proxies: [] } })).result), "already_on");
  assert.equal(await canBind(p2), true);
  const damaged = mkConfigDir(p2, { on: false }).cfgDir;
  writeFileSync(join(damaged, INTEGRATIONS_FILE), "damaged");
  assert.equal(reason((await startWith(damaged, { turnOn: { port: p2, proxies: [] } })).result), "unavailable");
  assert.equal(await canBind(p2), true);
  assert.equal(reason((await startWith(emptyDir(), { turnOn: { port: 80, proxies: [] } })).result), "unavailable");
  // the proxy socket follows the given block
  const p3 = await freePort();
  const proxy = await startWith(emptyDir(), { turnOn: { port: p3, proxies: ["127.0.0.1"], publicName: PUBLIC } }, { proxyHost: "127.0.0.2", isWireGuard: () => true });
  assert.equal(proxy.result.ok && proxy.result.proxy, true);
});

test("[w114e39fb-b7f] nothing reaches the handler before the store is loaded", async () => {
  const port = await freePort();
  const { cfgDir } = mkConfigDir(port);
  let early: Awaited<ReturnType<typeof req>> | undefined;
  const { result, called } = await startWith(cfgDir, undefined, { loadStore: async () => { early = await req(port); } });
  assert.equal(result.ok, true);
  expectProblem(early!, "busy");
  assert.equal(early!.headers["retry-after"], "30");
  assert.equal(called.length, 0);
  assert.equal((await req(port)).status, 200);
});

test("[w114e39fb-b7f] a later error on the listening socket is logged, not thrown; connections are capped", async () => {
  const port = await freePort();
  const lines: string[] = [];
  const { result } = await startWith(mkConfigDir(port).cfgDir, undefined, { log: (l) => lines.push(l) });
  assert.equal(result.ok, true);
  let server: (Server & NetServer) | undefined;
  const seen = (m: unknown): void => { server = (m as { server: Server }).server as Server & NetServer; };
  subscribe("http.server.request.start", seen);
  try { await req(port); } finally { unsubscribe("http.server.request.start", seen); }
  assert.ok(server !== undefined);
  assert.equal(server.maxConnections, 128);
  server.emit("error", new Error("accept failed /secret/path"));
  assert.deepEqual(lines, ["agent-api: listening socket error"]);
});

test("[w114e39fb-b7f] headers after the first hundred are still seen", async () => {
  const port = await freePort();
  const { cfgDir } = mkConfigDir(port, { proxies: ["127.0.0.1"], publicName: PUBLIC });
  const { result, called } = await startWith(cfgDir, undefined, { proxyHost: "127.0.0.2", isWireGuard: () => true });
  assert.equal(result.ok, true);
  const many = Array.from({ length: 200 }, (_, i) => `a${i}: 1\r\n`).join("");
  const send = async (host: string, head: string, address?: string) => parseRaw(await rawHttp(port,
    `GET /api/v1/sessions HTTP/1.1\r\nHost: ${host}\r\n${head}Connection: close\r\n\r\n`, 2_000, address));
  expectProblem(await send(`127.0.0.1:${port}`, `${many}Forwarded: for=1.2.3.4\r\n`), "secure-transport-required");
  expectProblem(await send(PUBLIC, `X-Forwarded-Proto: https\r\n${many}X-Forwarded-Proto: http\r\n`, "127.0.0.2"), "secure-transport-required");
  assert.equal(called.length, 0);
  assert.equal((await send(`127.0.0.1:${port}`, `${many}Origin: https://evil.example\r\n`)).status, 200);
  assert.equal(called[0]!.headers.origin, "https://evil.example", "the handler sees it and refuses it");
});

test("[w114e39fb-b7f] a listed proxy matches in any spelling of its address", () => {
  const refusal = (remote: string, listed: string) => listenerRefusal({
    rawHeaders: ["Host", PUBLIC, "X-Forwarded-Proto", "https"], headers: { host: PUBLIC }, method: "GET",
    url: "/api/v1/sessions", socket: { remoteAddress: remote, localAddress: "10.0.0.1" },
  } as unknown as IncomingMessage, { mode: "proxy", port: 20000, publicName: PUBLIC, proxies: [listed], isWireGuard: () => true });
  for (const [remote, listed] of [
    ["fd00::2", "fd00:0:0:0:0:0:0:2"], ["fd00::2", "FD00:0000:0000:0000:0000:0000:0000:0002"],
    ["::ffff:10.0.0.2", "10.0.0.2"], ["10.0.0.2", "::ffff:10.0.0.2"],
  ] as const) assert.equal(refusal(remote, listed), undefined, `${remote} ${listed}`);
  assert.equal(refusal("fd00::3", "fd00::2"), "secure-transport-required");
  assert.equal(refusal("10.0.0.3", "10.0.0.2"), "secure-transport-required");
  assert.equal(refusal("10.0.0.2", "not-an-address"), "secure-transport-required");
});

// ---- rules no test would have missed (rev1 point 10) --------------------------------------------

test("[w114e39fb-b7f] close() ends an open connection", async () => {
  const port = await freePort();
  const { result } = await startWith(mkConfigDir(port).cfgDir, undefined);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const sock = connect({ host: "127.0.0.1", port });
  sock.on("error", () => {});
  sock.resume();
  let gone = false;
  sock.on("close", () => { gone = true; });
  await new Promise<void>((resolve) => sock.once("connect", () => { sock.write("GET / HTTP/1.1\r\n"); resolve(); }));
  await new Promise((r) => setTimeout(r, 50));
  await result.close();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(gone, true);
});

test("[w114e39fb-b7f] a throwing loadStore or a failing second read closes both sockets", async () => {
  const port = await freePort();
  const { cfgDir } = mkConfigDir(port, { proxies: ["127.0.0.1"], publicName: PUBLIC });
  const proxy = { proxyHost: "127.0.0.2", isWireGuard: () => true };
  const thrown = await startWith(cfgDir, undefined, { ...proxy, loadStore: () => { throw new Error("boom"); } });
  assert.equal(reason(thrown.result), "failed");
  assert.deepEqual([await canBind(port), await canBind(port, "127.0.0.2")], [true, true]);
  for (const second of [() => ({ ok: false as const, reason: "corrupt" as const }), () => { throw new Error("boom"); }]) {
    let n = 0;
    const r = await startWith(cfgDir, undefined, { ...proxy, readListen: (d, u) => (++n === 1 ? readListen(d, u) : second()) });
    assert.equal(reason(r.result), "unavailable");
    assert.equal(await canBind(port), true);
  }
});

test("[w114e39fb-b7f] a throwing handler answers 500", async () => {
  for (const handler of [() => { throw new Error("boom"); }, async () => { throw new Error("boom"); }]) {
    const port = await freePort();
    const { result } = await startWith(mkConfigDir(port).cfgDir, undefined, { handler });
    assert.equal(result.ok, true);
    expectProblem(await req(port), "internal");
  }
});

test("[w114e39fb-b8b] replace starts a new listen block only while the file says on", async () => {
  const p1 = await freePort();
  const p2 = await freePort();
  const c = mkConfigDir(p1, { on: true });
  const before = snapshot(c.cfgDir);
  const r = await startWith(c.cfgDir, { replace: { port: p2, proxies: [] } });
  assert.equal(reason(r.result), "ok", JSON.stringify(r.result));
  if (r.result.ok) {
    assert.equal(r.result.port, p2);
    assert.equal((await req(p2)).status, 200);
    await r.result.close();
  }
  assert.deepEqual(snapshot(c.cfgDir), before, "replace writes nothing");

  // same port after the old listener closed: starts with the new values
  const same = mkConfigDir(p1, { on: true });
  const first = await startWith(same.cfgDir, {});
  assert.equal(reason(first.result), "ok");
  if (first.result.ok) await first.result.close();
  const again = await startWith(same.cfgDir, { replace: { port: p1, proxies: [] } }, { proxyHost: "127.0.0.1", isWireGuard: () => false });
  assert.equal(reason(again.result), "ok");
  if (again.result.ok) await again.result.close();

  // off/missing/damaged and both modes at once refuse
  assert.equal(reason((await startWith(mkConfigDir(p1, { on: false }).cfgDir, { replace: { port: p2, proxies: [] } })).result), "off");
  assert.equal(reason((await startWith(emptyDir(), { replace: { port: p2, proxies: [] } })).result), "unavailable");
  assert.equal(reason((await startWith(emptyDir(), { turnOn: { port: p2, proxies: [] }, replace: { port: p2, proxies: [] } })).result), "unavailable");
  const damaged = mkConfigDir(p1, { on: true }).cfgDir;
  writeFileSync(join(damaged, INTEGRATIONS_FILE), "damaged");
  assert.equal(reason((await startWith(damaged, { replace: { port: p2, proxies: [] } })).result), "unavailable");

  // the recorded listen changes between the two reads: refused, new port free again
  const p3 = await freePort();
  const base = mkConfigDir(p1, { on: true });
  let reads = 0;
  const changed = await startWith(base.cfgDir, { replace: { port: p3, proxies: [] } }, {
    readListen: () => {
      reads++;
      if (reads === 1) return { ok: true, value: { on: true, listen: { port: p1, proxies: [] } } };
      return { ok: true, value: { on: true, listen: { port: p1 + 1, proxies: [] } } };
    },
  });
  assert.equal(reason(changed.result), "listen_changed");
  assert.equal(await canBind(p3), true);
});
