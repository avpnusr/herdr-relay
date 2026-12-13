// Quota guard: a pi extension that waits at the start of a turn while the quota window of the provider of
// the CURRENT model is used up, and lets the turn run when it is back — or SWITCHES the session to the
// radius twin of the same model id when the current provider is over and radius has room, and back home
// when the owner's quotaFailover setting says so (return / stay / off). The wait IS the resume; a switch
// is executed at most once per turn_start handler call and then the turn runs. It reads four fixed files
// (baked at install time: never HOME, XDG_*, PI_* or the cwd), sleeps, sets a status line and appends
// home-marker entries through pi. No network, no command, no other file write, no herdr event. Fails open
// on anything it does not understand and never throws into pi. The decision logic lives in
// src/shared/quotaguard.ts (decideRoute, spec rules 1-8); this file only reads, decides and acts.
// See docs/superpowers/specs/2026-12-12-provider-failover-design.md.
import { setTimeout as delay } from "node:timers/promises";
import { readBounded } from "../lib/readbounded.ts";
import {
  DEFAULT_QUOTA_GUARD, PROVIDERS, PRIMARIES, decideRoute, decideWait, formatUntil, parseFailoverSetting,
  parseGuardSettings, radiusOver, type Failover, type QuotaGuard, type Route, type WaitDecision,
} from "../../src/shared/quotaguard.ts";
import { parseClaudeUsage, parseOllamaUsageFile, parseRadiusUsageFile } from "../../src/shared/usage.ts";
import type { ClaudeFile, OllamaFile, RadiusFile } from "../../src/shared/usage.ts";
import { PATHS } from "./paths.ts";

export interface GuardPaths { readonly claude: string; readonly ollama: string; readonly settings: string; readonly radius?: string }
export interface GuardCtx {
  model?: { provider?: unknown; id?: unknown };
  signal?: AbortSignal;
  hasUI?: boolean;
  ui?: { setStatus(key: string, text: string | undefined): void; notify(msg: string, level?: string): void };
  modelRegistry?: { find(provider: string, id: string): unknown };
  sessionManager?: { getBranch(): unknown[] };
}
export interface PiLike {
  on(event: string, fn: (e: { turnIndex?: unknown; model?: unknown }, ctx: GuardCtx) => Promise<void> | void): void;
  /** [lc42] switches the session's model; called only inside handlers, never at load */
  setModel?(m: unknown): Promise<boolean>;
  /** [lc42] appends a custom entry to the session branch; called only inside handlers, never at load */
  appendEntry?(type: string, data: unknown): void;
}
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
const MODEL_ID_MAX = 512; // a hostile model id is refused, never looked up
const HOME_MARKER = "quota-guard-home"; // the custom entry type on the session branch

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

/** The session's model id, only when it is a sane string (twins are matched by the exact id). */
const modelIdNow = (ctx: GuardCtx): string | undefined => {
  const id = ctx.model?.id;
  return typeof id === "string" && id.length > 0 && id.length <= MODEL_ID_MAX ? id : undefined;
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
  let lastNotifyAt: number | undefined; // the wait limiter lives in this closure: no module state

  // [lc42] the failover state, all closure-local like the wait limiter
  let home: { provider: string; modelId: string } | undefined; // the primary the guard moved the session away from
  let expected: { provider: string; modelId: string } | undefined; // our own switch target, set around the await
  let switchStatus = false; // [lc42 fix] a switch status line is live beyond its turn (executeSwitch keeps it) until cleared

  /** The provider of the model NOW, only when the guard covers it (an own key of PROVIDERS). */
  const providerNow = (ctx: GuardCtx, turnIndex: unknown): string | undefined => {
    const p = ctx.model?.provider;
    if (typeof p !== "string" || !Object.hasOwn(PROVIDERS, p)) return undefined;
    if (turn0Only && PROVIDERS[p] === "Claude" && turnIndex !== 0) return undefined;
    return p;
  };

  /** [lc42 fix] clear a live switch status line: at the next turn_start that routes run (the
   *  switch happened, the turn ran, the leftover label must not linger into the next one) and
   *  in the foreign model_select branch (the owner moved the session by hand). Own bookkeeping,
   *  never fatal. */
  const clearSwitchStatus = (ctx: GuardCtx): void => {
    if (!switchStatus) return;
    switchStatus = false;
    try { ctx?.ui?.setStatus(STATUS_KEY, undefined); } catch { /* a stale ctx */ }
  };

  /** Everything a route decision needs, read from the baked paths. */
  const readSituation = (provider: string): { config: QuotaGuard; failover: Failover; claude?: ClaudeFile; ollama?: OllamaFile; radius?: RadiusFile } => {
    const settingsText = read(paths.settings, SETTINGS_MAX_BYTES, uid);
    const config: QuotaGuard = settingsText === undefined ? DEFAULT_QUOTA_GUARD : parseGuardSettings(settingsText);
    const failover: Failover = settingsText === undefined ? "return" : parseFailoverSetting(settingsText);
    const name = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;
    // the current provider's file, plus radius for a primary (the switch target), plus BOTH primaries
    // while on radius (the home room check) -- never a file the decision cannot use
    const claude = name === "Claude" || name === "Radius" ? parseClaudeUsage(parseJson(read(paths.claude, USAGE_MAX_BYTES, uid))) : undefined;
    const ollama = name === "Ollama" || name === "Radius" ? parseOllamaUsageFile(parseJson(read(paths.ollama, USAGE_MAX_BYTES, uid))) : undefined;
    // paths.radius may be absent (an older install): no reading, so never a switch TO radius
    const radius = paths.radius === undefined ? undefined : parseRadiusUsageFile(parseJson(read(paths.radius, USAGE_MAX_BYTES, uid)));
    return { config, failover, ...(claude !== undefined ? { claude } : {}), ...(ollama !== undefined ? { ollama } : {}), ...(radius !== undefined ? { radius } : {}) };
  };

  /** The route for the turn (spec rules 1-8, pure, in src/shared). */
  const routeNow = (provider: string, ctx: GuardCtx, turnIndex: unknown, s: ReturnType<typeof readSituation>): Route => {
    const id = modelIdNow(ctx) ?? "";
    const find = (p: string): boolean => {
      try { return ctx.modelRegistry?.find(p, id) !== undefined; } catch { return false; }
    };
    // the marker counts only on radius, for THIS model, and only for a primary
    const homeNow = home !== undefined && provider === "radius" && home.modelId === id && (PRIMARIES as readonly string[]).includes(home.provider) ? home.provider : undefined;
    // a hostile or missing turnIndex is never 0: no home switch on it
    const ti = turnIndex === 0 ? 0 : 1;
    return decideRoute({
      provider, modelId: id, turnIndex: ti, nowMs: now(), config: s.config, failover: s.failover,
      ...(s.claude !== undefined ? { claude: s.claude } : {}), ...(s.ollama !== undefined ? { ollama: s.ollama } : {}),
      ...(s.radius !== undefined ? { radius: s.radius } : {}), ...(homeNow !== undefined ? { home: homeNow } : {}),
      primaryTwins: PRIMARIES.filter(find), radiusTwin: find("radius"),
    });
  };

  /** Today's decision for the CURRENT provider (spec rule 7's stay-put): the wait, never a switch. */
  const todayWait = (provider: string, ctx: GuardCtx, s: ReturnType<typeof readSituation>): WaitDecision | undefined => {
    if (!s.config.on) return undefined;
    if ((PRIMARIES as readonly string[]).includes(provider)) {
      return decideWait({ provider, nowMs: now(), ...(s.claude !== undefined ? { claude: s.claude } : {}), ...(s.ollama !== undefined ? { ollama: s.ollama } : {}), config: s.config });
    }
    // radius: today = wait out an exhausted radius until the period end
    const ro = radiusOver(s.radius, modelIdNow(ctx) ?? "", s.config.percent, now());
    return ro !== undefined && ro.over ? { untilMs: ro.endMs, label: `Waiting for Radius quota until ${formatUntil(ro.endMs)} (guard ${s.config.percent} %)` } : undefined;
  };

  /**
   * Execute one switch (rule 6: once per turn_start call). The expected target is set BEFORE the await so
   * the guard's own model_select (which fires synchronously inside setModel, per the spike) is recognised
   * by comparison, never by timing. A false or a throw = stay put (rule 7); the marker is bookkeeping and
   * never fatal. The switch notify has NO spacing limiter: every switch spends money and is said once.
   */
  const executeSwitch = async (route: { to: string; label: string }, provider: string, ctx: GuardCtx): Promise<boolean> => {
    const id = modelIdNow(ctx) ?? "";
    let twin: unknown;
    try { twin = ctx.modelRegistry?.find(route.to, id); } catch { twin = undefined; }
    if (twin === undefined || typeof pi.setModel !== "function") return false;
    expected = { provider: route.to, modelId: id };
    let ok = false;
    try { ok = await pi.setModel(twin); } catch { ok = false; }
    expected = undefined;
    if (ok !== true) return false;
    const label = route.label;
    try {
      ctx.ui?.setStatus(STATUS_KEY, label);
      switchStatus = true; // [lc42 fix] the status line outlives this turn until the next run turn or a foreign select clears it
      if (ctx.hasUI === true) ctx.ui?.notify(label, "warning"); // every switch, never spaced out
    } catch { /* a stale ctx */ }
    try {
      if (route.to === "radius") {
        home = { provider, modelId: id }; // record where the guard moved the session away from
        pi.appendEntry?.(HOME_MARKER, { provider, modelId: id });
      } else {
        home = undefined; // back on a primary: the marker is cleared
        pi.appendEntry?.(HOME_MARKER, { cleared: true });
      }
    } catch { /* the marker never blocks a switch */ }
    return true;
  };

  /** Rebuild the home marker from the session branch (never the whole file: abandoned branches are other histories). */
  const readHomeFromBranch = (ctx: GuardCtx): void => {
    home = undefined;
    let branch: unknown;
    try { branch = ctx.sessionManager?.getBranch(); } catch { return; }
    if (!Array.isArray(branch)) return;
    for (let i = branch.length - 1; i >= 0; i--) { // the latest entry on the branch wins
      const e = branch[i];
      if (typeof e !== "object" || e === null) continue;
      const r = e as Record<string, unknown>;
      if (r.customType !== HOME_MARKER) continue;
      const d = r.data;
      if (typeof d !== "object" || d === null) return;
      const dd = d as Record<string, unknown>;
      if (dd.cleared === true) return; // cleared: nothing earlier on the branch counts
      if (typeof dd.provider === "string" && typeof dd.modelId === "string" && (PRIMARIES as readonly string[]).includes(dd.provider)) {
        home = { provider: dd.provider, modelId: dd.modelId };
      }
      return;
    }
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
      let switchSpent = false; // rule 6: at most ONE switch attempt per handler call, success or failure
      try {
        let label: string | undefined;
        for (;;) {
          if (wake.signal.aborted) return;
          provider = providerNow(ctx, e?.turnIndex); // re-read after every wake: a model switch releases or moves the wait
          if (provider === undefined) return;
          const s = readSituation(provider);
          const route = routeNow(provider, ctx, e?.turnIndex, s);
          let d: WaitDecision | undefined;
          if (!s.config.on) { clearSwitchStatus(ctx); return; } // the guard off: run, exactly today
          if (route.kind === "run") { clearSwitchStatus(ctx); return; } // [lc42 fix] a run turn clears a leftover switch status
          if (route.kind === "switch") {
            if (!switchSpent) {
              switchSpent = true;
              if (await executeSwitch(route, provider, ctx)) {
                shown = false; // the switch status stays for the turn; the wait's clear() must not wipe it
                return; // executed once: the turn runs
              }
            }
            // rule 7: stay put. Today's outcome for the CURRENT model: a primary over waits (rule 2),
            // an exhausted radius waits until the period end, a roomy radius just runs.
            d = todayWait(provider, ctx, s);
            if (d === undefined) return;
          } else {
            d = { untilMs: route.untilMs, label: route.label };
          }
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

  // [lc42] our own switch is recognised by comparison with the expected target, never by timing
  pi.on("model_select", (e, ctx) => {
    const m = (e as { model?: unknown })?.model;
    let provider: unknown;
    let id: unknown;
    if (typeof m === "string") id = m;
    else if (typeof m === "object" && m !== null) {
      provider = (m as Record<string, unknown>).provider;
      id = (m as Record<string, unknown>).id;
    }
    const own = expected !== undefined && id === expected.modelId && (provider === undefined || provider === expected.provider);
    if (own) return;
    clearSwitchStatus(ctx); // [lc42 fix] the owner moved the session by hand: a leftover switch status goes with it
    if (home === undefined) return;
    home = undefined; // a foreign model_select releases the marker: the owner moved the session by hand
    try { pi.appendEntry?.(HOME_MARKER, { cleared: true }); } catch { /* never fatal */ }
  });

  // the marker is rebuilt from the branch at every session (re)start and tree change
  pi.on("session_start", (_e, ctx) => readHomeFromBranch(ctx));
  pi.on("session_tree", (_e, ctx) => readHomeFromBranch(ctx));

  // quitting or replacing the session must not leave a sleeping handler behind
  pi.on("session_shutdown", () => {
    for (const w of waits) w.abort();
  });
}

export default function (pi: PiLike): void {
  register(pi, { paths: PATHS, claudeTurn0Only: CLAUDE_TURN0_ONLY });
}