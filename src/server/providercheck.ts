// [w99197bf0-b4] Provider status and the one test call of the setup wizard (design B6, P0: P2 and P4).
// [lc130-p1] Provider rows carry ProviderView fields from PROVIDER_FACTS; test results are fixed
// words matched in memory (provider text is never shown or stored); the tool check offers only
// relay_check (M16); unknown extension providers can run the reply test with extensions loaded.
// Every pi run is a transient scope with an allowlisted environment; its output is parsed for a
// status or a fixed word and then dropped: nothing of it reaches the wire or a log.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./herdr/env.ts";
import { classifyError } from "../shared/errorwords.ts";
import type { ModelList } from "../shared/models.ts";
import { providerFacts, validTestMark, validTestWord, type ProviderView, type TestMark, type TestWord } from "../shared/providers.ts";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";
import {
  SETUP_MODEL_RE, SETUP_PROVIDER_MODELS_MAX,
  type SetupProviderRow, type SetupTestKind, type SetupTestResult, type SetupTestRunResult,
} from "../shared/setup.ts";

export const SETUP_TEST_DEADLINE_MS = 60_000;
export const SETUP_TEST_GAP_MS = 10_000;
export const SETUP_TESTS_PER_HOUR = 20;
export const SETUP_TEST_PROMPT = "Reply with the single word OK.";
export const SETUP_TOOL_PROMPT = "Call the relay_check tool once, then reply with the single word it returned.";
export const RELAYCHECK_EXT = fileURLToPath(new URL("./relaycheck-ext.ts", import.meta.url));
const AUTH_DEADLINE_MS = 15_000;
const AUTH_PARALLEL = 4;
const STDOUT_MAX = 1024 * 1024;
// the answer is at most 32 KiB: this many refs, spread over the rows, stays well below it
const MODEL_REFS_MAX = 320;
const MODELS_JSON_MAX = 256 * 1024;
const NAME_MAX = 80;
const PROBE_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/** Environment names pi itself reads for a provider (only their presence is checked here; the
 *  value is never recorded, logged or passed to a child: childEnv drops every *_API_KEY). */
const ENV_KEY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  "openai-codex": "OPENAI_CODEX_API_KEY",
  "ollama-cloud": "OLLAMA_API_KEY",
  radius: "RADIUS_API_KEY",
});

export type AuthState = "signed_in" | "not_signed_in" | "could_not_check" | "not_found";
export type TestOutcome =
  | { ok: true; word: TestWord; result: SetupTestRunResult; ms?: number }
  | { ok: false; code: "busy" | "limit" | "model"; why?: string };
export interface LastTest { model: string; result: SetupTestRunResult; ms?: number }
export interface ProbeRowInfo { readonly extensions?: readonly string[]; readonly modelsProblem?: true }

export interface ProviderCheckOpts {
  systemdRunBin: string;
  sessionPath: string;
  home: string;
  /** A private folder for the test call's empty working folder (created 0700). */
  workDir: string;
  env?: NodeJS.ProcessEnv;
  spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  now?: () => number;
  testDeadlineMs?: number;
  authDeadlineMs?: number;
  testGapMs?: number;
  testsPerHour?: number;
  /** [lc130-b1] Where the last test marks survive a restart (0600); default ~/.config/herdr-webui/provider-marks.json. */
  marksFile?: string;
}

export interface ProviderCheck {
  authStatus(id: string): Promise<AuthState>;
  /** The installed package folder of an extension provider, else undefined. */
  extensionDir(id: string): string | undefined;
  /** One row per id; `prefer` are model refs that must stay in the row's list when it is cut.
   *  [lc130-p1] probe carries the extension provider ids and whether models.json failed to load. */
  rows(ids: readonly string[], list: ModelList | undefined, prefer: readonly string[], probe?: ProbeRowInfo): Promise<SetupProviderRow[]>;
  test(ref: string, list: ModelList | undefined, kind?: SetupTestKind): Promise<TestOutcome>;
  lastTest(provider: string): LastTest | undefined;
  /** [lc130-b3] Drop both saved marks for a provider (after a new key was saved). */
  clearMarks(provider: string): void;
}

const legacyResult = (word: TestWord): SetupTestResult =>
  word === "ok" ? "answered" : word === "no_answer" ? "no_answer" : word === "failed" ? "failed" : "failed";
const legacyRunResult = (word: TestWord): SetupTestRunResult => legacyResult(word) as SetupTestRunResult;
const clipName = (s: string): string => {
  const cps = [...s.trim()];
  const cut = cps.slice(0, NAME_MAX).join("");
  return cut.length > 0 ? cut : "provider";
};

/** JSON with // and /* *\/ comments (pi accepts them); keeps strings untouched. */
const stripJsonComments = (s: string): string => {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const n = s[i + 1];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === "/" && n === "/") { i += 1; while (i + 1 < s.length && s[i + 1] !== "\n" && s[i + 1] !== "\r") i++; continue; }
    if (c === "/" && n === "*") { i += 1; while (i + 1 < s.length && !(s[i + 1] === "*" && s[i + 2] === "/")) i++; i += 1; continue; }
    out += c;
  }
  return out;
};

/** Provider ids declared in models.json and those with a baseUrl override (classification only; a bad file yields none). */
interface ModelsJsonInfo { ids: Set<string>; baseUrls: Set<string> }
const readModelsProviders = (home: string): ModelsJsonInfo => {
  const ids = new Set<string>();
  const baseUrls = new Set<string>();
  try {
    const path = join(home, ".pi", "agent", "models.json");
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MODELS_JSON_MAX) return { ids, baseUrls };
    const raw = readFileSync(path, "utf8");
    const text = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    const parsed: unknown = JSON.parse(stripJsonComments(text));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ids, baseUrls };
    const providers = (parsed as Record<string, unknown>).providers;
    if (typeof providers !== "object" || providers === null || Array.isArray(providers)) return { ids, baseUrls };
    const entries = providers as Record<string, unknown>;
    for (const k of Object.keys(entries)) {
      if (!PROBE_PROVIDER_RE.test(k)) continue;
      if (ids.size < 32) ids.add(k);
      if (baseUrls.size < 32) {
        const v = entries[k];
        if (typeof v === "object" && v !== null && !Array.isArray(v)) {
          const o = v as Record<string, unknown>;
          const b = o.baseUrl;
          if (typeof b === "string" && b.trim() !== "") baseUrls.add(k);
          // [lc130-b3] pi also accepts baseUrl on a single model entry, where it wins.
          else if (Array.isArray(o.models) && o.models.some((m) => typeof m === "object" && m !== null && !Array.isArray(m) && typeof (m as Record<string, unknown>).baseUrl === "string" && ((m as Record<string, unknown>).baseUrl as string).trim() !== "")) baseUrls.add(k);
        }
      }
    }
  } catch { /* no file, unreadable or broken: no custom ids */ }
  return { ids, baseUrls };
};

const hasWord = (text: string, word: string): boolean => {
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_])${esc}(($|[^A-Za-z0-9_]))`).test(text);
};

// [lc130-b1] The persisted test marks: ~/.config/herdr-webui/provider-marks.json (0600, at most
// 64 KiB, fixed fields only: provider id, model ref, fixed word, date and optional ms). No secret,
// no provider text. A corrupt, foreign or loose file is ignored (the rows read as not tested).
const MARKS_FILE = "provider-marks.json";
const MARKS_MAX_BYTES = 64 * 1024;
const MARKS_PROVIDERS_MAX = 64;
type MarksEntry = { reply?: TestMark; tools?: TestMark };
const parseMarks = (text: string): Map<string, MarksEntry> | undefined => {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return undefined; }
  if (typeof j !== "object" || j === null || Array.isArray(j)) return undefined;
  const r = j as Record<string, unknown>;
  if (Object.keys(r).some((k) => k !== "v" && k !== "marks") || r.v !== 1) return undefined;
  if (typeof r.marks !== "object" || r.marks === null || Array.isArray(r.marks)) return undefined;
  const raw = r.marks as Record<string, unknown>;
  const ids = Object.keys(raw);
  if (ids.length > MARKS_PROVIDERS_MAX) return undefined;
  const out = new Map<string, MarksEntry>();
  for (const id of ids) {
    if (!PROBE_PROVIDER_RE.test(id)) return undefined;
    const e = raw[id];
    if (typeof e !== "object" || e === null || Array.isArray(e)) return undefined;
    const er = e as Record<string, unknown>;
    if (Object.keys(er).some((k) => k !== "reply" && k !== "tools")) return undefined;
    const entry: MarksEntry = {};
    if (Object.hasOwn(er, "reply")) { const m = validTestMark(er.reply); if (m === undefined) return undefined; entry.reply = m; }
    if (Object.hasOwn(er, "tools")) { const m = validTestMark(er.tools); if (m === undefined) return undefined; entry.tools = m; }
    out.set(id, entry);
  }
  return out;
};

/** Read the saved marks: a missing, corrupt, foreign-owned or loose file yields none. */
export function readProviderMarks(file: string): Map<string, MarksEntry> {
  const r = readPrivateFile(file, MARKS_MAX_BYTES, { requireUid: process.getuid?.(), requireMode: 0o600 });
  return r.ok ? parseMarks(r.text) ?? new Map() : new Map();
}

export function createProviderCheck(o: ProviderCheckOpts): ProviderCheck {
  const spawn = o.spawn ?? nodeSpawn;
  const now = o.now ?? Date.now;
  const env = o.env ?? process.env;
  const last = new Map<string, LastTest>();
  const marksFile = o.marksFile ?? join(o.home, ".config", "herdr-webui", MARKS_FILE);
  const marks = readProviderMarks(marksFile);
  // [lc130-b5] bump on clearMarks so a test that started with the old key cannot write its mark.
  const markClears = new Map<string, number>();
  const saveMarks = (): void => {
    const entries = [...marks.entries()].sort((a, b) => Math.max(b[1].tools?.at ?? 0, b[1].reply?.at ?? 0) - Math.max(a[1].tools?.at ?? 0, a[1].reply?.at ?? 0));
    let kept = entries.slice(0, MARKS_PROVIDERS_MAX);
    let text = "";
    for (;;) {
      text = JSON.stringify({ v: 1, marks: Object.fromEntries(kept) }) + "\n";
      if (Buffer.byteLength(text, "utf8") <= MARKS_MAX_BYTES || kept.length === 0) break;
      kept = kept.slice(0, -1);
    }
    try { writePrivateFile(dirname(marksFile), basename(marksFile), text); } catch { /* the marks stay in memory */ }
  };
  for (const [id, e] of marks) {
    const newest = e.tools !== undefined && e.tools.at >= (e.reply?.at ?? 0) ? e.tools : e.reply;
    if (newest !== undefined) last.set(id, { model: newest.model, result: legacyRunResult(newest.word), ...(newest.word === "ok" && newest.ms !== undefined ? { ms: newest.ms } : {}) });
  }
  interface AuthProbe { state: AuthState; authType?: "oauth" | "api_key"; expired?: true }
  const pending = new Map<string, Promise<AuthProbe>>();
  const testedAt: number[] = [];
  let testing = false;
  // [w99197bf0-sec-r P2-4] ONE limit of 4 pi auth check runs for the whole server, not per message
  let authActive = 0;
  const authWaiters: Array<() => void> = [];
  const acquireAuth = (): Promise<void> => {
    if (authActive < AUTH_PARALLEL) { authActive++; return Promise.resolve(); }
    return new Promise((resolve) => { authWaiters.push(() => { resolve(); }); });
  };
  const releaseAuth = (): void => {
    const next = authWaiters.shift();
    if (next !== undefined) next();
    else authActive--;
  };

  const scope = (seconds: number, argv: string[]): string[] => [
    "--user", "--scope", "--quiet", "--collect",
    "-p", "MemoryMax=600M", "-p", "MemorySwapMax=0", "-p", `RuntimeMaxSec=${seconds}`, "-p", "TasksMax=64",
    "--", ...argv,
  ];

  /** Runs one scoped command; `onData` may end it early. Resolves true when the deadline ended it. */
  const run = (args: string[], cwd: string | undefined, deadlineMs: number, onData: (text: string) => boolean): Promise<boolean> =>
    new Promise((resolve) => {
      let child: ChildProcess;
      let done = false;
      let size = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (timedOut: boolean): void => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve(timedOut);
      };
      const stop = (timedOut: boolean): void => {
        finish(timedOut);
        try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* gone */ }
      };
      try {
        const e = childEnv(env);
        e.PATH = o.sessionPath;
        e.PI_OFFLINE = "1"; // no pi.dev version/catalogue requests during a setup check or test
        // [lc130-s1d] the claude behind claude-bridge runs no user hooks, plugin hooks or user MCP tools in a test
        e.CLAUDE_CODE_SAFE_MODE = "1";
        child = spawn(o.systemdRunBin, args, { ...(cwd !== undefined ? { cwd } : {}), env: e, stdio: ["ignore", "pipe", "ignore"], detached: true });
      } catch {
        return finish(false);
      }
      child.on("error", () => finish(false));
      child.on("close", () => finish(false));
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => {
        if (done) return;
        size += d.length;
        if (size > STDOUT_MAX || onData(d)) stop(false);
      });
      timer = setTimeout(() => stop(true), deadlineMs);
    });

  const authProbe = (id: string): Promise<AuthProbe> => {
    let p = pending.get(id);
    if (p !== undefined) return p;
    let out = "";
    // --no-refresh: a mere status view must not call a provider's token endpoint, rewrite auth.json or
    // resolve !command keys (a3 S3). A stored login reads as saved, never proven; the confirmed test
    // answers word "login" when it is expired.
    p = acquireAuth().then(async () => {
      try {
        const timedOut = await run(scope(Math.ceil((o.authDeadlineMs ?? AUTH_DEADLINE_MS) / 1000) + 5, ["pi", "auth", "check", "--provider", id, "--json", "--no-refresh"]), undefined, o.authDeadlineMs ?? AUTH_DEADLINE_MS, (d) => { out += d; return false; });
        if (timedOut) return { state: "could_not_check" as AuthState, expired: true as const };
        try {
          const j = JSON.parse(out) as { status?: unknown; reason?: unknown; authType?: unknown };
          const authType = j.authType === "oauth" ? "oauth" as const : j.authType === "api_key" ? "api_key" as const : undefined;
          if (j.status === "ready") return { state: "signed_in" as AuthState, ...(authType !== undefined ? { authType } : {}) };
          if (j.status === "not_ready" && j.reason === "credentials_not_configured") return { state: "not_signed_in" as AuthState };
          if (j.status === "not_ready" && j.reason === "provider_not_found") return { state: "not_found" as AuthState };
          if (j.status === "invalid" || j.reason === "token_expired" || j.reason === "expired") return { state: "could_not_check" as AuthState, expired: true as const };
        } catch { /* not the JSON answer */ }
        return { state: "could_not_check" as AuthState };
      } finally { releaseAuth(); }
    }).finally(() => pending.delete(id));
    pending.set(id, p);
    return p;
  };

  const authStatus = (id: string): Promise<AuthState> => authProbe(id).then((a) => a.state);

  const extensionDir = (id: string): string | undefined => {
    const name = providerFacts(id)?.package;
    if (name === undefined) return undefined;
    const dir = join(o.home, ".pi", "agent", "npm", "node_modules", name);
    try { return statSync(dir).isDirectory() ? dir : undefined; } catch { return undefined; }
  };

  const refsOf = (list: ModelList | undefined, id: string): string[] =>
    [...new Set((list?.models ?? []).filter((m) => m.p === id).map((m) => `${m.p}/${m.id}`).filter((r) => r.length <= 101 && SETUP_MODEL_RE.test(r)))];

  const envKeyPresent = (id: string): boolean => {
    const name = Object.hasOwn(ENV_KEY_NAMES, id) ? ENV_KEY_NAMES[id]! : `${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
    const v = env[name];
    return typeof v === "string" && v.length > 0;
  };

  const row = async (id: string, list: ModelList | undefined, prefer: readonly string[], cap: number, modelsJson: ModelsJsonInfo, probe: ProbeRowInfo | undefined): Promise<SetupProviderRow> => {
    const refs = refsOf(list, id);
    const models = [...new Set([...prefer.filter((r) => refs.includes(r)), ...refs])].slice(0, cap);
    const facts = providerFacts(id);
    const probeExt = probe?.extensions?.includes(id) === true;
    const inModels = modelsJson.ids.has(id);
    const listed = list === undefined ? null : list.models.filter((m) => m.p === id).length;
    const piName = list?.providers.find((p) => p.p === id)?.name;
    const name = clipName(facts?.name ?? piName ?? id);
    const owner: ProviderView["owner"] = id.startsWith("relay-") ? "relay" : "pi";
    let kind: ProviderView["kind"];
    let auth: AuthProbe | undefined;
    if (id.startsWith("relay-")) kind = "endpoint";
    else if (facts !== undefined) kind = facts.package !== undefined || facts.signIn !== "pi" ? "extension" : "builtin";
    else if (probeExt) kind = "extension";
    else if (inModels) kind = "custom";
    else {
      auth = await authProbe(id);
      kind = auth.state === "not_found" ? (refs.length > 0 ? "extension" : "builtin") : "builtin";
    }
    let login: ProviderView["login"];
    let status: SetupProviderRow["status"];
    if (kind === "builtin") {
      if (auth === undefined) auth = await authProbe(id);
      if (auth.state === "signed_in") {
        status = "signed_in";
        login = auth.authType === "oauth" ? "subscription" : auth.authType === "api_key" ? "key" : (facts?.billing === "subscription" ? "subscription" : "key");
      } else if (auth.state === "not_signed_in") {
        status = "not_signed_in";
        login = "none";
      } else {
        // auth check could not confirm a stored login (e.g. invalid state or timeout)
        status = "could_not_check";
        login = "unknown";
      }
    } else {
      // extension, custom and endpoint rows never read "signed in": models listed is the only evidence
      status = refs.length > 0 ? "models_available" : list === undefined ? "could_not_check" : "no_models";
      if (kind === "extension") login = facts?.signIn === "program" || facts?.keyEntry === "none" ? "none" : "unknown";
      else if (kind === "custom") login = refs.length > 0 ? "key" : "unknown";
      else login = "unknown"; // [lc130-p2d] an endpoint's login state is not known from the model list
    }
    const m = marks.get(id);
    const reply = m?.reply;
    const tools = m?.tools;
    const legacyTest: SetupTestResult = reply === undefined ? "not_tested" : legacyResult(reply.word);
    const t = reply === undefined ? undefined : { model: reply.model, result: legacyResult(reply.word), ...(reply.word === "ok" && reply.ms !== undefined ? { ms: reply.ms } : {}) };
    const out: SetupProviderRow = {
      id, name, kind, owner, login, status, models,
      ...(listed !== null ? { listed } : { listed: null }),
      ...(reply !== undefined ? { reply } : {}),
      ...(tools !== undefined ? { tools } : {}),
      test: legacyTest,
      ...(t !== undefined ? { testModel: t.model } : {}),
      ...(t !== undefined && t.ms !== undefined ? { testMs: t.ms } : {}),
    };
    // [lc130-s1b] the reply test loads installed extensions only when pi auth check says not_found;
    // those rows tell the page before the confirm text is shown.
    if (facts === undefined) {
      if (auth === undefined) auth = await authProbe(id);
      if (auth.state === "not_found" && refs.length > 0) out.loadsExtensions = true;
    }
    if (facts?.program !== undefined) out.signInProgram = facts.program;
    if (envKeyPresent(id) && login !== "key" && login !== "subscription") out.envKey = true;
    if (kind === "builtin" && modelsJson.baseUrls.has(id)) out.ownBaseUrl = true;
    return out;
  };

  return {
    authStatus,
    extensionDir,
    lastTest: (provider) => last.get(provider),
    clearMarks(provider) {
      markClears.set(provider, (markClears.get(provider) ?? 0) + 1);
      last.delete(provider);
      if (marks.delete(provider)) saveMarks();
    },
    async rows(ids, list, prefer, probe) {
      const unique = [...new Set(ids)];
      const cap = Math.min(SETUP_PROVIDER_MODELS_MAX, Math.max(1, Math.floor(MODEL_REFS_MAX / Math.max(1, unique.length))));
      const modelsJson = readModelsProviders(o.home);
      const out = new Array<SetupProviderRow>(unique.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(AUTH_PARALLEL, unique.length) }, async () => {
        for (let i = next++; i < unique.length; i = next++) out[i] = await row(unique[i]!, list, prefer, cap, modelsJson, probe);
      }));
      return out;
    },

    async test(ref, list, kind = "reply") {
      const slash = ref.indexOf("/");
      const provider = ref.slice(0, slash);
      const model = ref.slice(slash + 1);
      if (slash < 1 || !refsOf(list, provider).includes(ref)) return { ok: false, code: "model", why: "choose a model from the list" };
      const facts = providerFacts(provider);
      const knownFactsExt = facts !== undefined && (facts.package !== undefined || facts.signIn !== "pi");
      const builtinFacts = facts !== undefined && !knownFactsExt;
      let extState: "builtin" | "known_ext" | "unknown_ext";
      if (builtinFacts) extState = "builtin";
      else if (knownFactsExt) extState = "known_ext";
      else {
        const ap = await authProbe(provider);
        if (ap.state === "signed_in" || ap.state === "not_signed_in") extState = "builtin";
        else if (ap.state === "not_found") extState = "unknown_ext";
        else return { ok: false, code: "model", why: "could not check this provider" };
      }
      if (kind === "tools" && extState === "unknown_ext") {
        return { ok: false, code: "model", why: "tool support is not verified for this provider" };
      }
      if (testing) return { ok: false, code: "busy" };
      const t = now();
      while (testedAt.length > 0 && t - testedAt[0]! >= 3_600_000) testedAt.shift();
      if (testedAt.length >= (o.testsPerHour ?? SETUP_TESTS_PER_HOUR) || (testedAt.length > 0 && t - testedAt.at(-1)! < (o.testGapMs ?? SETUP_TEST_GAP_MS))) return { ok: false, code: "limit" };
      testing = true;
      const clearVersion = markClears.get(provider) ?? 0;
      let dir: string | undefined;
      try {
        const ext: string[] = [];
        if (extState === "known_ext") {
          const d = extensionDir(provider);
          if (d === undefined) return { ok: false, code: "model", why: "the package of this provider is not installed" };
          ext.push("-e", d);
        }
        testedAt.push(t);
        mkdirSync(o.workDir, { recursive: true, mode: 0o700 });
        chmodSync(o.workDir, 0o700);
        dir = mkdtempSync(join(o.workDir, "t-"));
        mkdirSync(join(dir, ".pi"), { mode: 0o700 });
        writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ retry: { enabled: false, provider: { maxRetries: 0 } } }), { mode: 0o600 });
        const deadline = o.testDeadlineMs ?? SETUP_TEST_DEADLINE_MS;
        const toolKind = kind === "tools";
        // M16: only relay_check is offered; --no-extensions keeps every user/global/MCP extension out.
        // Unknown extension providers cannot be isolated that way: reply only, extensions loaded.
        const noExt = extState === "unknown_ext" ? [] : ["--no-extensions"];
        const modeFlags = toolKind
          ? ["--mode", "json", "--no-session", "--no-skills", "--no-context-files", "--no-mcp", "--approve", ...noExt, "-e", RELAYCHECK_EXT, ...ext, "--tools", "relay_check"]
          : ["--mode", "json", "--no-session", "--no-tools", "--no-skills", "--no-context-files", "--no-mcp", "--approve", ...noExt, ...ext];
        let buf = "";
        let answered = false;
        let toolCalled = false;
        let anyToolCall = false;
        let toolWord = "";
        let finalOk = false;
        let finalText = "";
        let assistantMsgs = 0;
        const errors: string[] = [];
        interface EventLine {
          type?: unknown; willRetry?: unknown; toolName?: unknown;
          message?: { role?: unknown; provider?: unknown; model?: unknown; stopReason?: unknown; toolName?: unknown; content?: unknown; errorMessage?: unknown; isError?: unknown };
        }
        const contentText = (c: unknown): string => {
          if (!Array.isArray(c)) return "";
          return c.map((x) => (typeof x === "object" && x !== null && typeof (x as { text?: unknown }).text === "string" ? (x as { text: string }).text : "")).join(" ");
        };
        const hasToolCall = (c: unknown, name: string): boolean =>
          Array.isArray(c) && c.some((x) => typeof x === "object" && x !== null && (x as { type?: unknown }).type === "toolCall" && (x as { name?: unknown }).name === name);
        // one JSON record per LF; only provider, model, stop reason, fixed tool name/result and error text in memory are read
        const onData = (d: string): boolean => {
          buf += d;
          for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            let e: EventLine;
            try { e = JSON.parse(line) as EventLine; } catch { continue; }
            if (e?.type === "tool_execution_start") {
              anyToolCall = true;
              if (e.toolName === "relay_check") toolCalled = true;
            }
            const m = e?.type === "message_end" ? e.message : undefined;
            if (m !== undefined) {
              if (typeof m.errorMessage === "string") errors.push(m.errorMessage);
              const text = contentText(m.content);
              if (Array.isArray(m.content) && m.content.some((x) => typeof x === "object" && x !== null && (x as { type?: unknown }).type === "toolCall")) anyToolCall = true;
              if (hasToolCall(m.content, "relay_check")) toolCalled = true;
              if (m.role === "assistant") {
                const good = m.provider === provider && m.model === model && m.stopReason !== "error" && m.stopReason !== "aborted";
                if (toolKind) {
                  if (good) { finalOk = true; finalText = text; }
                  else if (m.stopReason === "error" || m.stopReason === "aborted") finalOk = false;
                  assistantMsgs += 1;
                  if (assistantMsgs >= 3) return true; // [lc130-s1b] at most three paid tool rounds
                } else if (good) answered = true;
              } else if (toolKind && m.role === "toolResult" && m.toolName === "relay_check" && m.isError !== true) {
                // [lc130-s1b] pi 1.12.0 emits role "toolResult" with isError (agent-loop.js:656-673)
                const w = text.trim();
                if (/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(w)) toolWord = w;
              }
            }
            if (e?.type === "agent_end" && e.willRetry !== true) return true;
          }
          return false;
        };
        const timedOut = await run(scope(Math.ceil(deadline / 1000) + 5, [
          "pi", ...modeFlags, "--provider", provider, "--model", model, toolKind ? SETUP_TOOL_PROMPT : SETUP_TEST_PROMPT,
        ]), dir, deadline, onData);
        let word: TestWord;
        if (toolKind) {
          const passed = finalOk && toolCalled && toolWord !== "" && hasWord(finalText, toolWord);
          word = passed ? "ok" : timedOut ? "no_answer" : finalOk && !anyToolCall ? "no_tools" : classifyError(errors);
        } else {
          word = answered ? "ok" : timedOut ? "no_answer" : classifyError(errors);
        }
        if (!validTestWord(word)) word = "failed";
        const ms = Math.max(0, Math.round(now() - t));
        const result = legacyRunResult(word);
        const entry: LastTest = { model: ref, result, ...(word === "ok" ? { ms } : {}) };
        if ((markClears.get(provider) ?? 0) === clearVersion) {
          const mark: TestMark = { model: ref, word, at: t, ...(word === "ok" ? { ms } : {}) };
          const prev = marks.get(provider) ?? {};
          marks.set(provider, { ...prev, [toolKind ? "tools" : "reply"]: mark });
          if (PROBE_PROVIDER_RE.test(provider)) saveMarks();
          last.set(provider, entry);
        }
        return { ok: true, word, result, ...(word === "ok" ? { ms } : {}) };
      } finally {
        testing = false;
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
