// [lc35] T12: the container network proxy. A tiny CONNECT-only forwarder listening on a
// [T13 INTERFACE] argv: `node <script> <socketPath> <config.json>`; the session id comes
//  from env HW_NET_SESSION (validated with the shared isSessionName) or argv; the script path in the
//  DEPLOYED layout is the type-stripped netproxy.ts run by node >= 22.6 (the same node
//  that runs the app); config {allow:[{host,ports,allowPrivate?,proto?}]} is a 0600 file
//  under the proxy dir (ro-mounted in the container, written by T13 on the host); the
//  socket <proxyDir>/p.sock is 0600 in a 0700 dir; logs are one JSON line per stdout
//  line (the journal picks stdout up); a SIGTERM handler closes the server + unlinks
//  the socket; no stats endpoint: T13 polls for the socket (<= 5 s).
// [residual, documented] domain fronting: an SNI-checking proxy cannot see the inner
//  Host header on a shared CDN - the allowlist is name-level only. A hello fragmented
//  across TLS records is refused (fine for OpenSSL/BoringSSL, which never fragment).
// [resolver] the standalone main uses dns.promises.lookup (getaddrinfo): /etc/hosts and
//  nsswitch ARE honoured; the c-ares Resolver would NOT see them. A stuck getaddrinfo
//  thread is an ACCEPTED self-DoS of this session's own network: one proxy process per
//  session, MemoryMax=128M (T13) - no other session is affected.
// unix socket (mode 0600 in a 0700 dir): the request line is capped before parsing, only
// `CONNECT host:port HTTP/1.x` is accepted, the host is normalised and matched against the
// allowlist, the name is resolved ONCE, the addresses are filtered (public only, the own
// set re-read per connect) and the upstream connects to the CHECKED LITERAL (never the
// name - no happy-eyeballs, no re-resolution). The first bytes decide the protocol: a
// ClientHello must carry the CONNECT host as SNI (ECH refuses), an SSH banner only for
// ssh entries. Every failure after the 200 is SILENT. Refusals log exactly
// {session, host, port, why, ts} (the host re-validated, "invalid" for garbage), one line
// per second per why. Caps: 32 tunnels per session, 128 global, 5 min idle.
import { createServer, connect as netConnect, type Socket as TcpSocket, type Server } from "node:net";
import { pipeline } from "node:stream";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve as pathResolve, dirname } from "node:path";
import type { AllowEntry } from "./containersconfig.ts";
import { isSessionName } from "./ids.ts";
import { filterResolved, matchAllow, normaliseHost, ownAddresses } from "./netallow.ts";

export interface ProxyLimits {
  // [T12-fix addendum m3] `global` is PER PROXY PROCESS: T13 runs one proxy per session,
  // so the host-wide bound is maxSessions x perSession. requestLine caps the RAW line
  // before normalising; hello caps the ClientHello peek; handshakeMs bounds the request +
  // headers + hello + first-bytes windows.
  requestLine: number;
  headers: number;
  hello: number;
  handshakeMs: number;
  perSession: number;
  global: number;
  idleMs: number;
}

export const DEFAULT_PROXY_LIMITS: ProxyLimits = Object.freeze({
  requestLine: 1024,
  headers: 8192,
  hello: 16384,
  handshakeMs: 5000,
  perSession: 32,
  global: 128,
  idleMs: 300_000,
});

export interface ProxyDeps {
  allow: readonly AllowEntry[];
  resolve(host: string): Promise<string[]>;
  connect(addr: string, port: number, signal?: AbortSignal): Promise<TcpSocket>;
  own(): ReadonlySet<string>;
  now(): number;
  log(line: Record<string, string | number>): void;
  limits?: Partial<ProxyLimits>;
  /** Injectable for the tests (the slowloris + idle rows run on a fake clock). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
}

// --- parseClientHello (pure) -----------------------------------------------------------------

/** Parse a TLS ClientHello for its SNI + the ECH extension.
 *  - "bad": not a handshake/ClientHello shape, or a corrupt field - never retried.
 *  - complete:false: the buffer does not hold the whole hello yet - keep reading. */
export function parseClientHello(buf: Buffer): { sni?: string; ech: boolean; complete: boolean } | "bad" {
  try {
    if (buf.length < 5) return { ech: false, complete: false };
    if (buf[0] !== 0x16 || buf[1] !== 0x03) return "bad"; // not a TLS handshake record
    const recLen = buf.readUInt16BE(3);
    if (buf.length < 5 + recLen) return { ech: false, complete: false }; // more segments to come
    const hs = buf.subarray(5, 5 + recLen);
    if (hs.length < 4 || hs[0] !== 0x01) return "bad"; // not a ClientHello
    const hsLen = (hs[1] << 16) | (hs[2] << 8) | hs[3];
    const body = hs.subarray(4);
    if (body.length < hsLen) return { ech: false, complete: false };
    let o = 0;
    o += 2; // client_version
    o += 32; // random
    if (o >= body.length) return "bad";
    const sidLen = body[o]!;
    o += 1 + sidLen;
    if (o + 2 > body.length) return "bad";
    const csLen = body.readUInt16BE(o);
    o += 2 + csLen;
    if (o + 1 > body.length) return "bad";
    const compLen = body[o]!;
    o += 1 + compLen;
    if (o + 2 > body.length) return { sni: undefined, ech: false, complete: true }; // no extensions: a valid hello
    const extTotal = body.readUInt16BE(o);
    o += 2;
    let sni: string | undefined;
    let ech = false;
    const extEnd = Math.min(o + extTotal, body.length);
    while (o + 4 <= extEnd) {
      const et = body.readUInt16BE(o);
      const el = body.readUInt16BE(o + 2);
      const ed = body.subarray(o + 4, o + 4 + el);
      if (et === 0x0000 && ed.length >= 5) {
        // server_name: list_len(2) entry_type(1)=0 name_len(2) name. A DUPLICATE
        // server_name extension refuses ([T12-fix m3]: ambiguity is never allowed).
        // [T12-fix m3] latin1, NOT ascii: toString('ascii') UNSETS the high bit, so
        // "\xE5xample.com" would equal "example.com" after the compare
        if (sni !== undefined) return "bad";
        const listLen = ed.readUInt16BE(0);
        if (listLen >= 4 && ed[2] === 0) {
          const nLen = ed.readUInt16BE(3);
          if (nLen > 0 && 5 + nLen <= ed.length) {
            const cand = ed.subarray(5, 5 + nLen).toString("latin1");
            if (!/^[a-z0-9.-]+$/.test(cand)) return "bad"; // the strict charset: no high-bit, no underscore smuggle
            sni = cand;
          }
        }
      }
      if (et === 0xfe0d || et === 0xffce || et === 0xff02 || et === 0xff03) return "bad"; // ECH + ESNI + the draft ECH codepoints: all refuse
      o += 4 + el;
    }
    return { ...(sni !== undefined ? { sni } : {}), ech, complete: true };
  } catch {
    return "bad";
  }
}

// --- the server -----------------------------------------------------------------------------

const SSH_BANNER = /^SSH-/;
/** The logged host: only a plain lowercase dotted name, else "invalid". */
const logHost = (raw: unknown): string => (typeof raw === "string" && /^[a-z0-9.-]{1,253}$/.test(raw) ? raw : "invalid");

export function createProxy(deps: ProxyDeps): { listen(socketPath: string, session: string): Promise<{ close(): Promise<void>; stats(): { tunnels: number; bytes: number } }>; closeAll(): Promise<void> } {
  // [T12-fix m4] the upstream connect must answer within the window or the slot is freed
  // (a blackhole SYN would hold it for the OS default ~2 min)
  const limits = { ...DEFAULT_PROXY_LIMITS, ...(deps.limits ?? {}) };
  const setT = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT = deps.clearTimeout ?? ((h: unknown) => clearTimeout(h as NodeJS.Timeout));
  const listeners = new Map<string, Server>();
  const tunnelsPerSession = new Map<string, number>();
  let globalTunnels = 0;
  let bytesTotal = 0;
  const lastLog = new Map<string, number>(); // why -> last ts (1 line/sec per why)

  const refuse = (session: string, host: string, port: number, why: string): void => {
    const t = deps.now();
    if ((lastLog.get(why) ?? -Infinity) > t - 1000) return; // rate limited: 1/s per why
    lastLog.set(why, t);
    deps.log({ ts: t, session, host: logHost(host), port, why });
  };

  const closeSilently = (sock: SocketLike, session: string, host: string, port: number, why: string, sent200: boolean): void => {
    if (!sent200) {
      try { sock.write("HTTP/1.1 403 Forbidden\r\n\r\n"); } catch { /* a closed socket */ }
    } // after the 200: silent, no error text
    sock.destroy();
    refuse(session, host, port, why);
  };

  interface TunnelRec { session: string; host: string; port: number; idle?: unknown }

  const handle = (sock: SocketLike, session: string): void => {
    let buffer = Buffer.alloc(0);
    let headerDone = false;
    let line: string | null = null;
    let host = "";
    let port = 443;
    let sent200 = false;
    let rec: TunnelRec | undefined;
    let reserved = false; // [T12-fix M2] the slot: reserved SYNCHRONOUSLY at the cap check, released EXACTLY ONCE
    let released = false;
    let deadline: unknown;
    const release = (): void => {
      if (!reserved || released) return; // idempotent: a race between close and abort releases once
      released = true;
      const cnt = (tunnelsPerSession.get(session) ?? 1) - 1;
      if (cnt <= 0) tunnelsPerSession.delete(session); else tunnelsPerSession.set(session, cnt);
      globalTunnels = Math.max(0, globalTunnels - 1);
    };
    const killDeadline = (): void => { if (deadline !== undefined) { clearT(deadline); deadline = undefined; } };

    deadline = setT(() => { closeSilently(sock, session, host, port, "handshake", sent200); }, limits.handshakeMs); // the request + headers + hello window; [T12-fix m2] the LIVE sent200: silence after the 200

    sock.on("data", (chunk: Buffer) => {
      if (headerDone) return; // tunnel bytes: relayed only, never parsed (a second request is tunnel noise)
      buffer = Buffer.concat([buffer, chunk]);
      if (line === null) {
        const nl = buffer.indexOf("\r\n");
        if (nl === -1) {
          if (buffer.length > limits.requestLine) return closeSilently(sock, session, "", 0, "line", false);
          return;
        }
        line = buffer.subarray(0, nl).toString("latin1");
        if (line.length > limits.requestLine) return closeSilently(sock, session, "", 0, "line", false); // the raw line capped BEFORE normalising
        // ONLY CONNECT host:port HTTP/1.x
        const m = /^CONNECT ([^ ]+) HTTP\/1\.[01]$/.exec(line);
        if (m === null) return closeSilently(sock, session, "", 0, "method", false);
        const target = m[1]!;
        if (/[%@\s]/.test(target) || target.startsWith("[")) return closeSilently(sock, session, "", 0, "method", false); // userinfo, %-encoding, no v6 literals
        const colon = target.lastIndexOf(":");
        if (colon <= 0 || colon === target.length - 1) return closeSilently(sock, session, "", 0, "method", false);
        host = target.slice(0, colon);
        const portRaw = target.slice(colon + 1);
        if (!/^\d{1,5}$/.test(portRaw)) return closeSilently(sock, session, host, 0, "port", false);
        port = Number(portRaw);
      }
      // the header-block terminator is searched in the FULL buffer: a bare CONNECT's
      // "\r\n\r\n" spans the line's own CRLF, so slicing headers from nl+2 first
      // would leave a lone "\r\n" and never terminate
      const end = buffer.indexOf("\r\n\r\n");
      const lineEnd = line !== null ? buffer.indexOf("\r\n") + 2 : 0;
      if (end === -1) {
        // the headers cap counts the bytes AFTER the request line
        if (buffer.length - lineEnd > limits.headers) return closeSilently(sock, session, host, port, "headers", false);
        return;
      }
      if (end - lineEnd > limits.headers) return closeSilently(sock, session, host, port, "headers", false); // [T12] a terminated header block over the cap refuses too
      headerDone = true;
      sock.pause(); // [T12-fix m1] everything after the header block is HELD until the upstream exists: no byte is ever dropped
      const remainder = buffer.subarray(end + 4); // the eager hello/banner rides along
      host = normaliseHost(host) ?? "";
      if (host === "") return closeSilently(sock, session, "", port, "name", false);
      const verdict = matchAllow(deps.allow, host, port);
      if (!verdict.ok) return closeSilently(sock, session, host, port, verdict.why === "port" ? "port" : "host", false);
      const entry = verdict.entry!;
      // the caps BEFORE the 200 - [T12-fix M2] the slot is RESERVED SYNCHRONOUSLY here,
      // before any await: 1000 concurrent CONNECTs cannot all pass the check
      if ((tunnelsPerSession.get(session) ?? 0) >= limits.perSession || globalTunnels >= limits.global) {
        return closeSilently(sock, session, host, port, "cap", false);
      }
      reserved = true;
      tunnelsPerSession.set(session, (tunnelsPerSession.get(session) ?? 0) + 1);
      globalTunnels += 1;
      // resolve ONCE; filter; connect to the CHECKED LITERAL (never the name, never twice)
      deps.resolve(host).then((addrs) => {
        if (sock.destroyed) { release(); return; } // [T12-fix M2] the client died during the lookup: release, never leak
        // [T13-fix2] own() THROWS under RestrictAddressFamilies without AF_NETLINK (the
        // debugger's real-manager proof: os.networkInterfaces() fails) - the throw is
        // FAIL CLOSED with its OWN why token and ONE journal line, never swallowed into
        // the resolve error (a swallowed own() silently refuses every allowlisted CONNECT)
        let own: ReadonlySet<string>;
        try {
          own = deps.own();
        } catch {
          // fail closed: the 403 + the rate-limited 'own' refusal line + the release
          closeSilently(sock, session, host, port, "own", false);
          release(); // the reserved slot frees with the socket, never leaks
          return;
        }
        const usable = filterResolved(addrs, entry, own); // own() re-read per connect
        if (usable.length === 0) return closeSilently(sock, session, host, port, "addr", false);
        const addr = usable[0]!;
        sent200 = true;
        sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        rec = { session, host, port }; // the idle timer holder (the slot is already reserved)
        // the first bytes decide the protocol: a ClientHello (0x16 0x03) or an SSH banner.
        // [T12-fix m1] the stream was PAUSED at headerDone: resume now - the eager bytes
        // were captured in `remainder` (concat'd below), and anything arriving while the
        // first-bytes listener attaches is buffered by the paused stream, never dropped
        sock.resume();
        readFirstBytes(sock, entry, (first) => {
          if (first === "gone") return; // closed: the slot releases with the socket
          const firstAll = first; // the remainder is already the head of acc (readFirstBytes' initial)
          if (firstAll.subarray(0, 2).equals(Buffer.from([0x16, 0x03]))) {
            // TLS: only for a TLS entry ([T12 contract c] entry.proto enforced: a hello
            // on an ssh port refuses). The ClientHello (<= hello bytes / the window):
            // SNI must be present and equal the CONNECT host; ECH refuses
            if (entry.proto !== "tls") return closeSilently(sock, session, host, port, "proto", true);
            readHello(sock, firstAll, (hello) => {
              if (hello === "gone") return;
              if (hello === "big") return closeSilently(sock, session, host, port, "hello", true);
              const parsed = parseClientHello(hello);
              if (parsed === "bad") return closeSilently(sock, session, host, port, "hello", true);
              if (!parsed.complete) return closeSilently(sock, session, host, port, "hello", true); // the window closed incomplete
              if (parsed.ech) return closeSilently(sock, session, host, port, "ech", true);
              if (parsed.sni === undefined) return closeSilently(sock, session, host, port, "sni", true); // (also the narrowing guard for the compare below: it is NOT redundant)
              if (parsed.sni !== host) return closeSilently(sock, session, host, port, "sni", true); // [T12-fix m3] the EXACT equality: host is already normalised lowercase, and a case trick must never pass
              relay(addr, port, hello);
            });
            return;
          }
          if (SSH_BANNER.test(firstAll.toString("latin1"))) {
            if (entry.proto !== "ssh") return closeSilently(sock, session, host, port, "proto", true); // a banner on a TLS-listed port
            relay(addr, port, firstAll);
            return;
          }
          return closeSilently(sock, session, host, port, "proto", true); // neither shape
        }, remainder);
      }).catch(() => { if (headerDone) closeSilently(sock, session, host, port, "resolve", sent200); });
    });

    const readFirstBytes = (s: SocketLike, entry: AllowEntry, done: (first: Buffer | "gone") => void, initial: Buffer): void => {
      let acc = initial; // [T12-fix m1] the eager bytes captured at headerDone decide FIRST
      let settled = false;
      const finish = (r: Buffer | "gone"): void => { if (!settled) { settled = true; s.removeListener("data", onData); done(r); } };
      const onData = (c: Buffer): void => {
        acc = Buffer.concat([acc, c]);
        if (acc.length >= 4) finish(acc); // [T12-fix m5] 4 bytes: 'SS' alone must not decide the protocol
      };
      if (acc.length >= 4) { finish(acc); return; } // everything already arrived in one segment
      s.on("data", onData);
      s.once("close", () => finish("gone"));
    };

    const readHello = (s: SocketLike, first: Buffer, done: (hello: Buffer | "gone" | "big") => void): void => {
      let acc = first;
      let settled = false;
      const finish = (r: Buffer | "gone" | "big"): void => { if (!settled) { settled = true; s.removeListener("data", onData); done(r); } };
      const tryParse = (): void => {
        if (acc.length > limits.hello) { finish("big"); return; } // the cap fires FIRST: a complete-but-oversized hello refuses
        const parsed = parseClientHello(acc);
        if (parsed === "bad") { finish("big"); return; } // [T12-fix m3] structurally bad (ECH/ESNI/duplicate server_name): refuse at once, never wait for more bytes
        if (parsed.complete) { finish(acc); return; }
      };
      const onData = (c: Buffer): void => {
        acc = Buffer.concat([acc, c]);
        tryParse();
      };
      tryParse(); // the first bytes may already hold the whole hello (the common single-segment case)
      if (!settled) s.on("data", onData);
      s.once("close", () => finish("gone"));
    };

    const relay = (addr: string, port2: number, first: Buffer): void => {
      killDeadline();
      sock.pause(); // [af2-host A3-3] hold every byte that arrives while the upstream connect is pending; the pipeline resumes it
      // [T12-fix M1] BACKPRESSURE: pipeline both ways - a container that never reads
      // can no longer buffer an unbounded stream in the HOST's RAM (the proxy pauses the
      // upstream instead). The peeked bytes (the eager hello/banner + everything paused
      // during the connect) ride along FIRST, then the pipes take over.
      // [T12-fix m4] the upstream connect window: a blackhole SYN holds the slot only
      // 10 s, never the OS default ~2 min; [af2-host A3-4] the abort destroys the pending socket itself
      const ac = new AbortController();
      let timedOut = false;
      sock.once("close", () => ac.abort());
      const connectDeadline = setT(() => {
        timedOut = true;
        ac.abort();
        closeSilently(sock, session, host, port2, "connect", sent200);
      }, 10_000);
      deps.connect(addr, port2, ac.signal).then((up) => {
        clearT(connectDeadline);
        if (timedOut || sock.destroyed) { up.destroy(); return; }
        const idle = setT(() => { sock.destroy(); up.destroy(); }, limits.idleMs);
        if (rec !== undefined) rec.idle = idle;
        const bump = (): void => {
          if (rec?.idle !== undefined) { clearT(rec.idle); rec.idle = setT(() => { sock.destroy(); up.destroy(); }, limits.idleMs); }
        };
        sock.on("data", () => bump());
        up.on("data", () => bump());
        const count = (n: number): void => { bytesTotal += n; };
        sock.on("data", (c: Buffer) => { count(c.length); });
        up.on("data", (c: Buffer) => { count(c.length); });
        if (first.length > 0) up.write(first); // the paused remainder rides along unchanged
        sock.resume(); // [T12-fix m1] the socket was paused at headerDone: unpause for the pipe
        pipeline(sock as unknown as import("node:net").Socket, up, () => { sock.destroy(); up.destroy(); });
        pipeline(up, sock as unknown as import("node:net").Socket, () => { sock.destroy(); up.destroy(); });
      }).catch(() => {
        clearT(connectDeadline);
        if (!timedOut && !sock.destroyed) closeSilently(sock, session, host, port2, "connect", true);
      });
    };

    sock.once("close", () => {
      killDeadline();
      if (rec?.idle !== undefined) { clearT(rec.idle); rec.idle = undefined; } // [af2-host A3-4] a closed tunnel keeps no idle timer
      release(); // [T12-fix M2] the close handler ALWAYS runs: the slot is released exactly once even when the client dies mid-resolve
    });
    sock.once("error", () => { sock.destroy(); });
  };

  return {
    listen(socketPath: string, session: string): Promise<{ close(): Promise<void>; stats(): { tunnels: number; bytes: number } }> {
      return new Promise((resolve, reject) => {
        (async () => {
          // the path: a stale socket file is replaced; a regular file or symlink refuses
          try {
            const st = lstatSync(socketPath);
            if (st.isSymbolicLink()) throw new Error("symlink");
            if (st.isFile()) throw new Error("file");
            if (st.isSocket()) unlinkSync(socketPath); // a stale socket from a crashed proxy
            else throw new Error("bad");
          } catch (e) {
            if ((e as { code?: string }).code !== "ENOENT") { reject(new Error("failed")); return; }
          }
          await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 }).catch(() => {});
          try { await chmod(dirname(socketPath), 0o700); } catch { /* the dir pre-existed with other perms: the file check below is the gate */ }
          const server = createServer((sock) => handle(sock as unknown as SocketLike, session));
          server.maxConnections = limits.global; // [T12-fix m4] the pre-200 socket flood is capped at the kernel accept level too
          server.on("error", () => reject(new Error("failed")));
          server.listen(socketPath, () => {
            try { chmodSync(socketPath, 0o600); } catch { /* best effort: the dir is 0700 */ }
            listeners.set(socketPath, server);
            resolve({
              close: async () => {
                await new Promise<void>((res) => server.close(() => res()));
                listeners.delete(socketPath);
                try { unlinkSync(socketPath); } catch { /* already gone */ }
              },
              stats: () => ({ tunnels: globalTunnels, bytes: bytesTotal }),
            });
          });
        })().catch(() => reject(new Error("failed")));
      });
    },
    closeAll: async (): Promise<void> => {
      for (const [path, server] of [...listeners]) {
        await new Promise<void>((res) => server.close(() => res()));
        listeners.delete(path);
        try { unlinkSync(path); } catch { /* already gone */ }
      }
    },
  };
}

interface SocketLike {
  write(d: Buffer | string): boolean;
  destroy(): void;
  on(ev: string, fn: (c: Buffer) => void): void;
  once(ev: string, fn: (...a: never[]) => void): void;
  removeListener(ev: string, fn: (...a: never[]) => void): void;
  pause(): void;
  resume(): void;
  readonly destroyed: boolean;
  readonly readable: boolean;
  readonly writable: boolean;
}

// --- the standalone main (T13 runs: node netproxy.ts <socket> <config.json path>) --------------

type RawEntry = { host: string; ports: number[]; allowPrivate?: boolean; proto?: "tls" | "ssh" };

const main = async (args: string[]): Promise<void> => {
  const [socketPath, configPath] = args;
  if (socketPath === undefined || configPath === undefined) throw new Error("usage: node netproxy.ts <socket> <config.json>");
  const raw = JSON.parse(await readFile(configPath, "utf8")) as { allow?: RawEntry[] };
  // [T12-fix M3] every entry runs through the T1 allow-entry VALIDATOR before the proxy
  // starts: a wildcard over a public suffix, allowPrivate on a wildcard, an unknown
  // proto, ports as strings - each exits 1, the proxy NEVER starts on a bad config
  const { validateAllowEntry } = await import("./containersconfig.ts");
  const allow: AllowEntry[] = [];
  for (const e of raw.allow ?? []) {
    const v = validateAllowEntry(e);
    if (v === undefined) throw new Error(`bad allow entry: ${JSON.stringify(e).slice(0, 120)}`);
    allow.push(v);
  }
  const dnsPromises = await import("node:dns/promises");
  const lookupWithTimeout = async (host: string): Promise<string[]> => {
    // [T12-fix addendum m2] getaddrinfo (dns.promises.lookup): it honours /etc/hosts and
    // nsswitch, which the c-ares Resolver does NOT - an owner Gitea name from /etc/hosts
    // must resolve. Still resolve-ONCE, raced with our own 2 s bound; a stuck getaddrinfo
    // thread only hurts THIS session's proxy process.
    const all = await Promise.race([
      dnsPromises.lookup(host, { all: true, verbatim: true }).then((r) => r.map((x) => x.address), () => [] as string[]),
      new Promise<string[]>((res) => setTimeout(() => res([]), 2000)),
    ]);
    return all;
  };
  const proxy = createProxy({
    allow,
    resolve: lookupWithTimeout,
    connect: (addr, port, signal) =>
      new Promise<TcpSocket>((res, rej) => {
        const s = netConnect({ host: addr, port, autoSelectFamily: false }); // the LITERAL, never the name
        const onAbort = (): void => { s.destroy(); rej(new Error("aborted")); };
        if (signal?.aborted === true) { onAbort(); return; }
        signal?.addEventListener("abort", onAbort, { once: true });
        s.once("connect", () => { signal?.removeEventListener("abort", onAbort); res(s); });
        s.once("error", (err) => { signal?.removeEventListener("abort", onAbort); rej(err); });
      }),
    own: () => ownAddresses(),
    now: () => Date.now(),
    log: (line) => process.stdout.write(JSON.stringify(line) + "\n"), // the journal picks stdout up
  });
  const session = process.env.HW_NET_SESSION ?? "container";
  // [T17-fix4 G3] the SAME isSessionName as everywhere else (a single source): an
  // UPPERCASE session name is legal - the old lowercase-only copy exited the proxy and
  // the start ended why 'net' after the 5 s socket wait. Never echoed raw.
  if (!isSessionName(session)) throw new Error("bad HW_NET_SESSION");
  const li = await proxy.listen(socketPath, session);
  // [T13-fix M1/the interface block] a SIGTERM closes the server and unlinks the socket
  process.once("SIGTERM", () => {
    void li.close().then(() => process.exit(0));
  });
};

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === pathResolve(process.argv[1])) {
  void main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  });
}
