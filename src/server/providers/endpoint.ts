// [lc130-p2a] Endpoint address rules (M9) and bounded model discovery (M10).
// Server-side only. Reuses the netallow public-range check and address tables, folding
// embedded IPv4 forms first. Discovery connects to the address it checked, never uses a
// proxy, never follows redirects and never sends a key.
import { request as httpRequest, type IncomingMessage, type ClientRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { AddressClass } from "../../shared/providers.ts";
import { parseEndpointUrlShape, type ParsedEndpointUrl } from "../../shared/providers.ts";
import { TEAM_MODEL_RE } from "../../shared/team.ts";
import { isPublicAddress, ownAddresses } from "../netallow.ts";

export type EndpointWhy =
  | "url" | "address" | "network" | "http" | "own_port"
  | "offline" | "login" | "failed" | "redirect" | "too_large" | "timeout";

export interface EndpointCheck {
  shape: ParsedEndpointUrl;
  address: AddressClass;
  addrs: string[];
  pinned: string;
  savedUrl: string;
  origin: string;
  baseUrl: string;
}

export type EndpointCheckResult = { ok: true; check: EndpointCheck } | { ok: false; why: EndpointWhy };
export type DiscoverResult = { ok: true; check: EndpointCheck; models: string[] } | { ok: false; why: EndpointWhy };

export interface EndpointOpts {
  lookup?: (host: string) => Promise<string[]>;
  ownPort?: number;
  ownAddrs?: ReadonlySet<string>;
  lookupTimeoutMs?: number;
}

export const DISCOVER_TIMEOUT_MS = 5_000;
export const DISCOVER_MAX_BYTES = 256 * 1024;

const v4Private = new BlockList();
for (const [addr, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]] as const) v4Private.addSubnet(addr, bits);

const parseV6 = (ip: string): number[] | undefined => {
  let s = ip.toLowerCase();
  const pct = s.indexOf("%");
  if (pct >= 0) s = s.slice(0, pct);
  if (s.includes("/") || s.length === 0) return undefined;
  // an embedded dotted v4 tail becomes two hextets
  if (s.includes(".")) {
    const cut = s.lastIndexOf(":");
    if (cut < 0) return undefined;
    const tail = s.slice(cut + 1);
    if (isIP(tail) !== 4) return undefined;
    const p = tail.split(".").map(Number);
    s = `${s.slice(0, cut)}:${((p[0]! << 8) | p[1]!).toString(16)}:${((p[2]! << 8) | p[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const part = (x: string): number[] => (x === "" ? [] : x.split(":").map((g) => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return NaN;
    return parseInt(g, 16);
  }));
  const left = part(halves[0]!);
  const right = halves.length === 2 ? part(halves[1]!) : [];
  if (left.some((n) => Number.isNaN(n)) || right.some((n) => Number.isNaN(n))) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  if (left.length + right.length >= 8) return undefined;
  return [...left, ...Array.from({ length: 8 - left.length - right.length }, () => 0), ...right];
};
const v4Of = (hi: number, lo: number): string => `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
const formatV6 = (g: readonly number[]): string => {
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const part = (a: number, b: number): string => g.slice(a, b).map((x) => x.toString(16)).join(":");
  if (best < 0) return part(0, 8);
  return `${part(0, best)}::${part(best + bestLen, 8)}`;
};
const canonical = (ip: string): { kind: 4 | 6; addr: string; groups?: number[] } | undefined => {
  const k = isIP(ip);
  if (k === 4) return { kind: 4, addr: ip };
  if (k !== 6) return undefined;
  const g = parseV6(ip);
  if (g === undefined) return undefined;
  // IPv4-mapped ::ffff:a.b.c.d, IPv4-compatible ::a.b.c.d, NAT64 64:ff9b::a.b.c.d
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) return { kind: 4, addr: v4Of(g[6]!, g[7]!) };
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && (g[6] !== 0 || g[7]! > 1)) return { kind: 4, addr: v4Of(g[6]!, g[7]!) };
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return { kind: 4, addr: v4Of(g[6]!, g[7]!) };
  return { kind: 6, addr: formatV6(g), groups: g };
};
const isLoopback = (c: { kind: 4 | 6; addr: string; groups?: number[] }): boolean =>
  c.kind === 4 ? c.addr.startsWith("127.") : c.groups !== undefined && c.groups.slice(0, 7).every((x) => x === 0) && c.groups[7] === 1;
const isLinkLocal = (c: { kind: 4 | 6; addr: string; groups?: number[] }): boolean =>
  c.kind === 4 ? c.addr.startsWith("169.254.") : c.groups !== undefined && (c.groups[0]! & 0xffc0) === 0xfe80;
const isNetwork = (c: { kind: 4 | 6; addr: string; groups?: number[] }): boolean =>
  c.kind === 4 ? v4Private.check(c.addr) && (c.addr !== "100.100.100.200") : c.groups !== undefined && (c.groups[0]! & 0xfe00) === 0xfc00;
const isMetadata = (c: { kind: 4 | 6; addr: string; groups?: number[] }): boolean => {
  if (c.kind === 4) return c.addr === "169.254.169.254" || c.addr === "100.100.100.200";
  const g = c.groups;
  return g !== undefined && g[0] === 0xfd00 && g[1] === 0x0ec2 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0x254;
};
const bracket = (host: string): string => (host.includes(":") ? `[${host}]` : host);
const originOf = (scheme: "http" | "https", host: string, port: number): string => {
  const def = scheme === "https" ? 443 : 80;
  return `${scheme}://${bracket(host)}${port === def ? "" : `:${port}`}`;
};

const defaultLookup = async (host: string): Promise<string[]> => {
  const rows = await dnsLookup(host, { all: true, verbatim: true });
  return rows.map((r) => r.address);
};

/** Check the syntax and every resolved address; return the class, pinned address and saved URL. */
export async function checkEndpoint(raw: unknown, o: EndpointOpts = {}): Promise<EndpointCheckResult> {
  const shape = parseEndpointUrlShape(raw);
  if (shape === undefined) return { ok: false, why: "url" };
  const lookup = o.lookup ?? defaultLookup;
  let addrs: string[];
  if (isIP(shape.host) !== 0) addrs = [shape.host];
  else {
    try {
      if (o.lookupTimeoutMs !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), o.lookupTimeoutMs); });
        try { addrs = await Promise.race([lookup(shape.host), timeout]); } finally { if (timer !== undefined) clearTimeout(timer); }
      } else addrs = await lookup(shape.host);
    } catch (e) {
      return { ok: false, why: (e as Error).message === "timeout" ? "timeout" : "offline" };
    }
    if (!Array.isArray(addrs) || addrs.length === 0) return { ok: false, why: "offline" };
  }
  if (addrs.length > 32) addrs = addrs.slice(0, 32); // bounded answer set
  const own = o.ownAddrs ?? ownAddresses();
  const ownCanon = new Set<string>();
  for (const a of own) { const c = canonical(a); if (c !== undefined) ownCanon.add(c.addr); }
  let cls: AddressClass | undefined;
  let pinned: string | undefined;
  const seen: string[] = [];
  for (const rawAddr of addrs) {
    const c = canonical(rawAddr);
    const v6zero = c !== undefined && c.groups !== undefined && c.groups.every((x) => x === 0);
    if (c === undefined || isMetadata(c) || isLinkLocal(c) || c.addr === "::" || v6zero || (c.kind === 4 && (c.addr === "0.0.0.0" || c.addr.startsWith("224.") || c.addr.startsWith("239.") || c.addr.startsWith("240.") || c.addr.startsWith("255.")))) {
      return { ok: false, why: "address" };
    }
    let cur: AddressClass;
    if (isLoopback(c)) cur = "this_computer";
    else if (isNetwork(c)) cur = "network";
    else if (isPublicAddress(c.addr, new Set())) cur = "public";
    else return { ok: false, why: "address" };
    if (cls !== undefined && cls !== cur) return { ok: false, why: "address" };
    cls = cur;
    if (pinned === undefined) pinned = c.addr;
    seen.push(c.addr);
  }
  if (cls === undefined || pinned === undefined) return { ok: false, why: "address" };
  // [lc130-s2 P2-3] localhost with ::1 first still saves the IPv4 loopback when there is one
  if (cls === "this_computer" && !pinned.startsWith("127.")) {
    const v4 = seen.find((a) => a.startsWith("127."));
    if (v4 !== undefined) pinned = v4;
  }
  if (cls === "public" && shape.scheme === "http") return { ok: false, why: "http" };
  if (o.ownPort !== undefined && o.ownPort > 0 && shape.port === o.ownPort && (cls === "this_computer" || seen.some((a) => ownCanon.has(a)))) {
    return { ok: false, why: "own_port" };
  }
  // M12: plain http saves the checked IP (pi resolves names again on each request); https keeps the name.
  const hostPart = shape.scheme === "http" ? pinned : shape.host;
  const origin = originOf(shape.scheme, hostPart, shape.port);
  const baseUrl = `${origin}${shape.path}`;
  return {
    ok: true,
    check: { shape, address: cls, addrs: seen, pinned, savedUrl: baseUrl, origin, baseUrl },
  };
}

interface HttpAnswer { status: number; body: Buffer | undefined; why?: EndpointWhy }

function getBounded(url: string, hostHeader: string, path: string, pinned: string, scheme: "http" | "https", timeoutMs: number, maxBytes: number, serverName?: string): Promise<HttpAnswer> {
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let req: ClientRequest | undefined;
    const finish = (a: HttpAnswer): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      try { req?.destroy(); } catch { /* already closed */ }
      resolve(a);
    };
    const headers: Record<string, string> = { Accept: "application/json", Host: hostHeader };
    try {
      timer = setTimeout(() => finish({ status: 0, body: undefined, why: "timeout" }), timeoutMs);
      req = scheme === "https"
        ? httpsRequest({ host: pinned, port: new URL(url).port === "" ? 443 : Number(new URL(url).port), path, method: "GET", headers, agent: false, ...(serverName !== undefined ? { servername: serverName } : {}) }, (res: IncomingMessage) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) { res.resume(); return finish({ status, body: undefined, why: "redirect" }); }
          if (status === 401 || status === 403) { res.resume(); return finish({ status, body: undefined, why: "login" }); }
          if (status !== 200) { res.resume(); return finish({ status, body: undefined, why: "failed" }); }
          const chunks: Buffer[] = [];
          let size = 0;
          const tooLarge = (): boolean => {
            if (size <= maxBytes) return false;
            res.destroy();
            finish({ status, body: undefined, why: "too_large" });
            return true;
          };
          res.on("data", (d: Buffer) => {
            if (done) return;
            size += d.length;
            if (size > maxBytes) { tooLarge(); return; }
            chunks.push(d);
          });
          res.on("end", () => { if (!done) finish({ status, body: Buffer.concat(chunks) }); });
          res.on("error", () => finish({ status, body: undefined, why: "failed" }));
        })
        : httpRequest({ host: pinned, port: new URL(url).port === "" ? 80 : Number(new URL(url).port), path, method: "GET", headers, agent: false }, (res: IncomingMessage) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) { res.resume(); return finish({ status, body: undefined, why: "redirect" }); }
          if (status === 401 || status === 403) { res.resume(); return finish({ status, body: undefined, why: "login" }); }
          if (status !== 200) { res.resume(); return finish({ status, body: undefined, why: "failed" }); }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (d: Buffer) => {
            if (done) return;
            size += d.length;
            if (size > maxBytes) { res.destroy(); finish({ status, body: undefined, why: "too_large" }); return; }
            chunks.push(d);
          });
          res.on("end", () => { if (!done) finish({ status, body: Buffer.concat(chunks) }); });
          res.on("error", () => finish({ status, body: undefined, why: "failed" }));
        });
      req.on("error", () => finish({ status: 0, body: undefined, why: "offline" }));
      req.end();
    } catch {
      finish({ status: 0, body: undefined, why: "failed" });
    }
  });
}

/** Bounded GET <base>/models after checking the address; no key, no redirects, no proxy, one pinned connection. */
export async function discoverModels(raw: unknown, o: EndpointOpts & { timeoutMs?: number; maxBytes?: number } = {}): Promise<DiscoverResult> {
  const deadline = o.timeoutMs ?? DISCOVER_TIMEOUT_MS;
  const start = Date.now();
  const r = await checkEndpoint(raw, { ...o, lookupTimeoutMs: deadline });
  const left = Math.max(1, deadline - (Date.now() - start));
  if (!r.ok) return { ok: false, why: r.why };
  const { check } = r;
  const path = `${check.shape.path}/models`;
  const port = check.shape.port;
  const def = check.shape.scheme === "https" ? 443 : 80;
  const hostHeader = `${bracket(check.shape.host)}${port === def ? "" : `:${port}`}`;
  const serverName = isIP(check.shape.host) === 0 ? check.shape.host : undefined;
  const answer = await getBounded(check.baseUrl, hostHeader, path, check.pinned, check.shape.scheme, left, o.maxBytes ?? DISCOVER_MAX_BYTES, serverName);
  if (answer.why !== undefined) return { ok: false, why: answer.why };
  if (answer.body === undefined) return { ok: false, why: "failed" };
  let parsed: unknown;
  try { parsed = JSON.parse(answer.body.toString("utf8")); } catch { return { ok: false, why: "failed" }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "failed" };
  const data = (parsed as Record<string, unknown>).data;
  if (!Array.isArray(data)) return { ok: false, why: "failed" };
  const models: string[] = [];
  for (const row of data) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
    const id = (row as Record<string, unknown>).id;
    if (typeof id !== "string" || !TEAM_MODEL_RE.test(id)) continue;
    if (!models.includes(id)) models.push(id);
    if (models.length >= 200) break;
  }
  return { ok: true, check, models };
}
