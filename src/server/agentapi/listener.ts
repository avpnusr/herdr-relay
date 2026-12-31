// w114e39fb-b7: the agent API's own HTTP listener (design 7; A1-A3, A22, A26, A33).
// Loopback by default; optional proxy socket only on the configured WireGuard address for listed peers.
// Transport checks run before the REST handler, so a refused request never reaches token verification.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BlockList, isIP, type Socket } from "node:net";
import { HTTP_SERVER_OPTIONS, checkRequest } from "../httpcommon.ts";
import { readListen, type AgentListen, type StoreReason } from "./store.ts";
import {
  hasAnyForwardedHeader, isLoopbackAddress, rawHeaderValues, safeCorrelation, writeProblem, xForwardedProtoHttpsOnce,
} from "./resthttp.ts";
import type { ProblemCode } from "../../shared/agentapi.ts";

export type WireGuardReader = (address: string) => boolean;
export type ListenerProxyFailure = "no_public_name" | "bad_address" | "not_wireguard";
export type ListenerStart =
  | {
    readonly ok: true;
    readonly port: number;
    readonly listen: AgentListen;
    readonly proxy: boolean;
    close(): Promise<void>;
  }
  | { readonly ok: false; readonly reason: "off" | "already_on" | "port_in_use" | "unavailable" | "listen_changed" | "proxy_unavailable" | "failed"; readonly storeReason?: StoreReason; readonly detail?: ListenerProxyFailure };

export interface ListenerDeps {
  readonly configDir: string;
  readonly uid?: number;
  /** REST handler from rest.ts; called only after the transport checks passed. */
  readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  /** Relay's own listening address from config.json (`host`); used only when proxies are configured. */
  readonly proxyHost?: string;
  /** Injected WireGuard check: no real interface is needed in tests. */
  readonly isWireGuard: WireGuardReader;
  /** Test seam; defaults to store.readListen (strict, reads only, writes nothing). */
  readonly readListen?: typeof readListen;
  /** A26: called after the port lock and the second read, before start returns (store creation goes here). */
  readonly loadStore?: () => void | Promise<void>;
  readonly newCorrelation?: () => string;
  readonly maxUrlLength?: number;
  /** Fixed lines only. */
  readonly log?: (line: string) => void;
}

export interface StartOptions {
  /** A26, turning on: start with this listen block while the file still says off (or does not exist).
   *  The caller writes `on` only after an `ok` answer. */
  readonly turnOn?: AgentListen;
  /** [w114e39fb-b8b] replace while the file already says on: start with this listen block before it is saved.
   *  Allowed only while the file says on and its listen block did not change between the two reads. */
  readonly replace?: AgentListen;
}

export interface TransportConfig {
  readonly mode: "loopback" | "proxy";
  readonly port: number;
  readonly publicName?: string;
  readonly proxies?: readonly string[];
  readonly isWireGuard?: WireGuardReader;
  readonly maxUrlLength?: number;
}

const DEFAULT_MAX_URL = 2048;
const MAX_CONNECTIONS = 128;

const family = (ip: string): "ipv4" | "ipv6" => (isIP(ip) === 4 ? "ipv4" : "ipv6");
/** BlockList compares addresses, not spellings (long or short IPv6, IPv4-mapped). */
const peerMatches = (remote: string | undefined, proxies: readonly string[]): boolean => {
  if (typeof remote !== "string" || isIP(remote) === 0 || !Array.isArray(proxies)) return false;
  const listed = new BlockList();
  for (const p of proxies) if (typeof p === "string" && isIP(p) !== 0) listed.addAddress(p, family(p));
  return listed.check(remote, family(remote));
};

/** Section 7 plus A3, checked before the token is read. `undefined` = allowed. */
export function listenerRefusal(req: IncomingMessage, cfg: TransportConfig): ProblemCode | undefined {
  const hosts = rawHeaderValues(req, "host");
  if (hosts.length !== 1) return "misdirected";
  const host = hosts[0]!.toLowerCase();
  if (cfg.mode === "loopback") {
    const loopNames = new Set([`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, `[::1]:${cfg.port}`]);
    if (loopNames.has(host)) {
      // Local requests: no forwarded header at all (section 7 rule 3 local).
      if (hasAnyForwardedHeader(req)) return "secure-transport-required";
    } else if (cfg.publicName !== undefined && host === cfg.publicName.toLowerCase()) {
      // A local TLS proxy on this computer: public name + exactly one X-Forwarded-Proto: https (A3).
      if (!xForwardedProtoHttpsOnce(req)) return "secure-transport-required";
    } else {
      return "misdirected";
    }
    if (!isLoopbackAddress(req.socket?.remoteAddress)) return "secure-transport-required";
  } else {
    if (cfg.publicName === undefined || host !== cfg.publicName.toLowerCase()) return "misdirected";
    if (!peerMatches(req.socket?.remoteAddress, cfg.proxies ?? [])) return "secure-transport-required";
    const local = req.socket?.localAddress;
    let wg = false;
    try { wg = typeof local === "string" && cfg.isWireGuard?.(local) === true; } catch { wg = false; }
    if (!wg) return "secure-transport-required";
    if (!xForwardedProtoHttpsOnce(req)) return "secure-transport-required";
  }
  // Section 7 rule 1: Host list already checked; URL length and secret-looking query names stay as before.
  const pre = checkRequest(req, new Set([host]), cfg.maxUrlLength ?? DEFAULT_MAX_URL);
  if ("path" in pre) return undefined;
  if (pre.status === 421) return "misdirected";
  return "bad-request";
}

const proxyFailure = (listen: AgentListen, proxyHost: string | undefined, isWireGuard: WireGuardReader): ListenerProxyFailure | undefined => {
  if (listen.publicName === undefined || listen.publicName === "") return "no_public_name";
  if (typeof proxyHost !== "string" || isIP(proxyHost) === 0 || proxyHost === "0.0.0.0" || proxyHost === "::") return "bad_address";
  let wg = false;
  try { wg = isWireGuard(proxyHost) === true; } catch { wg = false; }
  return wg ? undefined : "not_wireguard";
};

interface BoundServer {
  readonly server: Server;
  readonly sockets: Set<Socket>;
  readonly close: () => Promise<void>;
}

const closeBound = (b: BoundServer): Promise<void> => b.close();

const makeBound = (
  mode: "loopback" | "proxy",
  listen: AgentListen,
  d: ListenerDeps,
  state: { readonly ready: boolean },
): BoundServer => {
  const sockets = new Set<Socket>();
  const server = createServer({ ...HTTP_SERVER_OPTIONS }, (req, res) => {
    const corr = safeCorrelation(d.newCorrelation);
    const refusal = listenerRefusal(req, {
      mode, port: listen.port,
      ...(listen.publicName !== undefined ? { publicName: listen.publicName } : {}),
      ...(mode === "proxy" ? { proxies: listen.proxies, isWireGuard: d.isWireGuard } : {}),
      ...(d.maxUrlLength !== undefined ? { maxUrlLength: d.maxUrlLength } : {}),
    });
    if (refusal !== undefined) {
      if (req.method === "POST") res.setHeader("Connection", "close");
      writeProblem(res, refusal, corr);
      return;
    }
    if (!state.ready) {
      // the port is bound before the store is loaded (A26); no handler call until both are there
      if (req.method === "POST") res.setHeader("Connection", "close");
      writeProblem(res, "busy", corr);
      return;
    }
    try {
      const out = d.handler(req, res);
      if (out !== undefined && out !== null && typeof (out as Promise<void>).then === "function") {
        void (out as Promise<void>).catch(() => {
          if (!res.headersSent) writeProblem(res, "internal", safeCorrelation(d.newCorrelation));
          else if (!res.writableEnded) res.destroy();
        });
      }
    } catch {
      if (!res.headersSent) writeProblem(res, "internal", safeCorrelation(d.newCorrelation));
      else if (!res.writableEnded) res.destroy();
    }
  });
  server.headersTimeout = HTTP_SERVER_OPTIONS.headersTimeout;
  server.requestTimeout = HTTP_SERVER_OPTIONS.requestTimeout;
  server.keepAliveTimeout = HTTP_SERVER_OPTIONS.keepAliveTimeout;
  // no count limit: Node may drop what is over it unseen; maxHeaderSize already bounds the headers
  server.maxHeadersCount = 0;
  server.maxConnections = MAX_CONNECTIONS;
  // stays after the bind: an unhandled error here would end Relay
  // before the bind an error is the caller's "port taken", not a socket fault
  server.on("error", () => { if (server.listening) (d.log ?? console.error)("agent-api: listening socket error"); });
  // a caller that never reads its answers must not hold one of the connections for ever
  server.timeout = 150_000;
  server.on("connection", (s) => {
    // an unlisted peer gets no time to send anything
    if (mode === "proxy" && !peerMatches(s.remoteAddress, listen.proxies)) { s.destroy(); return; }
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    closing = new Promise((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve();
      };
      try { server.close(() => finish()); } catch { finish(); }
      for (const s of sockets) { try { s.destroy(); } catch { /* gone */ } }
      sockets.clear();
      timer = setTimeout(finish, 1_000);
      timer.unref?.();
    });
    return closing;
  };
  return { server, sockets, close };
};

const bindBridge = (b: BoundServer, host: string, port: number): Promise<"ok" | "port_in_use" | "failed"> =>
  new Promise((resolve) => {
    let settled = false;
    const done = (v: "ok" | "port_in_use" | "failed"): void => {
      if (settled) return;
      settled = true;
      b.server.off("error", onError);
      b.server.off("listening", onListening);
      resolve(v);
    };
    const onError = (e: NodeJS.ErrnoException): void => {
      done(e.code === "EADDRINUSE" ? "port_in_use" : "failed");
    };
    const onListening = (): void => done("ok");
    b.server.once("error", onError);
    b.server.once("listening", onListening);
    try {
      b.server.listen({ host, port, exclusive: true });
    } catch (e) {
      done((e as NodeJS.ErrnoException).code === "EADDRINUSE" ? "port_in_use" : "failed");
    }
  });

/** A26: read listen block -> bind loopback port -> read again (on, same listen) -> optional proxy -> loadStore.
 *  Turning on: bind with the given block -> read (must not say on) -> optional proxy -> loadStore.
 *  Writes nothing; requests are answered `busy` until it returns `ok`. */
export async function startAgentListener(d: ListenerDeps, o: StartOptions = {}): Promise<ListenerStart> {
  const read = d.readListen ?? readListen;
  const uid = d.uid ?? process.getuid?.() ?? 0;
  if (o.turnOn !== undefined && o.replace !== undefined) return { ok: false, reason: "unavailable" };
  const replacing = o.replace !== undefined;
  let lookup: { on: boolean; listen: AgentListen } | undefined;
  let listen1 = o.turnOn ?? o.replace;
  if (lookup === undefined && o.turnOn === undefined) {
    let first: ReturnType<typeof readListen>;
    try { first = read(d.configDir, uid); } catch { return { ok: false, reason: "unavailable" }; }
    if (!first.ok) return { ok: false, reason: "unavailable", storeReason: first.reason };
    if (!first.value.on) return { ok: false, reason: "off" };
    if (replacing) {
      lookup = first.value;
      listen1 = o.replace;
    } else {
      listen1 = first.value.listen;
    }
  }
  if (listen1 === undefined) return { ok: false, reason: "unavailable" };
  if (!Number.isInteger(listen1.port) || listen1.port < 1024 || listen1.port > 32767 || !Array.isArray(listen1.proxies)) {
    return { ok: false, reason: "unavailable" };
  }
  const state = { ready: false };
  const loop = makeBound("loopback", listen1, d, state);
  const loopBind = await bindBridge(loop, "127.0.0.1", listen1.port);
  if (loopBind !== "ok") {
    await closeBound(loop);
    return { ok: false, reason: loopBind === "port_in_use" ? "port_in_use" : "failed" };
  }
  let second: ReturnType<typeof readListen>;
  try { second = read(d.configDir, uid); } catch { await closeBound(loop); return { ok: false, reason: "unavailable" }; }
  let listen = listen1;
  if (o.turnOn === undefined) {
    if (!second.ok) { await closeBound(loop); return { ok: false, reason: "unavailable", storeReason: second.reason }; }
    if (!second.value.on) { await closeBound(loop); return { ok: false, reason: "off" }; }
    if (replacing) {
      if (JSON.stringify(second.value.listen) !== JSON.stringify(lookup!.listen)) {
        await closeBound(loop);
        return { ok: false, reason: "listen_changed" };
      }
      listen = o.replace!;
    } else {
      listen = second.value.listen;
      if (JSON.stringify(listen) !== JSON.stringify(listen1)) {
        await closeBound(loop);
        return { ok: false, reason: "listen_changed" };
      }
    }
  } else if (!second.ok && second.reason !== "missing") {
    await closeBound(loop);
    return { ok: false, reason: "unavailable", storeReason: second.reason };
  } else if (second.ok && second.value.on) {
    await closeBound(loop);
    return { ok: false, reason: "already_on" };
  }
  const snapshot: AgentListen = {
    port: listen.port, proxies: [...listen.proxies],
    ...(listen.publicName !== undefined ? { publicName: listen.publicName } : {}),
  };
  let proxyBound: BoundServer | undefined;
  if (snapshot.proxies.length > 0) {
    const why = proxyFailure(snapshot, d.proxyHost, d.isWireGuard);
    if (why !== undefined) {
      await closeBound(loop);
      return { ok: false, reason: "proxy_unavailable", detail: why };
    }
    const ps = makeBound("proxy", snapshot, d, state);
    const pb = await bindBridge(ps, d.proxyHost!, listen.port);
    if (pb !== "ok") {
      await closeBound(ps);
      await closeBound(loop);
      return { ok: false, reason: pb === "port_in_use" ? "port_in_use" : "failed" };
    }
    proxyBound = ps;
  }
  if (d.loadStore !== undefined) {
    try { await d.loadStore(); }
    catch {
      if (proxyBound !== undefined) await closeBound(proxyBound);
      await closeBound(loop);
      return { ok: false, reason: "failed" };
    }
  }
  state.ready = true;
  const targets = proxyBound === undefined ? [loop] : [loop, proxyBound];
  let closing: Promise<void> | undefined;
  return {
    ok: true,
    port: snapshot.port,
    listen: { ...snapshot, proxies: [...snapshot.proxies] },
    proxy: proxyBound !== undefined,
    close: () => {
      if (closing === undefined) closing = Promise.all(targets.map(closeBound)).then(() => undefined);
      return closing;
    },
  };
}
