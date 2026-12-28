// [w99197bf0-b4] Provider status and the one test call of the setup wizard (design B6, P0: P2 and P4).
// `pi auth check` answers for built-in providers only (it loads no extensions); an extension provider is
// judged by the model list. Every pi run is a transient scope with an allowlisted environment; its
// output is parsed for a status or a stop reason and then dropped: nothing of it reaches the wire or a log.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "./herdr/env.ts";
import type { ModelList } from "../shared/models.ts";
import {
  SETUP_EXTENSION_PROVIDERS, SETUP_MODEL_RE, SETUP_PROVIDER_MODELS_MAX,
  type SetupProviderRow, type SetupTestRunResult,
} from "../shared/setup.ts";

export const SETUP_TEST_DEADLINE_MS = 60_000;
export const SETUP_TEST_GAP_MS = 10_000;
export const SETUP_TESTS_PER_HOUR = 20;
export const SETUP_TEST_PROMPT = "Reply with the single word OK.";
const AUTH_DEADLINE_MS = 15_000;
const AUTH_PARALLEL = 4;
const STDOUT_MAX = 1024 * 1024;
// the answer is at most 32 KiB: this many refs, spread over the rows, stays well below it
const MODEL_REFS_MAX = 320;

/** The package that brings an extension provider (the installable of the same name). */
const PACKAGE_OF: Readonly<Record<string, string>> = { "claude-bridge": "pi-claude-bridge", "ollama-cloud": "pi-ollama-cloud" };
const NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic", "openai-codex": "OpenAI Codex", openai: "OpenAI", "claude-bridge": "Claude Code (claude-bridge)", "ollama-cloud": "Ollama Cloud",
};

export type AuthState = "signed_in" | "not_signed_in" | "could_not_check" | "not_found";
export type TestOutcome = { ok: true; result: SetupTestRunResult; ms?: number } | { ok: false; code: "busy" | "limit" | "model"; why?: string };
export interface LastTest { model: string; result: SetupTestRunResult; ms?: number }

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
}

export interface ProviderCheck {
  authStatus(id: string): Promise<AuthState>;
  /** The installed package folder of an extension provider, else undefined. */
  extensionDir(id: string): string | undefined;
  /** One row per id; `prefer` are model refs that must stay in the row's list when it is cut. */
  rows(ids: readonly string[], list: ModelList | undefined, prefer: readonly string[]): Promise<SetupProviderRow[]>;
  test(ref: string, list: ModelList | undefined): Promise<TestOutcome>;
  lastTest(provider: string): LastTest | undefined;
}

export function createProviderCheck(o: ProviderCheckOpts): ProviderCheck {
  const spawn = o.spawn ?? nodeSpawn;
  const now = o.now ?? Date.now;
  const env = o.env ?? process.env;
  const last = new Map<string, LastTest>();
  const pending = new Map<string, Promise<AuthState>>();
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

  const authStatus = (id: string): Promise<AuthState> => {
    let p = pending.get(id);
    if (p !== undefined) return p;
    let out = "";
    p = acquireAuth().then(async () => {
      try {
        const timedOut = await run(scope(Math.ceil((o.authDeadlineMs ?? AUTH_DEADLINE_MS) / 1000) + 5, ["pi", "auth", "check", "--provider", id, "--json", "--no-refresh"]), undefined, o.authDeadlineMs ?? AUTH_DEADLINE_MS, (d) => { out += d; return false; });
        if (timedOut) return "could_not_check" as AuthState;
        try {
          const j = JSON.parse(out) as { status?: unknown; reason?: unknown };
          if (j.status === "ready") return "signed_in" as AuthState;
          if (j.status === "not_ready" && j.reason === "credentials_not_configured") return "not_signed_in" as AuthState;
          if (j.status === "not_ready" && j.reason === "provider_not_found") return "not_found" as AuthState;
        } catch { /* not the JSON answer */ }
        return "could_not_check" as AuthState;
      } finally { releaseAuth(); }
    }).finally(() => pending.delete(id));
    pending.set(id, p);
    return p;
  };

  const extensionDir = (id: string): string | undefined => {
    const name = Object.hasOwn(PACKAGE_OF, id) ? PACKAGE_OF[id] : undefined;
    if (name === undefined) return undefined;
    const dir = join(o.home, ".pi", "agent", "npm", "node_modules", name);
    try { return statSync(dir).isDirectory() ? dir : undefined; } catch { return undefined; }
  };

  const refsOf = (list: ModelList | undefined, id: string): string[] =>
    [...new Set((list?.models ?? []).filter((m) => m.p === id).map((m) => `${m.p}/${m.id}`).filter((r) => r.length <= 101 && SETUP_MODEL_RE.test(r)))];

  const row = async (id: string, list: ModelList | undefined, prefer: readonly string[], cap: number): Promise<SetupProviderRow> => {
    const refs = refsOf(list, id);
    const models = [...new Set([...prefer.filter((r) => refs.includes(r)), ...refs])].slice(0, cap);
    let kind: SetupProviderRow["kind"] = (SETUP_EXTENSION_PROVIDERS as readonly string[]).includes(id) ? "extension" : "builtin";
    let status: SetupProviderRow["status"];
    if (kind === "builtin") {
      const a = await authStatus(id);
      // another extension's provider: auth check never sees it, the model list does
      if (a === "not_found" && refs.length > 0) kind = "extension";
      status = a === "not_found" ? (refs.length > 0 ? "models_available" : "could_not_check") : a;
    } else {
      // [b4-r 11] without a model list "no models" is not known; it is could_not_check
      status = refs.length > 0 ? "models_available" : list === undefined ? "could_not_check" : "no_models";
    }
    const t = last.get(id);
    return {
      id, name: Object.hasOwn(NAMES, id) ? NAMES[id]! : id, kind, status,
      ...(id === "claude-bridge" ? { signInProgram: "claude" } : {}),
      models,
      test: t?.result ?? "not_tested",
      ...(t !== undefined ? { testModel: t.model } : {}),
      ...(t?.ms !== undefined ? { testMs: t.ms } : {}),
    };
  };

  return {
    authStatus,
    extensionDir,
    lastTest: (provider) => last.get(provider),
    async rows(ids, list, prefer) {
      const unique = [...new Set(ids)];
      const cap = Math.min(SETUP_PROVIDER_MODELS_MAX, Math.max(1, Math.floor(MODEL_REFS_MAX / Math.max(1, unique.length))));
      const out = new Array<SetupProviderRow>(unique.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(AUTH_PARALLEL, unique.length) }, async () => {
        for (let i = next++; i < unique.length; i = next++) out[i] = await row(unique[i]!, list, prefer, cap);
      }));
      return out;
    },

    async test(ref, list) {
      const slash = ref.indexOf("/");
      const provider = ref.slice(0, slash);
      const model = ref.slice(slash + 1);
      if (slash < 1 || !refsOf(list, provider).includes(ref)) return { ok: false, code: "model", why: "choose a model from the list" };
      if (testing) return { ok: false, code: "busy" };
      const t = now();
      while (testedAt.length > 0 && t - testedAt[0]! >= 3_600_000) testedAt.shift();
      if (testedAt.length >= (o.testsPerHour ?? SETUP_TESTS_PER_HOUR) || (testedAt.length > 0 && t - testedAt.at(-1)! < (o.testGapMs ?? SETUP_TEST_GAP_MS))) return { ok: false, code: "limit" };
      testing = true;
      let dir: string | undefined;
      try {
        const ext: string[] = [];
        if ((SETUP_EXTENSION_PROVIDERS as readonly string[]).includes(provider)) {
          const d = extensionDir(provider);
          if (d === undefined) return { ok: false, code: "model", why: "the package of this provider is not installed" };
          ext.push("-e", d);
        } else if (await authStatus(provider) === "not_found") {
          return { ok: false, code: "model", why: "this provider comes from another extension: test it in pi" };
        }
        testedAt.push(t);
        mkdirSync(o.workDir, { recursive: true, mode: 0o700 });
        chmodSync(o.workDir, 0o700);
        dir = mkdtempSync(join(o.workDir, "t-"));
        mkdirSync(join(dir, ".pi"), { mode: 0o700 });
        writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ retry: { enabled: false, provider: { maxRetries: 0 } } }), { mode: 0o600 });
        const deadline = o.testDeadlineMs ?? SETUP_TEST_DEADLINE_MS;
        let buf = "";
        let answered = false;
        // one JSON record per LF; only the assistant's provider, model and stop reason are read
        const onData = (d: string): boolean => {
          buf += d;
          for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            let e: { type?: unknown; willRetry?: unknown; message?: { role?: unknown; provider?: unknown; model?: unknown; stopReason?: unknown } };
            try { e = JSON.parse(line); } catch { continue; }
            const m = e?.type === "message_end" ? e.message : undefined;
            if (m?.role === "assistant") answered = m.provider === provider && m.model === model && m.stopReason !== "error" && m.stopReason !== "aborted";
            if (e?.type === "agent_end" && e.willRetry !== true) return true;
          }
          return false;
        };
        const timedOut = await run(scope(Math.ceil(deadline / 1000) + 5, [
          "pi", "--mode", "json", "--no-session", "--no-tools", "--no-skills", "--no-context-files", "--approve", "--no-extensions", ...ext, "--model", ref, SETUP_TEST_PROMPT,
        ]), dir, deadline, onData);
        const result: SetupTestRunResult = answered ? "answered" : timedOut ? "no_answer" : "failed";
        const ms = Math.max(0, Math.round(now() - t));
        const entry: LastTest = { model: ref, result, ...(result === "answered" ? { ms } : {}) };
        last.set(provider, entry);
        return { ok: true, result, ...(result === "answered" ? { ms } : {}) };
      } finally {
        testing = false;
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
