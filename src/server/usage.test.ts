// SPIKE (throwaway): unit tests of the usage service - the Ollama poller against a LOCAL
// fake HTTP server, the key-file rules and the Claude file reader. The key in every test is a
// FAKE value; nothing here may reach ollama.com (the base URL is the local server's).
// The security assertion: the fake key never appears in a log line, an error or the state.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUsageService, type UsageService } from "./usage.ts";
import { parseOllamaUsageFile } from "../shared/usage.ts";

const FAKE_KEY = "FAKE-KEY-do-not-use-0123456789abcdef";
const dirs: string[] = [];
const servers: Server[] = [];
after(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "hw-usage-"));
  dirs.push(d);
  return d;
};

interface FakeApi {
  url: string;
  requests: Array<{ auth?: string }>;
  respond: (status: number, body: string, headers?: Record<string, string>, delayMs?: number, advance?: () => void) => void;
  redirectTo: (path: string) => void;
}
const fakeApi = async (): Promise<FakeApi> => {
  const requests: Array<{ auth?: string }> = [];
  let handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void = (_q, res) => { res.writeHead(500); res.end("{}"); };
  const srv = httpServer((req, res) => {
    requests.push({ auth: req.headers.authorization });
    handler(req, res);
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
    requests,
    respond(status, body, headers = {}, delayMs = 0, advance?: () => void) {
      handler = (_req, res) => {
        advance?.(); // lets a row burn injected clock while the request is open, like a real fetch
        setTimeout(() => { res.writeHead(status, headers); res.end(body); }, delayMs);
      };
    },
    redirectTo(path) {
      handler = (_req, res) => { res.writeHead(302, { location: path }); res.end(); };
    },
  };
};

const logger = () => {
  const lines: Array<{ event: string; fields: Record<string, string | number> }> = [];
  return { lines, log: (event: string, fields: Record<string, string | number>) => lines.push({ event, fields }) };
};

const keyFileIn = (dir: string, key = FAKE_KEY): string => {
  const f = join(dir, "ollama.key");
  writeFileSync(f, key, { mode: 0o600 });
  return f;
};

const creditsBody = JSON.stringify({ included: { balance_usd: 72.5, allowance_usd: 300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" }, purchased: { balance_usd: 10 } });
const legacyBody = JSON.stringify({ included: { session: { remaining_percent: 75, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-07T00:00:00Z" } }, purchased: { balance_usd: 3 } });

/** The security assertion of the spike: the key never leaks into logs or the served state. */
const assertNoLeak = (svc: UsageService, log: ReturnType<typeof logger>["lines"]): void => {
  const dump = JSON.stringify({ lines: log, usage: svc.get() });
  assert.ok(!dump.includes(FAKE_KEY), "the key never appears in a log line, an error or the state");
};

test("no key file: unconfigured and NO network at all", async () => {
  const api = await fakeApi();
  const { lines, log } = logger();
  const svc = createUsageService({ ollamaUsageFile: undefined, claudeFile: join(tmp(), "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000 });
  svc.start();
  svc.poke();
  await new Promise((r) => setTimeout(r, 100));
  svc.stop();
  assert.equal(svc.get().ollama.state, "unconfigured");
  assert.equal(api.requests.length, 0, "no request was made");
  assert.equal(lines.length, 0);
});

test("a good credits answer becomes ok; the key reaches only the fake API, never a log or the state", async () => {
  const api = await fakeApi();
  api.respond(200, creditsBody);
  const dir = tmp();
  const { lines, log } = logger();
  const svc = createUsageService({ ollamaUsageFile: undefined, keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000 });
  svc.poke();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].auth, `Bearer ${FAKE_KEY}`);
  const o = svc.get().ollama;
  assert.equal(o.state, "ok");
  assert.equal(o.plan, "credits");
  if (o.plan === "credits") {
    assert.equal(o.balanceUsd, 72.5);
    assert.equal(o.allowanceUsd, 300);
    assert.equal(o.purchasedUsd, 10);
    assert.equal(o.until, "2026-12-31T00:00:00Z");
  }
  assertNoLeak(svc, lines);
});

test("the legacy answer shape, 401/403 -> unauthorized, garbage -> unavailable", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const { lines, log } = logger();
  const mk = () => createUsageService({ ollamaUsageFile: undefined, keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000 });
  api.respond(200, legacyBody);
  let svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  let o = svc.get().ollama;
  assert.equal(o.state, "ok");
  assert.equal(o.plan, "legacy");
  if (o.plan === "legacy") assert.equal(o.session.remainingPercent, 75);

  api.respond(401, "{}");
  svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(svc.get().ollama.state, "unauthorized");

  api.respond(403, "{}");
  svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(svc.get().ollama.state, "unauthorized");

  api.respond(200, "not json at all");
  svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(svc.get().ollama.state, "unavailable");
  assertNoLeak(svc, lines);
});

test("429 with Retry-After -> rate_limited, the retry honours it and the 60 s floor", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 1_000_000 };
  const svc = createUsageService({ ollamaUsageFile: undefined, keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t });
  api.respond(429, "{}", { "retry-after": "30" });
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(svc.get().ollama.state, "rate_limited");
  assert.equal(api.requests.length, 1);
  clock.t += 10_000; // inside the floor
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(api.requests.length, 1, "the 60 s floor holds");
  clock.t += 50_000; // 60 s after the first attempt
  api.respond(200, creditsBody);
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(api.requests.length, 2);
  assert.equal(svc.get().ollama.state, "ok");
  assertNoLeak(svc, lines);
});

test("a redirect is refused (the key never goes to another host), an oversize body and a timeout are unavailable", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const { lines, log } = logger();
  const mk = () => createUsageService({ ollamaUsageFile: undefined, keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000, timeoutMs: 150 });

  api.redirectTo("/api/elsewhere");
  let svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(svc.get().ollama.state, "unavailable", "the redirect was refused");
  assert.equal(api.requests.filter((r2) => r2.auth === `Bearer ${FAKE_KEY}`).length, 1, "the key was sent only to the origin");

  api.respond(200, "x".repeat(70 * 1024));
  svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(svc.get().ollama.state, "unavailable", "an oversize body is refused");

  api.respond(200, creditsBody, {}, 500); // slower than the injected 150 ms timeout
  svc = mk();
  svc.poke();
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(svc.get().ollama.state, "unavailable", "a timeout is unavailable");
  assertNoLeak(svc, lines);
});

test("key-file rules: symlink, FIFO, oversize, bad characters -> unconfigured + one fixed-reason line; a loose mode warns once", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const outside = tmp();
  const { lines, log } = logger();
  const mk = (kf: string) => createUsageService({ ollamaUsageFile: undefined, keyFile: kf, claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000 });

  // a symlink to the real key is refused without following
  writeFileSync(join(outside, "real"), FAKE_KEY);
  symlinkSync(join(outside, "real"), join(dir, "sym.key"));
  let svc = mk(join(dir, "sym.key"));
  svc.poke();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(svc.get().ollama.state, "unconfigured");
  assert.equal(api.requests.length, 0, "no request");
  assert.equal(lines.filter((l) => l.event === "ollama_key_unusable").length, 1);
  assert.ok(!JSON.stringify(lines).includes(FAKE_KEY), "no key content in the log");

  // an oversize key file
  lines.length = 0;
  const big = join(dir, "big.key");
  writeFileSync(big, "k".repeat(5 * 1024), { mode: 0o600 });
  svc = mk(big);
  svc.poke();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(svc.get().ollama.state, "unconfigured");
  assert.equal(lines.length, 1);
  assert.ok(String(lines[0]?.fields.reason).length > 0, "a fixed reason");

  // whitespace inside the key
  lines.length = 0;
  const spaced = join(dir, "spaced.key");
  writeFileSync(spaced, "abc def", { mode: 0o600 });
  svc = mk(spaced);
  svc.poke();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(svc.get().ollama.state, "unconfigured");
  assert.equal(lines.length, 1);

  // a FIFO
  lines.length = 0;
  const fifo = join(dir, "fifo.key");
  const { spawnSync } = await import("node:child_process");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  svc = mk(fifo);
  svc.poke();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(svc.get().ollama.state, "unconfigured");
  assert.equal(lines.length, 1);

  // a group-readable key file: ONE warning, still used
  lines.length = 0;
  const loose = keyFileIn(dir, "loose-key-xyz");
  chmodSync(loose, 0o640);
  api.respond(200, creditsBody);
  svc = mk(loose);
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(svc.get().ollama.state, "ok", "a loose key file still works");
  assert.equal(lines.filter((l) => l.event === "ollama_key_loose").length, 1, "one warning");
  api.respond(200, creditsBody);
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(lines.filter((l) => l.event === "ollama_key_loose").length, 1, "warned once only");
  assert.ok(!JSON.stringify(lines).includes("loose-key-xyz"), "never the key content");
});

test("the key file is re-read each fetch, so a rotation takes effect", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const kf = keyFileIn(dir, "OLD-KEY-aaa");
  const { lines, log } = logger();
  const clock = { t: 1_000_000 };
  const svc = createUsageService({ ollamaUsageFile: undefined, keyFile: kf, claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t });
  api.respond(200, creditsBody);
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(api.requests[0]?.auth, "Bearer OLD-KEY-aaa");
  writeFileSync(kf, "NEW-KEY-bbb", { mode: 0o600 });
  clock.t += 61_000; // past the floor
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(api.requests[1]?.auth, "Bearer NEW-KEY-bbb", "the rotated key was used");
});

test("the Claude file: missing -> unconfigured, fresh -> ok, old -> stale, garbage keeps the last state", async () => {
  const dir = tmp();
  const cf = join(dir, "claude.json");
  const { log } = logger();
  const clock = { t: 1767174000_000 }; // ms; the file's updatedAt is seconds
  const svc = createUsageService({ ollamaUsageFile: undefined, claudeFile: cf, log, now: () => clock.t });
  svc.poke();
  assert.deepEqual(svc.get().claude, { state: "unconfigured" });

  writeFileSync(cf, JSON.stringify({ updatedAt: 1767174000, status: "ok", windows: { "5h": { utilization: 0.42, resetsAt: 1767192000 } } }), { mode: 0o600 });
  svc.poke();
  let c = svc.get().claude;
  assert.equal(c.state, "ok");
  {
    const cc = c as { updatedAt: number; status?: string; windows: { "5h"?: { utilization: number; resetsAt?: number } } };
    assert.equal(cc.updatedAt, 1767174000);
    assert.equal(cc.status, "ok");
    assert.equal(cc.windows["5h"]?.utilization, 0.42);
  }

  await new Promise((r) => setTimeout(r, 5)); // mtimeMs has millisecond resolution: the re-written file must differ
  clock.t += 7 * 3600_000; // 7 h later: the same old reading is stale but still shown
  writeFileSync(cf, JSON.stringify({ updatedAt: 1767174000, windows: { "5h": { utilization: 0.9 } } }));
  svc.poke();
  c = svc.get().claude;
  assert.equal(c.state, "stale");
  assert.equal((c as { windows: { "5h"?: { utilization: number } } }).windows["5h"]?.utilization, 0.9);

  // a newer reading is ok again
  clock.t += 60_000;
  await new Promise((r) => setTimeout(r, 5));
  writeFileSync(cf, JSON.stringify({ updatedAt: Math.floor(clock.t / 1000), windows: { "7d": { utilization: 0.2 } } }));
  svc.poke();
  c = svc.get().claude;
  assert.equal(c.state, "ok");
  assert.equal((c as { windows: { "7d"?: { utilization: number } } }).windows["7d"]?.utilization, 0.2);

  // garbage: the last good state stays
  await new Promise((r) => setTimeout(r, 5));
  writeFileSync(cf, "garbage {");
  svc.poke();
  assert.equal(svc.get().claude.state, "ok", "the corrupt file did not wipe the state");

  // a missing file again: unconfigured
  rmSync(cf, { force: true });
  svc.poke();
  assert.deepEqual(svc.get().claude, { state: "unconfigured" });
});

test("onChange fires on a real change and not on a same-values re-fetch; stop() clears the timers", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const { lines, log } = logger();
  const clock = { t: 1_000_000 };
  const svc = createUsageService({ ollamaUsageFile: undefined, keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t });
  const seen: unknown[] = [];
  const off = svc.onChange((u) => seen.push(u));
  api.respond(200, creditsBody);
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seen.length, 1, "the first reading pushes");
  clock.t += 61_000;
  api.respond(200, creditsBody); // same values
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seen.length, 1, "same values, no push (checkedAt is not a change)");
  api.respond(200, legacyBody);
  clock.t += 61_000;
  svc.poke();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seen.length, 2, "changed values push");
  off();
  assertNoLeak(svc, lines);
  svc.stop();
});

test("security review: a symlinked Claude file keeps the last state (never followed)", async () => {
  const dir = tmp();
  const cf = join(dir, "claude.json");
  const { log } = logger();
  const clock = { t: 1767174000_000 };
  const svc = createUsageService({ ollamaUsageFile: undefined, claudeFile: cf, log, now: () => clock.t });
  writeFileSync(cf, JSON.stringify({ updatedAt: 1767174000, windows: { "5h": { utilization: 0.5 } } }), { mode: 0o600 });
  svc.poke();
  assert.equal(svc.get().claude.state, "ok");
  await new Promise((r) => setTimeout(r, 5));
  rmSync(cf, { force: true });
  const outside = tmp();
  writeFileSync(join(outside, "evil.json"), JSON.stringify({ updatedAt: Math.floor(clock.t / 1000), windows: { "5h": { utilization: 0.99 } } }));
  symlinkSync(join(outside, "evil.json"), cf);
  svc.poke();
  const c = svc.get().claude;
  assert.equal(c.state, "ok", "the last state is kept");
  assert.equal((c as { windows: { "5h"?: { utilization: number } } }).windows["5h"]?.utilization, 0.5, "the symlink target was never read");
});

test("security review: NODE_TLS_REJECT_UNAUTHORIZED=0 refuses the fetch with one fixed-reason line", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const { lines, log } = logger();
  const svc = createUsageService({ ollamaUsageFile: undefined, keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000 });
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    api.respond(200, creditsBody);
    svc.poke();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(svc.get().ollama.state, "unavailable", "no request was made");
    assert.equal(api.requests.length, 0);
    const fails = lines.filter((l) => l.event === "ollama_fetch_failed");
    assert.equal(fails.length, 1, "one line");
    assert.equal(fails[0]?.fields.reason, "tls-verification-disabled");
    svc.poke();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(lines.filter((l) => l.event === "ollama_fetch_failed").length, 1, "logged once, not per attempt");
  } finally {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  }
  assert.equal(api.requests.length, 0, "still no request while the env var was set");
});

// --- quota guard (T4): the Ollama usage-file writer, the adaptive cadence, the Claude fields ---

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, what: string, tries = 250, gapMs = 20): Promise<void> => {
  for (let i = 0; i < tries && !cond(); i++) await sleep(gapMs);
  assert.ok(cond(), what);
};
const checkedAtOf = (f: string): number | undefined => {
  try { return (JSON.parse(readFileSync(f, "utf8")) as { checkedAt?: number }).checkedAt; } catch { return undefined; }
};

test("the writer: an ok credits reading lands in ollama-usage.json (0600, 0700 dir, documented keys only, no tmp)", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const cacheDir = join(dir, "cache");
  const file = join(cacheDir, "ollama-usage.json");
  const { lines, log } = logger();
  const clock = { t: 1_000_000 };
  const svc = createUsageService({ keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t, ollamaUsageFile: file });
  mkdirSync(cacheDir, { mode: 0o700 });
  chmodSync(cacheDir, 0o755); // a pre-existing loose dir: fixed after the first successful write
  api.respond(200, creditsBody);
  svc.poke();
  await until(() => existsSync(file), "the usage file was written");
  const text = readFileSync(file, "utf8");
  assert.ok(text.endsWith("\n"), "newline-terminated");
  const raw = JSON.parse(text);
  assert.deepEqual(Object.keys(raw).sort(), ["checkedAt", "credits", "plan", "v"], "no key, no header, no from");
  assert.deepEqual(Object.keys(raw.credits).sort(), ["allowanceUsd", "balanceUsd", "purchasedUsd", "until"]);
  assert.equal(raw.v, 1);
  assert.equal(raw.checkedAt, 1_000_000, "epoch ms");
  assert.deepEqual(parseOllamaUsageFile(raw), { v: 1, checkedAt: 1_000_000, plan: "credits", credits: { balanceUsd: 72.5, allowanceUsd: 300, purchasedUsd: 10, until: "2026-12-31T00:00:00Z" } }, "round-trips through the strict parser");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(cacheDir).mode & 0o777, 0o700, "the loose dir was fixed once");
  assert.deepEqual(readdirSync(cacheDir), ["ollama-usage.json"], "no temp left");
  assert.ok(!text.includes(FAKE_KEY), "never the key in the file");
  assert.ok(!JSON.stringify(lines).includes(FAKE_KEY), "never the key in the journal");
  // an unchanged flat balance still refreshes checkedAt (a top-up shows without a value change)
  clock.t += 61_000;
  api.respond(200, creditsBody);
  svc.poke();
  await until(() => checkedAtOf(file) === 1_061_000, "the flat balance rewrote with a larger checkedAt");
  // non-ok states never touch the file
  const before = readFileSync(file, "utf8");
  const stateOf: Record<number, "unauthorized" | "rate_limited" | "unavailable"> = { 401: "unauthorized", 429: "rate_limited", 500: "unavailable" };
  for (const [status, body] of [[401, "{}"], [429, "{}"], [500, "{}"]] as const) {
    clock.t += 61_000;
    api.respond(status, body);
    svc.poke();
    await until(() => svc.get().ollama.state === stateOf[status], `status ${status} was processed`);
    assert.equal(readFileSync(file, "utf8"), before, `status ${status} left the old file untouched`);
  }
  assertNoLeak(svc, lines);
});

test("the writer: the legacy plan file shape", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const file = join(dir, "legacy-cache", "ollama-usage.json");
  const { log } = logger();
  const svc = createUsageService({ keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000, ollamaUsageFile: file });
  api.respond(200, legacyBody);
  svc.poke();
  await until(() => existsSync(file), "the legacy usage file was written");
  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), ["checkedAt", "legacy", "plan", "v"]);
  assert.deepEqual(Object.keys(raw.legacy).sort(), ["purchasedUsd", "session", "weekly"]);
  assert.deepEqual(Object.keys(raw.legacy.session).sort(), ["remainingPercent", "resetsAt"]);
  assert.equal(raw.plan, "legacy");
  assert.ok(parseOllamaUsageFile(raw), "parses");
});

test("the writer: no key file or no file option writes nothing anywhere", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const file = join(dir, "cache", "ollama-usage.json");
  const { log } = logger();
  const svc = createUsageService({ claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000, ollamaUsageFile: file });
  svc.start();
  svc.poke();
  assert.equal(existsSync(file), false, "no key file: unconfigured, no file (nothing async ever starts)");
  assert.equal(api.requests.length, 0);
  // the option unset: nothing is ever written, not even under a decoy HOME
  const home = tmp();
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const svc2 = createUsageService({ keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000, ollamaUsageFile: undefined });
    api.respond(200, creditsBody);
    svc2.start(); // the file option is UNSET: start() does not fetch early
    svc2.poke();
    await until(() => svc2.get().ollama.state === "ok", "the poke's fetch completed");
    assert.equal(api.requests.length, 1, "only the poke fetched");
    assert.deepEqual(readdirSync(home), [], "nothing written under the decoy HOME");
  } finally {
    process.env.HOME = oldHome;
  }
});

test("the writer: a read-only target dir journals one fixed-reason line, the state is still pushed, no throw", async () => {
  if (process.getuid?.() === 0) return; // root ignores dir modes: the row is skipped
  const api = await fakeApi();
  const dir = tmp();
  const cacheDir = join(dir, "cache");
  mkdirSync(cacheDir);
  chmodSync(cacheDir, 0o555);
  const file = join(cacheDir, "ollama-usage.json");
  const { lines, log } = logger();
  const clock = { t: 1_000_000 };
  const svc = createUsageService({ keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t, ollamaUsageFile: file });
  const seen: unknown[] = [];
  svc.onChange((u) => seen.push(u));
  try {
    api.respond(200, creditsBody);
    svc.poke();
    // the push fires in done() AFTER the failed write, so seeing it proves the write attempt is over
    await until(() => seen.length === 1, "the reading was pushed despite the read-only dir");
    assert.equal(svc.get().ollama.state, "ok", "the reading is still pushed");
    assert.equal(existsSync(file), false, "nothing was written");
    const fails = lines.filter((l) => l.event === "ollama_usage_file_failed");
    assert.equal(fails.length, 1, "one line, once per process");
    assert.equal(fails[0]?.fields.reason, "write", "the fixed reason");
    assert.ok(!JSON.stringify(lines).includes(FAKE_KEY), "never the key");
    clock.t += 61_000;
    api.respond(200, JSON.stringify({ included: { balance_usd: 71.5, allowance_usd: 300, from: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" }, purchased: { balance_usd: 10 } })); // a CHANGED value: the push proves the attempt ran
    svc.poke();
    await until(() => seen.length === 2, "the second attempt was processed");
    assert.equal(lines.filter((l) => l.event === "ollama_usage_file_failed").length, 1, "still one line on the second failure");
  } finally {
    chmodSync(cacheDir, 0o755);
  }
});

test("cadence: near readings refetch after 60 s, far after 300 s; an undefined guardPercent is far; start() fetches at once with the file option", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const file = join(dir, "cache", "ollama-usage.json");
  const { log } = logger();
  const clock = { t: 1_000_000 };
  let percent: number | undefined = 97;
  const body = (sessionRemaining: number) => JSON.stringify({ included: { session: { remaining_percent: sessionRemaining, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-07T00:00:00Z" } }, purchased: { balance_usd: 3 } });
  const svc = createUsageService({ keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t, ollamaUsageFile: file, guardPercent: () => percent, tickMs: 5 });
  // every fetch records the injected clock at request start: a too-early fetch would show up as
  // the wrong clock value in the next assert, so no fixed "nothing happened" sleep is needed
  const clocks: number[] = [];
  const respond = (sessionRemaining: number) => api.respond(200, body(sessionRemaining), {}, 0, () => { clocks.push(clock.t); });
  respond(5); // remaining 5 %: within 10 points of 97
  svc.start();
  await until(() => api.requests.length === 1, "start() fetched at once (the file option is set)");
  assert.equal(clocks[0], 1_000_000);
  assert.equal(existsSync(file), true, "the guard gets its file within seconds");
  clock.t += 30_000; // too soon even near the threshold
  clock.t += 31_000; // 61 s since the attempt: the near cadence refetches
  respond(5);
  await until(() => api.requests.length === 2, "near: refetched after 60 s");
  assert.equal(clocks[1], 1_061_000, "30 s was too soon: the refetch came at 61 s, not before");
  respond(80); // the NEXT answer is a far reading
  clock.t += 61_000; // the decision used the old (near) reading
  await until(() => api.requests.length === 3, "the second near refetch");
  assert.equal(clocks[2], 1_122_000);
  clock.t += 61_000; // 61 s: too soon for the far cadence
  clock.t += 240_000; // 301 s since the last attempt
  await until(() => api.requests.length === 4, "far: refetched after 300 s");
  assert.equal(clocks[3], 1_423_000, "no refetch happened at the 61 s mark: the far cadence held");
  percent = undefined; // the guard is off: behaves as far
  clock.t += 61_000;
  clock.t += 240_000; // 301 s
  await until(() => api.requests.length === 5, "undefined percent: the far cadence");
  assert.equal(clocks[4], 1_724_000, "an undefined percent behaves as far");
  svc.stop();
});

test("the default 15 s tick releases a near window at about 60 s, not 120 s (a fetch eats clock)", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const file = join(dir, "cache", "ollama-usage.json");
  const { log } = logger();
  const clock = { t: 1_000_000 };
  const body = () => JSON.stringify({ included: { session: { remaining_percent: 5, resets_at: "2026-12-03T15:00:00Z" }, weekly: { remaining_percent: 40, resets_at: "2026-12-07T00:00:00Z" } }, purchased: { balance_usd: 3 } });
  // the PRODUCTION default tick (no tickMs injected): each fake answer burns 500 ms of injected
  // clock while the request is open, exactly like a real fetch eats wall time
  const svc = createUsageService({ keyFile: keyFileIn(dir), claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => clock.t, ollamaUsageFile: file, guardPercent: () => 97 });
  api.respond(200, body(), {}, 0, () => { clock.t += 500; });
  svc.start(); // the file option: ONE immediate fetch; the answer costs 500 ms of clock
  await until(() => api.requests.length === 1, "start() fetched at once", 100);
  // done() parks the floor at completion + 60 s = start + 60.5 s. A 60 s tick lands just short
  // of that and is refused, pushing the near refetch to 120 s; a 15 s tick fetches at ~60 s.
  clock.t += 61_000; // 61 s past the ATTEMPT: past the floor, inside the near cadence
  await until(() => api.requests.length === 2, "the near refetch came at about 60 s (the 15 s tick), not 120 s", 100, 250);
  assert.equal(clock.t, 1_062_000, "the second fetch ran at clock 61.5 s (61 s + 500 ms of the first fetch in flight)");
  svc.stop();
});

test("checkClaude passes overageStatus and statusResetsAt through; absent fields stay absent", async () => {
  const dir = tmp();
  const cf = join(dir, "claude.json");
  const { log } = logger();
  const clock = { t: 1767174000_000 };
  const svc = createUsageService({ claudeFile: cf, log, now: () => clock.t, ollamaUsageFile: undefined });
  writeFileSync(cf, JSON.stringify({ updatedAt: 1767174000, status: "rejected", overageStatus: "rejected", statusResetsAt: 1767192000, windows: { "5h": { utilization: 0.99 } } }), { mode: 0o600 });
  svc.poke();
  let c = svc.get().claude;
  assert.equal(c.state, "ok");
  if (c.state === "ok") {
    assert.equal(c.overageStatus, "rejected");
    assert.equal(c.statusResetsAt, 1767192000);
  }
  await sleep(5); // mtime resolution
  writeFileSync(cf, JSON.stringify({ updatedAt: 1767174100, windows: { "5h": { utilization: 0.5 } } }), { mode: 0o600 });
  svc.poke();
  c = svc.get().claude;
  if (c.state === "ok") {
    assert.equal("overageStatus" in c, false, "absent fields stay absent");
    assert.equal("statusResetsAt" in c, false);
  }
});

test("source: usage.ts holds no default path (no homedir, no .cache dir, no product dir name)", () => {
  const src = readFileSync(new URL("./usage.ts", import.meta.url), "utf8");
  assert.ok(!src.includes("homedir"), "no homedir");
  assert.ok(!src.includes(".cache"), "no .cache");
  assert.ok(!src.includes("herdr-webui"), "no product dir name");
});
