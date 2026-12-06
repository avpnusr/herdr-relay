// SPIKE (throwaway): the usage service - the Ollama balance poller and the Claude cache-file
// reader. Security rules (binding): the API key is read per fetch (rotation works) and goes
// ONLY to the hardcoded https origin with redirect:"error"; it is never logged, never put in
// an error message or a client-visible state; journal lines carry fixed reasons and HTTP
// status codes only. The Ollama fetch runs at most once per 60 s and honours Retry-After.
// Units: Ollama checkedAt = epoch ms; Claude updatedAt = epoch s (see src/shared/usage.ts).
import { closeSync, fchmodSync, fstatSync, openSync, readSync, constants as fsConstants } from "node:fs";
import { basename, dirname } from "node:path";
import { parseClaudeUsage, parseOllamaBalance, toOllamaFile, type ClaudeUsage, type OllamaUsage, type Usage } from "../shared/usage.ts";
import { ollamaNear } from "../shared/quotaguard.ts";
import { writePrivateFile } from "./privatefile.ts";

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
const RETRY_AFTER_CAP_S = 600; // a hostile Retry-After cannot silence us for longer

export interface UsageService {
  get(): Usage;
  onChange(cb: (u: Usage) => void): () => void;
  start(): void; // the Ollama poll tick (15 s: 60 s near the guard threshold, else 5 min) and the 10 s Claude mtime check, unref'd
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
}): UsageService {
  const now = o.now ?? Date.now;
  const base = o.ollamaBaseUrl ?? OLLAMA_BASE;
  const timeoutMs = o.timeoutMs ?? FETCH_TIMEOUT_MS;
  const subs = new Set<(u: Usage) => void>();
  let ollama: OllamaUsage = { state: "unconfigured" };
  let claude: ClaudeUsage = { state: "unconfigured" };
  const payloadOf = (u: Usage): string =>
    JSON.stringify({ ollama: { ...u.ollama, checkedAt: undefined }, claude: u.claude.state === "unconfigured" ? u.claude : { ...u.claude, updatedAt: undefined } });
  // the initial state is "already known": the first push is the first real reading
  let lastPush = payloadOf({ ollama, claude });
  let inFlight = false;
  let nextAllowedAt = 0;
  let looseModeWarned = false;
  const keyReasons = new Set<string>(); // one journal line per fixed reason per process
  let claudeMtime: number | undefined;
  let ollamaTimer: NodeJS.Timeout | undefined;
  let claudeTimer: NodeJS.Timeout | undefined;
  let lastAttemptAt = 0; // epoch ms of the last fetch attempt (poke, tick or the start() fetch)
  let usageWriteFailed = false; // one journal line per process
  let cacheDirModeFixed = false; // the 0700 fix runs once, after the first successful write

  const maybePush = (): void => {
    const u: Usage = { ollama, claude };
    const p = payloadOf(u);
    if (p === lastPush) return;
    lastPush = p;
    for (const cb of [...subs]) cb(u);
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
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
      // the key would travel with TLS verification off: never send it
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
    let res: Response;
    try {
      res = await fetch(`${base}/api/balance`, {
        headers: { Authorization: `Bearer ${k.key}` },
        redirect: "error", // the key never goes to another host
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      o.log("ollama_fetch_failed", { reason: "network" }); // timeout, DNS, a redirect: fixed reason only
      return done({ state: "unavailable", checkedAt: t });
    }
    if (res.status === 401 || res.status === 403) return done({ state: "unauthorized", checkedAt: t });
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after") ?? "");
      const delayMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra, RETRY_AFTER_CAP_S) * 1000 : 0;
      o.log("ollama_fetch_failed", { status: 429 });
      nextAllowedAt = Math.max(nextAllowedAt, now() + Math.max(FETCH_FLOOR_MS, delayMs));
      return done({ state: "rate_limited", checkedAt: t });
    }
    if (res.status !== 200) {
      o.log("ollama_fetch_failed", { status: res.status });
      return done({ state: "unavailable", checkedAt: t });
    }
    let text: string | undefined;
    try {
      const reader = res.body!.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        chunks.push(r.value);
        total += r.value.byteLength;
        if (total > BODY_CAP) {
          try { await reader.cancel(); } catch { /* already gone */ }
          break;
        }
      }
      if (total <= BODY_CAP) text = Buffer.concat(chunks).toString("utf8");
    } catch {
      text = undefined;
    }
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
      if (st.mtimeMs === claudeMtime) return; // nothing new since the last read
      claudeMtime = st.mtimeMs;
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

  return {
    get: () => ({ ollama, claude }),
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
      claudeTimer = setInterval(safeCheckClaude, CLAUDE_POLL_MS);
      claudeTimer.unref();
      safeCheckClaude();
      if (o.ollamaUsageFile !== undefined) {
        fetchOllama().catch(() => { inFlight = false; }); // a fresh server gives the guard a file within seconds, not 5 min
      }
    },
    stop(): void {
      if (ollamaTimer !== undefined) clearInterval(ollamaTimer);
      if (claudeTimer !== undefined) clearInterval(claudeTimer);
      ollamaTimer = undefined;
      claudeTimer = undefined;
    },
    poke(): void {
      safeCheckClaude();
      fetchOllama().catch(() => { inFlight = false; }); // a throwing subscriber is never an unhandled rejection
    },
  };
}
