// main.ts as a real child process: a temp HOME, a fake herdr binary, nothing of the user's touched.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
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
