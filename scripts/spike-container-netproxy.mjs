// SPIKE [lc35] (throwaway prototype of the per-session policy proxy; NOT product code): a CONNECT-only allowlist proxy on a unix socket.
//   node scripts/spike-container-netproxy.mjs <unix socket path> <config.json>
// config: { "allow": [{ "host": "example.com", "ports": [443], "proto": "tls"|"ssh", "allowPrivate": false }],
//           "dns": { "name": "ip" }   // TEST ONLY: static name -> address (stands in for DNS)
// Policy order (spec rev 2): normalise the name -> match the allowlist -> only then resolve -> refuse private / own-interface addresses
// unless the entry allows them -> for tls entries peek the ClientHello: SNI must equal the CONNECT host, no ECH -> connect to the checked address.
// Refusal lines (JSON, one per line) go to stderr (the unit's journal).
import net from "node:net";
import dns from "node:dns/promises";
import os from "node:os";
import fs from "node:fs";

const [, , sockPath, cfgPath] = process.argv;
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const NAME_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const log = (o) => console.error(JSON.stringify(o));

export function normalise(h) {
  let n = String(h).toLowerCase();
  if (n.endsWith(".")) n = n.slice(0, -1);
  if (!NAME_RE.test(n) || /^\d+(\.\d+){3}$/.test(n) || /^[0-9]+$/.test(n)) return undefined; // no IP forms, no IDN, no odd characters
  return n;
}
function entryFor(host, port) {
  return cfg.allow.find((e) => (e.host === host || (e.host.startsWith("*.") && host.endsWith(e.host.slice(1)))) && (e.ports ?? [443]).includes(port));
}
function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const l = ip.toLowerCase();
  return l === "::1" || l === "::" || l.startsWith("fe80") || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("ff") || l.startsWith("::ffff:");
}
const ownAddrs = () => new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((i) => i.address));

/** TLS ClientHello -> { sni, ech } (undefined when it is not a ClientHello). */
export function parseHello(b) {
  try {
    if (b[0] !== 0x16 || b[5] !== 0x01) return undefined;
    let i = 5 + 4 + 2 + 32;
    i += 1 + b[i]; i += 2 + b.readUInt16BE(i); i += 1 + b[i];
    const end = i + 2 + b.readUInt16BE(i); i += 2;
    let sni, ech = false;
    while (i + 4 <= end) {
      const t = b.readUInt16BE(i), l = b.readUInt16BE(i + 2);
      if (t === 0) sni = b.subarray(i + 9, i + 9 + b.readUInt16BE(i + 7)).toString("latin1");
      if (t === 0xfe0d || t === 0xfd00) ech = true; // encrypted_client_hello (final / draft)
      i += 4 + l;
    }
    return { sni, ech };
  } catch { return undefined; }
}

const server = net.createServer((c) => {
  c.setTimeout(5000, () => c.destroy());
  let head = Buffer.alloc(0);
  const refuse = (why, host, port) => { log({ ts: Date.now(), event: "refused", host: String(host).slice(0, 80), port, why }); try { c.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); } catch { /* gone */ } };
  const onData = async (d) => {
    head = Buffer.concat([head, d]);
    if (head.length > 8192) return refuse("too_big");
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    c.off("data", onData); c.pause();
    const rest = head.subarray(end + 4);
    const m = /^CONNECT ([^ ]+) HTTP\/1\.[01]\r\n/.exec(head.toString("latin1", 0, Math.min(end + 2, 1024)));
    if (!m) return refuse("not_connect");
    const hp = /^([^:]+):(\d{1,5})$/.exec(m[1]);
    if (!hp) return refuse("bad_target");
    const host = normalise(hp[1]), port = Number(hp[2]);
    if (!host) return refuse("bad_name", hp[1], port);
    const entry = entryFor(host, port);
    if (!entry) return refuse("not_allowed", host, port);
    let ip = cfg.dns?.[host];
    if (!ip) { try { const r = await dns.lookup(host, { all: true }); ip = r[0].address; if (!entry.allowPrivate && r.some((x) => isPrivate(x.address))) return refuse("private", host, port); } catch { return refuse("dns", host, port); } }
    if (!entry.allowPrivate && (isPrivate(ip) || ownAddrs().has(ip))) return refuse("private", host, port);
    const open = (first) => {
      const up = net.connect({ host: ip, port, timeout: 5000 });
      up.once("error", () => c.destroy());
      up.once("connect", () => { up.setTimeout(0); c.setTimeout(300000); up.setTimeout(300000, () => up.destroy()); if (first.length) up.write(first); c.pipe(up); up.pipe(c); c.resume(); });
      c.on("close", () => up.destroy()); up.on("close", () => c.destroy());
    };
    c.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (entry.proto === "ssh") { log({ ts: Date.now(), event: "tunnel", host, port, proto: "ssh" }); return open(rest); }
    // tls: the first bytes MUST be a ClientHello whose SNI equals the CONNECT host (anti-fronting); no ECH
    let buf = rest;
    const timer = setTimeout(() => refuse("no_hello", host, port), 5000);
    const peek = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 5) return;
      const len = buf.readUInt16BE(3);
      if (buf.length < 5 + len && buf.length < 16384) return;
      clearTimeout(timer); c.off("data", peek); c.pause();
      const h = parseHello(buf);
      if (!h) return refuse("not_tls", host, port);
      if (h.ech) return refuse("ech", host, port);
      if (!h.sni) return refuse("no_sni", host, port);
      if (normalise(h.sni) !== host) return refuse("sni_mismatch", host, port);
      log({ ts: Date.now(), event: "tunnel", host, port, proto: "tls" });
      open(buf);
    };
    if (buf.length) peek(Buffer.alloc(0)); else { c.on("data", peek); c.resume(); }
  };
  c.on("data", onData);
  c.on("error", () => {});
});
try { fs.unlinkSync(sockPath); } catch { /* none */ }
server.listen(sockPath, () => { fs.chmodSync(sockPath, 0o600); log({ event: "listening", sock: "(unix)" }); });
