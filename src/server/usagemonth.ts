// [lc55 T1] the monthly spend scanner: the worktimeline skeleton (one scan in flight, 5 s
// cache, per-file state keyed dev:ino, rotating start, per-scan byte budget, walkJsonl +
// readNewLines) with the usagetoday cost rules and the herdr-session marker for attribution.
// No path or error text reaches the result; failures only under-count, never over-count.
import { isSessionName, MARKER_TYPE, monthKey, monthStart } from "../shared/budgets.ts";
import { UNPRICED_REPLIES_MAX } from "../shared/usageday.ts";
import { piMessageHead, readNewLines, realReadSeams, walkJsonl, type ReadSeams } from "./pisessionread.ts";

export interface MonthResult { month: string; spend: Map<string, number>; unpricedReplies: number; partial: boolean; reading: boolean; at: number }

const CHUNK = 4 * 1024 * 1024;
const LINE_MAX = 1024 * 1024;
const BUDGET = 256 * 1024 * 1024; // the per-scan byte budget, shared by all files
const CACHE_MS = 5000;
const DEPTH = 8;
const FILES_MAX = 1000;
const ENTRIES_MAX = 20_000;
const STATES_MAX = 5000; // a hard cap on tracked files; over it the scan says partial
const PATH_MAX = 4096;
const CTRL = /[\x00-\x1f\x7f]/;
const FUTURE_SLACK = 5 * 60_000; // a reply with a corrupt future clock is ignored
const MONEY_MAX = 1000;
const NAMES_PER_FILE = 64; // a name flood in one file under-counts (lossy) instead of growing memory
const NAMES_MAX = 1000; // the same cap over the merged sums

const parseTs = (v: unknown): number | undefined => {
  if (typeof v !== "string" || v.length > 40) return undefined;
  const p = Date.parse(v);
  if (Number.isFinite(p)) return p;
  return /^\d{1,15}$/.test(v) ? Number(v) : undefined;
};

// a later line is parsed only when it can be a marker or a reply: everything else is ignored fast
const MARKER_HINT = `"${MARKER_TYPE}"`;
const isReplyShape = (line: string): boolean => line.includes('"role":"assistant"'); // [lc130-b1] also replies without usage/cost
/** [lc130-b2] failed and aborted replies without tokens are not unpriced replies or spend. */
const failedNoTokens = (stopReason: unknown, usage: unknown): boolean => {
  if (stopReason !== "error" && stopReason !== "aborted") return false;
  if (typeof usage !== "object" || usage === null || Array.isArray(usage)) return true;
  const u = usage as Record<string, unknown>;
  for (const k of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) {
    const v = u[k];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return false;
  }
  return true;
};
// [lc105] canonical pi user/toolResult message lines are never markers or counted replies
const skipHead = (head: string): boolean => {
  const h = piMessageHead(head);
  return h !== undefined && (h.role === "user" || h.role === "toolResult");
};

interface FileState {
  pos: number; skipping: boolean; size: number;
  cwd?: string; forkTs?: number; marker?: string; id?: string; // id: the header's session id, a copy of the file is one session
  spendByName: Map<string, number>;
  unpricedReplies: number;
  lossy: boolean;
  dead?: true; // a failed header: remembered, never re-read until it shrinks or the inode changes
}

export function createMonthScanner(o: { root: string; seams?: ReadSeams; now?: () => number; chunk?: number; byteBudget?: number }): { scan(): Promise<MonthResult> } {
  const s = o.seams ?? realReadSeams();
  const chunkSize = o.chunk ?? CHUNK;
  const budgetSize = o.byteBudget ?? BUDGET;
  const now = (): number => (o.now !== undefined ? o.now() : s.now());
  const files = new Map<string, FileState>(); // key = dev:ino
  const pathKey = new Map<string, string>(); // path -> its last dev:ino: a replaced file must not count twice
  let inFlight: Promise<MonthResult> | undefined;
  let cache: { at: number; res: MonthResult } | undefined;
  let startAt = 0; // rotating start index: a budget-hogging first file must not starve the rest
  let lastMonth: string | undefined; // the month the state belongs to

  const readFile = async (cand: { path: string; key: string }, t: number, budgetLeft: number, month: string, stale: () => boolean): Promise<{ used: number; failed: boolean; budgetHit: boolean }> => {
    let fd: number | undefined;
    try {
      fd = await s.open(cand.path); // O_NOFOLLOW: a TOCTOU swap after lstat is refused here
      const st = await s.stat(fd); // the same fd, never a second lstat
      if (st.uid !== s.uid()) return { used: 0, failed: false, budgetHit: false }; // a foreign file is not ours to read
      if (`${st.dev}:${st.ino}` !== cand.key) return { used: 0, failed: false, budgetHit: false }; // a swapped file is picked up next scan
      if (stale()) return { used: 0, failed: false, budgetHit: false }; // the month changed during the run: write nothing
      const mStart = monthStart(t); // the reply window is the SCAN's month
      const prev = files.get(cand.key);
      const isRestart = prev === undefined || st.size < prev.size;
      const st8: FileState = isRestart
        ? { pos: 0, skipping: false, size: st.size, spendByName: new Map(), unpricedReplies: 0, lossy: false }
        : prev!;
      files.set(cand.key, st8);
      if (st8.dead === true) return { used: 0, failed: false, budgetHit: false }; // remembered dead: skip until it shrinks or its inode changes
      const start = Math.min(st8.pos, st.size);
      const res = await readNewLines(s, fd, st.size, { pos: start, skipping: st8.skipping }, { chunk: chunkSize, lineMax: LINE_MAX, maxBytes: budgetLeft, onHead: skipHead }, (line, first) => {
        if (first) {
          // the header is only ever the line at byte offset 0 (same checks as worktimeline/usagetoday)
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            parsed = undefined;
          }
          const h = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
          const ts = h === undefined ? undefined : parseTs(h.timestamp);
          const c = h?.cwd as string | undefined;
          const cwdOk = typeof c === "string" && c.length > 0 && c.length <= PATH_MAX && !CTRL.test(c) && c.startsWith("/");
          if (h === undefined || h.type !== "session" || !cwdOk || ts === undefined) {
            st8.dead = true; // remembered: the file is never re-read until it shrinks or its inode changes
            st8.pos = st.size;
            st8.skipping = false;
            return false; // stop reading: the file is dead
          }
          st8.cwd = c;
          const hid = h.id;
          st8.id = typeof hid === "string" && hid.length > 0 && hid.length <= 128 && !CTRL.test(hid) ? hid : undefined;
          st8.forkTs = typeof h.parentSession === "string" && (h.parentSession as string).length > 0 ? ts : undefined;
          return;
        }
        const hasMarker = line.includes(MARKER_HINT);
        if (!hasMarker && !isReplyShape(line)) return; // the fast path: most lines are neither
        let r: unknown;
        try {
          r = JSON.parse(line);
        } catch {
          return;
        }
        if (typeof r !== "object" || r === null) return;
        const m = r as { type?: unknown; customType?: unknown; timestamp?: unknown; data?: unknown; message?: { role?: unknown; stopReason?: unknown; usage?: { cost?: { total?: unknown } } } };
        if (m.type === "custom" && m.customType === MARKER_TYPE) {
          const mts = parseTs(m.timestamp);
          if (mts === undefined || (st8.forkTs !== undefined && mts < st8.forkTs)) return; // a copied marker is history
          const name = (m.data as Record<string, unknown> | undefined)?.name;
          if (isSessionName(name)) st8.marker = name; // the LAST marker wins
          return;
        }
        // a reply may MENTION the marker type in its text: it falls through and is counted like any other
        if (m.type !== "message" || m.message === undefined || m.message.role !== "assistant") return; // custom duplicates: NOT counted
        const ts = parseTs(m.timestamp);
        if (ts === undefined || ts < mStart || ts > t + FUTURE_SLACK) return; // only this month, no corrupt future clock
        if (st8.forkTs !== undefined && ts < st8.forkTs) return; // a fork's copied history
        if (failedNoTokens(m.message.stopReason, m.message.usage)) return;
        const total = m.message.usage?.cost?.total;
        // [lc130-b1] a reply without a usable price, or with price 0, is unpriced - never $0 spend
        const priced = typeof total === "number" && Number.isFinite(total) && total >= 0 && total <= MONEY_MAX && total !== 0;
        if (!priced) {
          if (st8.marker !== undefined) st8.unpricedReplies += 1; // only replies the guard attributes to a session
          return;
        }
        if (st8.marker === undefined) return; // unattributed: counted nowhere, never a bucket
        if (!st8.spendByName.has(st8.marker) && st8.spendByName.size >= NAMES_PER_FILE) { st8.lossy = true; return; }
        st8.spendByName.set(st8.marker, (st8.spendByName.get(st8.marker) ?? 0) + total);
      });
      if (stale()) return { used: 0, failed: false, budgetHit: false }; // a stale run writes no offsets (the next scan re-reads)
      st8.pos = res.state.pos; // also after a read error: the lines before it are already summed, re-reading would count them twice
      st8.skipping = res.state.skipping;
      st8.size = st.size;
      if (res.skipped > 0) st8.lossy = true; // a skipped line is degradation for as long as this state lives
      if (res.failed) return { used: res.state.pos - start, failed: true, budgetHit: false };
      return { used: res.state.pos - start, failed: false, budgetHit: res.budgetHit };
    } catch {
      return { used: 0, failed: true, budgetHit: false }; // this file failed: old state remains, the snapshot says partial
    } finally {
      if (fd !== undefined) void s.close(fd).catch(() => undefined);
    }
  };

  const run = async (t: number, month: string, stale: () => boolean): Promise<MonthResult> => {
    let partial = false;
    let reading = false;
    let budget = budgetSize;
    const w = await walkJsonl(s, { root: o.root, maxFileDepth: DEPTH, minMtimeMs: monthStart(t) - 60_000, filesMax: FILES_MAX, entriesMax: ENTRIES_MAX });
    if (stale()) return { month, spend: new Map(), unpricedReplies: 0, partial: true, reading: false, at: t }; // a stale run writes and purges NOTHING
    if (w.partial) partial = true;
    if (files.size + w.files.length > STATES_MAX) partial = true; // the state cap: some files will not be tracked
    const n = w.files.length;
    let visited = 0;
    let brokeOnBudget = false;
    for (let i = 0; i < n; i++) {
      const cand = w.files[(startAt + i) % n]!;
      await new Promise<void>((r2) => setImmediate(r2)); // the reader yields per chunk; the loop yields per file
      if (budget <= 0) { reading = true; brokeOnBudget = true; break; }
      const oldKey = pathKey.get(cand.path);
      if (oldKey !== undefined && oldKey !== cand.key) files.delete(oldKey); // same path, new inode: the old sum would count the same content twice
      if (pathKey.size < STATES_MAX || pathKey.has(cand.path)) pathKey.set(cand.path, cand.key);
      if (files.has(cand.key) || files.size < STATES_MAX) {
        const r = await readFile(cand, t, budget, month, stale);
        budget -= r.used;
        visited++;
        if (r.failed) partial = true; // an unreadable file: under-count + partial
        if (r.budgetHit) reading = true; // this file is not caught up yet
      }
    }
    startAt = brokeOnBudget ? (startAt + visited) % Math.max(n, 1) : 0;
    // NOTE: the state of a file that left the walk is deliberately KEPT (its spend is a lower
    // bound the owner would otherwise lose); states are only dropped by a restart or a month change
    if (stale()) return { month, spend: new Map(), unpricedReplies: 0, partial: true, reading: false, at: t }; // the month turned during the reads: report nothing
    // one state per session id (the one read furthest): a copy, a restore or a sync of a session file must not count twice
    const live: FileState[] = [];
    const byId = new Map<string, FileState>();
    for (const st8 of files.values()) {
      if (st8.dead) { partial = true; continue; } // an unusable header: its spend is missing, say so
      if (st8.cwd === undefined) continue; // header-less (not read yet): nothing to add
      if (st8.lossy) partial = true; // a lossy file keeps the snapshot partial while its state lives
      if (st8.id === undefined) { live.push(st8); continue; }
      const best = byId.get(st8.id);
      if (best === undefined || st8.pos > best.pos) byId.set(st8.id, st8);
    }
    live.push(...byId.values());
    const spend = new Map<string, number>();
    let unpricedReplies = 0;
    for (const st8 of live) {
      unpricedReplies += st8.unpricedReplies;
      for (const [name, usd] of st8.spendByName) {
        if (!spend.has(name) && spend.size >= NAMES_MAX) { partial = true; continue; }
        spend.set(name, (spend.get(name) ?? 0) + usd); // NOT rounded: the service rounds
      }
    }
    if (unpricedReplies > UNPRICED_REPLIES_MAX) { unpricedReplies = UNPRICED_REPLIES_MAX; partial = true; }
    return { month, spend, unpricedReplies, partial, reading, at: t };
  };

  return {
    scan(): Promise<MonthResult> {
      const t = now();
      const month = monthKey(t);
      if (lastMonth !== month) {
        pathKey.clear();
        files.clear(); // the month changed: offsets, sums and the cache all reset (files are re-read from 0)
        cache = undefined;
      }
      lastMonth = month;
      if (inFlight !== undefined) return inFlight; // ONE scan in flight
      if (cache !== undefined && t - cache.at < CACHE_MS) return Promise.resolve(cache.res);
      const stale = (): boolean => monthKey(now()) !== month; // the month changed during this run: it writes NOTHING
      const p = run(t, month, stale).then(
        (res) => {
          if (month === monthKey(now())) cache = { at: t, res }; // a stale run never caches
          if (inFlight === p) inFlight = undefined;
          return res;
        },
        () => {
          if (inFlight === p) inFlight = undefined;
          return { month, spend: new Map(), unpricedReplies: 0, partial: true, reading: false, at: t }; // a failing scan is an empty incomplete result, never a throw
        },
      );
      inFlight = p;
      return p;
    },
  };
}
