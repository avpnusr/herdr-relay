// Quota guard: a pi extension that waits at the start of a turn while the quota window of the provider of
// the CURRENT model is used up, and lets the turn run when it is back. The wait IS the resume.
// It reads three fixed files (baked at install time: never HOME, XDG_*, PI_* or the cwd), sleeps and sets a
// status line. No network, no command, no file write, no herdr event. Fails open on anything it does not
// understand and never throws into pi. See docs/superpowers/specs/2026-12-06-quota-guard-design.md.
import { setTimeout as delay } from "node:timers/promises";
import { readBounded } from "../lib/readbounded.ts";
import { DEFAULT_QUOTA_GUARD, PROVIDERS, decideWait, parseGuardSettings, type QuotaGuard, type WaitDecision } from "../../src/shared/quotaguard.ts";
import { parseClaudeUsage, parseOllamaUsageFile } from "../../src/shared/usage.ts";
import type { ClaudeFile, OllamaFile } from "../../src/shared/usage.ts";
import { PATHS } from "./paths.ts";

export interface GuardPaths { readonly claude: string; readonly ollama: string; readonly settings: string }
export interface GuardCtx {
  model?: { provider?: unknown };
  signal?: AbortSignal;
  hasUI?: boolean;
  ui?: { setStatus(key: string, text: string | undefined): void; notify(msg: string, level?: string): void };
}
export interface PiLike { on(event: string, fn: (e: { turnIndex?: unknown }, ctx: GuardCtx) => Promise<void> | void): void }
export interface RegisterOpts {
  paths: GuardPaths | undefined;
  now?: () => number;
  sleep?: (ms: number, wake: AbortSignal) => Promise<void>;
  uid?: number;
  claudeTurn0Only?: boolean;
  read?: typeof readBounded;
}

/** T9 sets this to true ONLY if the live check shows a wait at turn >= 1 breaks a claude-bridge tool loop. */
export const CLAUDE_TURN0_ONLY = false;

const USAGE_MAX_BYTES = 8 * 1024;
const SETTINGS_MAX_BYTES = 64 * 1024;
const SLICE_MIN_MS = 1000;
const SLICE_MAX_MS = 30_000;
const NOTIFY_SPACING_MS = 10 * 60_000;
const STATUS_KEY = "quota-guard";

/** setTimeout that an abort of `wake` ends at once (the listener is removed by node on both paths). */
export async function defaultSleep(ms: number, wake: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal: wake });
  } catch {
    /* AbortError: woken early */
  }
}

const parseJson = (text: string | undefined): unknown => {
  if (text === undefined) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
};

export function register(pi: PiLike, o: RegisterOpts): void {
  const paths = o.paths;
  if (paths === undefined) return;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? defaultSleep;
  const read = o.read ?? readBounded;
  const uid = o.uid ?? process.getuid?.();
  const turn0Only = o.claudeTurn0Only === true;
  const waits = new Set<AbortController>();
  let lastNotifyAt: number | undefined; // the limiter lives in this closure: no module state

  const decide = (provider: string): WaitDecision | undefined => {
    const text = read(paths.settings, SETTINGS_MAX_BYTES, uid);
    const config: QuotaGuard = text === undefined ? DEFAULT_QUOTA_GUARD : parseGuardSettings(text);
    if (!config.on) return undefined;
    let claude: ClaudeFile | undefined;
    let ollama: OllamaFile | undefined;
    if (PROVIDERS[provider] === "Claude") claude = parseClaudeUsage(parseJson(read(paths.claude, USAGE_MAX_BYTES, uid)));
    else ollama = parseOllamaUsageFile(parseJson(read(paths.ollama, USAGE_MAX_BYTES, uid)));
    return decideWait({ provider, nowMs: now(), claude, ollama, config });
  };

  /** The provider of the model NOW, only when the guard covers it (an own key of PROVIDERS). */
  const providerNow = (ctx: GuardCtx, turnIndex: unknown): string | undefined => {
    const p = ctx.model?.provider;
    if (typeof p !== "string" || !Object.hasOwn(PROVIDERS, p)) return undefined;
    if (turn0Only && PROVIDERS[p] === "Claude" && turnIndex !== 0) return undefined;
    return p;
  };

  pi.on("turn_start", async (e, ctx) => {
    let shown = false;
    const clear = (): void => {
      if (!shown) return;
      shown = false;
      try { ctx.ui?.setStatus(STATUS_KEY, undefined); } catch { /* a stale ctx */ }
    };
    try {
      const signal = ctx.signal;
      if (signal === undefined || signal.aborted) return;
      let provider = providerNow(ctx, e?.turnIndex);
      if (provider === undefined) return;
      const wake = new AbortController();
      const onAbort = (): void => wake.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      waits.add(wake);
      try {
        let label: string | undefined;
        for (;;) {
          if (wake.signal.aborted) return;
          provider = providerNow(ctx, e?.turnIndex); // re-read after every wake: a model switch releases or moves the wait
          if (provider === undefined) return;
          const d = decide(provider);
          if (d === undefined) return;
          if (d.label !== label) {
            const first = label === undefined;
            label = d.label;
            shown = true;
            ctx.ui?.setStatus(STATUS_KEY, label);
            if (first && ctx.hasUI === true) {
              const t = now();
              if (lastNotifyAt === undefined || t - lastNotifyAt >= NOTIFY_SPACING_MS) {
                lastNotifyAt = t;
                ctx.ui?.notify(label, "warning");
              }
            }
          }
          const ms = Math.min(SLICE_MAX_MS, Math.max(SLICE_MIN_MS, d.untilMs - now()));
          await sleep(Number.isFinite(ms) ? ms : SLICE_MAX_MS, wake.signal);
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        waits.delete(wake);
        clear();
      }
    } catch {
      clear();
    }
  });

  // quitting or replacing the session must not leave a sleeping handler behind
  pi.on("session_shutdown", () => {
    for (const w of waits) w.abort();
  });
}

export default function (pi: PiLike): void {
  register(pi, { paths: PATHS, claudeTurn0Only: CLAUDE_TURN0_ONLY });
}
