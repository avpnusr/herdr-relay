// [lc35] T11: the allowlist matcher for the container proxy. Pure functions only: the
// proxy (T12) calls normaliseHost/matchAllow/filterResolved per connection, re-reading
// the own-address set per connect. Hosts are NAMES only - every IP form (dotted, decimal,
// hex, octal, short forms) and every IDN/punycode-adjacent shape refuses, so a CONNECT
// can never smuggle an address past the name rules and resolve it back to private space.
// [T11-fix m1] the address checks use the stdlib net.BlockList on PARSED addresses (the
// old textual v6 prefix matches were only correct for canonical inet_ntop strings), and
// every embedded form (mapped/compat/NAT64) is canonicalised and re-checked WITH the
// own-address set - an allowlisted name answering ::ffff:<the host's own public v4>
// can no longer pass and connect to the host over loopback.
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { BlockList, isIP } from "node:net";
import type { AllowEntry } from "./containersconfig.ts";

const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/**
 * Lowercase, strip ONE trailing dot, then require a plain dotted name: labels 1..63 of
 * [a-z0-9-] with no leading/trailing hyphen, total <= 253. Every IP form refuses
 * (dotted/decimal/hex/octal/short: the all-digit AND the 0x-hex labels die here), no
 * brackets, no spaces, no NULs, no IDN (`xn--` and non-ASCII refuse).
 * [T11-fix m2] ASCII is tested BEFORE lowercasing: toLowerCase maps U+212A (KELVIN SIGN)
 * to plain 'k', which would smuggle non-ASCII through the charset check.
 */
export function normaliseHost(raw: string): string | undefined {
  if (raw.length === 0) return undefined;
  if (!/^[\x21-\x7e]+$/.test(raw)) return undefined; // printable ASCII only, no space/NUL, BEFORE any case mapping
  let h = raw.toLowerCase();
  if (h.endsWith(".")) h = h.slice(0, -1); // exactly one trailing dot
  if (h.length > 253) return undefined;
  if (!HOST_RE.test(h)) return undefined;
  for (const label of h.split(".")) {
    if (label.length < 1 || label.length > 63) return undefined;
    if (label.startsWith("-") || label.endsWith("-")) return undefined;
    if (label.startsWith("xn--")) return undefined; // no IDN: the punycode form is refused too
    // every IP form refuses: the all-digit labels (decimal/octal/short) and the 0x-hex
    // labels (glibc inet_aton reads "0x7f.0x0.0x0.0x1" as 127.0.0.1)
    if (/^\d+$/.test(label)) return undefined;
    if (/^0x[0-9a-f]*$/.test(label)) return undefined;
  }
  return h;
}

export interface Verdict {
  ok: boolean;
  entry?: AllowEntry;
  why?: "name" | "host" | "port";
}

/** Match an already-normalised host + port against the allowlist: the exact host, or a
 *  `*.suffix` entry matching ONE LABEL ONLY ([T11-fix m3]: `*.example.com` matches
 *  `a.example.com`, never `a.b.example.com` - the T1 grammar says one label); the port
 *  must be listed. The FIRST matching entry wins (an ordered list). */
export function matchAllow(entries: readonly AllowEntry[], host: string, port: number): Verdict {
  const h = normaliseHost(host);
  if (h === undefined) return { ok: false, why: "name" };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, why: "port" };
  for (const e of entries) {
    if (!e.ports.includes(port)) continue;
    if (e.host === h) return { ok: true, entry: e };
    if (e.host.startsWith("*.")) {
      // the suffix INCLUDES its leading dot (".example.com"), so endsWith is itself the
      // LABEL boundary; the matched prefix must be exactly ONE label (no dot)
      const suffix = e.host.slice(1);
      if (h.endsWith(suffix) && h.length > suffix.length && !h.slice(0, h.length - suffix.length).includes(".")) return { ok: true, entry: e };
    }
  }
  return { ok: false, why: "host" };
}

// the never-public v4 ranges (the plan's list + [T11-fix m1] 192.88.99/24, 198.51.100/24, 203.0.113/24)
const v4Blocks = new BlockList();
for (const [addr, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) v4Blocks.addSubnet(addr, bits);

// the never-public v6 ranges: the special-purpose prefixes ([T11-fix m1] 2001:db8::/32,
// 2001::/23, 2002::/16, 64:ff9b:1::/48, 100::/64, ::ffff:0:0/96) + ULA/link-local/multicast
const v6Blocks = new BlockList();
for (const [addr, bits] of [
  ["100::", 64], ["2001:db8::", 32], ["2001::", 23], ["2002::", 16], ["3ffe::", 16],
  ["64:ff9b:1::", 48], ["::ffff:0:0", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) v6Blocks.addSubnet(addr, bits, "ipv6");

/** The canonical form of an address: embedded v4 (mapped/compat) folds to the v4; the
 *  NAT64 well-known prefix folds to its embedded v4. undefined = not an address shape. */
const canonicalise = (ip: string): { kind: 4 | 6; addr: string } | undefined => {
  const kind = isIP(ip);
  if (kind === 4) return { kind: 4, addr: ip };
  if (kind !== 6) return undefined;
  const lower = ip.toLowerCase().replace(/%.*$/, ""); // drop any zone
  if (lower === "::" || lower === "::1") return { kind: 6, addr: lower };
  // IPv4-mapped/compat: ::ffff:a.b.c.d and ::a.b.c.d fold to the embedded v4
  const m = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (m !== null) return { kind: 4, addr: m[1]! };
  // the NAT64 well-known prefix 64:ff9b::/96: the embedded v4 decides (NOT 64:ff9b:1::/48,
  // which is local-use and refused wholesale by the v6 table)
  if (lower.startsWith("64:ff9b::")) {
    const dotted = /^64:ff9b::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
    if (dotted !== null) return { kind: 4, addr: dotted[1]! };
    const hex = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hex !== null) {
      const hi = parseInt(hex[1]!, 16);
      const lo = parseInt(hex[2]!, 16);
      if (Number.isSafeInteger(hi) && Number.isSafeInteger(lo)) return { kind: 4, addr: `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}` };
    }
    return undefined; // an unparseable translation tail: refuse
  }
  return { kind: 6, addr: lower };
};

/**
 * A public routable address? The own-address set is checked FIRST and on the CANONICAL
 * form (an embedded own v4 answers for its v6-wrapped form too), then the BlockList
 * tables; every embedded form recurses WITH the own set.
 */
export function isPublicAddress(ip: string, ownAddrs: ReadonlySet<string>): boolean {
  const c = canonicalise(ip);
  if (c === undefined) return false; // not an address shape at all: refuse
  if (ownAddrs.has(ip) || ownAddrs.has(c.addr)) return false;
  if (c.addr === "::" || c.addr === "::1") return false; // the unspecified + loopback: never public
  if (c.kind === 4) return !v4Blocks.check(c.addr);
  return !v6Blocks.check(c.addr, "ipv6");
}

/** The proxy host's own addresses (v4, v6, link-local), re-read per connect.
 *  [T11-fix m4] UP+RUNNING interfaces only: locally routed addresses NOT on an interface
 *  (an AnyIP `ip route add local ...`) are NOT covered - the proxy binds 127.0.0.1 and
 *  the container cannot reach other interfaces' addresses anyway, but the gap is real
 *  and documented. */
export function ownAddresses(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(ifaces)) {
    if (list === undefined) continue;
    for (const i of list) {
      if (i.family !== "IPv4" && i.family !== "IPv6") continue;
      out.add(i.address);
    }
  }
  return out;
}

/** The routable-private ranges allowPrivate may unlock: RFC1918, CGNAT and v6 ULA.
 *  Everything else non-public (link-local, loopback, multicast, special-purpose) is
 *  NEVER usable, allowPrivate or not. Runs on the CANONICAL form. */
const isPrivateRoutable = (c: { kind: 4 | 6; addr: string }): boolean => {
  if (c.kind === 4) {
    const priv4 = new BlockList();
    for (const [addr, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]] as const) priv4.addSubnet(addr, bits);
    return priv4.check(c.addr);
  }
  return c.addr.startsWith("fc") || c.addr.startsWith("fd"); // fc00::/7 ULA
};

/** The addresses a name resolved to, filtered by the entry: only PUBLIC ones pass; a
 *  ROUTABLE-private one (RFC1918/CGNAT/ULA) only with allowPrivate - the own addresses
 *  and loopback never, and link-local/multicast/special are not private: never.
 *  [T11-fix M1] every address is canonicalised ONCE here, and the own/loopback/public
 *  checks run on the canonical form, so an embedded own v4 cannot slip through. */
export function filterResolved(addrs: readonly string[], entry: AllowEntry, own: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const a of addrs) {
    const c = canonicalise(a);
    if (c === undefined) continue; // not an address: the resolver gave garbage, refuse it
    const isLoopback = c.addr === "127.0.0.1" || c.addr === "::1" || c.addr.startsWith("127.");
    if (own.has(a) || own.has(c.addr) || isLoopback) continue; // never, not even with allowPrivate
    if (isPublicAddress(c.addr, own)) {
      out.push(a); // the ORIGINAL literal: the proxy connects to what was resolved
      continue;
    }
    if (entry.allowPrivate && isPrivateRoutable(c)) out.push(a);
  }
  return out;
}
