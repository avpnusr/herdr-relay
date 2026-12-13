// The Radius usage poller (lc42 T3): a tick-driven state machine that reads the API key
// from a file holding ONLY the key, asks the gateway for the org's billing state (context
// once, then membership and balance) and writes the whole reading into radius-usage.json
// next to the Claude file. Every effect (clock, random, fetch, files) is injected, so the
// schedule is tested with a fake clock and a fake fetch. Security rules (binding, the
// claudepoll.ts pattern): the key is a local of the request path only (never a field of the
// poller, a log field, a state, an error or a file); the TLS refusal comes BEFORE any
// secret is read; log fields are only state/status/reason; catch blocks bind no error; the
// usage file is read inside writeRadiusUsage, i.e. AFTER the fetches returned.
import { boundedFetch, tlsVerificationDisabled } from "./boundedfetch.ts";
import { backoffMs, PAUSE_MS } from "./claudepoll.ts";
import { parseRadiusReading, type RadiusFile, type RadiusPollState } from "../shared/usage.ts";
import { readRadiusKey } from "./radiuskey.ts";
import { writeRadiusUsage } from "./radiuswrite.ts";

export const RADIUS_BASE_URL = "https://radius.pi.dev"; // hardcoded: the key must never be sent anywhere else

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024; // each body is capped; the file cap (8 KiB) is far under this
const RETRY_AFTER_CAP_S = 600; // a hostile Retry-After cannot silence us for longer (same value as usage.ts)
const FLOOR_MS = 30_000; // never two attempts closer than this
const CADENCE_MS = 300_000; // regular poll, +-10 % jitter
const NEAR_CADENCE_MS = 60_000; // while the reading is within 10 points / 10 USD of over
const FIRST_POLL_MS = [5_000, 30_000] as const; // the first poll lands 5..30 s after the first tick

export interface RadiusPoller { start(): void; stop(): void; tick(): Promise<void> /* never rejects */ }

interface Outcome { state: RadiusPollState; written: boolean }

export function createRadiusPoller(o: {
  keyFile: string;
  radiusFile: string;
  log(event: string, fields: Record<string, string | number>): void;
  onState(state: RadiusPollState, checkedAtMs: number): void;
  onWritten(): void;
  near?(): boolean; // true while the reading is near the guard limit: the 60 s cadence
  now?: () => number;
  random?: () => number;
  url?: string; // TEST seam only, never a config key
  fetchFn?: typeof fetch; // TEST seam only
  timeoutMs?: number;
  tickMs?: number;
}): RadiusPoller {
  const now = o.now ?? Date.now;
  const random = o.random ?? Math.random;
  const base = o.url ?? RADIUS_BASE_URL;
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;

  let nextRegularAt: number | undefined;
  let floorUntil = 0;
  let backoffUntil = 0;
  let pauseUntil = 0;
  let backoffN = 0;
  let authFails = 0;
  let inFlight = false;
  let lastFail: string | undefined;
  let lastState: RadiusPollState | undefined;
  const logged = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const logOnce = (event: string, reason: string): void => {
    const k = `${event}:${reason}`;
    if (logged.has(k)) return;
    logged.add(k);
    o.log(event, { reason });
  };
  // a repeated identical failure is logged once: only a failure key (`status:<n>` / `reason:<word>`)
  // that differs from the previous failed attempt's is a line; a written 200 clears it
  const logFailed = (f: { status: number } | { reason: string }): void => {
    const key = "status" in f ? `status:${f.status}` : `reason:${f.reason}`;
    if (key === lastFail) return;
    lastFail = key;
    o.log("radius_poll_failed", f);
  };

  /** One bounded GET. The key lives only in here; nothing it reads is returned. */
  const get = async (path: string, key: string): Promise<{ ok: true; raw: unknown } | { ok: false; state: RadiusPollState }> => {
    let res: Awaited<ReturnType<typeof boundedFetch>> | undefined;
    try {
      res = await boundedFetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": "herdr-webui usage-poll" },
        timeoutMs,
        maxBytes: MAX_BYTES,
        ...(o.fetchFn !== undefined ? { fetchFn: o.fetchFn } : {}),
      });
    } catch {
      res = undefined; // network, timeout, a redirect: the helper's fixed error, nothing to read
    }
    if (res === undefined) {
      logFailed({ reason: "network" });
      return { ok: false, state: "unavailable" };
    }
    if (res.status === 401 || res.status === 403) {
      authFails++;
      pauseUntil = now() + PAUSE_MS[Math.min(authFails, 3) - 1]!;
      logFailed({ status: res.status });
      return { ok: false, state: "unauthorized" };
    }
    if (res.status >= 400) { // 429, 5xx and any other 4xx: back off
      backoffN++;
      let delay = backoffMs(backoffN);
      const ra = Number(res.retryAfter ?? "");
      if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra, RETRY_AFTER_CAP_S) * 1000);
      backoffUntil = now() + delay;
      logFailed({ status: res.status });
      return { ok: false, state: res.status === 429 ? "rate_limited" : "unavailable" };
    }
    if (res.status !== 200) {
      logFailed({ status: res.status });
      return { ok: false, state: "unavailable" };
    }
    let raw: unknown;
    try {
      raw = res.body === undefined ? undefined : JSON.parse(res.body);
    } catch {
      raw = undefined;
    }
    if (raw === undefined) {
      logFailed({ reason: "bad_body" });
      return { ok: false, state: "unavailable" };
    }
    return { ok: true, raw };
  };

  /** One attempt (the three calls). The key is read per attempt, never cached. */
  async function attempt(): Promise<Outcome> {
    if (tlsVerificationDisabled()) { // BEFORE any secret is read
      logOnce("radius_poll_failed", "tls-verification-disabled");
      return { state: "unavailable", written: false };
    }
    const k = readRadiusKey(o.keyFile);
    if (!k.ok) { // no request, no attempt counted
      logOnce("radius_key_unusable", k.reason);
      return { state: "no_key", written: false };
    }
    const ctx = await get("/v1/context", k.key);
    if (!ctx.ok) return { state: ctx.state, written: false };
    // the org id for the billing paths, read strictly (never interpolated raw)
    const org = typeof (ctx.raw as Record<string, unknown> | null)?.["organization"] === "object" && (ctx.raw as Record<string, unknown>)["organization"] !== null
      ? ((ctx.raw as Record<string, unknown>)["organization"] as Record<string, unknown>)["id"] : undefined;
    if (typeof org !== "string" || org.length === 0 || org.length > 256 || !/^[!-~]+$/.test(org)) {
      logFailed({ reason: "bad_body" });
      return { state: "unavailable", written: false };
    }
    const orgPath = encodeURIComponent(org);
    const membership = await get(`/v1/organizations/${orgPath}/billing/membership`, k.key);
    if (!membership.ok) return { state: membership.state, written: false };
    const balance = await get(`/v1/organizations/${orgPath}/billing/balance`, k.key);
    if (!balance.ok) return { state: balance.state, written: false };
    const reading: RadiusFile | undefined = parseRadiusReading({ context: ctx.raw, membership: membership.raw, balance: balance.raw }, now());
    if (reading === undefined) {
      logFailed({ reason: "bad_body" });
      return { state: "unavailable", written: false };
    }
    if (!writeRadiusUsage(o.radiusFile, reading)) { // after the fetches: the file is read now
      logFailed({ reason: "write" });
      return { state: "unavailable", written: false };
    }
    backoffN = 0;
    authFails = 0;
    lastFail = undefined; // the next failure is a line again
    return { state: "ok", written: true };
  }

  async function poll(t: number): Promise<void> {
    inFlight = true;
    let out: Outcome = { state: "unavailable", written: false };
    try {
      floorUntil = Math.max(floorUntil, t + FLOOR_MS);
      let near = false;
      try { near = o.near?.() === true; } catch { /* a throwing subscriber never changes the cadence */ }
      nextRegularAt = t + (near ? NEAR_CADENCE_MS : CADENCE_MS * (0.9 + 0.2 * random())); // every attempt schedules the next one
      out = await attempt();
    } catch {
      out = { state: "unavailable", written: false }; // never a throw out of the poller
    } finally {
      inFlight = false;
    }
    if (out.state !== lastState) o.log("radius_poll_state", { state: out.state });
    lastState = out.state; // before the callbacks: the bookkeeping stands even if a subscriber throws
    try { o.onState(out.state, now()); } catch { /* a subscriber cannot skip the bookkeeping */ }
    if (out.written) {
      try { o.onWritten(); } catch { /* same */ }
    }
  }

  async function run(): Promise<void> {
    if (inFlight) return;
    const t = now();
    if (nextRegularAt === undefined) nextRegularAt = t + FIRST_POLL_MS[0] + Math.floor(random() * (FIRST_POLL_MS[1] - FIRST_POLL_MS[0]));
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