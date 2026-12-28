// w99197bf0-b2: the setup gate (B2 + S1/S3 + P2-8/P2-10): routes, claim in memory
// only, confirm once, expiry, re-read of setup.code, token.hash ending the gate,
// rate limits, Host/Origin/query/body protections and the audit lines (never code/token).
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { connect, createServer as createNetServer, type AddressInfo } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSetupGate, type GateDeps, type SetupGate } from "./setupgate.ts";
import { newSetupCode, writeSetupCode, readSetupCode } from "./setupcode.ts";
import { createAudit } from "./audit.ts";
import { loadTokenHash, verifyToken } from "./auth.ts";

const dirs: string[] = [];
const gates: SetupGate[] = [];
after(async () => {
  for (const g of gates) { try { g.close(); } catch { /* already closed */ } }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createNetServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); });
});

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

interface Fixture {
  port: number;
  authDir: string;
  staticDir: string;
  code: string;
  clock: { t: number };
  auditLines: string[];
  gate: SetupGate;
  url: (path: string) => string;
}

async function startGate(o: { limits?: GateDeps["limits"]; pollMs?: number; code?: string | undefined; expired?: boolean } = {}): Promise<Fixture> {
  const root = tmpDir("hw-gate-");
  dirs.push(root);
  const authDir = join(root, "auth");
  const staticDir = join(root, "static");
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><html><body>gate page</body></html>");
  writeFileSync(join(staticDir, "assets", "app.js"), "console.log(1)");
  const port = await freePort();
  const clock = { t: 1_700_000_000_000 };
  const auditLines: string[] = [];
  const audit = createAudit((l) => auditLines.push(l));
  const code = o.code ?? newSetupCode();
  if (o.code !== undefined || o.expired === true || o.expired === false) {
    if (o.expired === true) writeSetupCode(authDir, code, clock.t - 2 * 60 * 60 * 1000);
    else if (o.expired !== undefined) writeSetupCode(authDir, code, clock.t);
  } else {
    writeSetupCode(authDir, code, clock.t);
  }
  const gate = await startSetupGate({
    authDir, staticDir,
    allowedHosts: [`127.0.0.1:${port}`, "hw.example.org"],
    allowedOrigins: [`http://127.0.0.1:${port}`, "https://hw.example.org"],
    port, audit, now: () => clock.t,
    pollMs: o.pollMs ?? 60_000,
    ...(o.limits !== undefined ? { limits: o.limits } : {}),
  });
  gates.push(gate);
  return { port, authDir, staticDir, code, clock, auditLines, gate, url: (p) => `http://127.0.0.1:${port}${p}` };
}

interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: string }

const call = (port: number, method: string, path: string, o: { headers?: Record<string, string>; body?: string } = {}): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1", port, method, path,
      headers: {
        host: `127.0.0.1:${port}`,
        ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(method !== "GET" && method !== "HEAD" ? { origin: `http://127.0.0.1:${port}` } : {}),
        ...o.headers,
      },
    }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => { body += c.toString("utf8"); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });

const claim = (f: Fixture, code: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> =>
  call(f.port, "POST", "/api/setup/claim", { headers, body: body ?? JSON.stringify({ code }) });
const confirm = (f: Fixture, code: string, token: string, headers: Record<string, string> = {}): Promise<Reply> =>
  call(f.port, "POST", "/api/setup/confirm", { headers, body: JSON.stringify({ code, token }) });

test("gate routes: setup info, other /api and /ws 404, static files, security headers, Host/Origin/query", async () => {
  const f = await startGate();
  const info = await call(f.port, "GET", "/api/setup");
  assert.equal(info.status, 200);
  assert.deepEqual(JSON.parse(info.body), { mode: "gate", expired: false });
  assert.equal(info.headers["x-content-type-options"], "nosniff");
  assert.match(String(info.headers["content-security-policy"]), /script-src 'self'/);
  assert.equal((await call(f.port, "GET", "/api/me")).status, 404);
  assert.equal((await call(f.port, "GET", "/api/login")).status, 404);
  assert.equal((await call(f.port, "GET", "/ws")).status, 404);
  assert.equal((await call(f.port, "GET", "/api/setup/other")).status, 404);
  assert.equal((await call(f.port, "POST", "/api/setup/info", { body: "{}" })).status, 404);
  const page = await call(f.port, "GET", "/");
  assert.equal(page.status, 200);
  assert.match(page.body, /gate page/);
  assert.equal((await call(f.port, "GET", "/assets/app.js")).status, 200);
  assert.equal((await call(f.port, "GET", "/api/setup", { headers: { host: "evil.example" } })).status, 421);
  assert.equal((await call(f.port, "GET", "/api/setup?token=1")).status, 400);
  assert.equal((await call(f.port, "GET", "/api/setup", { headers: { host: "hw.example.org" } })).status, 200);
  assert.equal((await call(f.port, "POST", "/api/setup/claim", { headers: { origin: "https://evil.example" }, body: JSON.stringify({ code: f.code }) })).status, 403);
  assert.equal((await call(f.port, "POST", "/api/setup/claim", { headers: { origin: "" }, body: JSON.stringify({ code: f.code }) })).status, 403);
  assert.equal((await call(f.port, "POST", "/api/setup/claim", { headers: { "content-type": "text/plain" }, body: JSON.stringify({ code: f.code }) })).status, 415);
  assert.equal((await call(f.port, "POST", "/api/setup/claim", { body: "not json" })).status, 400);
  assert.equal((await call(f.port, "POST", "/api/setup/claim", { body: JSON.stringify({ code: f.code, extra: 1 }) })).status, 400);
  assert.equal((await call(f.port, "POST", "/api/setup/claim", { body: "x".repeat(5000) })).status, 413);
  assert.equal((await call(f.port, "GET", "/api/setup/claim")).status, 405);
  assert.equal(f.gate.server.address() !== null && typeof f.gate.server.address() === "object" && (f.gate.server.address() as AddressInfo).address, "127.0.0.1");
});

test("claim: wrong code refused, valid code returns a token and writes nothing; audit has no code or token", async () => {
  const f = await startGate();
  const before = readdirSync(f.authDir).sort();
  const codeOnDisk = readFileSync(join(f.authDir, "setup.code"), "utf8");
  const bad = await claim(f, "AAAAA-AAAAA-AAAAA-AAAAA");
  assert.equal(bad.status, 401);
  const ok = await claim(f, f.code);
  assert.equal(ok.status, 200);
  const token = (JSON.parse(ok.body) as { token: string }).token;
  assert.match(token, TOKEN_RE);
  const ok2 = await claim(f, f.code);
  const token2 = (JSON.parse(ok2.body) as { token: string }).token;
  assert.notEqual(token, token2, "a new claim replaces the last issued token");
  assert.deepEqual(readdirSync(f.authDir).sort(), before, "claim writes no file");
  assert.equal(readFileSync(join(f.authDir, "setup.code"), "utf8"), codeOnDisk, "setup.code untouched by claim");
  assert.equal((await confirm(f, f.code, token)).status, 401, "the previous in-memory token was replaced");
  const ok3 = await confirm(f, f.code, token2);
  assert.equal(ok3.status, 200);
  const audit = f.auditLines.join("\n");
  assert.ok(f.auditLines.some((l) => l.includes('"setup_claim_failed"')));
  assert.ok(f.auditLines.some((l) => l.includes('"setup_claimed"')));
  assert.ok(f.auditLines.some((l) => l.includes('"setup_done"')));
  assert.ok(!audit.includes(f.code) && !audit.includes(f.code.replaceAll("-", "")), "never the code");
  assert.ok(!audit.includes(token) && !audit.includes(token2), "never the token");
});

test("confirm: wrong code/token refused; success writes token.hash once, deletes setup.code, ends gate; starting answers 503", async () => {
  const f = await startGate();
  const token = (JSON.parse((await claim(f, f.code)).body) as { token: string }).token;
  assert.equal((await confirm(f, "AAAAA-AAAAA-AAAAA-AAAAA", token)).status, 401);
  const t2 = (JSON.parse((await claim(f, f.code)).body) as { token: string }).token;
  assert.equal((await confirm(f, f.code, token)).status, 401, "only the last issued token works");
  assert.equal((await claim(f, f.code, { origin: "https://no.example" })).status, 403);
  const ok = await confirm(f, f.code, t2);
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { ok: true });
  assert.equal(await f.gate.ended, "confirmed");
  assert.equal(existsSync(join(f.authDir, "token.hash")), true);
  assert.equal(existsSync(join(f.authDir, "setup.code")), false);
  const stored = loadTokenHash(f.authDir);
  assert.equal(verifyToken(stored, t2), true);
  assert.equal(verifyToken(stored, token), false);
  // while main builds the app on the same socket the gate answers 503, never an old route
  const starting = await call(f.port, "GET", "/api/setup");
  assert.equal(starting.status, 503);
});

test("confirm when token.hash already exists answers 409 and ends the gate", async () => {
  const f = await startGate();
  const token = (JSON.parse((await claim(f, f.code)).body) as { token: string }).token;
  writeFileSync(join(f.authDir, "token.hash"), "{}\n", { mode: 0o600 });
  const res = await confirm(f, f.code, token);
  assert.equal(res.status, 409);
  assert.deepEqual(JSON.parse(res.body), { error: "token_exists" });
  assert.equal(await f.gate.ended, "token");
});

test("expired code: expired true, claim refused, and a rewritten setup.code is honoured without a restart", async () => {
  const f = await startGate({ expired: true });
  const info = await call(f.port, "GET", "/api/setup");
  assert.deepEqual(JSON.parse(info.body), { mode: "gate", expired: true });
  assert.equal((await claim(f, f.code)).status, 401);
  const fresh = newSetupCode();
  writeSetupCode(f.authDir, fresh, f.clock.t);
  assert.deepEqual(JSON.parse((await call(f.port, "GET", "/api/setup")).body), { mode: "gate", expired: false });
  assert.equal((await claim(f, fresh)).status, 200);
  assert.equal((await claim(f, f.code)).status, 401);
});

test("token.hash appearing ends the gate (main.ts init) and removes a stale setup.code", async () => {
  const f = await startGate({ pollMs: 15 });
  assert.equal(existsSync(join(f.authDir, "setup.code")), true);
  writeFileSync(join(f.authDir, "token.hash"), JSON.stringify({ v: 1 }) + "\n", { mode: 0o600 });
  assert.equal(await f.gate.ended, "token");
  assert.equal(existsSync(join(f.authDir, "setup.code")), false);
  assert.equal(readSetupCode(f.authDir, f.clock.t).state, "missing");
});

test("no lock-out: 60 wrong claims then the right code still gets 200; failed audits are rate-limited", async () => {
  const f = await startGate({ limits: { loginMax: 2, globalLoginMax: 2, loginWindowMs: 1000 } });
  for (let i = 0; i < 60; i++) {
    const bad = await claim(f, "AAAAA-AAAAA-AAAAA-AAAAA");
    assert.equal(bad.status, 401, `wrong claim ${i} is refused, never 429`);
  }
  const ok = await claim(f, f.code);
  assert.equal(ok.status, 200, "a flood of wrong claims can never lock the owner out");
  const failedLines = f.auditLines.filter((l) => l.includes('"setup_claim_failed"'));
  assert.equal(failedLines.length, 1, "a flood writes the audit line once per second (the same clock tick)");
  assert.ok(failedLines[0]!.includes('"code":"bad"'));
});

test("WebSocket upgrades are refused in the gate and during starting (404 / 503)", async () => {
  const f = await startGate();
  const upgrade = (): Promise<string> => new Promise((resolve, reject) => {
    const s = connect({ port: f.port, host: "127.0.0.1" }, () => {
      s.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    });
    let got = "";
    s.on("data", (d: Buffer) => { got += d.toString("latin1"); });
    s.on("error", reject);
    s.on("end", () => resolve(got));
    s.on("close", () => resolve(got));
    setTimeout(() => { s.destroy(); resolve(got); }, 500);
  });
  const g1 = await upgrade();
  assert.match(g1, /^HTTP\/1\.1 404 /);
  assert.match(g1, /"error":"not_found"/);
  const token = (JSON.parse((await claim(f, f.code)).body) as { token: string }).token;
  assert.equal((await confirm(f, f.code, token)).status, 200);
  const g2 = await upgrade();
  assert.match(g2, /^HTTP\/1\.1 503 /);
});
