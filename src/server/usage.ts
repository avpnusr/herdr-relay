// SPIKE (throwaway): the usage service - the Ollama balance poller and the Claude cache-file
// reader. Security rules (binding): the API key is read per fetch (rotation works) and goes
// ONLY to the hardcoded https origin with redirect:"error"; it is never logged, never put in
// an error message or a client-visible state; journal lines carry fixed reasons and HTTP
// status codes only. The Ollama fetch runs at most once per 60 s and honours Retry-After.
// Units: Ollama checkedAt = epoch ms; Claude updatedAt = epoch s (see src/shared/usage.ts).
import { closeSync, fchmodSync, fstatSync, openSync, readSync, constants as fsConstants } from "node:fs";
import { basename, dirname } from "node:path";
import { parseClaudeUsage, parseOllamaBalance, parseRadiusUsageFile, toOllamaFile, type ClaudeUsage, type OllamaUsage, type OpenAiUsage, type RadiusUsage, type Usage } from "../shared/usage.ts";
import { openaiUsageOf, type OpenAiReading } from "../shared/openaiusage.ts";
import { createClaudePoller, type ClaudePoller } from "./claudepoll.ts";
import { createRadiusPoller, type RadiusPoller } from "./radiuspoll.ts";
import { createOpenAiPoller, type OpenAiPoller } from "./openaipoll.ts";
import { ollamaNear, radiusNear, RADIUS_STALE_MS } from "../shared/quotaguard.ts";
import { boundedFetch, tlsVerificationDisabled, type BoundedResponse } from "./boundedfetch.ts";
import { readPrivateFile, writePrivateFile } from "./privatefile.ts";

const OLLAMA_BASE = "https://ollama.com"; // hardcoded: the key must never be sent anywhere else
const FETCH_INTERVAL_MS = 5 * 60_000; // the far poll cadence
const NEAR_INTERVAL_MS = 60_000; // while an Ollama window is within 10 points of the guard threshold
const TICK_MS = 15_000; // the tick that decides; a 60 s tick would land just before the 60 s floor a fetch sets and push the near cadence to 120 s
const FETCH_FLOOR_MS = 60_000; // never more than one attempt per minute, whatever asks
const FETCH_TIMEOUT_MS = 10_000;
const BODY_CAP = 64 * 1024;
const KEY_MAX = 4 * 1024;
const CLAUDE_MAX = 8 * 1024;
const CLAUDE_POLL_MS = 10_000;
const CLAUDE_STALE_S = 6 * 3600;
// [lc42 branch fix] RADIUS_STALE_MS now comes from src/shared/quotaguard.ts (one source with the guard and the web)
const RETRY_AFTER_CAP_S = 600; // a hostile Retry-After cannot silence us for longer

export interface UsageService {
  get(): Usage;
  onChange(cb: (u: Usage) => void): () => void;
  start(): void; // the Ollama poll tick (15 s: 60 s near the guard threshold, else 5 min), the 10 s Claude mtime check and, when claudeCredentialsFile is set, the Claude poller tick, unref'd
  stop(): void;
  /** A subscription or the timer wants fresh data; respects the floor and Retry-After. */
  poke(): void;
}

export function createUsageService(o: {
  keyFile?: string; // ollamaKeyFile; unset = unconfigured, and NO network is ever made
  claudeFile: string;
  log(event: string, fields: Record<string, string | number>): void;
  now?: () => number; // epoch ms
  ollamaBaseUrl?: string; // tests inject a LOCAL fake server; production is the constant
  timeoutMs?: number; // tests inject; production FETCH_TIMEOUT_MS
  ollamaUsageFile: string | undefined; // REQUIRED: where an ok reading is written for the guard; undefined = nothing is written
  guardPercent?: () => number | undefined; // the quota guard percent while it is on; undefined = the far cadence
  tickMs?: number; // the poll tick; tests inject, production 15 s
  claudeCredentialsFile?: string; // [lc38] unset = no Claude poller at all (no request, no read, no log)
  claudePollSeams?: { url?: string; fetchFn?: typeof fetch; random?: () => number; tickMs?: number; timeoutMs?: number }; // TEST ONLY: never fed from config
  radiusKeyFile?: string; // [lc42] unset = no Radius poller at all (no request, no read, no log)
  radiusUsageFile?: string; // [lc42] where the reading is written and read back for the guard (dirname(claudeUsageFile)/radius-usage.json)
  radiusPollSeams?: { url?: string; fetchFn?: typeof fetch; random?: () => number; tickMs?: number; timeoutMs?: number }; // TEST ONLY: never fed from config
  openaiAuthFile?: string; // [lc68] unset = no OpenAI poller at all (no request, no read, no log)
  openaiPollSeams?: { url?: string; fetchFn?: typeof fetch; random?: () => number; tickMs?: number; timeoutMs?: number }; // TEST ONLY: never fed from config
}): UsageService {
  const now = o.now ?? Date.now;
  const base = o.ollamaBaseUrl ?? OLLAMA_BASE;
  const timeoutMs = o.timeoutMs ?? FETCH_TIMEOUT_MS;
  const subs = new Set<(u: Usage) => void>();
  let ollama: OllamaUsage = { state: "unconfigured" };
  let claude: ClaudeUsage = { state: "unconfigured" };
  let claudePoll: Usage["claudePoll"]; // undefined while the poll is off (or has not reported yet)
  let radius: RadiusUsage | undefined = o.radiusUsageFile === undefined ? undefined : { state: "unconfigured" }; // [lc42] absent while the radius file is not wired
  let radiusPoll: Usage["radiusPoll"]; // [lc42] undefined while the poll is off (or has not reported yet)
  let lastRadiusFile: ReturnType<typeof parseRadiusUsageFile>; // the last parsed reading, for the poller's near() callback
  let openai: OpenAiUsage | undefined = o.openaiAuthFile === undefined ? undefined : { state: "unconfigured" }; // [lc68] absent while openaiAuthFile is unset
  let openaiPoll: Usage["openaiPoll"]; // [lc68] undefined while the poll is off (or has not reported yet)
  let lastReading: OpenAiReading | undefined; // [lc68] memory only, never a file
  // checkedAt stays out of the change test (like Ollama's): a repeated state must not push to every client
  const payloadOf = (u: Usage): string =>
    JSON.stringify({
      ollama: { ...u.ollama, checkedAt: undefined },
      claude: u.claude.state === "unconfigured" ? u.claude : { ...u.claude, updatedAt: undefined },
      claudePoll: u.claudePoll === undefined ? undefined : { state: u.claudePoll.state },
      radius: u.radius, // [lc42 branch fix] checkedAt STAYS in the pushed payload: a same-numbers rewrite with a newer reading pushes (an open page ages the real checkedAt)
      radiusPoll: u.radiusPoll === undefined ? undefined : { state: u.radiusPoll.state },
      openai: u.openai, // [lc68] checkedAt STAYS in, like radius
      openaiPoll: u.openaiPoll === undefined ? undefined : { state: u.openaiPoll.state },
    });
  // the initial state is "already known": the first push is the first real reading
  let lastPush = payloadOf({ ollama, claude });
  let inFlight = false;
  let nextAllowedAt = 0;
  let looseModeWarned = false;
  const keyReasons = new Set<string>(); // one journal line per fixed reason per process
  let claudeMtime: number | undefined;
  let claudeIno: number | undefined; // a rename (the writers' atomic write) is a new inode even inside one mtime granule
  let ollamaTimer: NodeJS.Timeout | undefined;
  let claudeTimer: NodeJS.Timeout | undefined;
  let lastAttemptAt = 0; // epoch ms of the last fetch attempt (poke, tick or the start() fetch)
  let usageWriteFailed = false; // one journal line per process
  let cacheDirModeFixed = false; // the 0700 fix runs once, after the first successful write

  const maybePush = (): void => {
    const u: Usage = { ollama, claude, ...(claudePoll !== undefined ? { claudePoll } : {}), ...(radius !== undefined ? { radius } : {}), ...(radiusPoll !== undefined ? { radiusPoll } : {}), ...(openai !== undefined ? { openai } : {}), ...(openaiPoll !== undefined ? { openaiPoll } : {}) };
    const p = payloadOf(u);
    if (p === lastPush) return;
    lastPush = p;
    for (const cb of [...subs]) cb(u);
  };
  // [lc68] re-evaluate the OpenAI reading's stale state (never a fetch): on a reading, the 10 s tick, poke()
  const refreshOpenAi = (): void => {
    if (o.openaiAuthFile === undefined) return;
    openai = openaiUsageOf(lastReading, now());
    maybePush();
  };
  // [lc42] the last parsed radius file, for the poller's near() callback (the 60 s cadence)
  const readRadiusNow = (): void => {
    if (o.radiusUsageFile === undefined) return;
    const r = readPrivateFile(o.radiusUsageFile, 8 * 1024, { requireUid: process.getuid?.() });
    if (!r.ok) {
      if (r.reason === "missing") { radius = { state: "unconfigured" }; maybePush(); } // the normal first state
      return; // unsafe or unreadable: the last state stands
    }
    let raw: unknown;
    try { raw = JSON.parse(r.text); } catch { return; } // a corrupt file keeps the last state
    const p = parseRadiusUsageFile(raw);
    if (p === undefined) return;
    lastRadiusFile = p;
    radius = { state: now() - p.checkedAt > RADIUS_STALE_MS ? "stale" : "ok", checkedAt: p.checkedAt, periodEnd: p.periodEnd, allowance: p.allowance, used: p.used, overflow: p.overflow, available: p.available };
    maybePush();
  };
  // open ONCE with O_NOFOLLOW|O_NONBLOCK and fstat THAT fd: no lstat/open or stat/read
  // swap window - what was checked is what is read (like settingsstore after 64eaf94)
  const readAll = (fd: number, size: number): string => {
    const buf = Buffer.alloc(size);
    let off = 0;
    while (off < size) {
      const n = readSync(fd, buf, off, size - off, off);
      if (n <= 0) break; // EOF (the file shrank)
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  };
  const readKey = (): { key: string } | { reason: string } => {
    let fd: number;
    try {
      fd = openSync(o.keyFile!, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return { reason: code === "ENOENT" ? "missing" : code === "ELOOP" ? "not a regular file" : "unreadable" }; // ELOOP = a symlink
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) return { reason: "not a regular file" };
      if (st.size > KEY_MAX) return { reason: "larger than 4 KiB" };
      if (!looseModeWarned && st.mode & 0o077) {
        looseModeWarned = true;
        o.log("ollama_key_loose", { file: o.keyFile! }); // the path only, never the content
      }
      let text: string;
      try {
        text = readAll(fd, st.size);
      } catch {
        return { reason: "unreadable" };
      }
      const key = text.trim();
      if (key.length === 0 || key.length > KEY_MAX || !/^[!-~]+$/.test(key)) return { reason: "not a usable key" }; // printable ASCII, no whitespace inside
      return { key };
    } finally {
      try { closeSync(fd); } catch { /* never fatal */ }
    }
  };

  // the guard's file: only documented fields, atomic 0600 via the private writer; a failure
  // is journaled once with the fixed reason and never stops the reading from being pushed
  const writeUsageFile = (next: OllamaUsage): void => {
    const f = toOllamaFile(next);
    if (f === undefined) return; // only ok readings, and only the documented fields
    try {
      writePrivateFile(dirname(o.ollamaUsageFile!), basename(o.ollamaUsageFile!), JSON.stringify(f) + "\n");
      if (!cacheDirModeFixed) {
        cacheDirModeFixed = true;
        try {
          // race-free dir mode fix: chmod the fd of the opened directory, never a path
          const dfd = openSync(dirname(o.ollamaUsageFile!), fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
          try {
            const st = fstatSync(dfd);
            const uid = process.getuid?.();
            if (st.isDirectory() && uid !== undefined && st.uid === uid) fchmodSync(dfd, 0o700);
          } finally {
            try { closeSync(dfd); } catch { /* never fatal */ }
          }
        } catch { /* the fix is best effort */ }
      }
    } catch {
      if (!usageWriteFailed) {
        usageWriteFailed = true;
        o.log("ollama_usage_file_failed", { reason: "write" });
      }
    }
  };

  const done = (next: OllamaUsage): void => {
    ollama = next;
    inFlight = false;
    nextAllowedAt = Math.max(nextAllowedAt, now() + FETCH_FLOOR_MS);
    // done(ok) is only ever reached through fetchOllama, which returns early while no key file
    // is configured: no extra keyFile check is needed here
    if (next.state === "ok" && o.ollamaUsageFile !== undefined) writeUsageFile(next);
    maybePush();
  };

  let tlsRefusalLogged = false;
  const fetchOllama = async (): Promise<void> => {
    if (o.keyFile === undefined) return; // unconfigured: no network, ever
    const t = now();
    if (inFlight || t < nextAllowedAt) return;
    lastAttemptAt = t; // every real attempt (poke, tick, start) resets the cadence clock
    if (tlsVerificationDisabled()) {
      // the key would travel with TLS verification off: never send it (checked BEFORE the key is read)
      if (!tlsRefusalLogged) {
        tlsRefusalLogged = true;
        o.log("ollama_fetch_failed", { reason: "tls-verification-disabled" });
      }
      ollama = { state: "unavailable", checkedAt: t };
      maybePush();
      return;
    }
    inFlight = true;
    const k = readKey();
    if ("reason" in k) {
      if (!keyReasons.has(k.reason)) {
        keyReasons.add(k.reason);
        o.log("ollama_key_unusable", { reason: k.reason });
      }
      return done({ state: "unconfigured", checkedAt: t });
    }
    let res: BoundedResponse;
    try {
      res = await boundedFetch(`${base}/api/balance`, { headers: { Authorization: `Bearer ${k.key}` }, timeoutMs, maxBytes: BODY_CAP });
    } catch {
      o.log("ollama_fetch_failed", { reason: "network" }); // timeout, DNS, a redirect: fixed reason only
      return done({ state: "unavailable", checkedAt: t });
    }
    if (res.status === 401 || res.status === 403) return done({ state: "unauthorized", checkedAt: t });
    if (res.status === 429) {
      const ra = Number(res.retryAfter ?? "");
      const delayMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra, RETRY_AFTER_CAP_S) * 1000 : 0;
      o.log("ollama_fetch_failed", { status: 429 });
      nextAllowedAt = Math.max(nextAllowedAt, now() + Math.max(FETCH_FLOOR_MS, delayMs));
      return done({ state: "rate_limited", checkedAt: t });
    }
    if (res.status !== 200) {
      o.log("ollama_fetch_failed", { status: res.status });
      return done({ state: "unavailable", checkedAt: t });
    }
    const text = res.body;
    if (text === undefined) return done({ state: "unavailable", checkedAt: t }); // oversize or a broken stream
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return done({ state: "unavailable", checkedAt: t });
    }
    const parsed = parseOllamaBalance(raw);
    if (parsed === undefined) return done({ state: "unavailable", checkedAt: t });
    if (parsed.plan === "credits") {
      return done({ state: "ok", plan: "credits", checkedAt: t, balanceUsd: parsed.balanceUsd, allowanceUsd: parsed.allowanceUsd, purchasedUsd: parsed.purchasedUsd, from: parsed.from, until: parsed.until });
    }
    return done({ state: "ok", plan: "legacy", checkedAt: t, purchasedUsd: parsed.purchasedUsd, session: parsed.session, weekly: parsed.weekly });
  };

  // a throwing system call must never become an uncaughtException of the whole service: keep the last state
  const safeCheckClaude = (): void => { try { checkClaude(); } catch { /* keep the last Claude state */ } };
  const checkClaude = (): void => {
    // a reading ages while its file is unchanged, unusable or gone wrong
    if (claude.state === "ok" && now() / 1000 - claude.updatedAt > CLAUDE_STALE_S) {
      claude = { ...claude, state: "stale" };
      maybePush();
    }
    let fd: number;
    try {
      fd = openSync(o.claudeFile, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        claude = { state: "unconfigured" }; // missing: the normal state until the extension writes
        return void maybePush();
      }
      return; // a symlink or an unopenable file keeps the last state
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > CLAUDE_MAX) return; // an unusable file keeps the last state
      if (st.mtimeMs === claudeMtime && st.ino === claudeIno) return; // nothing new since the last read
      claudeMtime = st.mtimeMs;
      claudeIno = st.ino;
      let raw: unknown;
      try {
        raw = JSON.parse(readAll(fd, st.size));
      } catch {
        return; // a corrupt file keeps the last state
      }
      const p = parseClaudeUsage(raw);
      if (p === undefined) return;
      const stale = now() / 1000 - p.updatedAt > CLAUDE_STALE_S;
      claude = {
        state: stale ? "stale" : "ok",
        updatedAt: p.updatedAt,
        ...(p.status !== undefined ? { status: p.status } : {}),
        ...(p.overageStatus !== undefined ? { overageStatus: p.overageStatus } : {}),
        ...(p.statusResetsAt !== undefined ? { statusResetsAt: p.statusResetsAt } : {}),
        windows: p.windows,
      };
      maybePush();
    } finally {
      try { closeSync(fd); } catch { /* never fatal */ }
    }
  };

  // The Claude poller: its own timer and limits; poke(), get() and onChange never start a request. A fresh write is
  // picked up at once by safeCheckClaude (NEVER poke(): that also fires an Ollama fetch).
  const sm = o.claudePollSeams;
  const seams = {
    ...(sm?.url !== undefined ? { url: sm.url } : {}),
    ...(sm?.fetchFn !== undefined ? { fetchFn: sm.fetchFn } : {}),
    ...(sm?.random !== undefined ? { random: sm.random } : {}),
    ...(sm?.tickMs !== undefined ? { tickMs: sm.tickMs } : {}),
    ...(sm?.timeoutMs !== undefined ? { timeoutMs: sm.timeoutMs } : {}),
  };
  const claudePoller: ClaudePoller | undefined = o.claudeCredentialsFile === undefined ? undefined : createClaudePoller({
    credentialsFile: o.claudeCredentialsFile,
    claudeFile: o.claudeFile,
    log: o.log,
    now,
    onState: (state, checkedAt) => { claudePoll = { state, checkedAt }; maybePush(); },
    onWritten: safeCheckClaude,
    knownResets: () => { const c = claude; return c.state === "unconfigured" ? [] : (["5h", "7d"] as const).flatMap((window) => { const r = c.windows[window]?.resetsAt; return r === undefined ? [] : [{ window, resetsAt: r }]; }); },
    freshestReadAt: () => { const c = claude; return c.state === "unconfigured" ? undefined : Math.max(c.updatedAt, c.windows["5h"]?.readAt ?? 0, c.windows["7d"]?.readAt ?? 0); },
    ...seams, // exactly the five test seams: a wider object can never override the poller's wiring
  });

  // [lc42] the Radius poller: its own timer and limits, wired like the Claude one. A fresh
  // write is picked up at once by readRadiusNow (NEVER a fetch: the poller owns its cadence).
  // The near() callback (the 60 s cadence) derives from the last parsed file and the guard
  // percent — the SAME percent source the Ollama near logic uses (guardPercent from main.ts).
  const safeCheckRadius = (): void => { try { readRadiusNow(); } catch { /* keep the last state */ } };
  const rsm = o.radiusPollSeams;
  const radiusSeams = {
    ...(rsm?.url !== undefined ? { url: rsm.url } : {}),
    ...(rsm?.fetchFn !== undefined ? { fetchFn: rsm.fetchFn } : {}),
    ...(rsm?.random !== undefined ? { random: rsm.random } : {}),
    ...(rsm?.tickMs !== undefined ? { tickMs: rsm.tickMs } : {}),
    ...(rsm?.timeoutMs !== undefined ? { timeoutMs: rsm.timeoutMs } : {}),
  };
  const radiusPoller: RadiusPoller | undefined = o.radiusKeyFile === undefined || o.radiusUsageFile === undefined ? undefined : createRadiusPoller({
    keyFile: o.radiusKeyFile,
    radiusFile: o.radiusUsageFile,
    log: o.log,
    now,
    onState: (state, checkedAt) => { radiusPoll = { state, checkedAt }; maybePush(); },
    onWritten: safeCheckRadius,
    near: () => {
      const gp = o.guardPercent?.();
      if (gp === undefined || lastRadiusFile === undefined) return false;
      try { return radiusNear(lastRadiusFile, gp); } catch { return false; }
    },
    ...radiusSeams, // exactly the five test seams: a wider object can never override the poller's wiring
  });

  // [lc68] the OpenAI poller: memory only (onReading -> lastReading, no file), wired like the Radius one
  const osm = o.openaiPollSeams;
  const openaiSeams = {
    ...(osm?.url !== undefined ? { url: osm.url } : {}),
    ...(osm?.fetchFn !== undefined ? { fetchFn: osm.fetchFn } : {}),
    ...(osm?.random !== undefined ? { random: osm.random } : {}),
    ...(osm?.tickMs !== undefined ? { tickMs: osm.tickMs } : {}),
    ...(osm?.timeoutMs !== undefined ? { timeoutMs: osm.timeoutMs } : {}),
  };
  const openaiPoller: OpenAiPoller | undefined = o.openaiAuthFile === undefined ? undefined : createOpenAiPoller({
    authFile: o.openaiAuthFile,
    log: o.log,
    now,
    onState: (state, checkedAt) => { openaiPoll = { state, checkedAt }; maybePush(); },
    onReading: (r) => { lastReading = r; refreshOpenAi(); },
    ...openaiSeams, // exactly the five test seams: a wider object can never override authFile/onReading
  });

  return {
    get: () => ({ ollama, claude, ...(claudePoll !== undefined ? { claudePoll } : {}), ...(radius !== undefined ? { radius } : {}), ...(radiusPoll !== undefined ? { radiusPoll } : {}), ...(openai !== undefined ? { openai } : {}), ...(openaiPoll !== undefined ? { openaiPoll } : {}) }),
    onChange(cb: (u: Usage) => void): () => void {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    start(): void {
      ollamaTimer = setInterval(() => {
        const near = (() => {
          const gp = o.guardPercent?.();
          if (gp === undefined || ollama.state !== "ok") return false;
          const f = toOllamaFile(ollama);
          return f !== undefined && ollamaNear(f, gp);
        })();
        if (now() - lastAttemptAt < (near ? NEAR_INTERVAL_MS : FETCH_INTERVAL_MS)) return;
        fetchOllama().catch(() => { inFlight = false; });
      }, o.tickMs ?? TICK_MS);
      ollamaTimer.unref();
      claudeTimer = setInterval(() => {
        safeCheckClaude();
        safeCheckRadius(); // [lc42 fix] the same 10 s tick re-reads the radius file: a reading crosses the freshness bound on its own when the poller stops writing (no poke needed)
        refreshOpenAi(); // [lc68] the same 10 s tick flips the OpenAI reading to stale when it ages past the bound (never a fetch)
      }, CLAUDE_POLL_MS);
      claudeTimer.unref();
      safeCheckClaude();
      safeCheckRadius(); // [lc42] an existing radius-usage.json from a previous run is read at boot
      claudePoller?.start();
      radiusPoller?.start();
      openaiPoller?.start();
      if (o.ollamaUsageFile !== undefined) {
        fetchOllama().catch(() => { inFlight = false; }); // a fresh server gives the guard a file within seconds, not 5 min
      }
    },
    stop(): void {
      if (ollamaTimer !== undefined) clearInterval(ollamaTimer);
      if (claudeTimer !== undefined) clearInterval(claudeTimer);
      ollamaTimer = undefined;
      claudeTimer = undefined;
      claudePoller?.stop();
      radiusPoller?.stop();
      openaiPoller?.stop();
    },
    poke(): void {
      safeCheckClaude();
      safeCheckRadius(); // [lc42] the file is re-read, but NO radius fetch: the poller owns its cadence
      refreshOpenAi(); // [lc68] re-evaluates staleness only, never an OpenAI fetch
      fetchOllama().catch(() => { inFlight = false; }); // a throwing subscriber is never an unhandled rejection
    },
  };
}
