// [w99197bf0-b4] provider status and the one test call: a fake `pi` behind a fake spawn, never a real one.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { parseSetupAuthAnswer } from "../shared/setup.ts";
import type { ModelList } from "../shared/models.ts";
import { createProviderCheck, type ProviderCheckOpts } from "./providercheck.ts";

interface Call { command: string; args: string[]; cwd?: string; env: NodeJS.ProcessEnv; stdio: unknown; detached?: boolean; settings?: string; killed: boolean }
type Answer = { out?: string; exit?: number; hang?: boolean };

function harness(answer: (args: string[]) => Answer, over: Partial<ProviderCheckOpts> = {}) {
  const home = mkdtempSync(join(tmpdir(), "setupprov-"));
  const work = join(home, "work");
  const calls: Call[] = [];
  const clock = { t: 1_000_000 };
  const spawn = ((command: string, args: readonly string[], o: any) => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    const call: Call = { command, args: [...args], cwd: o.cwd, env: o.env, stdio: o.stdio, detached: o.detached, killed: false };
    const settings = o.cwd === undefined ? undefined : join(o.cwd, ".pi", "settings.json");
    if (settings !== undefined && existsSync(settings)) call.settings = readFileSync(settings, "utf8");
    calls.push(call);
    child.kill = () => { call.killed = true; child.emit("close", null); return true; };
    const a = answer(call.args);
    setImmediate(() => {
      if (a.out !== undefined) child.stdout.write(a.out);
      if (!a.hang) setImmediate(() => child.emit("close", a.exit ?? 0));
    });
    return child;
  }) as any;
  const check = createProviderCheck({
    systemdRunBin: "/usr/bin/systemd-run", sessionPath: "/opt/pi/bin:/usr/bin", home, workDir: work,
    env: { HOME: home, PATH: "/bin", XDG_RUNTIME_DIR: "/run/user/1", SECRET_TOKEN: "nope", HERDR_SESSION: "x" },
    spawn, now: () => clock.t, testDeadlineMs: 80, authDeadlineMs: 80, ...over,
  });
  return { home, work, calls, clock, check, done: () => rmSync(home, { recursive: true, force: true }) };
}

const authJson = (args: string[]): Answer => {
  const id = args[args.indexOf("--provider") + 1]!;
  const table: Record<string, Answer> = {
    anthropic: { out: `{"status":"ready","provider":"anthropic","authType":"oauth"}\n` },
    "openai-codex": { out: `{"status":"not_ready","provider":"openai-codex","reason":"credentials_not_configured"}\n`, exit: 1 },
    openai: { out: `{"status":"invalid","provider":"openai","reason":"invalid_state"}\n`, exit: 2 },
    google: { out: `{"status":"ready","provider":"google","authType":"api_key"}\n` },
    slow: { hang: true },
    junk: { out: "boom", exit: 1 },
  };
  return table[id] ?? { out: `{"status":"not_ready","provider":"${id}","reason":"provider_not_found"}\n`, exit: 1 };
};

const list = (...refs: string[]): ModelList => {
  const models = refs.map((r) => ({ p: r.slice(0, r.indexOf("/")), id: r.slice(r.indexOf("/") + 1), name: r }));
  return { providers: [...new Set(models.map((m) => m.p))].map((p) => ({ p, name: p, n: 1 })), models };
};

test("[w99197bf0-b4] auth status: the exact scoped argv, the mapped states, only the allowed environment", async () => {
  const h = harness(authJson);
  assert.equal(await h.check.authStatus("anthropic"), "signed_in");
  assert.equal(await h.check.authStatus("openai-codex"), "not_signed_in");
  assert.equal(await h.check.authStatus("openai"), "could_not_check");
  assert.equal(await h.check.authStatus("claude-bridge"), "not_found");
  assert.equal(await h.check.authStatus("junk"), "could_not_check");
  assert.equal(await h.check.authStatus("slow"), "could_not_check");
  assert.equal(h.calls.at(-1)!.killed, true, "a check that does not answer is killed");
  const c = h.calls[0]!;
  assert.equal(c.command, "/usr/bin/systemd-run");
  assert.deepEqual(c.args.slice(c.args.indexOf("--") + 1), ["pi", "auth", "check", "--provider", "anthropic", "--json", "--no-refresh"]);
  for (const need of ["--user", "--scope", "--collect", "--quiet"]) assert.ok(c.args.includes(need), need);
  assert.equal(c.env.PATH, "/opt/pi/bin:/usr/bin");
  assert.equal(c.env.SECRET_TOKEN, undefined);
  assert.equal(c.env.HERDR_SESSION, undefined);
  h.done();
});

test("[w99197bf0-b4] provider rows: built-ins from auth check, extensions from the model list, never Signed in for an extension", async () => {
  const h = harness(authJson);
  const rows = await h.check.rows(["anthropic", "openai-codex", "openai", "claude-bridge", "ollama-cloud", "google", "nobody"], list("claude-bridge/opus", "anthropic/a", "anthropic/b"), []);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.anthropic!.status, "signed_in");
  assert.deepEqual(by.anthropic!.models, ["anthropic/a", "anthropic/b"]);
  assert.equal(by["openai-codex"]!.status, "not_signed_in");
  assert.equal(by.openai!.status, "could_not_check");
  assert.deepEqual([by["claude-bridge"]!.kind, by["claude-bridge"]!.status, by["claude-bridge"]!.signInProgram], ["extension", "models_available", "claude"]);
  assert.deepEqual([by["ollama-cloud"]!.kind, by["ollama-cloud"]!.status], ["extension", "no_models"]);
  assert.deepEqual([by.google!.kind, by.google!.status], ["builtin", "signed_in"]);
  assert.deepEqual([by.nobody!.kind, by.nobody!.status], ["builtin", "could_not_check"]);
  assert.ok(rows.every((r) => r.test === "not_tested"));
  assert.ok(!h.calls.some((c) => c.args.includes("claude-bridge")), "an extension provider is not asked with auth check (it never sees it)");
  assert.ok(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: rows })) !== undefined, "satisfies the page's parser");
  h.done();
});

test("[b4-r 11] extension providers say could_not_check when the model list could not be read", async () => {
  const h = harness(authJson);
  const rows = await h.check.rows(["claude-bridge", "ollama-cloud"], undefined, []);
  assert.deepEqual(rows.map((r) => [r.id, r.kind, r.status]), [["claude-bridge", "extension", "could_not_check"], ["ollama-cloud", "extension", "could_not_check"]]);
  assert.ok(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: rows })) !== undefined, "satisfies the page's parser");
  h.done();
});

test("[w99197bf0-b4] a long model list stays inside the answer bound and keeps the preferred models", async () => {
  const h = harness(() => ({ out: `{"status":"ready","provider":"x","authType":"api_key"}` }));
  const ids = Array.from({ length: 20 }, (_, i) => `prov${i}`);
  const refs = ids.flatMap((p) => Array.from({ length: 80 }, (_, i) => `${p}/a-rather-long-model-identifier-number-${i}`));
  const prefer = "prov19/a-rather-long-model-identifier-number-79";
  const rows = await h.check.rows(ids, list(...refs), [prefer]);
  const answer = JSON.stringify({ t: "setup.auth", providers: rows });
  assert.ok(parseSetupAuthAnswer(answer) !== undefined, `${answer.length} bytes`);
  assert.equal(rows.find((r) => r.id === "prov19")!.models[0], prefer);
  h.done();
});

const jsonl = (provider: string, model: string, over: Record<string, unknown> = {}): string => [
  { type: "session", version: 3 },
  { type: "message_end", message: { role: "user", content: "Reply with the single word OK." } },
  { type: "message_end", message: { role: "assistant", provider, model, stopReason: "stop", content: [{ type: "text", text: "SECRET MODEL TEXT" }], ...over } },
  { type: "agent_end", messages: [], willRetry: false },
].map((e) => JSON.stringify(e)).join("\n") + "\n";

test("[w99197bf0-b4] the test call: P4 argv, stdin closed, a private folder with retries off, killed once it answered", async () => {
  const h = harness((a) => (a.includes("--mode") ? { out: jsonl("anthropic", "a"), hang: true } : authJson(a)), { testDeadlineMs: 60_000 });
  const r = await h.check.test("anthropic/a", list("anthropic/a"));
  assert.deepEqual(r, { ok: true, result: "answered", ms: 0 });
  assert.ok(!JSON.stringify(r).includes("SECRET"));
  const c = h.calls.find((x) => x.args.includes("--mode"))!;
  assert.deepEqual(c.args.slice(c.args.indexOf("--") + 1), [
    "pi", "--mode", "json", "--no-session", "--no-tools", "--no-skills", "--no-context-files", "--approve", "--no-extensions", "--model", "anthropic/a", "Reply with the single word OK.",
  ]);
  for (const p of ["MemorySwapMax=0", "RuntimeMaxSec=65", "TasksMax=64"]) assert.ok(c.args.includes(p), p);
  assert.ok((c.stdio as string[])[0] === "ignore", "stdin closed");
  assert.equal(c.detached, true);
  assert.equal(c.killed, true, "another extension's timer can keep pi alive");
  assert.deepEqual(JSON.parse(c.settings!), { retry: { enabled: false, provider: { maxRetries: 0 } } });
  assert.ok(c.cwd!.startsWith(h.work));
  assert.deepEqual(readdirSync(h.work), [], "the folder is removed");
  assert.equal(statSync(h.work).mode & 0o777, 0o700);
  assert.equal(h.check.lastTest("anthropic")?.result, "answered");
  h.done();
});

test("[w99197bf0-b4] an extension provider is loaded by its package folder; an unknown one is refused without a call", async () => {
  const h = harness((a) => (a.includes("--mode") ? { out: jsonl("ollama-cloud", "m") } : authJson(a)));
  const dir = join(h.home, ".pi", "agent", "npm", "node_modules", "pi-ollama-cloud");
  mkdirSync(dir, { recursive: true });
  assert.equal((await h.check.test("ollama-cloud/m", list("ollama-cloud/m")) as { result: string }).result, "answered");
  const a = h.calls.at(-1)!.args;
  assert.deepEqual(a.slice(a.indexOf("--no-extensions"), a.indexOf("--model")), ["--no-extensions", "-e", dir]);
  h.clock.t += 20_000;
  const r = await h.check.test("LocalAI/x", list("LocalAI/x"));
  assert.equal((r as { code: string }).code, "model");
  assert.equal(h.calls.filter((c) => c.args.includes("--mode")).length, 1);
  h.done();
});

test("[w99197bf0-b4] failed, another model answered, an error reply: never 'answered'; no reply in time: no_answer and killed", async () => {
  let out: Answer = { out: jsonl("anthropic", "other") };
  const h = harness((a) => (a.includes("--mode") ? out : authJson(a)));
  const run = async () => { h.clock.t += 20_000; return await h.check.test("anthropic/a", list("anthropic/a")); };
  assert.deepEqual(await run(), { ok: true, result: "failed" });
  out = { out: jsonl("anthropic", "a", { stopReason: "error", errorMessage: "401 SECRET" }), exit: 1 };
  assert.deepEqual(await run(), { ok: true, result: "failed" });
  out = { out: "", exit: 1 };
  assert.deepEqual(await run(), { ok: true, result: "failed" });
  out = { hang: true };
  assert.deepEqual(await run(), { ok: true, result: "no_answer" });
  assert.equal(h.calls.at(-1)!.killed, true);
  h.done();
});

test("[w99197bf0-b4] the test limits: only a listed ref, one at a time, one per 10 s, an hourly cap", async () => {
  let hang = false;
  const h = harness((a) => (a.includes("--mode") ? (hang ? { hang: true } : { out: jsonl("anthropic", "a") }) : authJson(a)), { testsPerHour: 3 });
  const models = list("anthropic/a");
  const code = async (ref = "anthropic/a") => { const r = await h.check.test(ref, models); return r.ok ? r.result : r.code; };
  assert.equal(await code("anthropic/b"), "model");
  assert.equal(await h.check.test("anthropic/a", undefined).then((r) => (r as { code: string }).code), "model", "no list, no call");
  assert.equal(h.calls.length, 0);
  hang = true;
  const first = code();
  await new Promise((r) => setImmediate(r));
  assert.equal(await code(), "busy");
  assert.equal(await first, "no_answer");
  hang = false;
  h.clock.t += 9_000;
  assert.equal(await code(), "limit");
  h.clock.t += 2_000;
  assert.equal(await code(), "answered");
  h.clock.t += 20_000;
  assert.equal(await code(), "answered");
  h.clock.t += 20_000;
  assert.equal(await code(), "limit", "the hourly cap");
  h.clock.t += 3_600_000;
  assert.equal(await code(), "answered");
  h.done();
});

test("[w99197bf0-sec-r P2-4] the auth-check limit of 4 applies to the whole server, not per message", async () => {
  const home = mkdtempSync(join(tmpdir(), "setupprov-"));
  const work = join(home, "work");
  let active = 0;
  let peak = 0;
  let calls = 0;
  const spawn = ((_command: string, args: readonly string[], _o: any) => {
    calls += 1;
    active += 1;
    peak = Math.max(peak, active);
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.kill = () => { child.emit("close", null); return true; };
    const id = args[args.indexOf("--provider") + 1] ?? "x";
    // stay open long enough that two concurrent setup.auth messages overlap
    setTimeout(() => {
      child.stdout.write(`{"status":"not_ready","provider":"${id}","reason":"provider_not_found"}\\n`);
      setTimeout(() => { active -= 1; child.emit("close", 1); }, 15);
    }, 5);
    return child;
  }) as any;
  const check = createProviderCheck({
    systemdRunBin: "/usr/bin/systemd-run", sessionPath: "/opt/pi/bin:/usr/bin", home, workDir: work,
    env: { HOME: home, PATH: "/bin", XDG_RUNTIME_DIR: "/run/user/1" },
    spawn, now: () => 1_000_000, testDeadlineMs: 500, authDeadlineMs: 500,
  });
  try {
    const a = Array.from({ length: 6 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 6 }, (_, i) => `b${i}`);
    await Promise.all([check.rows(a, undefined, []), check.rows(b, undefined, [])]);
    assert.equal(calls, 12);
    assert.ok(peak <= 4, `at most 4 auth checks run at once across the server (peak ${peak})`);
    assert.equal(peak, 4, "the limit is reached when there is work");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
