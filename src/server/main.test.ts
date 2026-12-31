// main.ts as a real child process: a temp HOME, a fake herdr binary, nothing of the user's touched.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { newSetupCode, writeSetupCode } from "./setupcode.ts";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAIN = join(REPO, "src", "server", "main.ts");

const dirs: string[] = [];
const children: ChildProcess[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

after(async () => {
  for (const c of children) { try { c.kill("SIGKILL"); } catch { /* already gone */ } }
  // a dying child can still write into a dir being removed: wait for real death before rm
  const end = Date.now() + 3000;
  while (Date.now() < end && children.some((c) => c.pid !== undefined && alive(c.pid))) await sleep(20);
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A temp HOME with a config dir and a fake herdr binary that reports no sessions. */
function setup() {
  const root = tmpDir("hw-main-");
  dirs.push(root);
  const home = join(root, "home");
  const configDir = join(home, ".config", "herdr-webui");
  mkdirSync(configDir, { recursive: true });
  const bin = join(root, "herdr");
  writeFileSync(bin, "#!/bin/sh\necho '{\"sessions\":[]}'\n");
  chmodSync(bin, 0o755);
  return { root, home, configDir, configPath: join(configDir, "config.json"), bin };
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** Attempts to bind 127.0.0.1:port once; "inuse" proves another listener owns it. */
function tryBind(port: number): Promise<"bound" | "inuse"> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve("inuse"));
    s.listen(port, "127.0.0.1", () => { s.close(() => resolve("bound")); });
  });
}

/** Waits until fetch(url) answers; returns the last response (or undefined on timeout). */
async function waitUrl(url: string, ms = 15_000): Promise<Response | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { return await fetch(url); } catch { await sleep(40); }
  }
  return undefined;
}

function spawnMain(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [MAIN, ...args], { env: { ...process.env, ...env }, cwd: REPO });
  children.push(child);
  const out: string[] = [];
  const err: string[] = [];
  child.stdout.on("data", (d: Buffer) => out.push(String(d)));
  child.stderr.on("data", (d: Buffer) => err.push(String(d)));
  const stdout = () => out.join("");
  const stderr = () => err.join("");
  const waitFor = (re: RegExp, ms = 20_000): Promise<RegExpMatchArray> =>
    new Promise((resolve, reject) => {
      const done = (m: RegExpMatchArray) => { clearTimeout(timer); clearInterval(iv); resolve(m); };
      const timer = setTimeout(() => { clearInterval(iv); reject(new Error(`timeout waiting for ${re}\nstdout: ${stdout()}\nstderr: ${stderr()}`)); }, ms);
      const iv = setInterval(() => { const m = (stdout() + stderr()).match(re); if (m) done(m); }, 50);
      const m0 = (stdout() + stderr()).match(re);
      if (m0) done(m0);
    });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, stdout, stderr, waitFor, exited };
}

test("init shows the token once and a second init shows nothing", async () => {
  const s = setup();
  const env = { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath };
  const first = spawnMain(["init"], env);
  const [, { code }] = await Promise.all([first.waitFor(/^[A-Za-z0-9_-]{43}$/m), first.exited]);
  assert.equal(code, 0);
  const token = first.stdout().trim();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/); // 32 bytes base64url, stdout alone
  assert.match(first.stderr(), /Login token created/);
  const hashFile = join(s.configDir, "token.hash");
  assert.equal(existsSync(hashFile), true);
  assert.ok(!readFileSync(hashFile, "utf8").includes(token)); // only the hash is stored

  const second = spawnMain(["init"], env);
  const { code: code2 } = await second.exited;
  assert.equal(code2, 0);
  assert.equal(second.stdout().trim(), ""); // the plaintext is never shown twice
  assert.match(second.stderr(), /already exists/);
});

test("serve refuses to start without token.hash", async () => {
  const s = setup();
  writeFileSync(s.configPath, JSON.stringify({ port: await freePort(), herdrBin: s.bin }));
  const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  const [, { code }] = await Promise.all([p.waitFor(/No login token/), p.exited]);
  assert.equal(code, 1);
  assert.match(p.stderr(), /No login token/);
  assert.doesNotMatch(p.stdout(), /listening/);
});

test("serve logs a token fingerprint at startup", async () => {
  const s = setup();
  const init = spawnMain(["init"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  await init.exited;
  writeFileSync(s.configPath, JSON.stringify({ port: await freePort(), herdrBin: s.bin }));

  const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  await p.waitFor(/token_fingerprint/);
  const line = p.stdout().split("\n").find((l) => l.includes("token_fingerprint"))!;
  const rec = JSON.parse(line) as { event: string; fingerprint: string };
  assert.equal(rec.event, "token_fingerprint");
  assert.match(rec.fingerprint, /^[0-9a-f]{8}$/);
  const expected = createHash("sha256").update(readFileSync(join(s.configDir, "token.hash"))).digest("hex").slice(0, 8);
  assert.equal(rec.fingerprint, expected); // the first 8 hex of the sha256 of the stored hash file
  await p.waitFor(/listening on 127\.0\.0\.1:/);
});

test("serve shuts down cleanly on SIGTERM", async () => {
  const s = setup();
  const init = spawnMain(["init"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  await init.exited;
  writeFileSync(s.configPath, JSON.stringify({ port: await freePort(), herdrBin: s.bin }));

  const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  await p.waitFor(/listening on 127\.0\.0\.1:/);
  p.child.kill("SIGTERM");
  const { code } = await p.exited;
  assert.equal(code, 0);
  assert.match(p.stdout(), /shutting down/);
});

test("a SIGTERM the moment 'listening' appears always shuts down cleanly (20 iterations)", async () => {
  // F2: the signal handlers must be registered BEFORE the listening log line is written;
  // a parent that reads the line and signals at once must never hit the default action
  for (let i = 0; i < 20; i++) {
    const s = setup();
    const init = spawnMain(["init"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
    await init.exited;
    writeFileSync(s.configPath, JSON.stringify({ port: await freePort(), herdrBin: s.bin }));
    const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
    await p.waitFor(/listening on 127\.0\.0\.1:/);
    p.child.kill("SIGTERM"); // the earliest possible signal: right at the log line
    const { code, signal } = await p.exited;
    assert.equal(signal ?? "none", "none", `iteration ${i}: never killed by the default action`);
    assert.equal(code, 0, `iteration ${i}: a clean exit`);
    assert.match(p.stdout(), /shutting down/, `iteration ${i}: the handler ran`);
  }
});

test("serve builds the lifecycle and warns when systemd-run is missing", async () => {
  const s = setup();
  const init = spawnMain(["init"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  await init.exited;
  writeFileSync(s.configPath, JSON.stringify({
    port: await freePort(), herdrBin: s.bin,
    systemdRunBin: "/nonexistent/systemd-run", systemctlBin: "/nonexistent/systemctl",
  }));
  const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  await p.waitFor(/warning: systemdRunBin does not exist/);
  await p.waitFor(/warning: systemctlBin does not exist/);
  // a warning, never a refusal: the lifecycle is built and the app listens
  await p.waitFor(/listening on 127\.0\.0\.1:/);
});


test("[lc109] a login survives a service restart; rotating the token drops it", async () => {
  const s = setup();
  const env = { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath };
  const init = spawnMain(["init"], env);
  const [, { code }] = await Promise.all([init.waitFor(/^[A-Za-z0-9_-]{43}$/m), init.exited]);
  assert.equal(code, 0);
  const token = init.stdout().trim();
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  writeFileSync(s.configPath, JSON.stringify({ port, herdrBin: s.bin, allowedOrigins: [url], cookieSecure: false }));
  const serve = async () => {
    const p = spawnMain(["serve"], env);
    await p.waitFor(/listening on 127\.0\.0\.1:/);
    return p;
  };
  let p = await serve();
  let cookie = "";
  try {
    const res = await fetch(`${url}/api/login`, { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    assert.equal(res.status, 200);
    cookie = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
    assert.equal((await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).status, 200);
    p.child.kill("SIGTERM");
    await p.exited;
    assert.equal(existsSync(join(s.configDir, "sessions.json")), true, "the session was saved on login");
    p = await serve();
    assert.equal((await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).status, 200, "the same cookie is still logged in after the restart");
    p.child.kill("SIGTERM");
    await p.exited;
    const rot = spawnMain(["rotate"], env);
    await Promise.all([rot.waitFor(/^[A-Za-z0-9_-]{43}$/m), rot.exited]);
    p = await serve();
    assert.equal((await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).status, 401, "a rotated token drops persisted logins");
  } finally {
    try { p.child.kill("SIGTERM"); } catch { /* gone */ }
    await p.exited;
  }
});


// --- w99197bf0-b2: the setup gate in the real process ---------------------------------------

test("[w99197bf0-b2] gate -> claim -> confirm -> the same process serves /api/login; one socket throughout (S1)", { timeout: 30_000 }, async () => {
  const s = setup();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  writeFileSync(s.configPath, JSON.stringify({ port, herdrBin: s.bin, cookieSecure: false, allowedOrigins: [origin] }));
  const code = newSetupCode();
  writeSetupCode(s.configDir, code, Date.now());
  const env = { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath };
  const p = spawnMain(["serve"], env);
  const info = await waitUrl(`${origin}/api/setup`);
  assert.ok(info !== undefined, `gate answered (stdout: ${p.stdout()} stderr: ${p.stderr()})`);
  assert.equal(info!.status, 200);
  assert.deepEqual(await info!.json(), { mode: "gate", expired: false });
  assert.match(p.stdout(), new RegExp(`listening on 127\\.0\\.0\\.1:${port}`));
  assert.equal((await fetch(`${origin}/api/me`)).status, 404);
  assert.equal(existsSync(join(s.configDir, "token.hash")), false);
  assert.equal(await tryBind(port), "inuse");
  let boundDuring = 0;
  let probing = true;
  const probe = (async () => { while (probing) { if (await tryBind(port) === "bound") boundDuring++; await sleep(2); } })();
  const claimRes = await fetch(`${origin}/api/setup/claim`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  assert.equal(claimRes.status, 200);
  const { token } = await claimRes.json() as { token: string };
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(existsSync(join(s.configDir, "token.hash")), false, "claim writes nothing");
  assert.equal(existsSync(join(s.configDir, "setup.code")), true);
  const conf = await fetch(`${origin}/api/setup/confirm`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code, token }) });
  assert.equal(conf.status, 200);
  assert.deepEqual(await conf.json(), { ok: true });
  let cookie = "";
  for (let i = 0; i < 100; i++) {
    const r = await fetch(`${origin}/api/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    if (r.status === 200) { cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!; break; }
    assert.ok(r.status === 503 || r.status === 404, `login during handover: status ${r.status}`);
    await sleep(20);
  }
  assert.ok(cookie !== "", "the same process served /api/login after the gate");
  assert.equal((await fetch(`${origin}/api/me`, { headers: { Cookie: cookie } })).status, 200);
  probing = false;
  await probe;
  assert.equal(boundDuring, 0, "no second bind succeeded during the whole change-over");
  assert.equal(await tryBind(port), "inuse", "the app still owns the socket");
  assert.equal(p.child.exitCode, null, "same process, never restarted");
  const out = p.stdout();
  assert.ok(out.includes('"setup_claimed"') && out.includes('"setup_done"'));
  assert.ok(!out.includes(code) && !out.includes(token), "the code and token never appear in the log");
  p.child.kill("SIGTERM");
  await p.exited;
});

test("[w99197bf0-b2] the gate binds 127.0.0.1 only, whatever cfg.host says (S3)", { timeout: 20_000 }, async () => {
  const s = setup();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  writeFileSync(s.configPath, JSON.stringify({ port, host: "0.0.0.0", allowExternalBind: true, herdrBin: s.bin, cookieSecure: false, allowedOrigins: [origin] }));
  writeSetupCode(s.configDir, newSetupCode(), Date.now());
  const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  const info = await waitUrl(`${origin}/api/setup`);
  assert.ok(info !== undefined && info.status === 200, `gate answered (stderr: ${p.stderr()})`);
  assert.match(p.stdout(), new RegExp(`listening on 127\\.0\\.0\\.1:${port}`));
  const tcp = readFileSync("/proc/net/tcp", "utf8");
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  const listens = tcp.split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 8 && f[3] === "0A" && f[1]?.endsWith(`:${hex}`));
  assert.ok(listens.some((f) => f[1] === `0100007F:${hex}`), "a 127.0.0.1 LISTEN entry exists");
  assert.ok(!listens.some((f) => f[1] === `00000000:${hex}`), "no wildcard LISTEN entry");
  p.child.kill("SIGTERM");
  await p.exited;
});

test("[w99197bf0-b2] main.ts init ends the gate; the same process becomes the app and serves login", { timeout: 30_000 }, async () => {
  const s = setup();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  writeFileSync(s.configPath, JSON.stringify({ port, herdrBin: s.bin, cookieSecure: false, allowedOrigins: [origin] }));
  writeSetupCode(s.configDir, newSetupCode(), Date.now());
  const env = { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath };
  const p = spawnMain(["serve"], env);
  const info = await waitUrl(`${origin}/api/setup`);
  assert.ok(info !== undefined && info.status === 200);
  assert.equal(await tryBind(port), "inuse");
  let boundDuring = 0;
  let probing = true;
  const probe = (async () => { while (probing) { if (await tryBind(port) === "bound") boundDuring++; await sleep(2); } })();
  const init = spawnMain(["init"], env);
  const [, { code: initCode }] = await Promise.all([init.waitFor(/^[A-Za-z0-9_-]{43}$/m), init.exited]);
  assert.equal(initCode, 0);
  const token = init.stdout().trim();
  assert.equal(existsSync(join(s.configDir, "setup.code")), false, "init deletes setup.code");
  let normal = false;
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(`${origin}/api/setup`)).status === 404) { normal = true; break; } } catch { /* still swapping */ }
    await sleep(20);
  }
  assert.equal(normal, true, "the gate ended and the app answers /api/setup with 404");
  const login = await fetch(`${origin}/api/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
  assert.equal((await fetch(`${origin}/api/me`, { headers: { Cookie: cookie } })).status, 200);
  probing = false;
  await probe;
  assert.equal(boundDuring, 0, "no second bind succeeded during the change-over");
  assert.ok(!p.stdout().includes(token), "the token never appears in the server log");
  p.child.kill("SIGTERM");
  await p.exited;
});

test("[w99197bf0-b2-r] unlocking keeps 127.0.0.1 and logs one note pointing at the configured LAN host", { timeout: 30_000 }, async () => {
  const s = setup();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  writeFileSync(s.configPath, JSON.stringify({ port, host: "0.0.0.0", allowExternalBind: true, herdrBin: s.bin, cookieSecure: false, allowedOrigins: [origin] }));
  const code = newSetupCode();
  writeSetupCode(s.configDir, code, Date.now());
  const p = spawnMain(["serve"], { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath });
  const info = await waitUrl(`${origin}/api/setup`);
  assert.ok(info !== undefined && info.status === 200, `gate answered (stderr: ${p.stderr()})`);
  const claimRes = await fetch(`${origin}/api/setup/claim`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  const { token } = await claimRes.json() as { token: string };
  const conf = await fetch(`${origin}/api/setup/confirm`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ code, token }) });
  assert.equal(conf.status, 200);
  await p.waitFor(new RegExp(`restart the service to listen on 0\\.0\\.0\\.0:${port}`));
  p.child.kill("SIGTERM");
  await p.exited;
});


test("[b4-r 12] main.ts drops the logins before createServer loads them", { timeout: 30_000 }, async () => {
  const s = setup();
  const env = { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath };
  const init = spawnMain(["init"], env);
  const [, { code }] = await Promise.all([init.waitFor(/^[A-Za-z0-9_-]{43}$/m), init.exited]);
  assert.equal(code, 0);
  const token = init.stdout().trim();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  writeFileSync(s.configPath, JSON.stringify({ port, herdrBin: s.bin, allowedOrigins: [origin], cookieSecure: true }));
  const serve = async () => {
    const p = spawnMain(["serve"], env);
    await p.waitFor(/listening on 127\.0\.0\.1:/);
    return p;
  };
  let p = await serve();
  let id = "";
  try {
    const res = await fetch(`${origin}/api/login`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /^__Host-hw_session=/);
    id = setCookie.slice("__Host-hw_session=".length).split(";")[0]!;
    assert.equal((await fetch(`${origin}/api/me`, { headers: { Cookie: `__Host-hw_session=${id}` } })).status, 200);
    p.child.kill("SIGTERM");
    await p.exited;
    // the interrupted "Finish securing" left the drop marker: the next start must drop the
    // persisted logins BEFORE createServer loads them (a call moved after it would still accept this cookie)
    const setupDir = join(s.home, ".local", "share", "herdr-webui", "setup");
    mkdirSync(setupDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(setupDir, "drop-logins"), "", { mode: 0o600 });
    assert.equal(existsSync(join(s.configDir, "sessions.json")), true);
    p = await serve();
    assert.equal((await fetch(`${origin}/api/me`, { headers: { Cookie: `__Host-hw_session=${id}` } })).status, 401, "the loaded logins were dropped before the server loaded them");
    assert.equal(existsSync(join(s.configDir, "sessions.json")), false, "sessions.json removed");
    assert.equal(existsSync(join(setupDir, "drop-logins")), false, "marker consumed");
  } finally {
    try { p.child.kill("SIGTERM"); } catch { /* gone */ }
    await p.exited;
  }
});

test("[w114e39fb-b15] setup mode: an agent API file that says on opens no agent port until there is a login token", { timeout: 30_000 }, async () => {
  const s = setup();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let agentPort = 0; // the settings accept only ports below 32768
  while (agentPort === 0) {
    const p = 20000 + Math.floor(Math.random() * 10000);
    if (await tryBind(p) === "bound") agentPort = p;
  }
  writeFileSync(s.configPath, JSON.stringify({ port, herdrBin: s.bin, cookieSecure: false, allowedOrigins: [origin] }));
  chmodSync(s.configDir, 0o700);
  writeFileSync(join(s.configDir, "integrations.json"), JSON.stringify({
    v: 1, on: true, remote: false, loginFp: "a".repeat(64), listen: { port: agentPort, proxies: [] }, sessions: [], integrations: [],
  }) + "\n", { mode: 0o600 });
  writeSetupCode(s.configDir, newSetupCode(), Date.now());
  const env = { HOME: s.home, HERDR_WEBUI_CONFIG: s.configPath };
  const p = spawnMain(["serve"], env);
  const info = await waitUrl(`${origin}/api/setup`);
  assert.ok(info !== undefined && info.status === 200, `gate answered (stderr: ${p.stderr()})`);
  await assert.rejects(fetch(`http://127.0.0.1:${agentPort}/api/v1/sessions`), "the agent port refuses");
  const api = await fetch(`${origin}/api/v1/sessions`, { headers: { Authorization: `Bearer hrat_${"x".repeat(56)}` } });
  assert.equal(api.status, 404);
  // the same file does open the port once setup is over, so what refused above was setup mode
  const init = spawnMain(["init"], env);
  assert.equal((await init.exited).code, 0);
  let open = false;
  for (let i = 0; i < 500 && !open; i++) { open = await tryBind(agentPort) === "inuse"; if (!open) await sleep(20); }
  assert.ok(open, `the agent port opens after setup (stdout: ${p.stdout()})`);
  p.child.kill("SIGTERM");
  await p.exited;
});
