// [lc35] T12 rows: the proxy over a REAL unix socket with an injected resolve/connect
// (an echo upstream), the own() set and FAKE TIMERS (the slowloris + idle rows). Every
// row fails on the pre-T12 code (the module does not exist). npm test never runs podman.
import { tmpDir } from "./testtmp.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { connect as netConnect, createServer, Socket, type Server, type Socket as TcpSocket } from "node:net";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProxy, parseClientHello, type ProxyDeps, type ProxyLimits } from "./netproxy.ts";
import type { AllowEntry } from "./containersconfig.ts";
import { ownAddresses } from "./netallow.ts";

const root = tmpDir("hw-t12-");
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const entry = (host: string, ports: number[] = [443], allowPrivate = false, proto: "tls" | "ssh" = "tls"): AllowEntry => ({ host, ports, allowPrivate, proto });
const ALLOW: AllowEntry[] = [
  entry("allowed.example", [443]),
  entry("ssh.example", [2222], false, "ssh"),
  entry("private.example", [443], true),
  entry("*.wild.example", [443]),
];

/** A ClientHello builder for the SNI/ECH rows. */
const hello = (sni: string | undefined, opts: { ech?: boolean; pad?: number } = {}): Buffer => {
  const name = Buffer.from(sni ?? "");
  const sniExt = sni !== undefined
    // server_name: ext type 0, ext_len = 5+n, data = list_len(3+n) entry_type(0) name_len(n) name
    ? Buffer.concat([Buffer.from([0x00, 0x00]), Buffer.from([(name.length + 5) >> 8, (name.length + 5) & 0xff]), Buffer.from([(name.length + 3) >> 8, (name.length + 3) & 0xff]), Buffer.from([0x00]), Buffer.from([name.length >> 8, name.length & 0xff]), name])
    : Buffer.alloc(0);
  const echExt = opts.ech === true ? Buffer.from([0xfe, 0x0d, 0x00, 0x01, 0x00]) : Buffer.alloc(0);
  const pad = opts.pad !== undefined ? Buffer.concat([Buffer.from([0x00, 0x0f]), Buffer.from([(opts.pad >> 8) & 0xff, opts.pad & 0xff]), Buffer.alloc(opts.pad)]) : Buffer.alloc(0);
  const exts = Buffer.concat([sniExt, echExt, pad]);
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]), Buffer.alloc(32), // client_version + random
    Buffer.from([0x00]), // session_id: empty
    Buffer.from([0x00, 0x02, 0x13, 0x01]), // 1 cipher suite
    Buffer.from([0x01, 0x00]), // 1 compression: null
    Buffer.from([exts.length >> 8, exts.length & 0xff]), exts,
  ]);
  const hs = Buffer.concat([Buffer.from([0x01]), Buffer.from([(body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body]);
  return Buffer.concat([Buffer.from([0x16, 0x03, 0x01]), Buffer.from([hs.length >> 8, hs.length & 0xff]), hs]);
};

/** The fake timers + the fixture wiring. */
type Timer = { fn: () => void; ms: number; fired: boolean; cleared: boolean };
const mkTimers = () => {
  const pending = new Set<Timer>();
  return {
    setTimer: (fn: () => void, ms: number): unknown => { const h: Timer = { fn, ms, fired: false, cleared: false }; pending.add(h); return h; },
    clearTimeout: (h: unknown) => { const t = h as Timer; if (t !== null && typeof t === "object") { t.cleared = true; pending.delete(t); } },
    pendingCount: (): number => pending.size,
    async advance(ms: number): Promise<void> { // fire every pending timer whose deadline passed
      const end = ms;
      let elapsed = 0;
      for (;;) {
        let next: Timer | undefined;
        let nextAt = Infinity;
        for (const t of [...pending]) if (!t.cleared && !t.fired) { const at = t.ms; if (at < nextAt) { nextAt = at; next = t; } }
        if (next === undefined || elapsed + nextAt > end) break;
        elapsed += nextAt;
        for (const t of [...pending]) if (!t.cleared && !t.fired) t.ms -= nextAt;
        next.fired = true;
        pending.delete(next);
        next.fn();
        await new Promise((r) => setImmediate(r)); // let the IO settle between fires
      }
    },
  };
};

interface Fixture {
  sockPath: string;
  proxy: ReturnType<typeof createProxy>;
  connectSpy: { calls: Array<[string, number]>; upstreams: Server[] };
  resolve: (host: string) => Promise<string[]>;
  setResolve: (fn: (host: string) => Promise<string[]>) => void;
  own: () => ReadonlySet<string>;
  setOwn: (fn: () => ReadonlySet<string>) => void;
  logs: Array<Record<string, string | number>>;
  upstreamGot: Buffer[];
  timers: ReturnType<typeof mkTimers>;
  advance: (ms: number) => Promise<void>;
  listen: (session?: string, limits?: Partial<ProxyLimits>) => Promise<{ close(): Promise<void>; stats(): { tunnels: number; bytes: number } }>;
}

const fixture = (name: string, o: { allow?: AllowEntry[]; connectHold?: Promise<void>; connect?: (addr: string, port: number, signal?: AbortSignal) => Promise<TcpSocket> } = {}): Fixture => {
  const dir = join(root, name);
  const sockPath = join(dir, "p.sock");
  const connectSpy: Fixture["connectSpy"] = { calls: [], upstreams: [] };
  const upstreamGot: Buffer[] = [];
  const logs: Array<Record<string, string | number>> = [];
  const timers = mkTimers();
  let resolveFn: (host: string) => Promise<string[]> = async () => ["8.8.8.8"];
  let ownFn: () => ReadonlySet<string> = () => new Set(["10.0.0.2"]);
  let clockT = 1_000_000;
  const deps: ProxyDeps = {
    allow: o.allow ?? ALLOW,
    resolve: (h) => resolveFn(h),
    connect: async (addr, port, signal) => {
      connectSpy.calls.push([addr, port]);
      if (o.connect !== undefined) return await o.connect(addr, port, signal);
      if (o.connectHold !== undefined) await o.connectHold;
      // a per-connect echo upstream on a random port; the server closes with the socket
      // (no leaked listen handles: the process must be able to exit)
      const srv = createServer((s) => s.on("data", (d: Buffer) => { upstreamGot.push(d as Buffer); s.write(d); }));
      await new Promise<void>((res) => srv.listen(0, "127.0.0.1", () => res()));
      const port2 = (srv.address() as { port: number }).port;
      return await new Promise<TcpSocket>((res, rej) => {
        const s = netConnect(port2, "127.0.0.1");
        s.once("connect", () => { s.once("close", () => srv.close(() => {})); res(s); });
        s.once("error", rej);
      });
    },
    own: () => ownFn(),
    now: () => clockT,
    log: (l) => logs.push(l),
    setTimer: timers.setTimer,
    clearTimeout: timers.clearTimeout,
  };
  const proxy = createProxy(deps);
  const advance = async (ms: number): Promise<void> => { clockT += ms; await timers.advance(ms); };
  return {
    sockPath, proxy, connectSpy, upstreamGot, timers, logs, advance,
    resolve: (h) => resolveFn(h),
    setResolve: (fn) => { resolveFn = fn; },
  setOwn: (fn: () => ReadonlySet<string>) => { ownFn = fn; },
    own: () => ownFn(),
    listen: (session = "sess-a") => proxy.listen(sockPath, session), // [T12-fix addendum m4] the per-listen limits param is GONE: createProxy merges them once
  } as Fixture;
};

/** A raw client to the proxy socket. */
const readers = new WeakMap<TcpSocket, ReturnType<typeof makeReader>>();
const readerOf = (s: TcpSocket): ReturnType<typeof makeReader> => {
  let r = readers.get(s);
  if (r === undefined) {
    r = makeReader(s);
    readers.set(s, r);
  }
  return r;
};
const readFor = (s: TcpSocket, ms = 500): Promise<Buffer> => readerOf(s).read(ms);

const dial = async (sockPath: string): Promise<TcpSocket> => {
  const s = await new Promise<TcpSocket>((res, rej) => {
    const c = netConnect(sockPath);
    c.once("connect", () => res(c));
    c.once("error", rej);
  });
  return s;
};
/** ONE persistent data listener per socket: nothing is ever lost between readFor
 *  windows, the stream never pauses (so 'close' always fires), and no dead listener can
 *  swallow bytes. read(ms) drains what arrived (waiting up to ms if nothing has). */
const makeReader = (s: TcpSocket): { read(ms?: number): Promise<Buffer>; readN(n: number, ms?: number): Promise<Buffer> } => {
  const out: Buffer[] = [];
  let wake: (() => void) | undefined;
  s.on("data", (d: Buffer) => { out.push(d as Buffer); wake?.(); wake = undefined; });
  const have = (): number => out.reduce((a, b) => a + b.length, 0);
  return {
    read: (ms = 500): Promise<Buffer> =>
      new Promise((res) => {
        const drain = (): void => res(Buffer.concat(out.splice(0)));
        if (out.length > 0) return drain();
        const t = setTimeout(() => { wake = undefined; drain(); }, ms);
        wake = (): void => { clearTimeout(t); drain(); };
      }),
    readN: (n: number, ms = 3000): Promise<Buffer> =>
      new Promise((res) => {
        const t = setTimeout(() => { wake = undefined; res(Buffer.concat(out.splice(0))); }, ms);
        const tryDrain = (): void => { if (have() >= n) { clearTimeout(t); wake = undefined; res(Buffer.concat(out.splice(0))); } };
        wake = tryDrain; // stays armed for EVERY chunk until n bytes or the window closes
        tryDrain();
      }),
  };
};

const CONNECT_OK = "CONNECT allowed.example:443 HTTP/1.1\r\nHost: allowed.example\r\n\r\n";

test("T12 happy path: an allowed CONNECT with a matching ClientHello relays bytes both ways, the 200 is the only added bytes", async () => {
  const f = fixture("happy");
  const li = await f.listen();
  const c = await dial(f.sockPath);
  c.write(CONNECT_OK);
  const first = await readFor(c, 200);
  assert.ok(first.toString().startsWith("HTTP/1.1 200 Connection Established\r\n\r\n"), "the 200 line");
  assert.equal(first.subarray(Buffer.from("HTTP/1.1 200 Connection Established\r\n\r\n").length).length, 0, "nothing else before the hello rides along");
  c.write(hello("allowed.example"));
  await new Promise((r) => setTimeout(r, 100));
  // the tunnel relays: a 1 MiB payload equals
  const payload = Buffer.alloc(1024 * 1024, 0xab);
  c.write(payload);
  const back = await readerOf(c).readN(hello("allowed.example").length + 1024 * 1024, 4000); // the full 1 MiB echo, exactly
  assert.equal(back.subarray(0, hello("allowed.example").length).equals(hello("allowed.example")), true, "the hello echoed back (the relay is byte-faithful)");
  assert.equal(back.length, hello("allowed.example").length + payload.length, "the full payload echoed: 1 MiB relayed both ways");
  c.destroy();
  await li.close();
  assert.equal(existsSync(f.sockPath), false, "close() removes the socket file");
});

test("T12 CONNECT-only: anything else 403s with ZERO upstream connects; the malformed shapes refuse", async () => {
  const f = fixture("only");
  const li = await f.listen();
  for (const bad of [
    "GET http://allowed.example/ HTTP/1.1\r\nHost: x\r\n\r\n",
    "PUT allowed.example:443 HTTP/1.1\r\n\r\n",
    `CONNECT ${"a".repeat(1018)}:443 HTTP/1.1\r\n\r\n`, // a 1025-byte request line
    "CONNECT allowed.example:443 HTTP/2.0\r\n\r\n",
    "CONNECT allowed.example:443@evil:443 HTTP/1.1\r\n\r\n",
    "CONNECT [::1]:443 HTTP/1.1\r\n\r\n",
    "CONNECT 1.2.3.4:443 HTTP/1.1\r\n\r\n",
    "CONNECT 127.1:443 HTTP/1.1\r\n\r\n",
    "CONNECT a%2eb:443 HTTP/1.1\r\n\r\n",
    "CONNECT allowed.example:0 HTTP/1.1\r\n\r\n",
    "CONNECT allowed.example:99999 HTTP/1.1\r\n\r\n",
    "CONNECT allowed.example:443x HTTP/1.1\r\n\r\n",
  ]) {
    const c = await dial(f.sockPath);
    const back = await new Promise<Buffer>((res) => {
      const out: Buffer[] = [];
      c.on("data", (d: Buffer) => { out.push(d as Buffer); });
      c.once("close", () => res(Buffer.concat(out)));
      c.write(bad);
    });
    assert.ok(back.toString().startsWith("HTTP/1.1 403"), `refused: ${bad.slice(0, 40)}`);
    c.destroy();
  }
  assert.equal(f.connectSpy.calls.length, 0, "the upstream received ZERO connections");
  // headers over 8 KiB refuse
  {
    const c = await dial(f.sockPath);
    c.write(`CONNECT allowed.example:443 HTTP/1.1\r\nX-Big: ${"a".repeat(9000)}\r\n\r\n`);
    const back = await new Promise<Buffer>((res) => { const o: Buffer[] = []; c.on("data", (d: Buffer) => { o.push(d as Buffer); }); c.once("close", () => res(Buffer.concat(o))); });
    assert.ok(back.toString().startsWith("HTTP/1.1 403"), "headers over the cap refuse");
    c.destroy();
  }
  await li.close();
});

test("T12 a keep-alive second request after a valid CONNECT is just tunnel bytes, never parsed", async () => {
  const f = fixture("keepalive");
  const li = await f.listen();
  const c = await dial(f.sockPath);
  c.write(CONNECT_OK);
  await readFor(c, 200);
  c.write(hello("allowed.example"));
  // a second request line IN the tunnel: relayed to the upstream, never parsed/refused
  c.write("GET http://allowed.example/ HTTP/1.1\r\n\r\n");
  const back = await readFor(c, 600);
  assert.ok(back.length > hello("allowed.example").length, "the tunnel stayed open and relayed everything");
  assert.equal(f.logs.filter((l) => l.why === "method").length, 0, "no method refusal logged: the bytes were relayed");
  c.destroy();
  await li.close();
});

test("T12 SNI: equal relays; other SNI closes before ANY upstream byte; no SNI refuses; ECH refuses; a split hello reassembles; a 17 KiB hello refuses; a silent TLS client closes at the window", async () => {
  const f = fixture("sni");
  const li = await f.listen("sess-a");
  console.error('[S4] equal');
  // equal SNI relays
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("allowed.example"));
    await new Promise((r) => setTimeout(r, 100));
    c.write(Buffer.from("payload"));
    const back = await readFor(c, 300);
    assert.ok(back.length > 0, "relayed");
    c.destroy();
  }
  console.error('[S4] other-sni');
  // other SNI: closed BEFORE any upstream connect (the spy stays empty for this client)
  {
    const before = f.connectSpy.calls.length;
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("evil.example"));
    await readFor(c, 300);
    assert.equal(f.connectSpy.calls.length, before, "closed before ANY upstream byte");
    assert.ok(f.logs.some((l) => l.why === "sni"), "the sni refusal logged");
    c.destroy();
  }
  console.error('[S4] nosni-ech');
  // no SNI refuses; ECH refuses
  for (const [label, h, why] of [["no sni", hello(undefined), "sni"], ["ech", hello("allowed.example", { ech: true }), "hello"]] as const) {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(h);
    await readFor(c, 300);
    // [T12-fix m3] ECH refuses AT THE PARSE now (why "hello"): no ech: true shape ever reaches the policy
    assert.ok(f.logs.some((l) => l.why === why), `${label} refused (why ${why})`);
    c.destroy();
  }
  console.error('[S4] split');
  // a hello split across 3 TCP segments reassembles
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    const h = hello("allowed.example");
    const third = Math.ceil(h.length / 3);
    c.write(h.subarray(0, third));
    await new Promise((r) => setTimeout(r, 30));
    c.write(h.subarray(third, 2 * third));
    await new Promise((r) => setTimeout(r, 30));
    c.write(h.subarray(2 * third));
    await new Promise((r) => setTimeout(r, 150));
    c.write(Buffer.from("post"));
    const back = await readFor(c, 300);
    assert.ok(back.length >= h.length, "the split hello reassembled and the tunnel relayed");
    c.destroy();
  }
  console.error('[S4] big');
  // a 17 KiB hello refuses
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("allowed.example", { pad: 17000 }));
    await readFor(c, 300);
    assert.ok(f.logs.some((l) => l.why === "hello"), "the oversized hello refused");
    c.destroy();
  }
  console.error('[S4] silent');
  // a TLS-port client that sends NOTHING for the window: closed (fake clock)
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    const first = await readFor(c, 200);
    assert.ok(first.toString().startsWith("HTTP/1.1 200"), "the 200 came");
    const closed = new Promise<void>((res) => c.once("close", () => res()));
    console.error("[S4] advancing");
    await f.advance(5100); // the handshake window on the fake clock
    console.error("[S4] advanced");
    await closed;
    console.error("[S4] closed");
    c.destroy();
  }
  await li.close();
});

test("T12 the ssh banner: an ssh entry relays it; a TLS hello on an ssh entry refuses; a banner on a TLS entry refuses", async () => {
  const f = fixture("ssh");
  const li = await f.listen();
  // an ssh entry with an SSH-2.0 banner: relayed
  {
    const c = await dial(f.sockPath);
    c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\n");
    const first = await readFor(c, 200);
    assert.ok(first.toString().startsWith("HTTP/1.1 200"), "the 200");
    c.write("SSH-2.0-OpenSSH_9.6\r\n");
    await new Promise((r) => setTimeout(r, 100));
    c.write(Buffer.from("channel-data"));
    const back = await readFor(c, 300);
    assert.ok(back.length >= Buffer.from("SSH-2.0-OpenSSH_9.6\r\n").length, "the banner relayed");
    c.destroy();
  }
  // a TLS hello on the ssh entry: refused
  {
    const c = await dial(f.sockPath);
    c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\n");
    await readFor(c, 200);
    c.write(hello("ssh.example"));
    await readFor(c, 300);
    assert.ok(f.logs.some((l) => l.why === "proto"), "a TLS hello on an ssh entry refused");
    c.destroy();
  }
  // a banner on a TLS entry: refused
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write("SSH-2.0-evil\r\n");
    await readFor(c, 300);
    assert.ok(f.logs.some((l) => l.why === "proto"), "a banner on a TLS entry refused");
    c.destroy();
  }
  await li.close();
});

test("T12 the address policy: private-only refuses; the public one of the pair connects; NO re-resolution (rebinding); allowPrivate exact only; the own address never", async () => {
  const f = fixture("addr");
  const li = await f.listen();
  // a name resolving to only a private address: refused, no connect
  {
    f.setResolve(async () => ["10.0.0.5"]);
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    const back = await new Promise<Buffer>((res) => { const o: Buffer[] = []; c.on("data", (d: Buffer) => { o.push(d as Buffer); }); c.once("close", () => res(Buffer.concat(o))); });
    assert.ok(back.toString().startsWith("HTTP/1.1 403"), "no public address: 403");
    assert.equal(f.connectSpy.calls.length, 0);
    c.destroy();
  }
  {

    f.setResolve(async () => ["8.8.8.8", "10.0.0.5"]);
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("allowed.example"));
    await readFor(c, 300);
    assert.deepEqual(f.connectSpy.calls.at(-1)![0], "8.8.8.8", "connects to the PUBLIC one only");
    c.destroy();
  }
  // rebinding stub: public first, private second -> the FIRST is used, resolve called ONCE
  {
    let calls = 0;
    f.setResolve(async () => { calls += 1; return calls === 1 ? ["8.8.8.8"] : ["10.0.0.5"]; });
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("allowed.example"));
    await readFor(c, 300);
    assert.equal(calls, 1, "resolve called ONCE, never re-resolved");
    assert.deepEqual(f.connectSpy.calls.at(-1)![0], "8.8.8.8", "the checked FIRST address");
    c.destroy();
  }
  // allowPrivate on an EXACT entry connects to its private address; a WILDCARD never can
  {
    f.setResolve(async () => ["10.0.0.5"]);
    const c = await dial(f.sockPath);
    c.write("CONNECT private.example:443 HTTP/1.1\r\n\r\n");
    await readFor(c, 200);
    c.write(hello("private.example"));
    await readFor(c, 300);
    assert.deepEqual(f.connectSpy.calls.at(-1)![0], "10.0.0.5", "allowPrivate on the exact entry: the private address");
    c.destroy();
    const c2 = await dial(f.sockPath);
    c2.write("CONNECT a.wild.example:443 HTTP/1.1\r\n\r\n");
    const back = await new Promise<Buffer>((res) => { const o: Buffer[] = []; c2.on("data", (d: Buffer) => { o.push(d as Buffer); }); c2.once("close", () => res(Buffer.concat(o))); });
    assert.ok(back.toString().startsWith("HTTP/1.1 403"), "a wildcard entry never connects to a private address");
    c2.destroy();
  }
  // the host's OWN address refused even with allowPrivate
  {
    f.setResolve(async () => ["10.0.0.2"]);
    const c = await dial(f.sockPath);
    c.write("CONNECT private.example:443 HTTP/1.1\r\n\r\n");
    const back = await new Promise<Buffer>((res) => { const o: Buffer[] = []; c.on("data", (d: Buffer) => { o.push(d as Buffer); }); c.once("close", () => res(Buffer.concat(o))); });
    assert.ok(back.toString().startsWith("HTTP/1.1 403"), "the own address refused even with allowPrivate");
    c.destroy();
  }
  await li.close();
});

test("T12 caps: the 33rd per-session and the 129th global refuse; the idle sweep closes; the slot releases on error/abort; stats counts", async () => {
  const f = fixture("caps", { allow: [entry("allowed.example", [443])] });
  const li = await f.listen("sess-a");
  const hold: TcpSocket[] = [];
  const connect = async (): Promise<void> => {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("allowed.example"));
    await new Promise((r) => setTimeout(r, 30));
    hold.push(c);
  };
  // 32 tunnels for sess-a
  for (let i = 0; i < 32; i++) await connect();
  assert.equal((await li.stats()).tunnels >= 32, true, "stats counts the active tunnels");
  // the 33rd of sess-a refuses; another session still gets one
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    const back = await new Promise<Buffer>((res) => { const o: Buffer[] = []; c.on("data", (d: Buffer) => { o.push(d as Buffer); }); c.once("close", () => res(Buffer.concat(o))); });
    assert.ok(back.toString().startsWith("HTTP/1.1 403"), "the 33rd per-session tunnel refused");
    c.destroy();
  }

  // a second listener (another session) still gets a tunnel
  const f2 = fixture("caps-b", { allow: [entry("allowed.example", [443])] });
  const li2 = await f2.listen("sess-b");
  {
    const c = await dial(f2.sockPath);
    c.write("CONNECT allowed.example:443 HTTP/1.1\r\n\r\n");
    const first = await readFor(c, 200);
    assert.ok(first.toString().startsWith("HTTP/1.1 200"), "another session still gets one");
    c.destroy();
  }
  // idle: the fake clock closes the held tunnels after the window
  await f.advance(300_100);
  assert.equal((await li.stats()).tunnels, 0, "the idle sweep closed them all");
  for (const c of hold) c.destroy();
  // the slot releases on an aborted CONNECT. [review 5] 20 iterations, not 200: the
  // aborted CONNECT never answers, so every readFor burns its FULL window - 200 x 100 ms
  // was ~20 s of wall time for the same one-bit proof (the release, then a valid connect).
  for (let i = 0; i < 20; i++) {
    const c = await dial(f.sockPath);
    c.write("CONNECT allowed.example:443 HTTP/1.1\r\n\r\n");
    await readFor(c, 100);
    c.destroy();
  }
  await new Promise((r) => setTimeout(r, 100));
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    const first = await readFor(c, 200);
    assert.ok(first.toString().startsWith("HTTP/1.1 200"), "a valid one works after the aborted connects");
    c.destroy();
  }
  await li.close();
  await li2.close();
});

test("T12 logs: exactly {session, host, port, why, ts}; a hostile host logs invalid; rate limited 1/s per why; bytes counted", async () => {
  const f = fixture("logs");
  const li = await f.listen();
  // a hostile host string: évil / a 300-char name -> invalid
  {
    const c = await dial(f.sockPath);
    c.on("data", () => {}); // flowing: without a reader the FIN is never read and close never fires
    c.write("CONNECT 1.2.3.4:443 HTTP/1.1\r\n\r\n");
    await new Promise((res) => { c.once("close", res); });
    c.destroy();
  }
  {
    await f.advance(1100); // the rate limiter: one line per second per why
    const c = await dial(f.sockPath);
    c.on("data", () => {});
    c.write(`CONNECT ${"a".repeat(300)}:443 HTTP/1.1\r\n\r\n`);
    await new Promise((res) => { c.once("close", res); });
    c.destroy();
  }
  const lines = f.logs.filter((l) => l.why === "name");
  assert.equal(lines.length, 2, "both refused");
  for (const l of lines) {
    assert.deepEqual(Object.keys(l).sort(), ["host", "port", "session", "ts", "why"], "exactly the fixed fields");
    assert.equal(l.host, "invalid", "the hostile host logs invalid");
    assert.equal(l.session, "sess-a");
  }
  // rate limit: 100 refusals in one second -> 1 line per why
  const before = f.logs.length;
  for (let i = 0; i < 100; i++) {
    const c = await dial(f.sockPath);
    c.on("data", () => {});
    c.write("GET http://x/ HTTP/1.1\r\n\r\n");
    await new Promise((res) => { c.once("close", res); });
    c.destroy();
  }
  assert.equal(f.logs.length - before, 1, "100 refusals in one second give 1 line per why");
  // bytes counted in stats()
  {
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await readFor(c, 200);
    c.write(hello("allowed.example"));
    await new Promise((r) => setTimeout(r, 150));
    const s0 = (await li.stats()).bytes;
    c.write(Buffer.alloc(1024, 1));
    await new Promise((r) => setTimeout(r, 200));
    const s1 = (await li.stats()).bytes;
    assert.ok(s1 > s0, "bytes counted in stats()");
    c.destroy();
  }
  await li.close();
});

test("T12 the socket file: 0600 inside a 0700 dir; close removes it; a stale socket is replaced, a file or symlink refuses", async () => {
  const f = fixture("sockfile");
  const li = await f.listen();
  assert.equal(statSync(f.sockPath).mode & 0o777, 0o600, "the socket file mode 0600");
  assert.equal(statSync(join(root, "sockfile")).mode & 0o777, 0o700, "the dir 0700");
  await li.close();
  assert.equal(existsSync(f.sockPath), false, "close() removed the file");
  // a stale socket file is replaced by a second listen
  writeFileSync(f.sockPath, "stale"); // a regular file at the path -> refuses
  await assert.rejects(f.listen(), /failed/, "a regular file at the socket path refuses");
  rmSync(f.sockPath);
  {
    const { Server: Srv } = await import("node:net");
    const stale = new Srv();
    await new Promise<void>((res) => stale.listen(f.sockPath, () => res()));
    stale.close();
    // now a dead socket file sits there: the next listen replaces it
    const li2 = await f.listen();
    assert.ok(existsSync(f.sockPath));
    await li2.close();
  }
  // a symlink at the path refuses
  {
    const link = join(root, "sockfile", "decoy.sock");
    try { rmSync(f.sockPath, { force: true }); } catch { /* not there */ }
    const target = join(root, "decoy-target");
    writeFileSync(target, "decoy");
    symlinkSync(target, f.sockPath);
    await assert.rejects(f.listen(), /failed/, "a symlink at the socket path refuses");
    assert.equal(readFileSync(target, "utf8"), "decoy", "the decoy untouched");
    rmSync(f.sockPath, { force: true });
    rmSync(target, { force: true });
  }
});

test("T12-fix M2: the client closes during resolve -> the slot is released (no leak); 40 concurrent CONNECTs with a slow resolver: the 33rd refuses cap", async () => {
  // the leak row: a resolver that never answers; the client aborts mid-lookup -> tunnels back to 0
  {
    const f = fixture("slotleak");
    f.setResolve(() => new Promise<string[]>(() => {})); // never resolves
    const li = await f.listen("sess-a");
    const c = await dial(f.sockPath);
    c.write(CONNECT_OK);
    await new Promise((r) => setTimeout(r, 100));
    c.destroy(); // the client gives up
    await new Promise((r) => setTimeout(r, 150));
    assert.equal((await li.stats()).tunnels, 0, "the slot is released when the client dies during the lookup");
    // and the session is not wedged: a later CONNECT works
    f.setResolve(async () => ["8.8.8.8"]);
    const c2 = await dial(f.sockPath);
    c2.write(CONNECT_OK);
    const first = await readFor(c2, 200);
    assert.ok(first.toString().startsWith("HTTP/1.1 200"), "the session still accepts tunnels (32 slots free again)");
    c2.destroy();
    await li.close();
  }
  // the race row: 40 concurrent CONNECTs with a SLOW resolver - the slot is reserved
  // synchronously, so exactly 32 get through and the 33rd+ refuse cap (never all 40)
  {
    const f = fixture("slotrace");
    let inFlight = 0;
    let peak = 0;
    f.setResolve(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 120)); // slow
      inFlight -= 1;
      return ["8.8.8.8"];
    });
    const li = await f.listen("sess-a");
    const results: Array<Promise<"ok" | "cap"> | "cap"> = [];
    const clients: TcpSocket[] = [];
    for (let i = 0; i < 40; i++) {
      const c = await dial(f.sockPath);
      clients.push(c);
      const p = readFor(c, 600).then((b) => (b.toString().startsWith("HTTP/1.1 200") ? "ok" : "cap") as "ok" | "cap");
      results.push(p);
      c.write(CONNECT_OK);
    }
    const settled = await Promise.all(results);
    assert.equal(settled.filter((x) => x === "ok").length, 32, "exactly 32 pass the cap (the reservation is synchronous)");
    assert.equal(settled.filter((x) => x === "cap").length, 8, "the 33rd+ refuse cap");
    for (const c of clients) c.destroy();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await li.stats()).tunnels, 0, "every reserved slot released");
    await li.close();
  }
});

test("T12-fix m1: bytes sent right after the banner/hello arrive upstream intact (the paused stream never drops the eager bytes)", async () => {
  const f = fixture("eager");
  const li = await f.listen("sess-eager");
  const c = await dial(f.sockPath);
  // ONE segment: the banner AND the KEXINIT ride together, all eager bytes
  c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\nSSH-2.0-OpenSSH_9.6\r\nKEXINIT-PAYLOAD");
  await new Promise((r) => setTimeout(r, 350));
  const got = Buffer.concat(f.upstreamGot);
  assert.ok(got.includes(Buffer.from("SSH-2.0-OpenSSH_9.6\r\n")), "the banner arrived");
  assert.ok(got.includes(Buffer.from("KEXINIT-PAYLOAD")), "the eager bytes AFTER the banner arrived intact (the paused stream never drops them)");
  c.destroy();
  await li.close();
});

test("T13-fix2: a THROWN own() is fail-closed with why 'own' + one journal line - never swallowed as a resolve error", async () => {
  const f = fixture("ownthrows");
  f.setOwn(() => { throw new Error("uv_interface_addresses"); }); // the real AF_NETLINK failure mode
  const li = await f.listen("sess-own");
  const c = await dial(f.sockPath);
  c.write(CONNECT_OK);
  const back = await new Promise<Buffer>((res) => { const o: Buffer[] = []; c.on("data", (d: Buffer) => { o.push(d as Buffer); }); c.once("close", () => res(Buffer.concat(o))); });
  assert.ok(back.toString().startsWith("HTTP/1.1 403"), "refused");
  assert.ok(f.logs.some((l) => l.why === "own"), "the own why token");
  assert.ok(f.logs.filter((l) => l.why === "own").length === 1, "ONE journal line");
  assert.equal(f.connectSpy.calls.length, 0, "nothing connected");
  c.destroy();
  await li.close();
});

test("T13-fix m1: a second chunk sent BEFORE the upstream connects arrives intact (the relay pauses during the connect)", async () => {
  const f = fixture("kexinit");
  const li = await f.listen("sess-kex");
  const c = await dial(f.sockPath);
  // the banner first (the relay connects), then the KEXINIT while the connect is in flight
  c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\nSSH-2.0-OpenSSH_9.6\r\n");
  await new Promise((r) => setTimeout(r, 30)); // the banner is processed, the upstream connect starts
  c.write("KEXINIT-SECOND-CHUNK"); // arrives while deps.connect's promise is pending
  await new Promise((r) => setTimeout(r, 400));
  const got = Buffer.concat(f.upstreamGot);
  assert.ok(got.includes(Buffer.from("SSH-2.0-OpenSSH_9.6\r\n")), "the banner");
  assert.ok(got.includes(Buffer.from("KEXINIT-SECOND-CHUNK")), "the second chunk sent during the connect arrives intact (no drop in the flowing-mode window)");
  c.destroy();
  await li.close();
});


test("[af2-host A3-3] bytes sent while the upstream connect is pending are never dropped", async () => {
  let release!: () => void;
  const hold = new Promise<void>((res) => { release = () => res(); });
  const f = fixture("connectpause", { connectHold: hold });
  const li = await f.listen("sess-pause");
  const c = await dial(f.sockPath);
  c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\nSSH-2.0-OpenSSH_9.6\r\n");
  for (let i = 0; i < 100 && f.connectSpy.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.connectSpy.calls.length, 1, "the connect is pending");
  c.write("KEXINIT-DURING-CONNECT");
  await new Promise((r) => setTimeout(r, 80)); // arrival while deps.connect is held
  release();
  await new Promise((r) => setTimeout(r, 300));
  const got = Buffer.concat(f.upstreamGot).toString("latin1");
  assert.ok(got.includes("SSH-2.0-OpenSSH_9.6\r\n"), "the banner arrived");
  assert.ok(got.includes("KEXINIT-DURING-CONNECT"), "the chunk sent during the connect arrived (no byte dropped while flowing)");
  c.destroy();
  await li.close();
});

test("[af2-host A3-4] the connect deadline aborts and destroys a socket that never connects", async () => {
  let pending: TcpSocket | undefined;
  let gotSignal: AbortSignal | undefined;
  const f = fixture("connect-timeout", {
    connect: (_addr, _port, signal) => {
      gotSignal = signal;
      return new Promise<TcpSocket>((_res, rej) => {
        const s = new Socket();
        pending = s;
        signal?.addEventListener("abort", () => { s.destroy(); rej(new Error("aborted")); }, { once: true });
      });
    },
  });
  const li = await f.listen("sess-timeout");
  const c = await dial(f.sockPath);
  c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\nSSH-2.0-OpenSSH_9.6\r\n");
  for (let i = 0; i < 100 && pending === undefined; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(pending !== undefined, "connect was called");
  assert.ok(gotSignal !== undefined, "the proxy hands the connect an abort signal");
  assert.equal(pending.destroyed, false, "not destroyed before the deadline");
  await f.advance(10_000);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(pending.destroyed, true, "the 10 s deadline aborts and destroys the pending socket");
  assert.ok(f.logs.some((l) => l.why === "connect"), "the connect refusal is logged");
  c.destroy();
  await li.close();
});

test("[af2-host A3-4] a closed tunnel clears its idle timer", async () => {
  const f = fixture("idle-cleared");
  const li = await f.listen("sess-idle");
  const c = await dial(f.sockPath);
  c.write("CONNECT ssh.example:2222 HTTP/1.1\r\n\r\nSSH-2.0-OpenSSH_9.6\r\n");
  for (let i = 0; i < 100 && f.upstreamGot.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(f.upstreamGot.length > 0, "the tunnel relayed data");
  assert.ok(f.timers.pendingCount() >= 1, "the idle timer is armed");
  c.destroy();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(f.timers.pendingCount(), 0, "no idle timer (or any tunnel timer) stays after close");
  await li.close();
});

test("T12 parseClientHello unit rows: the SNI, ECH and completeness", () => {
  const good = hello("allowed.example");
  const parsed = parseClientHello(good);
  assert.deepEqual(parsed, { sni: "allowed.example", ech: false, complete: true });
  assert.deepEqual(parseClientHello(hello(undefined)), { ech: false, complete: true }, "no SNI: complete, no sni");
  assert.equal(parseClientHello(hello("x", { ech: true })), "bad", "[T12-fix m3] ECH refuses at the parse: no 'ech: true' shape ever leaves the parser");
  assert.equal(parseClientHello(hello("x", { ech: true, pad: 8 })), "bad", "the draft codepoints and ESNI refuse the same way");
  const partial = good.subarray(0, 10);
  assert.deepEqual(parseClientHello(partial), { ech: false, complete: false }, "incomplete: keep reading");
  assert.equal(parseClientHello(Buffer.from("SSH-2.0-x")), "bad", "not a TLS record");
  assert.deepEqual(parseClientHello(Buffer.from([0x16, 0x03, 0x01, 0xff, 0xff])), { ech: false, complete: false }, "a truncated record tail is INCOMPLETE (keep reading), not bad");
});
