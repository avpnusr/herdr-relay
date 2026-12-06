// A pi extension that exports Claude Code rate-limit readings to the file herdr-webui's usage meter and
// the quota guard read. The user installs it (deploy/quota-guard/install.sh copies it; until then a symlink
// into ~/.pi/agent/extensions/ keeps working).
//
// It hooks after_provider_response, reads the anthropic-ratelimit-unified-* response headers the
// pi-claude-bridge sets, MERGES them with the windows already in the file (an event often carries only one
// window) and writes {updatedAt, status?, overageStatus?, statusResetsAt?, windows} atomically (random temp
// name, mode 0600, rename; the directory 0700). Safety rules: only numbers and short lowercase words are ever
// written (never the headers verbatim), nothing is thrown into pi, and the target path is fixed (baked by the
// installer, else ~/.cache/herdr-webui/claude-usage.json): no environment variable steers it.
//
// Units (pinned, matching src/shared/usage.ts): updatedAt, readAt, resetsAt and statusResetsAt are epoch
// SECONDS; utilization is a fraction 0..1 (clamped, no "percent" guessing).
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { readBounded } from "../lib/readbounded.ts";
import { CAP_MS, WINDOW_MS } from "../../src/shared/quotaguard.ts";
import { parseClaudeUsage } from "../../src/shared/usage.ts";
import type { ClaudeFile, ClaudeWindow } from "../../src/shared/usage.ts";
import { PATHS } from "./paths.ts";

/** The part of pi an extension needs (a test passes a stub). */
export interface PiLike {
  on(event: string, fn: (e: unknown) => void): void;
}

const WRITE_SPACING_MS = 10_000;
const FILE_MAX_BYTES = 8 * 1024;
const WORD_RE = /^[a-z_]{1,32}$/;
/** per window: how far ahead a reset may plausibly be and the window's length, seconds: the guard's own numbers (one source) */
const CAP_S = { "5h": CAP_MS["5h"] / 1000, "7d": CAP_MS["7d"] / 1000 } as const;
const LENGTH_S = { "5h": WINDOW_MS["5h"] / 1000, "7d": WINDOW_MS["7d"] / 1000 } as const;
/** a reading dated further ahead than this is planted or from a broken clock (the guard rejects it the same way) */
const FUTURE_S = 300;

interface Event {
  headers?: Record<string, unknown>;
}
type Windows = ClaudeFile["windows"];
export interface Reading {
  status?: string;
  overageStatus?: string;
  statusResetsAt?: number;
  windows: Windows;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Reads the unified rate-limit headers (case-insensitive keys) into the file's shape. */
export function readHeaders(headers: Record<string, unknown> | undefined): Reading | undefined {
  if (headers === undefined || headers === null || typeof headers !== "object") return undefined;
  const lower: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  const raw = (name: string): unknown => lower[`anthropic-ratelimit-unified-${name}`];
  const val = (name: string): number | undefined => {
    const r = raw(name);
    const n = typeof r === "string" ? Number(r) : r;
    return isNum(n) ? n : undefined;
  };
  const secs = (name: string): number | undefined => {
    const v = val(name);
    if (v === undefined || v <= 0) return undefined;
    return Math.floor(v > 1e11 ? v / 1000 : v); // an ms value becomes seconds
  };
  const word = (name: string): string | undefined => {
    const r = raw(name);
    return typeof r === "string" && WORD_RE.test(r) ? r : undefined;
  };
  const win = (pfx: "5h" | "7d"): ClaudeWindow | undefined => {
    const u = val(`${pfx}-utilization`);
    if (u === undefined) return undefined;
    const resetsAt = secs(`${pfx}-reset`);
    return { utilization: Math.min(1, Math.max(0, u)), ...(resetsAt !== undefined ? { resetsAt } : {}) };
  };
  const five = win("5h");
  const seven = win("7d");
  const status = word("status");
  const overageStatus = word("overage-status");
  const statusResetsAt = secs("reset");
  if (five === undefined && seven === undefined && status === undefined) return undefined;
  return {
    ...(status !== undefined ? { status } : {}),
    ...(overageStatus !== undefined ? { overageStatus } : {}),
    ...(statusResetsAt !== undefined ? { statusResetsAt } : {}),
    windows: { ...(five !== undefined ? { "5h": five } : {}), ...(seven !== undefined ? { "7d": seven } : {}) },
  };
}

/**
 * The windows to write: the event's windows (readAt = now), plus every window the event lacks from the
 * current file, kept only while its reset is in (now, now + cap] and its reading belongs to that window
 * (resetsAt - windowLength <= readAt <= now + 5 min). A kept window keeps its own readAt (the file's updatedAt when it had none).
 */
export function mergeWindows(prev: ClaudeFile | undefined, next: Reading | undefined, nowS: number): Windows {
  const out: Windows = {};
  for (const k of ["5h", "7d"] as const) {
    const fresh = next?.windows[k];
    if (fresh !== undefined) {
      out[k] = { ...fresh, readAt: nowS };
      continue;
    }
    const old = prev?.windows[k];
    if (old === undefined || old.resetsAt === undefined) continue;
    if (!(old.resetsAt > nowS && old.resetsAt <= nowS + CAP_S[k])) continue;
    const readAt = old.readAt ?? prev!.updatedAt;
    if (!(readAt >= old.resetsAt - LENGTH_S[k] && readAt <= nowS + FUTURE_S)) continue; // belongs to the window, and is not from the future
    out[k] = { utilization: old.utilization, resetsAt: old.resetsAt, readAt };
  }
  return out;
}

const pct = (w: ClaudeWindow | undefined): string => (w === undefined ? "-" : String(Math.floor(w.utilization * 100)));
/** What makes a reading worth writing at once: the status words, the status reset and each integer percent. */
const changeKey = (r: Reading, windows: Windows): string =>
  [r.status ?? "-", r.overageStatus ?? "-", r.statusResetsAt ?? "-", pct(windows["5h"]), pct(windows["7d"])].join("|");

/**
 * Registers the hook. Test-only options: `file` overrides the target path and `now` overrides the clock
 * (both default to the real thing).
 */
export function register(pi: PiLike, o: { file?: string; now?: () => number } = {}): void {
  const file = o.file ?? PATHS?.claude ?? join(homedir(), ".cache", "herdr-webui", "claude-usage.json");
  const now = o.now ?? Date.now;
  let lastWrite = 0;
  let lastKey: string | undefined;
  pi.on("after_provider_response", (raw: unknown) => {
    try {
      const ev = raw as Event;
      const reading = readHeaders(ev?.headers);
      if (reading === undefined) return;
      const t = now();
      const nowS = Math.floor(t / 1000);
      let prev: ClaudeFile | undefined;
      try {
        const text = readBounded(file, FILE_MAX_BYTES);
        prev = text === undefined ? undefined : parseClaudeUsage(JSON.parse(text));
      } catch {
        prev = undefined; // any failure = no merge
      }
      const windows = mergeWindows(prev, reading, nowS);
      const key = changeKey(reading, windows);
      if (key === lastKey && t - lastWrite < WRITE_SPACING_MS) return; // spacing applies to UNCHANGED readings only
      const dir = dirname(file);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.claude-usage.${randomBytes(6).toString("hex")}.tmp`);
      const body: ClaudeFile = {
        updatedAt: nowS,
        ...(reading.status !== undefined ? { status: reading.status } : {}),
        ...(reading.overageStatus !== undefined ? { overageStatus: reading.overageStatus } : {}),
        ...(reading.statusResetsAt !== undefined ? { statusResetsAt: reading.statusResetsAt } : {}),
        windows,
      };
      try {
        writeFileSync(tmp, `${JSON.stringify(body)}\n`, { flag: "wx", mode: 0o600 });
        renameSync(tmp, file);
        lastWrite = t;
        lastKey = key;
      } finally {
        try { unlinkSync(tmp); } catch { /* renamed or never created */ }
      }
    } catch {
      /* nothing is ever thrown into pi */
    }
  });
}

// pi loads extensions through the default export: `export default function (pi)`.
export default function (pi: PiLike): void {
  register(pi);
}
