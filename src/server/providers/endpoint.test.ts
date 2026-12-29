// [lc130-p2a] endpoint address classes (M9) and bounded discovery (M10) against a fake server on 127.0.0.1 only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { checkEndpoint, discoverModels } from "./endpoint.ts";

const servers: Server[] = [];
after(async () => { for (const s of servers) await new Promise<void>((r) => s.close(() => r())); });

interface Logged { path: string; method: string; auth?: string; host?: string }

async function fake(handler: (path: string, res: ServerResponse, req: { headers: Record<string, string | string[] | undefined> }) => void, log: Logged[] = []): Promise<{ port: number; origin: string; log: Logged[] }> {
  const server = createServer((req, res) => {
    const headers = req.headers as Record<string, string | string[] | undefined>;
    log.push({ path: req.url ?? "", method: req.method ?? "", ...(typeof headers.authorization === "string" ? { auth: headers.authorization } : {}), ...(typeof headers.host === "string" ? { host: headers.host } : {}) });
    handler(new URL(req.url ?? "/", "http://127.0.0.1").pathname, res, { headers });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { port, origin: `http://127.0.0.1:${port}`, log };
}
const json = (res: ServerResponse, status: number, value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
};

test("[lc130-p2a] M9 address classes: loopback=this_computer, RFC1918/CGNAT/ULA=network, public https; own Relay port refused", async () => {
  const opts = { ownPort: 8787, lookup: async (host: string) => { if (host === "localhost") return ["127.0.0.1"]; throw new Error("no lookup for literals"); } };
  // [lc130-s2 P2-3] localhost with ::1 first still prefers 127.0.0.1
  const lh = await checkEndpoint("http://localhost:1234", { ...opts, lookup: async () => ["::1", "127.0.0.1"] });
  assert.equal(lh.ok, true);
  if (lh.ok) {
    assert.equal(lh.check.address, "this_computer");
    assert.equal(lh.check.savedUrl, "http://127.0.0.1:1234/v1");
  }
  for (const [url, saved, cls] of [
    ["http://127.0.0.1:1234", "http://127.0.0.1:1234/v1", "this_computer"],
    ["http://localhost:1234", "http://127.0.0.1:1234/v1", "this_computer"],
    ["http://[::1]:1234", "http://[::1]:1234/v1", "this_computer"],
    ["http://[::ffff:127.0.0.1]:1234/v1", "http://127.0.0.1:1234/v1", "this_computer"],
    ["http://2130706433:1234", "http://127.0.0.1:1234/v1", "this_computer"],
    ["http://0x7f000001:1234", "http://127.0.0.1:1234/v1", "this_computer"],
  ] as const) {
    const r = await checkEndpoint(url, opts);
    assert.equal(r.ok, true, url);
    if (!r.ok) continue;
    assert.equal(r.check.address, cls, url);
    assert.equal(r.check.savedUrl, saved, url);
  }
  const own = await checkEndpoint("http://127.0.0.1:8787", opts);
  assert.deepEqual(own, { ok: false, why: "own_port" });
  assert.equal((await checkEndpoint("http://127.0.0.1:8788", opts)).ok, true);

  for (const [url, cls, saved] of [
    ["http://10.0.0.5:1234", "network", "http://10.0.0.5:1234/v1"],
    ["http://172.16.0.1:1234", "network", "http://172.16.0.1:1234/v1"],
    ["http://192.168.1.1:1234", "network", "http://192.168.1.1:1234/v1"],
    ["http://100.64.0.1:1234", "network", "http://100.64.0.1:1234/v1"],
    ["http://[fd12::1]:1234", "network", "http://[fd12::1]:1234/v1"],
  ] as const) {
    const r = await checkEndpoint(url, opts);
    assert.equal(r.ok, true, url);
    if (!r.ok) continue;
    assert.equal(r.check.address, cls, url);
    assert.equal(r.check.savedUrl, saved, url);
  }
  const pub = await checkEndpoint("https://8.8.8.8/v1", opts);
  assert.equal(pub.ok && pub.check.address, "public");
  assert.equal(pub.ok && pub.check.savedUrl, "https://8.8.8.8/v1");
  assert.deepEqual(await checkEndpoint("http://8.8.8.8/v1", opts), { ok: false, why: "http" });
});

test("[lc130-p2a] M9 metadata, link-local, multicast, unspecified, reserved and mixed answers are always refused", async () => {
  const lookup = async (): Promise<string[]> => [];
  for (const url of [
    "http://169.254.169.254/latest", "http://[::ffff:169.254.169.254]/latest", "http://100.100.100.200/latest", "http://[fd00:ec2::254]/latest",
    "http://169.254.1.1:1234", "http://[fe80::1]:1234", "http://224.0.0.1", "http://239.9.9.9", "http://0.0.0.0",
    "http://[::]", "http://[ff02::1]", "http://192.0.2.1", "http://240.0.0.1", "http://[2001:db8::1]",
  ]) {
    const r = await checkEndpoint(url, { lookup, ownPort: 8787 });
    assert.equal(r.ok, false, url);
    assert.equal(r.ok === false && r.why, "address", url);
  }
  assert.equal((await checkEndpoint("https://[fe80::1%25eth0]:1234", { lookup })).ok, false, "a zoned link-local URL refuses");
  // a name with one public and one link-local answer refuses; mixed classes refuse
  assert.deepEqual(await checkEndpoint("https://mix.test", { lookup: async () => ["8.8.8.8", "fe80::1"] }), { ok: false, why: "address" });
  assert.deepEqual(await checkEndpoint("https://mix.test", { lookup: async () => ["8.8.8.8", "10.0.0.5"] }), { ok: false, why: "address" });
  assert.deepEqual(await checkEndpoint("https://mix.test", { lookup: async () => ["127.0.0.1", "10.0.0.5"] }), { ok: false, why: "address" });
  assert.deepEqual(await checkEndpoint("https://down.test", { lookup: async () => { throw new Error("dns"); } }), { ok: false, why: "offline" });
});

test("[lc130-p2a] M12 saved URL: plain http saves the checked IP; https keeps the name; network needs the flag", async () => {
  const lookup = async (host: string): Promise<string[]> => (host === "nas.lan" ? ["192.168.1.5"] : host === "model.example.com" ? ["2606:4700:4700::1111"] : []);
  const http = await checkEndpoint("http://nas.lan:1234", { lookup });
  assert.equal(http.ok, true);
  if (http.ok) {
    assert.equal(http.check.address, "network");
    assert.equal(http.check.savedUrl, "http://192.168.1.5:1234/v1");
    assert.equal(http.check.origin, "http://192.168.1.5:1234");
  }
  const https = await checkEndpoint("https://nas.lan:1234/v1", { lookup });
  assert.equal(https.ok, true);
  if (https.ok) assert.equal(https.check.savedUrl, "https://nas.lan:1234/v1");
  const pub = await checkEndpoint("https://model.example.com/v1", { lookup });
  assert.equal(pub.ok, true);
  if (pub.ok) {
    assert.equal(pub.check.address, "public");
    assert.equal(pub.check.savedUrl, "https://model.example.com/v1");
    assert.equal(pub.check.origin, "https://model.example.com");
  }
});

test("[lc130-p2a] M10 discovery: GET /v1/models with no key, strict ids, no raw text in the answer", async () => {
  const log: Logged[] = [];
  const f = await fake((path, res) => {
    if (path === "/v1/models") return json(res, 200, { object: "list", data: [{ id: "model-a" }, { id: "bad id" }, { id: "<b>" }, { id: "model-a" }, { id: "llama:7b" }, { nope: 1 }] });
    if (path === "/api/v1/models") return json(res, 200, { data: [{ id: "custom-model" }] });
    if (path === "/prim/models") return json(res, 200, { data: [{ id: "primary" }] });
    if (path === "/key/models") return json(res, 401, { error: "SECRET server text" });
    if (path === "/redir/models") { res.writeHead(307, { location: "http://169.254.169.254/v1/models" }); return res.end("SECRET redirect body"); }
    if (path === "/html/models") return json(res, 200, "<html>SECRET</html>");
    if (path === "/five/models") return json(res, 500, { error: "SECRET boom" });
    return json(res, 404, { error: "SECRET nope" });
  }, log);
  const norm = await discoverModels(f.origin, { ownPort: 8787 });
  assert.equal(norm.ok, true);
  if (norm.ok) assert.deepEqual(norm.models, ["model-a", "llama:7b"]);
  assert.deepEqual(log.at(-1), { path: "/v1/models", method: "GET", host: `127.0.0.1:${f.port}` });
  assert.equal(log.every((x) => x.auth === undefined), true, "discovery never sends a key");
  assert.equal(JSON.stringify(norm).includes("bad id"), false);

  const v1 = await discoverModels(`${f.origin}/v1`, { ownPort: 8787 });
  assert.equal(v1.ok && v1.models[0], "model-a");
  const custom = await discoverModels(`${f.origin}/api/v1`, { ownPort: 8787 });
  assert.equal(custom.ok && custom.models[0], "custom-model");
  const prim = await discoverModels(`${f.origin}/prim?x=1`, { ownPort: 8787 });
  assert.equal(prim.ok, false, "query refused");
  // trailing slash normalises, no query
  const withSlash = await discoverModels(`${f.origin}/`, { ownPort: 8787 });
  assert.equal(withSlash.ok && withSlash.models[0], "model-a");

  for (const [path, why] of [["/key", "login"], ["/redir", "redirect"], ["/html", "failed"], ["/five", "failed"]] as const) {
    const r = await discoverModels(`${f.origin}${path}`, { ownPort: 8787 });
    assert.equal(r.ok, false, path);
    assert.equal(r.ok === false && r.why, why, path);
    assert.equal(JSON.stringify(r).includes("SECRET"), false, `${path}: no response text leaks`);
  }
  assert.equal(log.filter((x) => x.path.startsWith("/redir")).length, 1, "redirect never followed");
});

test("[lc130-p2a] M10 discovery: bounded body, slow answer, and the address checked once is the one connected", async () => {
  const log: Logged[] = [];
  const f = await fake((path, res) => {
    if (path === "/big/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"data":[{"id":"a"');
      const timer = setInterval(() => { if (!res.destroyed && !res.writableEnded) res.write(" ".repeat(512)); }, 1);
      res.on("close", () => clearInterval(timer));
      return;
    }
    if (path === "/slow/models") { setTimeout(() => { if (!res.writableEnded) json(res, 200, { data: [{ id: "late" }] }); }, 500).unref(); return; }
    if (path === "/many/models") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ data: Array.from({ length: 250 }, (_, i) => ({ id: `m${i}` })) })); return; }
    json(res, 200, { data: [{ id: "pinned" }] });
  }, log);
  const big = await discoverModels(`${f.origin}/big`, { ownPort: 8787, maxBytes: 1024, timeoutMs: 1000 });
  assert.equal(big.ok, false);
  assert.equal(big.ok === false && big.why, "too_large");
  const slow = await discoverModels(`${f.origin}/slow`, { ownPort: 8787, timeoutMs: 60 });
  assert.equal(slow.ok, false);
  assert.equal(slow.ok === false && slow.why, "timeout");
  const many = await discoverModels(`${f.origin}/many`, { ownPort: 8787 });
  assert.equal(many.ok, true);
  if (many.ok) {
    assert.equal(many.models.length, 200);
    assert.equal(many.models[0], "m0");
    assert.equal(many.models.at(-1), "m199");
  }
  // name resolves once; a second lookup would return metadata and must never happen
  let calls = 0;
  const lookup = async (): Promise<string[]> => {
    calls += 1;
    if (calls === 1) return ["127.0.0.1"];
    return ["169.254.169.254"];
  };
  const pinned = await discoverModels(`http://pin.test:${f.port}/`, { ownPort: 8787, lookup });
  assert.equal(pinned.ok, true);
  assert.equal(calls, 1, "discovery resolved the name once; the request used the checked address");
  assert.equal(log.at(-1)?.host, `pin.test:${f.port}`, "Host header keeps the checked name");
});

test("[lc130-s2 note] https discovery checks the certificate against the typed host name (servername set for names)", async (t) => {
  const { execFileSync, spawn } = await import("node:child_process");
  const { createServer: httpsServer } = await import("node:https");
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "ep-tls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const certPath = join(dir, "cert.pem"), keyPath = join(dir, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
  const server = httpsServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (_req, res) => {
    json(res as unknown as ServerResponse, 200, { data: [{ id: "tls-model" }] });
  });
  servers.push(server as unknown as Server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  // trust the test CA in a child (NODE_EXTRA_CA_CERTS is read at node start), then check the name:
  // localhost matches the certificate, the same server by IP does not.
  const endpointUrl = new URL("./endpoint.ts", import.meta.url).href;
  const script = `import { discoverModels } from ${JSON.stringify(endpointUrl)};
const lookup = async () => ["127.0.0.1"];
const a = await discoverModels("https://localhost:${port}/v1", { ownPort: 8787, lookup, ownAddrs: new Set() });
const b = await discoverModels("https://127.0.0.1:${port}/v1", { ownPort: 8787, lookup, ownAddrs: new Set() });
console.log(a.ok ? "OK localhost " + a.models[0] : "FAIL localhost " + a.why);
console.log(!b.ok ? "REFUSED ip " + b.why : "FAIL ip allowed");
`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath }, stdio: ["ignore", "pipe", "pipe"] });
  const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { stdout += d; });
    child.stderr.on("data", (d: string) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /^OK localhost tls-model$/m);
  assert.match(out.stdout, /^REFUSED ip /m, "a certificate for another name is refused");
});
