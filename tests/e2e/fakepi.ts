// Shared fake `pi` fixture for lc130 e2e: a temp-HOME executable stub with several providers, auth states,
// slash/tag model ids, `--provider`/`--model` handling, jsonl test/tool replies, model-probe output, `pi install`,
// a key-free argv log and an optional fake systemd-run/login program. Never calls a provider or reads `~/.pi`.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import type { ModelList, ModelRow, ProviderRow } from "../../src/shared/models.ts";

export type FakePiAuth =
  | "ready" | "not_signed_in" | "credentials_not_configured" | "provider_not_found"
  | "invalid" | "expired" | "hang" | "junk";
export type FakePiCredential = "existing" | "api_key" | "local" | "none";
export type FakePiReply = "ok" | "error" | "aborted" | "wrong_model" | "login" | "hang" | "junk";
export type FakePiToolReply = "ok" | "no_tools" | "fail" | "hang" | "junk";
export type FakePiProbe = "ok" | "fail" | "junk" | "hang";

export interface FakePiModel {
  id: string;
  name?: string;
  ctx?: number;
  reasoning?: true;
  image?: true;
}

export interface FakePiProvider {
  id: string;
  name?: string;
  kind?: "builtin" | "extension" | "custom";
  auth?: FakePiAuth;
  credential?: FakePiCredential;
  /** appear in the model probe (default: extension or auth ready) */
  listed?: boolean;
  models?: readonly FakePiModel[];
  /** extension package folder under ~/.pi/agent/npm/node_modules */
  packageName?: string;
  packageVersion?: string;
  /** create the package folder now (default true for extension with packageName) */
  installed?: boolean;
  reply?: FakePiReply;
  replyText?: string;
  toolReply?: FakePiToolReply;
  toolWord?: string;
}

export interface FakePiState {
  providers: FakePiProvider[];
  defaultModel?: { p: string; id: string } | null;
  probe?: FakePiProbe;
}

export interface FakePiOptions {
  /** temp HOME (under os.tmpdir()); the state/log live in <home>/.fake-pi */
  home: string;
  /** where the executable `pi` is written (default <home>/.fake-pi/bin) */
  binDir?: string;
  providers?: readonly FakePiProvider[];
  defaultModel?: { p: string; id: string } | null;
  probe?: FakePiProbe;
  /** false: no `pi` binary (Monitor only mode) */
  installed?: boolean;
  /** create a fake login program of this name (e.g. "claude") in binDir */
  loginProgram?: string | false;
  /** write a fake systemd-run that runs the command after `--` (default true) */
  systemdRun?: boolean;
}

export interface FakePiLogEntry {
  argv: string[];
  at: number;
  cwd: string;
  kind?: "call" | "input";
  line?: string;
}

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Anthropic", openai: "OpenAI", "openai-codex": "OpenAI Codex", openrouter: "OpenRouter",
  "claude-bridge": "Claude Code (claude-bridge)", "ollama-cloud": "Ollama Cloud", local: "Local",
};

export const FAKE_PI_DEFAULT_PROVIDERS: readonly FakePiProvider[] = [
  {
    id: "anthropic", kind: "builtin", auth: "ready", credential: "existing",
    models: [{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", ctx: 1_000_000, reasoning: true, image: true }],
  },
  {
    id: "openai", kind: "builtin", auth: "not_signed_in", credential: "none",
    models: [{ id: "gpt-5.2", name: "GPT 5.2", ctx: 400_000, reasoning: true }],
  },
  {
    id: "openai-codex", kind: "builtin", auth: "expired", credential: "existing",
    models: [{ id: "gpt-5.2-codex", name: "GPT 5.2 Codex", ctx: 400_000, reasoning: true }],
  },
  {
    id: "openrouter", kind: "builtin", auth: "ready", credential: "api_key",
    models: [
      { id: "anthropic/claude-opus-5-5:high", name: "Claude Opus 5.5 (high)", ctx: 200_000, reasoning: true },
      { id: "qwen/qwen3-coder:32b", name: "Qwen3 Coder 32B", ctx: 131_072 },
    ],
  },
  {
    id: "claude-bridge", kind: "extension", auth: "provider_not_found", credential: "existing",
    packageName: "pi-claude-bridge", packageVersion: "0.13.2",
    models: [{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", ctx: 1_000_000, reasoning: true, image: true }],
  },
  {
    id: "ollama-cloud", kind: "extension", auth: "provider_not_found", credential: "api_key",
    packageName: "pi-ollama-cloud", packageVersion: "0.2.0",
    models: [{ id: "deepseek-v4.1-flash:1214", name: "DeepSeek V4.1 Flash", ctx: 131_072, reasoning: true }],
  },
  {
    id: "local", kind: "custom", auth: "ready", credential: "local",
    models: [
      { id: "qwen2.5-coder:32b", name: "Qwen2.5 Coder 32B", ctx: 131_072 },
      { id: "meta-llama/llama-4:17b", name: "Llama 4 17B", ctx: 131_072 },
    ],
  },
];

const cloneProviders = (ps: readonly FakePiProvider[]): FakePiProvider[] => ps.map((p) => ({ ...p, models: (p.models ?? []).map((m) => ({ ...m })) }));

function isListed(p: FakePiProvider): boolean {
  if (p.listed !== undefined) return p.listed;
  if (p.kind === "extension") return true;
  return (p.auth ?? "not_signed_in") === "ready";
}

/** The model list the fake pi probe prints; exported so tests can compare the real probe output with it. */
export function fakePiModelList(state: FakePiState): ModelList {
  const providers: ProviderRow[] = [];
  const models: ModelRow[] = [];
  for (const p of state.providers) {
    if (!isListed(p)) continue;
    const rows: ModelRow[] = [];
    for (const m of p.models ?? []) {
      const row: ModelRow = {
        p: p.id, id: m.id, name: m.name ?? m.id,
        ...(m.ctx !== undefined ? { ctx: m.ctx } : {}),
        ...(m.reasoning === true ? { reasoning: true } : {}),
        ...(m.image === true ? { image: true } : {}),
      };
      rows.push(row);
    }
    if (rows.length === 0) continue;
    providers.push({ p: p.id, name: p.name ?? PROVIDER_NAMES[p.id] ?? p.id, n: rows.length });
    models.push(...rows);
  }
  return {
    ...(state.defaultModel ? { default: { p: state.defaultModel.p, id: state.defaultModel.id } } : {}),
    providers,
    models,
  };
}

export interface FakePi {
  readonly home: string;
  readonly binDir: string;
  readonly bin: string;
  readonly systemdRunBin: string;
  readonly configPath: string;
  readonly logPath: string;
  readonly loginProgramPath?: string;
  readonly installed: boolean;
  modelsList(): ModelList;
  state(): FakePiState;
  configure(next: Partial<FakePiState>): void;
  setProvider(id: string, patch: Partial<FakePiProvider>): void;
  install(): void;
  remove(): void;
  log(): FakePiLogEntry[];
  clearLog(): void;
  cleanup(): void;
}

function guardTemp(p: string, what: string): void {
  const realHome = resolve(userInfo().homedir);
  const r = resolve(p);
  if (r === realHome || !r.startsWith(resolve(tmpdir()) + sep)) throw new Error(`fakepi: ${what} must be under the temp dir (${r})`);
}

const STUB = String.raw`
const fs = require("node:fs");
const path = require("node:path");

const home = process.env.HOME;
if (!home) { process.stderr.write("fake-pi: HOME is not set\n"); process.exit(1); }
const stateDir = path.join(home, ".fake-pi");
const statePath = path.join(stateDir, "state.json");
const logPath = path.join(stateDir, "log.jsonl");
const rawArgv = process.argv.slice(2);

const SENSITIVE = new Set(["--key", "--token", "--password", "--api-key", "--apikey", "--secret"]);
const redact = (s) => s.replace(/sk-[A-Za-z0-9._-]+/g, "sk-***");
const safeArgv = [];
let prev = "";
for (const a of rawArgv) {
  let out = a;
  if (SENSITIVE.has(prev)) out = "***";
  else if (/^--(?:key|token|password|api-key|apikey|secret)(?:=|$)/.test(a)) {
    out = a.includes("=") ? a.slice(0, a.indexOf("=") + 1) + "***" : a;
  } else out = redact(a);
  safeArgv.push(out);
  prev = a;
}
const log = (entry) => {
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(logPath, JSON.stringify({ at: Date.now(), cwd: process.cwd(), ...entry }) + "\n", { mode: 0o600 });
  } catch (_) { /* logging never breaks the stub */ }
};
log({ kind: "call", argv: safeArgv });

let state;
try { state = JSON.parse(fs.readFileSync(statePath, "utf8")); }
catch (_) { process.stderr.write("fake-pi: cannot read state\n"); process.exit(1); }
const providers = Array.isArray(state.providers) ? state.providers : [];
const flag = (name) => {
  for (let i = 0; i < rawArgv.length; i++) {
    if (rawArgv[i] === name && i + 1 < rawArgv.length) return rawArgv[i + 1];
    if (rawArgv[i].startsWith(name + "=")) return rawArgv[i].slice(name.length + 1);
  }
  return undefined;
};
const has = (name) => rawArgv.includes(name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");

const NAMES = {
  anthropic: "Anthropic", openai: "OpenAI", "openai-codex": "OpenAI Codex", openrouter: "OpenRouter",
  "claude-bridge": "Claude Code (claude-bridge)", "ollama-cloud": "Ollama Cloud", local: "Local",
};
const listed = (p) => p.listed !== undefined ? p.listed : (p.kind === "extension" ? true : (p.auth || "not_signed_in") === "ready");
const modelList = () => {
  const ps = [], ms = [];
  for (const p of providers) {
    if (!listed(p)) continue;
    const rows = (Array.isArray(p.models) ? p.models : []).map((m) => ({
      p: p.id, id: m.id, name: m.name || m.id,
      ...(m.ctx !== undefined ? { ctx: m.ctx } : {}),
      ...(m.reasoning === true ? { reasoning: true } : {}),
      ...(m.image === true ? { image: true } : {}),
    }));
    if (rows.length === 0) continue;
    ps.push({ p: p.id, name: p.name || NAMES[p.id] || p.id, n: rows.length });
    ms.push(...rows);
  }
  return { ...(state.defaultModel ? { default: state.defaultModel } : {}), providers: ps, models: ms };
};

(async () => {
  if (has("--version")) { process.stdout.write("1.12.0\n"); return; }
  if (rawArgv[0] === "auth") {
    const cmd = rawArgv[1];
    const id = flag("--provider") || "";
    if (cmd === "login") {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) { process.exitCode = 2; return; }
      const dir = path.join(stateDir, "credentials");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ provider: id, saved: true }) + "\n", { mode: 0o600 });
      return;
    }
    if (cmd === "check") {
      const p = providers.find((x) => x.id === id);
      const auth = p ? (p.auth || (p.kind === "extension" ? "provider_not_found" : "not_signed_in")) : "provider_not_found";
      if (auth === "hang") { await sleep(60000); return; }
      if (auth === "junk" || auth === "could_not_check") { process.stdout.write("boom\n"); process.exitCode = 1; return; }
      if (auth === "ready") {
        const authType = p.credential === "api_key" ? "api_key" : p.credential === "existing" ? "oauth" : "none";
        process.stdout.write(JSON.stringify({ status: "ready", provider: id, authType }) + "\n");
        return;
      }
      if (auth === "invalid") { process.stdout.write(JSON.stringify({ status: "invalid", provider: id, reason: "invalid_state" }) + "\n"); process.exitCode = 2; return; }
      if (auth === "expired") { process.stdout.write(JSON.stringify({ status: "not_ready", provider: id, reason: "token_expired" }) + "\n"); process.exitCode = 1; return; }
      if (auth === "provider_not_found") { process.stdout.write(JSON.stringify({ status: "not_ready", provider: id, reason: "provider_not_found" }) + "\n"); process.exitCode = 1; return; }
      process.stdout.write(JSON.stringify({ status: "not_ready", provider: id, reason: "credentials_not_configured" }) + "\n");
      process.exitCode = 1;
      return;
    }
    process.exitCode = 1;
    return;
  }
  if (rawArgv[0] === "install") {
    const spec = (rawArgv[1] || "").replace(/^npm:/, "");
    const at = spec.lastIndexOf("@");
    const name = at > 0 ? spec.slice(0, at) : spec;
    const ver = at > 0 ? spec.slice(at + 1) : "0.0.0";
    if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(name)) { process.exitCode = 1; return; }
    const d = path.join(home, ".pi", "agent", "npm", "node_modules", name);
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ name, version: ver }) + "\n", { mode: 0o600 });
    return;
  }
  if (flag("--mode") === "rpc" || rawArgv.some((a) => a.includes("modelprobe-ext.ts"))) {
    if (state.probe === "hang") { await sleep(60000); return; }
    if (state.probe === "fail") { process.stderr.write("fake-pi: probe failed\n"); process.exitCode = 1; return; }
    if (state.probe === "junk") { process.stdout.write("junk\n"); return; }
    process.stdout.write("HERDR-MODELS " + JSON.stringify(modelList()) + "\n");
    return;
  }
  if (flag("--mode") === "json") {
    const pf = flag("--provider");
    let modelId = flag("--model") || "";
    let providerId = pf;
    if (providerId === undefined) {
      const slash = modelId.indexOf("/");
      if (slash > 0) { providerId = modelId.slice(0, slash); modelId = modelId.slice(slash + 1); }
      else providerId = "";
    }
    const p = providers.find((x) => x.id === providerId) || {};
    const toolCheck = rawArgv.some((a) => a === "relay_check" || /relaycheck/i.test(a));
    const reply = p.reply || "ok";
    const toolReply = p.toolReply || (p.tools === false ? "no_tools" : "ok");
    if (reply === "hang" || (toolCheck && toolReply === "hang")) { await sleep(60000); return; }
    if (reply === "junk" || (toolCheck && toolReply === "junk")) { process.stdout.write("not json\n"); return; }
    emit({ type: "session", version: 3 });
    if (toolCheck) {
      if (toolReply === "no_tools") {
        emit({ type: "message_end", message: { role: "assistant", provider: providerId, model: modelId, stopReason: "stop", content: [{ type: "text", text: "OK" }] } });
        emit({ type: "agent_end", messages: [], willRetry: false });
        return;
      }
      if (toolReply === "fail") {
        emit({ type: "message_end", message: { role: "assistant", provider: providerId, model: modelId, stopReason: "error", errorMessage: "tool call failed", content: [{ type: "text", text: "failed" }] } });
        emit({ type: "agent_end", messages: [], willRetry: false });
        return;
      }
      const word = p.toolWord || "maple";
      emit({ type: "tool_execution_start", toolCallId: "tc-relay-check", toolName: "relay_check", args: {} });
      emit({ type: "message_end", message: { role: "assistant", provider: providerId, model: modelId, stopReason: "toolUse", content: [{ type: "toolCall", id: "tc-relay-check", name: "relay_check", arguments: {} }] } });
      emit({ type: "message_end", message: { role: "toolResult", toolCallId: "tc-relay-check", toolName: "relay_check", content: [{ type: "text", text: word }], details: {}, isError: false, timestamp: Date.now() } });
      emit({ type: "tool_execution_end", toolCallId: "tc-relay-check", toolName: "relay_check", isError: false, result: { content: [{ type: "text", text: word }] } });
      emit({ type: "message_end", message: { role: "assistant", provider: providerId, model: modelId, stopReason: "stop", content: [{ type: "text", text: "The word is " + word + "." }] } });
      emit({ type: "agent_end", messages: [], willRetry: false });
      return;
    }
    const stopReason = reply === "error" || reply === "login" ? "error" : reply === "aborted" ? "aborted" : "stop";
    const outModel = reply === "wrong_model" ? "other-model" : modelId;
    const text = reply === "error" || reply === "login" ? "failed" : p.replyText || "OK";
    emit({ type: "message_end", message: { role: "assistant", provider: providerId, model: outModel, stopReason, ...(reply === "login" ? { errorMessage: "login required" } : {}), content: [{ type: "text", text }] } });
    emit({ type: "agent_end", messages: [], willRetry: false });
    return;
  }
  process.stdout.write("FAKE PI READY\n" + "─".repeat(30) + "\n\n" + "─".repeat(30) + "\n");
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    buf += d;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      log({ kind: "input", argv: safeArgv, line: redact(line) });
      process.stdout.write("STUB PI GOT: " + line + "\n");
    }
  });
  process.stdin.on("end", () => { process.exitCode = 0; });
})();
`;

export function createFakePi(opts: FakePiOptions): FakePi {
  guardTemp(opts.home, "home");
  const home = resolve(opts.home);
  const binDir = resolve(opts.binDir ?? join(home, ".fake-pi", "bin"));
  guardTemp(binDir, "binDir");
  const stateDir = join(home, ".fake-pi");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const configPath = join(stateDir, "state.json");
  const logPath = join(stateDir, "log.jsonl");
  const bin = join(binDir, "pi");
  const systemdRunBin = join(binDir, "systemd-run");
  let state: FakePiState = {
    providers: cloneProviders(opts.providers ?? FAKE_PI_DEFAULT_PROVIDERS),
    defaultModel: opts.defaultModel === undefined ? { p: "anthropic", id: "claude-sonnet-5-5" } : opts.defaultModel,
    probe: opts.probe ?? "ok",
  };
  let installed = opts.installed !== false;
  let loginProgram: string | undefined;
  let wroteLogin = false;

  const syncPackages = () => {
    for (const p of state.providers) {
      if (p.kind !== "extension" || p.packageName === undefined || p.installed === false) continue;
      const d = join(home, ".pi", "agent", "npm", "node_modules", p.packageName);
      mkdirSync(d, { recursive: true, mode: 0o700 });
      writeFileSync(join(d, "package.json"), JSON.stringify({ name: p.packageName, version: p.packageVersion ?? "0.0.0" }) + "\n", { mode: 0o600 });
    }
  };
  const writeState = () => {
    writeFileSync(configPath, JSON.stringify(state) + "\n", { mode: 0o600 });
    chmodSync(configPath, 0o600);
  };
  const writeBin = () => {
    writeFileSync(bin, `#!${process.execPath}\n${STUB}`, { mode: 0o755 });
    chmodSync(bin, 0o755);
  };
  const writeSystemdRun = () => {
    writeFileSync(systemdRunBin, `#!/bin/sh\n# fake systemd-run for tests/e2e/fakepi.ts\nstate=${JSON.stringify(stateDir)}\nmkdir -p "$state"\nprintf '%s\\n' "$*" >> "$state/systemd-run.log"\nwhile [ $# -gt 0 ]; do\n  case "$1" in --) shift; break ;; esac\n  shift\ndone\nexec "$@"\n`, { mode: 0o755 });
    chmodSync(systemdRunBin, 0o755);
  };
  const writeLoginProgram = () => {
    if (typeof opts.loginProgram !== "string") { loginProgram = undefined; return; }
    if (!/^[A-Za-z0-9._-]+$/.test(opts.loginProgram)) throw new Error("fakepi: loginProgram must be a plain name");
    loginProgram = join(binDir, opts.loginProgram);
    writeFileSync(loginProgram, `#!/bin/sh\nstate=${JSON.stringify(stateDir)}\nmkdir -p "$state/login"\nprintf '%s\\n' "${opts.loginProgram} $*" >> "$state/login.log"\nprintf '{"program":"${opts.loginProgram}","saved":true}\\n' > "$state/login/${opts.loginProgram}.json"\nexit 0\n`, { mode: 0o755 });
    chmodSync(loginProgram, 0o755);
    wroteLogin = true;
  };

  writeState();
  syncPackages();
  writeBin();
  if (opts.systemdRun !== false) writeSystemdRun();
  writeLoginProgram();
  if (!installed) rmSync(bin, { force: true });

  const obj: FakePi = {
    home, binDir, bin, systemdRunBin, configPath, logPath,
    ...(loginProgram !== undefined ? { loginProgramPath: loginProgram } : {}),
    get installed() { return installed; },
    modelsList: () => fakePiModelList(state),
    state: () => ({ providers: cloneProviders(state.providers), ...(state.defaultModel !== undefined ? { defaultModel: state.defaultModel } : {}), ...(state.probe !== undefined ? { probe: state.probe } : {}) }),
    configure(next) {
      if (next.providers !== undefined) state.providers = cloneProviders(next.providers);
      if (next.defaultModel !== undefined) state.defaultModel = next.defaultModel;
      if (next.probe !== undefined) state.probe = next.probe;
      writeState();
      syncPackages();
    },
    setProvider(id, patch) {
      const i = state.providers.findIndex((p) => p.id === id);
      if (i < 0) state.providers.push({ id, ...patch });
      else state.providers[i] = { ...state.providers[i], ...patch };
      writeState();
      syncPackages();
    },
    install() { installed = true; writeBin(); },
    remove() { installed = false; rmSync(bin, { force: true }); },
    log() {
      if (!existsSync(logPath)) return [];
      const out: FakePiLogEntry[] = [];
      for (const line of readFileSync(logPath, "utf8").split("\n")) {
        if (line.trim() === "") continue;
        try { out.push(JSON.parse(line) as FakePiLogEntry); } catch { /* skip bad line */ }
      }
      return out;
    },
    clearLog() { rmSync(logPath, { force: true }); },
    cleanup() {
      rmSync(stateDir, { recursive: true, force: true });
      rmSync(bin, { force: true });
      rmSync(systemdRunBin, { force: true });
      if (loginProgram !== undefined && wroteLogin) rmSync(loginProgram, { force: true });
    },
  };
  return obj;
}
