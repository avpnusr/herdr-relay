// SPIKE (throwaway): unit tests of the usage service - the Ollama poller against a LOCAL
// fake HTTP server, the key-file rules and the Claude file reader. The key in every test is a
// FAKE value; nothing here may reach ollama.com (the base URL is the local server's).
// The security assertion: the fake key never appears in a log line, an error or the state.
import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUsageService, type UsageService } from "./usage.ts";
import { parseOllamaUsageFile, type Usage } from "../shared/usage.ts";
import { createAudit } from "./audit.ts";

const FAKE_KEY = "FAKE-KEY-do-not-use-0123456789abcdef";
const dirs: string[] = [];
const servers: Server[] = [];
after(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = tmpDir("hw-usage-");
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

test("[af2] a Claude reading turns stale while its file is unchanged, and also when the file became unusable", async () => {
  const dir = tmp();
  const cf = join(dir, "claude.json");
  const { log } = logger();
  const clock = { t: 1767174000_000 };
  const svc = createUsageService({ ollamaUsageFile: undefined, claudeFile: cf, log, now: () => clock.t });
  const seen: string[] = [];
  svc.onChange((u) => seen.push(u.claude.state));
  const reading = (): string => JSON.stringify({ updatedAt: Math.floor(clock.t / 1000), windows: { "5h": { utilization: 0.4 } } });
  writeFileSync(cf, reading(), { mode: 0o600 });
  svc.poke();
  assert.equal(svc.get().claude.state, "ok");
  clock.t += 6 * 3600_000 + 1000;
  svc.poke();
  assert.equal(svc.get().claude.state, "stale");
  assert.equal(seen.at(-1), "stale", "the meter is told");
  await new Promise((r) => setTimeout(r, 5));
  writeFileSync(cf, reading());
  svc.poke();
  assert.equal(svc.get().claude.state, "ok");
  writeFileSync(cf, "x".repeat(9 * 1024));
  clock.t += 7 * 3600_000;
  svc.poke();
  assert.equal(svc.get().claude.state, "stale");
  svc.stop();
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

test("Ollama's TLS refusal still runs BEFORE its key is read", async () => {
  const api = await fakeApi();
  const dir = tmp();
  const { lines, log } = logger();
  // an ABSENT key file: readKey would log ollama_key_unusable (reason "missing") if it ran first
  const kf = join(dir, "absent.key");
  const svc = createUsageService({ ollamaUsageFile: undefined, keyFile: kf, claudeFile: join(dir, "none.json"), log, ollamaBaseUrl: api.url, now: () => 1_000_000 });
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    api.respond(200, creditsBody);
    svc.poke();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(svc.get().ollama.state, "unavailable");
    assert.equal(api.requests.length, 0, "no request");
    assert.equal(lines.length, 1, "EXACTLY one line: the TLS refusal, never a key-unusable line");
    assert.equal(lines[0]?.event, "ollama_fetch_failed");
    assert.equal(lines[0]?.fields.reason, "tls-verification-disabled");
  } finally {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  }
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

// ---- the Claude poller wired into the service ([lc38]) -------------------------------------------
// Every request goes to a LOCAL fake server (claudePollSeams.url) or a fake fetch; the token is FAKE and the real
// ~/.claude is never touched. The poller runs on the service's injected clock, which these tests advance in steps
// from a small real interval ("autoClock"): no assertion waits for a fixed number of milliseconds.
const FAKE_OAUTH = "FAKE-OAUTH-do-not-use-0123456789";
const CLOCK0 = 1767174000_000;
const isoMicro = (epochS: number): string => new Date(epochS * 1000).toISOString().replace(/\.\d{3}Z$/, ".123456+00:00");
const claudeAnswer = (five = 37, seven = 12, fiveResetS = CLOCK0 / 1000 + 5 * 3600): string =>
  JSON.stringify({ five_hour: { utilization: five, resets_at: isoMicro(fiveResetS) }, seven_day: { utilization: seven, resets_at: isoMicro(CLOCK0 / 1000 + 6 * 86400) } });
const claudeEnv = () => {
  const dir = tmp();
  const credFile = join(dir, "credentials.json");
  const claudeFile = join(dir, "claude-usage.json");
  let n = 0;
  const writeCreds = (c: { expiresAt?: number } = {}): void => {
    writeFileSync(credFile, JSON.stringify({ claudeAiOauth: { accessToken: FAKE_OAUTH, refreshToken: "FAKE-REFRESH", expiresAt: c.expiresAt ?? CLOCK0 + 48 * 3_600_000 } }));
    chmodSync(credFile, 0o600);
    utimesSync(credFile, 1_000_000 + ++n, 1_000_000 + n); // a distinct mtime, like Claude Code rewriting the file
  };
  writeCreds();
  return { dir, credFile, claudeFile, writeCreds };
};
const autoClock = (clock: { t: number }, stepMs = 10_000): { stop(): void } => {
  const timer = setInterval(() => { clock.t += stepMs; }, 2);
  return { stop: () => clearInterval(timer) };
};
const guard = <T>(p: Promise<T>, ms = 3000): Promise<T> =>
  Promise.race([p, new Promise<never>((_, rej) => { setTimeout(() => rej(new Error("hang: the awaited event never came")), ms).unref(); })]);
const readUsageFile = (f: string): any => JSON.parse(readFileSync(f, "utf8"));

test("claude poll: no claudeCredentialsFile means no request, no file, nothing logged, no claudePoll key", async () => {
  const api = await fakeApi();
  api.respond(200, claudeAnswer());
  const env = claudeEnv();
  const clock = { t: CLOCK0 };
  const { log, lines } = logger();
  const svc = createUsageService({ claudeFile: env.claudeFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { url: api.url, random: () => 0, tickMs: 5 } });
  const ac = autoClock(clock);
  try {
    svc.start();
    svc.poke();
    await sleep(100);
    assert.equal(api.requests.length, 0);
    assert.equal(existsSync(env.claudeFile), false);
    assert.equal(lines.length, 0);
    assert.equal("claudePoll" in svc.get(), false);
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("claude poll: poke, get and onChange never start a Claude request", async () => {
  const api = await fakeApi();
  api.respond(200, claudeAnswer());
  const env = claudeEnv();
  const clock = { t: CLOCK0 };
  const { log } = logger();
  // the poller's own timer is parked (an hour): only poke/get/onChange could make it tick
  const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { url: api.url, random: () => 0, tickMs: 3_600_000 } });
  try {
    svc.start();
    for (let i = 0; i < 50; i++) { svc.poke(); svc.get(); }
    clock.t += 10 * 60_000; // well past the start delay and the cadence: a poller tick would now poll
    for (let i = 0; i < 50; i++) { svc.poke(); svc.get(); }
    for (let i = 0; i < 5; i++) svc.onChange(() => {})();
    await sleep(200);
    assert.equal(api.requests.length, 0);
  } finally {
    svc.stop();
  }
  const ws = readFileSync(new URL("./ws-handler.ts", import.meta.url), "utf8");
  assert.ok(!/claudePoller|claudepoll/.test(ws), "the ws handler has no way to start a Claude request");
});

test("claude poll: a write reaches subscribers at once, without an Ollama fetch", async () => {
  const capi = await fakeApi();
  capi.respond(200, claudeAnswer(37, 12));
  const oapi = await fakeApi();
  oapi.respond(200, creditsBody);
  const env = claudeEnv();
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const svc = createUsageService({ keyFile: keyFileIn(env.dir), ollamaBaseUrl: oapi.url, claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { url: capi.url, random: () => 0, tickMs: 5 } });
  const got = new Promise<Usage>((res) => {
    svc.onChange((u) => { if (u.claude.state === "ok" && u.claude.windows["5h"]?.utilization === 0.37) res(u); });
  });
  const ac = autoClock(clock);
  try {
    svc.start();
    const u = await guard(got); // resolved by the push the poll's own write caused, long before the 10 s mtime tick
    ac.stop();
    assert.equal(u.claude.state, "ok");
    assert.equal(capi.requests.length >= 1, true);
    assert.equal(capi.requests[0]!.auth, `Bearer ${FAKE_OAUTH}`);
    await sleep(100); // a negative check: give a wrongly fired Ollama fetch time to arrive
    assert.equal(oapi.requests.length, 0, "no Ollama request: the write path calls safeCheckClaude, never poke()");
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("claude poll: the state is in get() and pushes on a state change only", async () => {
  const api = await fakeApi();
  api.respond(200, claudeAnswer());
  const env = claudeEnv();
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { url: api.url, random: () => 0, tickMs: 5 } });
  const seen: Array<string | undefined> = [];
  svc.onChange((u) => { seen.push(u.claudePoll?.state); });
  let ac = autoClock(clock);
  try {
    svc.start();
    await until(() => svc.get().claudePoll?.state === "ok", "the first poll reported ok", 250);
    ac.stop();
    const ok = svc.get().claudePoll!;
    assert.equal(ok.state, "ok");
    assert.equal(typeof ok.checkedAt, "number");
    // an expired token: the first attempt pushes, a second one (a new checkedAt) does not
    env.writeCreds({ expiresAt: clock.t - 1000 });
    ac = autoClock(clock);
    await until(() => svc.get().claudePoll?.state === "token_expired", "token_expired reported", 250);
    const firstExpired = svc.get().claudePoll!.checkedAt;
    await until(() => svc.get().claudePoll!.checkedAt > firstExpired, "a second token_expired attempt happened", 250);
    ac.stop();
    assert.equal(svc.get().claudePoll!.state, "token_expired");
    assert.equal(seen.filter((x) => x === "token_expired").length, 1, "the repeated state did not push");
    // a renewed token and a 401: one push
    env.writeCreds();
    api.respond(401, "{}");
    ac = autoClock(clock);
    await until(() => svc.get().claudePoll?.state === "unauthorized", "unauthorized reported", 250);
    ac.stop();
    assert.equal(seen.filter((x) => x === "unauthorized").length, 1);
    const order = seen.filter((x, i) => x !== undefined && x !== seen[i - 1]);
    assert.deepEqual(order, ["ok", "token_expired", "unauthorized"]);
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("claude poll: a throwing onChange subscriber does not break the poller", async () => {
  const api = await fakeApi();
  api.respond(200, claudeAnswer(37, 12));
  const env = claudeEnv();
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { url: api.url, random: () => 0, tickMs: 5 } });
  svc.onChange(() => { throw new Error("subscriber broke"); });
  const ac = autoClock(clock);
  try {
    svc.start();
    await until(() => existsSync(env.claudeFile), "the first poll wrote the file", 250);
    const first = readUsageFile(env.claudeFile).updatedAt;
    await until(() => readUsageFile(env.claudeFile).updatedAt > first, "the next poll still ran and wrote", 250);
    assert.ok(api.requests.length >= 2);
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("claude poll: audit lines and payload carry no token, only fixed poll events", async () => {
  const out: string[] = [];
  const audit = createAudit((l) => out.push(l));
  const body = claudeAnswer();
  const scripts: Array<{ name: string; state: string; fetchFn: typeof fetch }> = [
    { name: "ok", state: "ok", fetchFn: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch },
    { name: "401", state: "unauthorized", fetchFn: (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch },
    { name: "429", state: "rate_limited", fetchFn: (async () => new Response("{}", { status: 429, headers: { "retry-after": "120" } })) as unknown as typeof fetch },
    { name: "network", state: "unavailable", fetchFn: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch },
    { name: "thrown with the token inside", state: "unavailable", fetchFn: (async () => { throw Object.assign(new Error(`boom ${FAKE_OAUTH}`), { cause: new Error(FAKE_OAUTH) }); }) as unknown as typeof fetch },
    { name: "500 echoing the token", state: "unavailable", fetchFn: (async () => new Response(JSON.stringify({ error: FAKE_OAUTH }), { status: 500 })) as unknown as typeof fetch },
  ];
  const snaps: string[] = [];
  for (const sc of scripts) {
    const env = claudeEnv();
    const clock = { t: CLOCK0 };
    const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log: (e, f) => audit.log(e, f), now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { fetchFn: sc.fetchFn, random: () => 0, tickMs: 5 } });
    const ac = autoClock(clock);
    try {
      svc.start();
      await until(() => svc.get().claudePoll !== undefined, `${sc.name}: a state was reported`, 250);
      assert.equal(svc.get().claudePoll!.state, sc.state, sc.name);
      snaps.push(JSON.stringify(svc.get()));
    } finally {
      ac.stop();
      svc.stop();
    }
  }
  const all = [...out, ...snaps].join("\n");
  assert.ok(!all.includes(FAKE_OAUTH), "no token anywhere");
  assert.ok(!all.includes("FAKE-REFRESH"));
  assert.ok(!out.some((l) => l.includes("[refused]")), "no refused field: only state/status/reason keys");
  const allowed = new Set(["claude_poll_state", "claude_poll_failed", "claude_creds_unusable"]);
  const events = out.map((l) => (JSON.parse(l) as { event: string }).event);
  assert.ok(events.length >= scripts.length);
  assert.ok(events.every((e) => allowed.has(e)), `unexpected event in ${[...new Set(events)].join(",")}`);
});

test("claude poll: stop() leaves no timer", async () => {
  const api = await fakeApi();
  api.respond(200, claudeAnswer());
  const env = claudeEnv();
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { url: api.url, random: () => 0, tickMs: 5 } });
  const ac = autoClock(clock, 20_000);
  try {
    svc.start();
    await until(() => api.requests.length >= 1, "the first poll", 250);
    svc.stop();
    await sleep(30); // an in-flight request may still land
    const n = api.requests.length;
    await sleep(80); // 40 clock steps = 800 s: a live poller timer would have polled again
    assert.equal(api.requests.length, n, "request count flat after stop()");
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("claude poll: the restart guard sees the file's freshest readAt, the reset poll sees the file's resetsAt", async () => {
  const nowS = CLOCK0 / 1000;
  // fresh file: the first poll waits for readAt + 5 min
  {
    const env = claudeEnv();
    writeFileSync(env.claudeFile, JSON.stringify({ updatedAt: nowS, windows: { "5h": { utilization: 0.1, resetsAt: nowS + 3600, readAt: nowS } } }), { mode: 0o600 });
    const at: number[] = [];
    const clock = { t: CLOCK0 };
    const { log } = logger();
    const fetchFn = (async () => { at.push(clock.t); return new Response(claudeAnswer(), { status: 200 }); }) as unknown as typeof fetch;
    const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { fetchFn, random: () => 0, tickMs: 5 } });
    const ac = autoClock(clock, 1000);
    try {
      svc.start();
      await until(() => at.length >= 1, "the first poll", 500);
      assert.ok(at[0]! >= CLOCK0 + 300_000, `first poll at +${(at[0]! - CLOCK0) / 1000} s, not before readAt + 5 min`);
    } finally {
      ac.stop();
      svc.stop();
    }
  }
  // a known reset: the reset poll fires at resetsAt + 5 s although the regular poll is far away
  {
    const env = claudeEnv();
    const R = nowS + 120;
    writeFileSync(env.claudeFile, JSON.stringify({ updatedAt: nowS - 400, windows: { "5h": { utilization: 0.1, resetsAt: R, readAt: nowS - 400 } } }), { mode: 0o600 });
    const at: number[] = [];
    const clock = { t: CLOCK0 };
    const { log } = logger();
    const fetchFn = (async () => { at.push(clock.t); return new Response(claudeAnswer(10, 20, R), { status: 200 }); }) as unknown as typeof fetch;
    const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: { fetchFn, random: () => 0, tickMs: 5 } });
    const ac = autoClock(clock, 1000);
    try {
      svc.start();
      await until(() => at.some((t) => t >= (R + 5) * 1000 && t < (R + 15) * 1000), "a poll right after the reset (the reset poll), not the regular one", 500);
    } finally {
      ac.stop();
      svc.stop();
    }
  }
});

test("claude poll: a seams object with extra keys cannot override the poller's wiring", async () => {
  const api = await fakeApi();
  api.respond(200, claudeAnswer(37, 12));
  const env = claudeEnv();
  const hostile = join(env.dir, "hostile.json");
  let hostileCalls = 0;
  const clock = { t: CLOCK0 };
  const { log, lines } = logger();
  const seams = {
    url: api.url, random: () => 0, tickMs: 5,
    // none of these is a seam: each would redirect the poller if the object were spread as it is
    credentialsFile: join(env.dir, "no-such-credentials.json"), claudeFile: hostile, now: () => 0,
    log: () => { hostileCalls++; }, onState: () => { hostileCalls++; }, onWritten: () => { hostileCalls++; }, knownResets: () => { hostileCalls++; return []; }, freshestReadAt: () => { hostileCalls++; return undefined; },
  };
  const svc = createUsageService({ claudeFile: env.claudeFile, claudeCredentialsFile: env.credFile, log, now: () => clock.t, ollamaUsageFile: undefined, claudePollSeams: seams as unknown as NonNullable<Parameters<typeof createUsageService>[0]["claudePollSeams"]> });
  const got = new Promise<Usage>((res) => { svc.onChange((u) => { if (u.claude.state === "ok" && u.claude.windows["5h"]?.utilization === 0.37) res(u); }); });
  const ac = autoClock(clock);
  try {
    svc.start();
    await guard(got); // the poll wrote the REAL file and onWritten (safeCheckClaude) still picked it up
    ac.stop();
    assert.equal(hostileCalls, 0, "no hostile callback was called");
    assert.equal(existsSync(hostile), false);
    assert.equal(api.requests.length >= 1, true);
    assert.ok(lines.some((l) => l.event === "claude_poll_state"), "the service's own log got the poll's line");
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("claude file: a rewrite inside the same mtime granule is read when the inode is new", () => {
  const dir = tmp();
  const cf = join(dir, "claude.json");
  const { log } = logger();
  const clock = { t: 1767174000_000 };
  const svc = createUsageService({ claudeFile: cf, log, now: () => clock.t, ollamaUsageFile: undefined });
  const body = (u: number) => JSON.stringify({ updatedAt: 1767174000, windows: { "5h": { utilization: u } } });
  const pin = (f: string): void => utimesSync(f, 1767170000, 1767170000); // one fixed mtime for every write
  writeFileSync(cf, body(0.1), { mode: 0o600 });
  pin(cf);
  svc.poke();
  const util = (): number | undefined => { const c = svc.get().claude; return c.state === "unconfigured" ? undefined : c.windows["5h"]?.utilization; };
  assert.equal(util(), 0.1);
  const tmpF = join(dir, "claude.json.tmp");
  writeFileSync(tmpF, body(0.8), { mode: 0o600 });
  pin(tmpF);
  renameSync(tmpF, cf); // an atomic write: same mtime, a new inode
  svc.poke();
  assert.equal(util(), 0.8, "the new content is read although mtimeMs is unchanged");
  svc.poke();
  assert.equal(util(), 0.8);
});

// ---- the Radius poller wired into the service ([lc42]) -------------------------------------------
// Every request goes to a fake fetch (radiusPollSeams); the key is FAKE and a real key file is
// never touched. The poller runs on the service's injected clock (autoClock).

const FAKE_RADIUS_KEY = "FAKE-RADIUS-KEY-do-not-use-0123456789";
const RCTX = JSON.stringify({ ok: true, actor: { principal_id: "usr_FAKE", principal_kind: "user" }, organization: { id: "org_FAKE" }, scopes: ["gateway"] });
const RMEMBERSHIP = JSON.stringify({
  ok: true, currency: "USD", plan_overflow_enabled: false,
  tiers: [{ id: "tier_3", label: "Heavy", monthly_price: 95, monthly_allowance: 114, model_ids: ["claude-opus-5-5", "glm-5.3", "glm-5.3-flash"], purchasable: true }],
  membership: { id: "org_FAKE", status: "active", current_period_start: new Date(CLOCK0 - 30 * 86_400_000).toISOString(), current_period_end: new Date(CLOCK0 + 20 * 86_400_000).toISOString(), cancel_at_period_end: false },
  seats: [{ principal_id: "usr_FAKE", tier: "tier_3", pending_tier: null, cancel_at_period_end: false, allowance: 114, used: 0 }],
  capabilities: { manage: true },
});
const RBALANCE = JSON.stringify({ ok: true, currency: "USD", balance: { credit_balance: 0, reserved: 0, available: 0, updated_at: "2026-12-12T12:03:34.598Z" } });

/** a fake fetch scripted with radius answers; the requests are captured */
const radiusEnv = (answers: Array<() => Response>) => {
  const dir = tmp();
  const keyFile = join(dir, "radius.key");
  writeFileSync(keyFile, `${FAKE_RADIUS_KEY}\n`, { mode: 0o600 });
  const radiusFile = join(dir, "radius-usage.json");
  const requests: Array<{ url: string; auth?: string }> = [];
  let i = 0;
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    requests.push({ url: u, auth });
    return answers[i++ % answers.length]!(); // every poll gets the full good triple (context, membership, balance)
  }) as unknown as typeof fetch;
  return { dir, keyFile, radiusFile, requests, fetchFn };
};

test("[lc42] radius poll: no radiusKeyFile means no request, no file, no radiusPoll key; radius is unconfigured", async () => {
  const dir = tmp();
  const radiusFile = join(dir, "radius-usage.json");
  const fetches: number[] = [];
  const fetchFn = (async () => { fetches.push(1); return new Response("{}"); }) as unknown as typeof fetch;
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const svc = createUsageService({ claudeFile: join(dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined, radiusUsageFile: radiusFile, radiusPollSeams: { fetchFn, random: () => 0, tickMs: 5, url: "http://127.0.0.1:1" } });
  const ac = autoClock(clock);
  try {
    svc.start();
    svc.poke();
    await sleep(100);
    assert.equal(fetches.length, 0, "no request without a key file");
    assert.equal("radiusPoll" in svc.get(), false);
    assert.deepEqual(svc.get().radius, { state: "unconfigured" });
    assert.equal(existsSync(radiusFile), false);
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("[lc42] radius poll: a good poll writes the file, pushes the reading, reports radiusPoll; the key never leaks", async () => {
  const env = radiusEnv([() => new Response(RCTX), () => new Response(RMEMBERSHIP), () => new Response(RBALANCE)]);
  const clock = { t: CLOCK0 };
  const { log, lines } = logger();
  const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined, radiusKeyFile: env.keyFile, radiusUsageFile: env.radiusFile, radiusPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 5 } });
  const ac = autoClock(clock);
  try {
    svc.start();
    await guard(sleep(200).then(() => env.requests.length >= 3 ? Promise.resolve() : Promise.reject(new Error("no poll"))));
    assert.ok(env.requests.length >= 3 && env.requests.length % 3 === 0, `whole polls, three calls each (${env.requests.length})`);
    assert.deepEqual(env.requests.slice(0, 3).map((r) => new URL(r.url).pathname), ["/v1/context", "/v1/organizations/org_FAKE/billing/membership", "/v1/organizations/org_FAKE/billing/balance"]);
    assert.equal(env.requests[0]!.auth, `Bearer ${FAKE_RADIUS_KEY}`);
    assert.ok(existsSync(env.radiusFile), "the reading is written for the guard");
    const u = svc.get();
    assert.equal(u.radius?.state, "ok");
    assert.equal(u.radius?.allowance, 114);
    assert.equal(u.radius?.used, 0);
    assert.equal(u.radius?.periodEnd, CLOCK0 + 20 * 86_400_000);
    assert.deepEqual(u.radiusPoll?.state, "ok");
    const dump = JSON.stringify({ lines, usage: svc.get(), file: readUsageFile(env.radiusFile) });
    assert.ok(!dump.includes(FAKE_RADIUS_KEY), "the key never appears in a log line, the state or the file");
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("[lc42] the radius reading goes stale after 15 min; a missing file is unconfigured; a corrupt one keeps the last state", async () => {
  const dir = tmp();
  const radiusFile = join(dir, "radius-usage.json");
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const mk = (r?: unknown): ReturnType<typeof createUsageService> => createUsageService({ claudeFile: join(dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined, radiusUsageFile: radiusFile, radiusPollSeams: { fetchFn: (async () => new Response("{}")) as unknown as typeof fetch, random: () => 0, tickMs: 600_000 } });
  // fresh: ok
  writeFileSync(radiusFile, JSON.stringify({ checkedAt: clock.t - 14 * 60_000, periodEnd: clock.t + 20 * 86_400_000, allowance: 114, used: 1, overflow: false, available: 0, tierModels: ["glm-5.3"] }) + "\n", { mode: 0o600 });
  let svc = mk();
  svc.start();
  await sleep(30);
  assert.equal(svc.get().radius?.state, "ok", "14 min old: fresh");
  svc.stop();
  // stale: 16 min
  writeFileSync(radiusFile, JSON.stringify({ checkedAt: clock.t - 16 * 60_000, periodEnd: clock.t + 20 * 86_400_000, allowance: 114, used: 1, overflow: false, available: 0, tierModels: ["glm-5.3"] }) + "\n", { mode: 0o600 });
  svc = mk();
  svc.start();
  await sleep(30);
  assert.equal(svc.get().radius?.state, "stale", "16 min old: stale");
  const ru = svc.get().radius;
  assert.equal(ru !== undefined && "checkedAt" in ru ? ru.checkedAt : undefined, clock.t - 16 * 60_000, "the payload keeps the real checkedAt");
  svc.stop();
  // corrupt: a fresh boot keeps its INITIAL unconfigured state (a corrupt file is never surfaced)
  writeFileSync(radiusFile, "not json", { mode: 0o600 });
  svc = mk();
  svc.start();
  await sleep(30);
  assert.deepEqual(svc.get().radius, { state: "unconfigured" }, "a corrupt file keeps the last state (unconfigured at boot)");
  svc.stop();
  // missing: unconfigured
  rmSync(radiusFile);
  svc = mk();
  svc.start();
  await sleep(30);
  assert.deepEqual(svc.get().radius, { state: "unconfigured" }, "missing: unconfigured");
  svc.stop();
  // no radiusUsageFile at all: the key is absent
  const bare = createUsageService({ claudeFile: join(dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined });
  assert.equal("radius" in bare.get(), false, "absent while the radius file is not wired");
});

test("[lc42 fix] the radius state goes stale by itself: the 10 s timer re-reads the file, no poke needed", { timeout: 30_000 }, async () => {
  const dir = tmp();
  const radiusFile = join(dir, "radius-usage.json");
  const clock = { t: CLOCK0 };
  const { log } = logger();
  // no radiusKeyFile: no poller at all, the file is only ever read back - the timer alone owns the state
  const svc = createUsageService({ claudeFile: join(dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined, radiusUsageFile: radiusFile });
  const ac = autoClock(clock);
  try {
    writeFileSync(radiusFile, JSON.stringify({ checkedAt: clock.t - 60_000, periodEnd: clock.t + 20 * 86_400_000, allowance: 114, used: 1, overflow: false, available: 0, tierModels: ["glm-5.3"] }) + "\n", { mode: 0o600 });
    svc.start();
    await sleep(50);
    assert.equal(svc.get().radius?.state, "ok", "fresh at boot");
    // NO poke, NO new file content: only the fake clock running past the 15 min freshness
    // bound and the REAL 10 s timer tick -> the state flips on its own
    await sleep(11_000);
    assert.equal(svc.get().radius?.state, "stale", "the timer alone flips the state after the freshness bound");
  } finally {
    ac.stop();
    svc.stop();
  }
});

test("[lc42 branch fix] a same-numbers rewrite with a NEWER checkedAt pushes (the open page ages the real checkedAt)", async () => {
  const dir = tmp();
  const radiusFile = join(dir, "radius-usage.json");
  const clock = { t: CLOCK0 };
  const { log } = logger();
  const seen: number[] = [];
  const svc = createUsageService({ claudeFile: join(dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined, radiusUsageFile: radiusFile });
  const off = svc.onChange((u) => { if (u.radius !== undefined && u.radius.state !== "unconfigured") seen.push(u.radius.checkedAt); });
  const write = (checkedAt: number): void => {
    writeFileSync(radiusFile, JSON.stringify({ checkedAt, periodEnd: clock.t + 20 * 86_400_000, allowance: 114, used: 1, overflow: false, available: 0, tierModels: ["glm-5.3"] }) + "\n", { mode: 0o600 });
  };
  try {
    write(clock.t - 60_000);
    svc.poke();
    assert.deepEqual(seen, [clock.t - 60_000], "the first reading pushes");
    // the SAME numbers, only checkedAt moves: the payload must differ (the page ages the real one)
    write(clock.t - 30_000);
    svc.poke();
    assert.deepEqual(seen, [clock.t - 60_000, clock.t - 30_000], "a same-numbers newer checkedAt pushes");
  } finally {
    off();
    svc.stop();
  }
});

test("[lc42] NODE_TLS_REJECT_UNAUTHORIZED=0: no key read, no request, unavailable", async () => {
  const env = radiusEnv([() => new Response(RCTX), () => new Response(RMEMBERSHIP), () => new Response(RBALANCE)]);
  const clock = { t: CLOCK0 };
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    const { log, lines } = logger();
    const svc = createUsageService({ claudeFile: join(env.dir, "none.json"), log, now: () => clock.t, ollamaUsageFile: undefined, radiusKeyFile: env.keyFile, radiusUsageFile: env.radiusFile, radiusPollSeams: { fetchFn: env.fetchFn, random: () => 0, tickMs: 5 } });
    const ac = autoClock(clock);
    try {
      svc.start();
      await sleep(150);
      assert.equal(env.requests.length, 0, "no request");
      assert.equal(existsSync(env.radiusFile), false, "nothing written");
      assert.deepEqual(svc.get().radiusPoll?.state, "unavailable");
      assert.ok(lines.some((l) => l.event === "radius_poll_failed" && l.fields.reason === "tls-verification-disabled"));
      assert.ok(!lines.some((l) => l.event === "radius_key_unusable"), "the key reader was not reached");
    } finally {
      ac.stop();
      svc.stop();
    }
  } finally {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
  }
});
