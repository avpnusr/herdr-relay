// The Claude usage poller: a tick-driven state machine that reads the Claude Code OAuth token
// (read-only, never refreshed), asks the undocumented usage endpoint for both windows and
// merge-writes them into claude-usage.json (T8 wires it into the usage service). Every effect
// (clock, random, fetch, files) is injected, so the schedule is tested with a fake clock.
// Security rules (binding): the token is a local of the request path only (never a field of the
// poller, a log field, a state, an error or a file); the TLS refusal comes BEFORE any secret is
// read; log fields are only state/status/reason; catch blocks bind no error; the usage file is
// read inside writeClaudeUsage, i.e. AFTER the fetch returned.
import { boundedFetch, tlsVerificationDisabled } from "./boundedfetch.ts";
import { credentialsSignature, readClaudeToken } from "./claudecreds.ts";
import { writeClaudeUsage } from "./claudewrite.ts";
import { parseClaudeOauthUsage, type ClaudePollState } from "../shared/usage.ts";
import { CAP_MS } from "../shared/quotaguard.ts";

export const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

const RETRY_AFTER_CAP_S = 600; // a hostile Retry-After cannot silence us for longer (same value as usage.ts)
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;
const FLOOR_MS = 30_000; // never two requests closer than this
const CADENCE_MS = 300_000; // regular poll, +-10 % jitter
const RESET_OFFSETS_MS = [5_000, 35_000, 65_000]; // try n of a reset: each at least one floor after the previous
const RESET_REGISTER_UNTIL_MS = 70_000; // a reset is registered only until r + 70 s
const RESET_KEEP_MS = 120_000; // every entry (tombstones too) is dropped after r + 120 s
const RESET_MATCH_S = 60; // two resets this close are the same reset
export const PAUSE_MS = [30 * 60_000, 2 * 3_600_000, 6 * 3_600_000]; // 401/403, escalating (shared with the Radius poller)

export interface ClaudePoller { start(): void; stop(): void; tick(): Promise<void> /* never rejects */ }
export interface KnownReset { window: "5h" | "7d"; resetsAt: number /* epoch s */ }

/** n >= 1: 1, 2, 4 ... capped at 30 minutes. */
export function backoffMs(n: number): number {
  return Math.min(30, 2 ** (n - 1)) * 60_000;
}

interface ResetEntry { window: "5h" | "7d"; r: number; tries: number; done: boolean }
interface Outcome { state: ClaudePollState; written: boolean }

export function createClaudePoller(o: {
  credentialsFile: string; claudeFile: string;
  log(event: string, fields: Record<string, string | number>): void;
  onState(state: ClaudePollState, checkedAtMs: number): void;
  onWritten(): void;
  knownResets(): KnownReset[];
  freshestReadAt?(): number | undefined;
  now?: () => number; random?: () => number;
  url?: string; fetchFn?: typeof fetch; timeoutMs?: number; // TEST seams only, never a config key
  tickMs?: number;
}): ClaudePoller {
  const now = o.now ?? Date.now;
  const random = o.random ?? Math.random;
  const url = o.url ?? CLAUDE_USAGE_URL;

  let nextRegularAt: number | undefined;
  let floorUntil = 0;
  let backoffUntil = 0;
  let pauseUntil = 0;
  let backoffN = 0;
  let authFails = 0;
  let pauseEarlyUsed = false;
  let inFlight = false;
  let lastSig: string | undefined;
  let lastState: ClaudePollState | undefined;
  const resets = new Map<string, ResetEntry>();
  const logged = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const logOnce = (event: string, reason: string): void => {
    const k = `${event}:${reason}`;
    if (logged.has(k)) return;
    logged.add(k);
    o.log(event, { reason });
  };

  // a repeated identical failure is logged once: only a failure key (`status:<n>` / `reason:<word>`) that differs from the
  // previous failed attempt's is a line; a written 200 clears it
  let lastFail: string | undefined;
  const logFailed = (f: { status: number } | { reason: string }): void => {
    const key = "status" in f ? `status:${f.status}` : `reason:${f.reason}`;
    if (key === lastFail) return;
    lastFail = key;
    o.log("claude_poll_failed", f);
  };

  // The service's closures must never be able to stop the poller: a throw means "nothing known".
  const known = (): KnownReset[] => {
    try { return o.knownResets(); } catch { return []; }
  };
  const freshest = (): number | undefined => {
    try { return o.freshestReadAt?.(); } catch { return undefined; }
  };

  /** One attempt. The token lives only in here; nothing it reads is returned. */
  async function attempt(due: ResetEntry[]): Promise<Outcome> {
    if (tlsVerificationDisabled()) { // BEFORE any secret is read
      logOnce("claude_poll_failed", "tls-verification-disabled");
      return { state: "unavailable", written: false };
    }
    const tok = readClaudeToken(o.credentialsFile, now());
    if (!tok.ok) { // no request, no try counted
      logOnce("claude_creds_unusable", tok.reason);
      return { state: tok.reason === "expired" ? "token_expired" : "no_credentials", written: false };
    }
    let res: Awaited<ReturnType<typeof boundedFetch>> | undefined;
    try {
      res = await boundedFetch(url, {
        headers: {
          authorization: `Bearer ${tok.token}`,
          "anthropic-beta": "oauth-2025-04-20",
          accept: "application/json",
          "user-agent": "herdr-webui usage-poll",
        },
        timeoutMs: o.timeoutMs ?? TIMEOUT_MS,
        maxBytes: MAX_BYTES,
        ...(o.fetchFn !== undefined ? { fetchFn: o.fetchFn } : {}),
      });
    } catch {
      res = undefined; // network, timeout, redirect: the helper's fixed error, nothing to read
    } finally {
      floorUntil = Math.max(floorUntil, now() + FLOOR_MS);
      for (const e of due) {
        e.tries++;
        if (e.tries >= 3) e.done = true; // out of tries: a tombstone (a resolved entry is tombstoned where the answer is read)
      }
    }
    if (res === undefined) {
      logFailed({ reason: "network" });
      return { state: "unavailable", written: false };
    }
    const status = res.status;
    if (status === 401 || status === 403) {
      authFails++;
      pauseUntil = now() + PAUSE_MS[Math.min(authFails, 3) - 1]!; // pauseEarlyUsed is NOT reset here: a flapping file would earn an early end per 401
      logFailed({ status });
      return { state: "unauthorized", written: false };
    }
    if (status >= 400) { // 429, 5xx and any other 4xx (a removed endpoint is not an auth problem): back off
      backoffN++;
      let delay = backoffMs(backoffN);
      const ra = Number(res.retryAfter ?? "");
      if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra, RETRY_AFTER_CAP_S) * 1000);
      backoffUntil = now() + delay;
      logFailed({ status });
      return { state: status === 429 ? "rate_limited" : "unavailable", written: false };
    }
    if (status !== 200) {
      logFailed({ status });
      return { state: "unavailable", written: false };
    }
    let raw: unknown;
    try {
      raw = res.body === undefined ? undefined : JSON.parse(res.body);
    } catch {
      raw = undefined;
    }
    const reading = parseClaudeOauthUsage(raw, now());
    if (reading === undefined) {
      logFailed({ reason: "bad_body" });
      return { state: "unavailable", written: false };
    }
    const outcome = writeClaudeUsage(o.claudeFile, reading, Math.floor(now() / 1000)); // after the await: the file is read now
    for (const e of due) { // a stale answer (window absent) is NOT a resolution: the retry stays due
      const w = reading.windows[e.window];
      if (w !== undefined && (w.resetsAt === undefined || Math.abs(w.resetsAt - e.r) > RESET_MATCH_S)) e.done = true;
    }
    if (outcome === "written") {
      backoffN = 0;
      authFails = 0;
      pauseEarlyUsed = false; // a success re-arms the one early end
      lastFail = undefined; // and the next failure is a line again
      return { state: "ok", written: true };
    }
    logFailed({ reason: "write" });
    return { state: "unavailable", written: false };
  }

  async function poll(t: number, due: ResetEntry[]): Promise<void> {
    inFlight = true;
    let out: Outcome = { state: "unavailable", written: false };
    try {
      floorUntil = t + FLOOR_MS;
      nextRegularAt = t + CADENCE_MS * (0.9 + 0.2 * random()); // any attempt schedules the next regular one
      out = await attempt(due);
    } catch {
      out = { state: "unavailable", written: false }; // never a throw out of the poller
    } finally {
      inFlight = false;
    }
    if (out.state !== lastState) o.log("claude_poll_state", { state: out.state });
    lastState = out.state; // before the callbacks: the early-end rule reads it
    try { o.onState(out.state, now()); } catch { /* a subscriber cannot skip the bookkeeping above */ }
    if (out.written) {
      try { o.onWritten(); } catch { /* same */ }
    }
  }

  async function run(): Promise<void> {
    if (inFlight) return;
    const t = now();
    if (nextRegularAt === undefined) {
      // restart guard: a fresh file (header path or an earlier poll) postpones the first poll; a future readAt is clamped to now
      const fr = freshest();
      const guard = Math.min(fr !== undefined && Number.isFinite(fr) ? fr : 0, Math.floor(t / 1000)) * 1000 + CADENCE_MS;
      nextRegularAt = Math.max(t + 5_000 + Math.floor(random() * 25_000), guard);
    }
    const sig = credentialsSignature(o.credentialsFile);
    const changed = lastSig !== undefined && sig !== lastSig;
    lastSig = sig;
    if (changed && (lastState === "token_expired" || lastState === "no_credentials")) nextRegularAt = Math.min(nextRegularAt, t); // Claude Code renewed the token
    if (changed && lastState === "unauthorized" && t < pauseUntil && !pauseEarlyUsed) { // at most ONE early end until the next written 200
      pauseUntil = 0;
      pauseEarlyUsed = true;
      nextRegularAt = Math.min(nextRegularAt, t);
    }

    const ks = known();
    for (const k of ks) {
      if (!Number.isFinite(k.resetsAt)) continue;
      const seen = [...resets.values()].some((e) => e.window === k.window && Math.abs(e.r - k.resetsAt) <= RESET_MATCH_S);
      if (!seen && t < k.resetsAt * 1000 + RESET_REGISTER_UNTIL_MS && k.resetsAt * 1000 <= t + CAP_MS["7d"]) {
        resets.set(`${k.window}:${k.resetsAt}`, { window: k.window, r: k.resetsAt, tries: 0, done: false });
      }
    }
    for (const [key, e] of resets) {
      if (t >= e.r * 1000 + RESET_KEEP_MS) { resets.delete(key); continue; } // tombstone, tried or never tried
      if (e.tries === 0 && !e.done && !ks.some((k) => k.window === e.window && Math.abs(k.resetsAt - e.r) <= RESET_MATCH_S)) resets.delete(key); // a moving r cannot grow the map
    }

    if (t < pauseUntil || t < backoffUntil || t < floorUntil) return; // a running back-off wins over a reset poll
    const due: ResetEntry[] = [];
    for (const e of resets.values()) if (!e.done && e.tries < 3 && t >= e.r * 1000 + RESET_OFFSETS_MS[e.tries]!) due.push(e);
    if (t < nextRegularAt && due.length === 0) return;
    await poll(t, due);
  }

  const tick = async (): Promise<void> => {
    try {
      await run();
    } catch {
      inFlight = false; // never rejects; a throw must not wedge the poller
    }
  };

  return {
    tick,
    start() {
      if (timer !== undefined) return; // twice must not double the timer
      timer = setInterval(() => { void tick(); }, o.tickMs ?? 5_000);
      timer.unref();
    },
    stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}
