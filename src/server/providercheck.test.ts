// [w99197bf0-b4] provider status and the one test call: a fake `pi` behind a fake spawn, never a real one.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { parseSetupAuthAnswer } from "../shared/setup.ts";
import { TEST_MARK_OLD_MS, TEST_WORDS, validTestMark } from "../shared/providers.ts";
import relaycheckExt from "./relaycheck-ext.ts";
import type { ModelList } from "../shared/models.ts";
import { createProviderCheck, readProviderMarks, RELAYCHECK_EXT, SETUP_TOOL_PROMPT, type ProviderCheckOpts } from "./providercheck.ts";
import { parseModelList } from "../shared/models.ts";
const parseModelListForTest = (models: { p: string; id: string; name: string; ctx?: number; reasoning?: true; image?: true }[], providers: { p: string; name: string; n: number }[]) => {
  const list = parseModelList({ providers, models });
  if (list === undefined) throw new Error("bad test model list");
  return list;
};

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
  const opts: ProviderCheckOpts = {
    systemdRunBin: "/usr/bin/systemd-run", sessionPath: "/opt/pi/bin:/usr/bin", home, workDir: work,
    env: { HOME: home, PATH: "/bin", XDG_RUNTIME_DIR: "/run/user/1", SECRET_TOKEN: "nope", HERDR_SESSION: "x" },
    spawn, now: () => clock.t, testDeadlineMs: 80, authDeadlineMs: 80, ...over,
  };
  const check = createProviderCheck(opts);
  return { home, work, calls, clock, check, again: () => createProviderCheck(opts), done: () => rmSync(home, { recursive: true, force: true }) };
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
  assert.equal(c.env.PI_OFFLINE, "1", "no pi.dev startup requests");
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
  assert.deepEqual(r, { ok: true, word: "ok", result: "answered", ms: 0 });
  assert.ok(!JSON.stringify(r).includes("SECRET"));
  const c = h.calls.find((x) => x.args.includes("--mode"))!;
  assert.deepEqual(c.args.slice(c.args.indexOf("--") + 1), [
    "pi", "--mode", "json", "--no-session", "--no-tools", "--no-skills", "--no-context-files", "--no-mcp", "--approve", "--no-extensions", "--provider", "anthropic", "--model", "a", "Reply with the single word OK.",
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

test("[w99197bf0-b4/lc130-p1] an extension provider is loaded by its package folder; an unknown extension runs the reply test with extensions loaded", async () => {
  const h = harness((a) => {
    if (!a.includes("--mode")) return authJson(a);
    const m = a[a.indexOf("--model") + 1] ?? "";
    const p = a[a.indexOf("--provider") + 1] ?? "";
    return { out: jsonl(p, m) };
  });
  const dir = join(h.home, ".pi", "agent", "npm", "node_modules", "pi-ollama-cloud");
  mkdirSync(dir, { recursive: true });
  assert.equal((await h.check.test("ollama-cloud/m", list("ollama-cloud/m")) as { result: string }).result, "answered");
  const a = h.calls.at(-1)!.args;
  assert.deepEqual(a.slice(a.indexOf("--no-extensions"), a.indexOf("--provider")), ["--no-extensions", "-e", dir]);
  assert.deepEqual(a.slice(a.indexOf("--provider"), a.indexOf("Reply with the single word OK.")), ["--provider", "ollama-cloud", "--model", "m"]);
  h.clock.t += 20_000;
  const r = await h.check.test("LocalAI/x", list("LocalAI/x"));
  assert.equal((r as { result: string }).result, "answered", "unknown extension: reply test ran with extensions loaded");
  const ua = h.calls.at(-1)!.args;
  assert.equal(ua.includes("--no-extensions"), false, "user/extension providers are loaded for the reply test");
  assert.equal(ua.includes("relaycheck-ext.ts"), false, "the tool file is not loaded by a reply test");
  assert.deepEqual(ua.slice(ua.indexOf("--provider"), ua.indexOf("Reply with the single word OK.")), ["--provider", "LocalAI", "--model", "x"]);
  h.clock.t += 20_000;
  const tr = await h.check.test("LocalAI/x", list("LocalAI/x"), "tools");
  assert.equal((tr as { code: string }).code, "model", "tool support is not verified for an unknown extension provider");
  assert.equal(tr.ok ? "called" : tr.why, "tool support is not verified for this provider");
  assert.equal(h.calls.filter((c) => c.args.includes("--mode")).length, 2, "the tool refusal made no call");
  h.done();
});

test("[w99197bf0-b4] failed, another model answered, an error reply: never 'answered'; no reply in time: no_answer and killed", async () => {
  let out: Answer = { out: jsonl("anthropic", "other") };
  const h = harness((a) => (a.includes("--mode") ? out : authJson(a)));
  const run = async () => { h.clock.t += 20_000; return await h.check.test("anthropic/a", list("anthropic/a")); };
  assert.deepEqual(await run(), { ok: true, word: "failed", result: "failed" });
  out = { out: jsonl("anthropic", "a", { stopReason: "error", errorMessage: "401 SECRET" }), exit: 1 };
  assert.deepEqual(await run(), { ok: true, word: "login", result: "failed" });
  out = { out: "", exit: 1 };
  assert.deepEqual(await run(), { ok: true, word: "failed", result: "failed" });
  out = { hang: true };
  assert.deepEqual(await run(), { ok: true, word: "no_answer", result: "no_answer" });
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

// --- [lc130-p1] ProviderView rows, fixed words, tool check, extension reply, models.json ------

// [lc130-s1b] pi 1.12.0 emits tool results with role "toolResult" and isError
// (pi-agent-core/dist/agent-loop.js:656-673: createToolResultMessage/emitToolResultMessage).
const toolJsonl = (provider: string, model: string, o: { call?: boolean; word?: string; final?: string; bash?: boolean; error?: string; stop?: string; role?: string; toolError?: boolean } = {}): string => {
  const lines: unknown[] = [{ type: "session", version: 3 }];
  const word = o.word ?? "maple";
  if (o.error !== undefined) {
    lines.push({ type: "message_end", message: { role: "assistant", provider, model, stopReason: "error", errorMessage: o.error, content: [{ type: "text", text: "failed" }] } });
    lines.push({ type: "agent_end", messages: [], willRetry: false });
    return lines.map((e) => JSON.stringify(e)).join("\n") + "\n";
  }
  if (o.call !== false) {
    const tool = o.bash === true ? "bash" : "relay_check";
    lines.push({ type: "tool_execution_start", toolCallId: "tc-1", toolName: tool, args: {} });
    lines.push({ type: "message_end", message: { role: "assistant", provider, model, stopReason: "toolUse", content: [{ type: "toolCall", id: "tc-1", name: tool, arguments: {} }] } });
    if (o.bash !== true) {
      lines.push({ type: "message_end", message: { role: o.role ?? "toolResult", toolCallId: "tc-1", toolName: "relay_check", content: [{ type: "text", text: word }], details: {}, isError: o.toolError === true, timestamp: 1_700_000_000_000 } });
      lines.push({ type: "tool_execution_end", toolCallId: "tc-1", toolName: "relay_check", isError: o.toolError === true, result: { content: [{ type: "text", text: word }] } });
    }
  }
  lines.push({ type: "message_end", message: { role: "assistant", provider, model, stopReason: o.stop ?? "stop", content: [{ type: "text", text: o.final ?? `The word is ${word}.` }] } });
  lines.push({ type: "agent_end", messages: [], willRetry: false });
  return lines.map((e) => JSON.stringify(e)).join("\n") + "\n";
};

test("[lc130-p1] rows are ProviderView from PROVIDER_FACTS: unknown pi name, extension/custom never signed in, env key hint without the key", async () => {
  const SENTINEL = "sk-SENTINEL-lc130-providerkey";
  const h = harness((a) => {
    const id = a[a.indexOf("--provider") + 1]!;
    if (id === "openai") return { out: `{"status":"not_ready","provider":"openai","reason":"credentials_not_configured"}\n`, exit: 1 };
    return authJson(a);
  }, { env: { HOME: "", PATH: "/bin", XDG_RUNTIME_DIR: "/run/user/1", OPENAI_API_KEY: SENTINEL, SECRET_TOKEN: "nope" } });
  h.calls.length = 0;
  const modelsDir = join(h.home, ".pi", "agent");
  mkdirSync(modelsDir, { recursive: true });
  // pi accepts comments in models.json; the custom provider is classified custom and never "signed in"
  writeFileSync(join(modelsDir, "models.json"), `{\n  // local server\n  "providers": { "lm": { "baseUrl": "http://127.0.0.1:1/v1", "api": "openai-completions", "apiKey": "${SENTINEL}", "models": [{ "id": "x" }] } }\n}\n`);
  const ml = parseModelListForTest([
    ...list("anthropic/a", "anthropic/b", "lm/x", "other-ext/m", "google/g", "claude-bridge/opus", "ollama-cloud/m").models,
  ], [
    { p: "anthropic", name: "Anthropic", n: 2 },
    { p: "claude-bridge", name: "Claude Code (claude-bridge)", n: 1 },
    { p: "ollama-cloud", name: "Ollama Cloud", n: 1 },
    { p: "lm", name: "Local lab", n: 1 },
    { p: "other-ext", name: "Other extension", n: 1 },
    { p: "google", name: "Google Gemini", n: 1 },
  ]);
  const rows = await h.check.rows(
    ["anthropic", "openai", "claude-bridge", "ollama-cloud", "lm", "relay-abc", "other-ext", "google"],
    ml, [], { extensions: ["other-ext"], modelsProblem: true },
  );
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual([by.anthropic!.kind, by.anthropic!.owner, by.anthropic!.login, by.anthropic!.status, by.anthropic!.listed], ["builtin", "pi", "subscription", "signed_in", 2]);
  assert.deepEqual([by.openai!.kind, by.openai!.login, by.openai!.status, by.openai!.envKey], ["builtin", "none", "not_signed_in", true]);
  assert.deepEqual([by["claude-bridge"]!.kind, by["claude-bridge"]!.login, by["claude-bridge"]!.status, by["claude-bridge"]!.signInProgram], ["extension", "none", "models_available", "claude"]);
  assert.equal(by["claude-bridge"]!.status === "signed_in", false, "an extension never reads signed in");
  assert.deepEqual([by["ollama-cloud"]!.kind, by["ollama-cloud"]!.login, by["ollama-cloud"]!.status], ["extension", "unknown", "models_available"]);
  assert.deepEqual([by.lm!.kind, by.lm!.login, by.lm!.status, by.lm!.listed], ["custom", "key", "models_available", 1]);
  assert.notEqual(by.lm!.status, "signed_in", "a dummy-key custom provider never reads signed in");
  assert.deepEqual([by["relay-abc"]!.kind, by["relay-abc"]!.owner, by["relay-abc"]!.login], ["endpoint", "relay", "unknown"]);
  assert.deepEqual([by["other-ext"]!.kind, by["other-ext"]!.login], ["extension", "unknown"]);
  assert.deepEqual([by.google!.name, by.google!.kind, by.google!.status], ["Google Gemini", "builtin", "signed_in"]);
  assert.equal(JSON.stringify(rows).includes(SENTINEL), false, "the key value never appears in a row");
  assert.ok(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: rows, problem: "models_json" })) !== undefined);
  assert.ok(rows.every((r) => r.reply === undefined && r.tools === undefined));
  // no child ever received the environment key (childEnv strips every *_API_KEY)
  assert.ok(h.calls.every((c) => c.env.OPENAI_API_KEY === undefined && !JSON.stringify(c.env).includes(SENTINEL)));
  h.done();
});

test("[lc130-b2] a built-in provider whose models.json entry sets baseUrl is flagged; plain built-ins and custom providers are not", async () => {
  const h = harness(authJson);
  const modelsDir = join(h.home, ".pi", "agent");
  mkdirSync(modelsDir, { recursive: true });
  writeFileSync(join(modelsDir, "models.json"), JSON.stringify({ providers: {
    openai: { baseUrl: "http://127.0.0.1:9/v1", models: [] },
    google: { models: [] },
    lm: { baseUrl: "http://127.0.0.1:1/v1", models: [] },
  } }));
  const rows = await h.check.rows(["openai", "google", "lm"], list("lm/x"), []);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.openai!.ownBaseUrl, true, "models.json sends this built-in provider to its own baseUrl");
  assert.equal(Object.hasOwn(by.google!, "ownBaseUrl"), false, "a models.json entry without baseUrl is not flagged");
  assert.equal(by.lm!.kind, "custom");
  assert.equal(Object.hasOwn(by.lm!, "ownBaseUrl"), false, "custom providers are not built-in rows");
  h.done();
});

test("[lc130-b3] a baseUrl on a single model marks the built-in provider as having its own address", async () => {
  const h = harness(authJson);
  const modelsDir = join(h.home, ".pi", "agent");
  mkdirSync(modelsDir, { recursive: true });
  writeFileSync(join(modelsDir, "models.json"), JSON.stringify({ providers: {
    openai: { models: [{ id: "gpt-a" }, { id: "gpt-b", baseUrl: "http://127.0.0.1:9/v1" }] },
    anthropic: { models: [{ id: "claude", baseUrl: "   " }] },
    google: { models: [{ id: "gemini" }] },
  } }));
  const rows = await h.check.rows(["openai", "anthropic", "google"], list("openai/gpt-a", "anthropic/claude", "google/gemini"), []);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.openai!.ownBaseUrl, true, "one model's baseUrl is enough");
  assert.equal(Object.hasOwn(by.anthropic!, "ownBaseUrl"), false, "a blank baseUrl does not count");
  assert.equal(Object.hasOwn(by.google!, "ownBaseUrl"), false, "no baseUrl anywhere");
  h.done();
});

test("[lc130-b5] a test started before clearMarks does not write its mark afterwards", async () => {
  let clearOnSpawn = true;
  let check!: ReturnType<typeof harness>["check"];
  const h = harness((a) => {
    if (!a.includes("--mode")) return authJson(a);
    if (clearOnSpawn) { clearOnSpawn = false; check.clearMarks("anthropic"); }
    return { out: jsonl("anthropic", "a"), hang: true };
  });
  check = h.check;
  const file = join(h.home, ".config", "herdr-webui", "provider-marks.json");
  const first = await check.test("anthropic/a", list("anthropic/a"));
  assert.equal(first.ok, true);
  assert.equal(check.lastTest("anthropic"), undefined, "the old test's result is not shown for the new key");
  assert.equal(existsSync(file), false, "no mark was saved for the cleared provider");
  // a later test after the save writes its mark normally
  h.clock.t += 20_000;
  const second = await check.test("anthropic/a", list("anthropic/a"));
  assert.equal(second.ok, true);
  assert.equal(check.lastTest("anthropic")?.result, "answered");
  assert.equal(readProviderMarks(file).get("anthropic")?.reply?.word, "ok");
  assert.equal(readProviderMarks(file).get("anthropic")?.reply?.model, "anthropic/a");
  h.done();
});

test("[lc130-b3] clearMarks drops both reply and tools marks for one provider and persists it", () => {
  const h = harness(authJson);
  const file = join(h.home, ".config", "herdr-webui", "provider-marks.json");
  mkdirSync(join(h.home, ".config", "herdr-webui"), { recursive: true });
  const seed = {
    v: 1,
    marks: {
      anthropic: {
        reply: { model: "anthropic/a", word: "ok", at: 1_700_000_000_000 },
        tools: { model: "anthropic/a", word: "ok", at: 1_700_000_010_000 },
      },
      google: { reply: { model: "google/g", word: "login", at: 1_700_000_005_000 } },
    },
  };
  writeFileSync(file, JSON.stringify(seed) + "\n", { mode: 0o600 }); chmodSync(file, 0o600);
  const check = h.again();
  assert.equal(check.lastTest("anthropic")?.model, "anthropic/a");
  assert.deepEqual(readProviderMarks(file).get("anthropic")?.reply, seed.marks.anthropic.reply);
  check.clearMarks("anthropic");
  assert.equal(check.lastTest("anthropic"), undefined, "the in-memory last test is gone");
  assert.equal(readProviderMarks(file).get("anthropic"), undefined, "both saved marks are gone");
  assert.deepEqual(readProviderMarks(file).get("google")?.reply, seed.marks.google.reply, "other providers keep their marks");
  const saved = JSON.parse(readFileSync(file, "utf8")) as { marks: Record<string, unknown> };
  assert.deepEqual(Object.keys(saved.marks), ["google"]);
  const before = readFileSync(file, "utf8");
  check.clearMarks("missing");
  assert.equal(readFileSync(file, "utf8"), before, "clearing an unknown provider writes nothing");
  h.done();
});

test("[lc130-p1] stored login is not proven and confirmed test says login when expired; words from the fixed table; provider text and keys never kept", async () => {
  const SENTINEL = "sk-SENTINEL-lc130-providertext";
  let mode = "";
  const h = harness((a) => {
    if (!a.includes("--mode")) {
      const id = a[a.indexOf("--provider") + 1]!;
      if (id === "openai-codex") return { out: `{"status":"not_ready","provider":"openai-codex","reason":"token_expired"}\n`, exit: 1 };
      return authJson(a);
    }
    return { out: mode };
  });
  const ml = list("anthropic/a");
  const rows = await h.check.rows(["openai-codex"], ml, []);
  assert.equal(rows[0]!.login, "unknown");
  assert.equal(rows[0]!.status, "could_not_check");
  assert.notEqual(rows[0]!.status, "signed_in");
  const run = async (out: string, kind: "reply" | "tools" = "reply") => {
    h.clock.t += 20_000;
    mode = out;
    return await h.check.test("anthropic/a", ml, kind);
  };
  const cases: Array<[string, string]> = [
    [jsonl("anthropic", "a"), "ok"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "please login again (401)" }), "login"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "token_expired" }), "login"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "OAuth token expired" }), "login"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "model not found: nope" }), "model_missing"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "fetch failed: ECONNREFUSED 127.0.0.1" }), "offline"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "400 this model does not support tools" }), "no_tools"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "Error 429 Too Many Requests: rate limit exceeded" }), "rate_limited"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "You exceeded your current quota, please check your plan and billing details" }), "no_credit"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "You have hit your ChatGPT usage limit" }), "rate_limited"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "402 Payment Required: your credit balance is too low" }), "no_credit"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "No endpoints found that support tool use" }), "no_tools"],
    // [lc130-f4] pi 1.12.0's own texts for an unreachable server, a cut stream and Anthropic's unknown model
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "Connection error." }), "offline"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: "terminated: other side closed (UND_ERR_SOCKET)" }), "offline"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: '404 {"type":"error","error":{"type":"not_found_error","message":"model: a"}}' }), "model_missing"],
    [jsonl("anthropic", "a", { stopReason: "error", errorMessage: `unexpected ${SENTINEL}` }), "failed"],
  ];
  for (const [out, want] of cases) {
    const r = await run(out);
    assert.equal(r.ok && r.word, want, want);
    assert.equal(r.ok, true);
    assert.equal(JSON.stringify(r).includes(SENTINEL), false);
    assert.equal(JSON.stringify(r).includes("nope"), false, "no provider text in the outcome");
  }
  const lastRows = await h.check.rows(["anthropic"], ml, []);
  assert.equal(validTestMark(lastRows[0]!.reply) !== undefined, true, "the reply mark validates");
  assert.equal(lastRows[0]!.reply!.word, "failed", "only the fixed word is kept");
  assert.equal(JSON.stringify(lastRows).includes(SENTINEL), false);
  h.done();
});

test("[lc130-b1] test marks survive a restart with their date; the file is private, bounded and holds no secret", async () => {
  const SENTINEL = "sk-SENTINEL-lc130-marks";
  let out = toolJsonl("anthropic", "a");
  const h = harness((a) => (a.includes("--mode") ? { out } : authJson(a)));
  assert.equal(TEST_MARK_OLD_MS, 7 * 24 * 60 * 60 * 1000, "decision 8: marks read as old after 7 days");
  const ml = list("anthropic/a");
  h.clock.t = 1_700_000_000_000;
  const r1 = await h.check.test("anthropic/a", ml, "reply");
  assert.equal(r1.ok, true);
  h.clock.t += 20_000;
  out = jsonl("anthropic", "a", { stopReason: "error", errorMessage: `unexpected ${SENTINEL}` });
  const r2 = await h.check.test("anthropic/a", ml, "tools");
  assert.equal(r2.ok && r2.word, "failed");
  const file = join(h.home, ".config", "herdr-webui", "provider-marks.json");
  const st = statSync(file);
  assert.equal(st.mode & 0o777, 0o600, "the marks file is 0600");
  assert.ok(st.size <= 16 * 1024, "the marks file is bounded");
  const raw = readFileSync(file, "utf8");
  assert.equal(raw.includes(SENTINEL), false, "provider text is never stored");
  assert.equal(raw.includes("nope"), false, "an environment secret is never stored");
  const before = await h.check.rows(["anthropic"], ml, []);
  assert.equal(before[0]!.reply!.at, 1_700_000_000_000, "the mark keeps its date");
  assert.equal(before[0]!.tools!.at, 1_700_000_020_000);
  // a new process (fresh createProviderCheck over the same home) sees the same marks
  const restarted = h.again();
  const after = await restarted.rows(["anthropic"], ml, []);
  assert.deepEqual(after[0]!.reply, before[0]!.reply, "the reply mark survives a restart");
  assert.deepEqual(after[0]!.tools, before[0]!.tools, "the tools mark survives a restart");
  // a corrupt file is ignored, never crashes the check
  writeFileSync(file, "not json at all", { mode: 0o600 });
  const corrupt = await h.again().rows(["anthropic"], ml, []);
  assert.equal(corrupt[0]!.reply, undefined, "a corrupt file loses the marks safely");
  // a foreign-mode file is refused
  writeFileSync(file, JSON.stringify({ v: 1, marks: { anthropic: { reply: { model: "anthropic/a", word: "ok", at: 1 } } } }));
  chmodSync(file, 0o644);
  const loose = await h.again().rows(["anthropic"], ml, []);
  assert.equal(loose[0]!.reply, undefined, "a group/world-readable file is not trusted");
  // an oversized file (over 64 KiB) is refused by the bounded read, even when its JSON is valid
  writeFileSync(file, " ".repeat(70 * 1024) + JSON.stringify({ v: 1, marks: { anthropic: { reply: { model: "anthropic/a", word: "ok", at: 1 } } } }));
  chmodSync(file, 0o600);
  const big = await h.again().rows(["anthropic"], ml, []);
  assert.equal(big[0]!.reply, undefined, "an oversized marks file is ignored");
  h.done();
});

test("[lc130-p1] M16 tool check: only relay_check is offered, the call and its word must both happen; limits shared with reply", async () => {
  let out = toolJsonl("anthropic", "a");
  const h = harness((a) => (a.includes("--mode") ? { out } : authJson(a)));
  const ml = list("anthropic/a");
  const r = await h.check.test("anthropic/a", ml, "tools");
  assert.deepEqual(r, { ok: true, word: "ok", result: "answered", ms: 0 });
  const c = h.calls.find((x) => x.args.includes("--tools"))!;
  const argv = c.args.slice(c.args.indexOf("--") + 1);
  assert.deepEqual(argv, [
    "pi", "--mode", "json", "--no-session", "--no-skills", "--no-context-files", "--no-mcp", "--approve", "--no-extensions",
    "-e", RELAYCHECK_EXT, "--tools", "relay_check", "--provider", "anthropic", "--model", "a", SETUP_TOOL_PROMPT,
  ]);
  for (const forbidden of ["--no-tools", "bash", "edit", "write", "read", "mcp"]) assert.equal(argv.includes(forbidden), false, forbidden);
  assert.deepEqual(JSON.parse(c.settings!), { retry: { enabled: false, provider: { maxRetries: 0 } } });
  // shared limits: an immediate reply test is limited by the tool call
  assert.deepEqual(await h.check.test("anthropic/a", ml, "reply"), { ok: false, code: "limit" });
  h.clock.t += 20_000;
  // [lc130-s1b] a good reply without a tool call reads no_tools, not failed
  out = toolJsonl("anthropic", "a", { call: false, final: "The word is maple." });
  assert.equal(await h.check.test("anthropic/a", ml, "tools").then((x) => (x.ok ? x.word : x.code)), "no_tools");
  h.clock.t += 20_000;
  // old fake shape role "tool" is not a tool result in pi 1.12.0
  out = toolJsonl("anthropic", "a", { role: "tool" });
  assert.equal(await h.check.test("anthropic/a", ml, "tools").then((x) => (x.ok ? x.word : x.code)), "failed");
  h.clock.t += 20_000;
  // a tool result marked isError is not a usable word
  out = toolJsonl("anthropic", "a", { toolError: true });
  assert.equal(await h.check.test("anthropic/a", ml, "tools").then((x) => (x.ok ? x.word : x.code)), "failed");
  h.clock.t += 20_000;
  // asks for bash: nothing runs, not a pass
  out = toolJsonl("anthropic", "a", { bash: true, final: "done" });
  assert.equal(await h.check.test("anthropic/a", ml, "tools").then((x) => (x.ok ? x.word : x.code)), "failed");
  h.clock.t += 20_000;
  // tools rejected by the endpoint reads no_tools
  out = toolJsonl("anthropic", "a", { error: "400 provider says it does not support tools" });
  assert.equal(await h.check.test("anthropic/a", ml, "tools").then((x) => (x.ok ? x.word : x.code)), "no_tools");
  // reply and tools marks stay separate, each with a fixed word
  h.clock.t += 20_000;
  out = jsonl("anthropic", "a", { stopReason: "error", errorMessage: "login required" });
  assert.equal(await h.check.test("anthropic/a", ml, "reply").then((x) => (x.ok ? x.word : x.code)), "login");
  const rows = await h.check.rows(["anthropic"], ml, []);
  assert.deepEqual([rows[0]!.reply!.word, rows[0]!.tools!.word], ["login", "no_tools"]);
  h.done();
});

test("[lc130-s1b] unknown extension only for not_found; could_not_check refuses the test; the row says when extensions load", async () => {
  const h = harness((a) => {
    if (!a.includes("--mode")) {
      const id = a[a.indexOf("--provider") + 1]!;
      if (id === "LocalAI") return { out: `{"status":"not_ready","provider":"LocalAI","reason":"provider_not_found"}\n`, exit: 1 };
      if (id === "mystery") return { out: `{"status":"invalid","provider":"mystery","reason":"invalid_state"}\n`, exit: 2 };
      if (id === "hung") return { hang: true };
      return authJson(a);
    }
    const p = a[a.indexOf("--provider") + 1]!;
    const m = a[a.indexOf("--model") + 1]!;
    return { out: jsonl(p, m) };
  });
  const ml = list("LocalAI/x", "mystery/m", "hung/h");
  const rows = await h.check.rows(["LocalAI", "mystery", "hung"], ml, []);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.LocalAI!.loadsExtensions, true, "a not_found provider loads the installed extensions for the reply test");
  assert.notEqual(by.mystery!.loadsExtensions, true, "could_not_check does not claim to load extensions");
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: rows })) !== undefined, true, "the row field is on the wire");
  const legacy = { id: "LocalAI", name: "LocalAI", kind: "extension", status: "models_available", models: ["LocalAI/x"], test: "not_tested" };
  assert.equal(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: [{ ...legacy, loadsExtensions: false }] })), undefined, "only true is accepted");
  // unknown extension reply runs with extensions loaded and passes
  const ok = await h.check.test("LocalAI/x", ml);
  assert.equal(ok.ok && ok.word, "ok");
  assert.equal(h.calls.at(-1)!.args.includes("--no-extensions"), false);
  // could_not_check (invalid answer / timeout) refuses with a fixed reason and spawns no test
  for (const ref of ["mystery/m", "hung/h"]) {
    h.clock.t += 20_000;
    const before = h.calls.filter((c) => c.args.includes("--mode")).length;
    const r = await h.check.test(ref, ml);
    assert.equal(r.ok, false, ref);
    assert.equal(!r.ok && r.code, "model", ref);
    assert.equal(!r.ok && r.why, "could not check this provider", ref);
    assert.equal(h.calls.filter((c) => c.args.includes("--mode")).length, before, `${ref}: no paid test`);
  }
  h.done();
});

test("[lc130-s1b] tool run ends after the third assistant message", async () => {
  // A fake that always calls the tool, written in chunks: the child must be killed on the third
  // assistant message, before a fourth round can be written or requested.
  let assistantWrites = 0;
  let killed = false;
  let alive = true;
  const spawn = ((_command: string, _args: readonly string[], _o: any) => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.kill = () => { killed = true; alive = false; child.emit("close", null); return true; };
    let i = 0;
    const next = (): void => {
      if (!alive || i >= 5) { if (alive) { alive = false; child.emit("close", null); } return; }
      i += 1;
      const id = `tc-${i}`;
      child.stdout.write(JSON.stringify({ type: "tool_execution_start", toolCallId: id, toolName: "relay_check", args: {} }) + "\n");
      assistantWrites += 1;
      child.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", provider: "anthropic", model: "a", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "relay_check", arguments: {} }] } }) + "\n");
      if (!alive) return;
      child.stdout.write(JSON.stringify({ type: "message_end", message: { role: "toolResult", toolCallId: id, toolName: "relay_check", content: [{ type: "text", text: "maple" }], details: {}, isError: false, timestamp: 1 } }) + "\n");
      if (!alive) return;
      setImmediate(next);
    };
    setImmediate(next);
    return child;
  }) as any;
  const h = harness(authJson, { spawn });
  const r = await h.check.test("anthropic/a", list("anthropic/a"), "tools");
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.word, "failed");
  assert.equal(killed, true, "the run was stopped after the third assistant message");
  assert.equal(assistantWrites, 3, "no fourth assistant round was written or paid for");
  h.done();
});

test("[lc130-s1b] a provider with 100 models whose last one is pi's default keeps the default in the row", async () => {
  const h = harness(authJson);
  const ids = Array.from({ length: 100 }, (_, i) => `openai/m${i}`);
  const ml: ModelList = {
    providers: [{ p: "openai", name: "openai", n: 100 }],
    models: ids.map((r) => ({ p: "openai", id: r.slice(7), name: r })),
    default: { p: "openai", id: "m99" },
  };
  const d = ml.default!;
  const rows = await h.check.rows(["openai"], ml, [`${d.p}/${d.id}`]);
  assert.equal(rows[0]!.models[0], "openai/m99", "the preferred default is kept first even when the row is cut");
  assert.ok(parseSetupAuthAnswer(JSON.stringify({ t: "setup.auth", providers: rows })) !== undefined);
  h.done();
});

test("[lc130-s1d] every setup test child gets CLAUDE_CODE_SAFE_MODE=1 (reply and tool)", async () => {
  const h = harness((a) => {
    if (!a.includes("--mode")) return authJson(a);
    return { out: a.includes("--tools") ? toolJsonl("anthropic", "a") : jsonl("anthropic", "a") };
  });
  const ml = list("anthropic/a");
  const r = await h.check.test("anthropic/a", ml);
  assert.equal(r.ok && r.word, "ok");
  const reply = h.calls.filter((c) => c.args.includes("--mode")).at(-1)!;
  assert.equal(reply.env.CLAUDE_CODE_SAFE_MODE, "1", "the reply test child keeps user hooks, plugins and MCP out");
  h.clock.t += 20_000;
  const t = await h.check.test("anthropic/a", ml, "tools");
  assert.equal(t.ok && t.word, "ok");
  const tools = h.calls.filter((c) => c.args.includes("--mode")).at(-1)!;
  assert.equal(tools.env.CLAUDE_CODE_SAFE_MODE, "1", "the tool test child keeps user hooks, plugins and MCP out");
  assert.equal(tools.env.SECRET_TOKEN, undefined, "the environment is still filtered");
  h.done();
});

test("[lc130-p1] relaycheck-ext registers one harmless tool that returns a word from its list", async () => {
  const tools: Array<{ name?: string; parameters?: unknown; execute?: () => Promise<{ content: Array<{ text?: string }> }> }> = [];
  relaycheckExt({ registerTool: (t) => { tools.push(t as (typeof tools)[number]); } });
  assert.equal(tools.length, 1);
  const tool = tools[0]!;
  assert.equal(tool.name, "relay_check");
  assert.deepEqual(tool.parameters, { type: "object", properties: {}, additionalProperties: false });
  const res = await tool.execute!();
  const word = res.content[0]?.text ?? "";
  assert.match(word, /^[a-z]{4,10}$/);
  assert.ok(TEST_WORDS.includes("ok"));
});
