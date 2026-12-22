// The OpenAI subscription usage poller (lc68-T3): a tick-driven state machine that reads ONLY
// the openai-codex entry of pi's auth.json and asks the ChatGPT usage endpoint for the 5-hour
// and weekly windows. The reading stays in memory (onReading), never a file. Every effect
// (clock, random, fetch, files) is injected, so the schedule is tested with a fake clock.
// Security rules (binding): the token and account id are locals of the request path only
// (never a field, log field, state or error); the TLS refusal comes BEFORE any secret is read;
// log fields are only state/status/reason; catch blocks bind no error; the url is a test seam.
import { boundedFetch, tlsVerificationDisabled } from "./boundedfetch.ts";
import { backoffMs, PAUSE_MS } from "./claudepoll.ts";
import { authSignature, readOpenAiAuth } from "./openaicreds.ts";
import { parseOpenAiUsage, type OpenAiReading } from "../shared/openaiusage.ts";
import type { OpenAiPollState } from "../shared/usage.ts";

export const OPENAI_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"; // hard-coded: the token never goes elsewhere

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;
const RETRY_AFTER_CAP_S = 600; // a hostile Retry-After cannot silence us for longer
const FLOOR_MS = 30_000; // never two attempts closer than this
const CADENCE_MS = 300_000; // regular poll, +-10 % jitter
const FIRST_POLL_MS = [5_000, 30_000] as const; // the first poll lands 5..30 s after the first tick

export interface OpenAiPoller { start(): void; stop(): void; tick(): Promise<void> /* never rejects */ }

interface Outcome { state: OpenAiPollState; reading?: OpenAiReading }

export function createOpenAiPoller(o: {
  authFile: string;
  log(event: string, fields: Record<string, string | number>): void;
  onState(state: OpenAiPollState, checkedAtMs: number): void;
  onReading(r: OpenAiReading): void; // memory only: called ONLY with a parsed 200, never with a state
  now?: () => number; random?: () => number;
  url?: string; // TEST seam only, never a config key
  fetchFn?: typeof fetch; // TEST seam only
  timeoutMs?: number; tickMs?: number;
}): OpenAiPoller {
  const now = o.now ?? Date.now;
  const random = o.random ?? Math.random;
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;

  let nextRegularAt: number | undefined;
  let floorUntil = 0;
  let backoffUntil = 0;
  let pauseUntil = 0;
  let backoffN = 0;
  let authFails = 0;
  let inFlight = false;
  let lastFail: string | undefined;
  let lastState: OpenAiPollState | undefined;
  let lastSig: string | undefined;
  const logged = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const logOnce = (event: string, reason: string): void => {
    const k = `${event}:${reason}`;
    if (logged.has(k)) return;
    logged.add(k);
    o.log(event, { reason });
  };
  // a repeated identical failure is logged once: only a failure key that differs from the
  // previous failed attempt's is a line
  const logFailed = (f: { status: number } | { reason: string }): void => {
    const key = "status" in f ? `status:${f.status}` : `reason:${f.reason}`;
    if (key === lastFail) return;
    lastFail = key;
    o.log("openai_poll_failed", f);
  };

  /** One attempt. The token lives only in here; nothing it reads is returned. */
  async function attempt(): Promise<Outcome> {
    if (tlsVerificationDisabled()) { // BEFORE any secret is read
      logOnce("openai_poll_failed", "tls-verification-disabled");
      return { state: "unavailable" };
    }
    const auth = readOpenAiAuth(o.authFile, now());
    if (!auth.ok) { // no request, no attempt counted
      logOnce("openai_auth_unusable", auth.reason);
      return { state: auth.reason === "expired" ? "token_expired" : "no_credentials" };
    }
    const backOff = (retryAfter: string | null): void => {
      backoffN++;
      let delay = backoffMs(backoffN);
      const ra = Number(retryAfter ?? "");
      if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra, RETRY_AFTER_CAP_S) * 1000);
      backoffUntil = now() + delay;
    };
    let res: Awaited<ReturnType<typeof boundedFetch>> | undefined;
    try {
      res = await boundedFetch(o.url ?? OPENAI_USAGE_URL, {
        headers: {
          authorization: `Bearer ${auth.token}`,
          "chatgpt-account-id": auth.accountId,
          accept: "application/json",
          "user-agent": "herdr-webui usage-poll",
        },
        timeoutMs,
        maxBytes: MAX_BYTES,
        ...(o.fetchFn !== undefined ? { fetchFn: o.fetchFn } : {}),
      });
    } catch {
      res = undefined; // network, timeout, a redirect: the helper's fixed error, nothing to read
    }
    if (res === undefined) {
      backOff(null);
      logFailed({ reason: "network" });
      return { state: "unavailable" };
    }
    const status = res.status;
    if (status === 401) {
      authFails++;
      pauseUntil = now() + PAUSE_MS[Math.min(authFails, 3) - 1]!;
      logFailed({ status });
      return { state: "unauthorized" };
    }
    if (status !== 200) { // 403 (bot filter, NOT an auth pause), 429, any other 4xx/5xx: back off
      backOff(res.retryAfter);
      logFailed({ status });
      return { state: status === 429 ? "rate_limited" : "unavailable" };
    }
    let raw: unknown;
    try {
      raw = res.body === undefined ? undefined : JSON.parse(res.body);
    } catch {
      raw = undefined;
    }
    const reading = parseOpenAiUsage(raw, now());
    if (reading === undefined) {
      logFailed({ reason: "bad_body" });
      return { state: "unavailable" };
    }
    backoffN = 0;
    authFails = 0;
    lastFail = undefined; // the next failure is a line again
    return { state: "ok", reading };
  }

  async function poll(t: number): Promise<void> {
    inFlight = true;
    let out: Outcome = { state: "unavailable" };
    try {
      floorUntil = Math.max(floorUntil, t + FLOOR_MS);
      nextRegularAt = t + CADENCE_MS * (0.9 + 0.2 * random()); // every attempt schedules the next regular one
      out = await attempt();
    } catch {
      out = { state: "unavailable" }; // never a throw out of the poller
    } finally {
      inFlight = false;
    }
    if (out.state !== lastState) o.log("openai_poll_state", { state: out.state });
    lastState = out.state; // before the callbacks: the bookkeeping stands even if a subscriber throws
    try { o.onState(out.state, now()); } catch { /* a subscriber cannot skip the bookkeeping */ }
    if (out.reading !== undefined) {
      try { o.onReading(out.reading); } catch { /* same */ }
    }
  }

  async function run(): Promise<void> {
    if (inFlight) return;
    const t = now();
    if (nextRegularAt === undefined) nextRegularAt = t + FIRST_POLL_MS[0] + Math.floor(random() * (FIRST_POLL_MS[1] - FIRST_POLL_MS[0]));
    const sig = authSignature(o.authFile);
    const changed = lastSig !== undefined && sig !== lastSig;
    lastSig = sig;
    if (changed && (lastState === "no_credentials" || lastState === "token_expired")) nextRegularAt = Math.min(nextRegularAt, t); // pi wrote a new login
    if (t < pauseUntil || t < backoffUntil || t < floorUntil) return; // a running back-off wins over the schedule
    if (t < nextRegularAt) return;
    await poll(t);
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
