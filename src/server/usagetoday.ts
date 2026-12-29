// [lc50 T2] the pi session scanner (usage-by-session spec): walks the sessions root
// incrementally and sums today's assistant-reply cost per header cwd. Hardening rules are
// the conversation.ts ones: O_NOFOLLOW|O_NONBLOCK, fstat the SAME fd, lstat only (never a
// link), only the server uid, realpath inside the real root, 4 MiB chunks, never throw.
// The result leaves as cwd -> dollars only (T3 maps it to session names); no path or error
// text is ever thrown out.
import { UNPRICED_REPLIES_MAX, type DirSpend } from "../shared/usageday.ts";
import { piMessageHead, readNewLines, realReadSeams, walkJsonl, type ReadSeams } from "./pisessionread.ts";

export type LstatInfo = import("./pisessionread.ts").LstatInfo;
export type FdInfo = import("./pisessionread.ts").FdInfo;
/** fs access and the clock: injectable, so tests use temp dirs, fakes and counting proxies. */
export type DaySeams = ReadSeams;
export const realSeams = realReadSeams;

export interface ScanResult { dirs: DirSpend[]; partial: boolean; unpricedReplies: number }

const CHUNK = 4 * 1024 * 1024; // spec: 4 MiB chunks
const LINE_MAX = 1024 * 1024; // spec: a line over 1 MiB is skipped and sets partial
const MONEY_MAX = 1000; // spec: a reply cost is a finite number 0..1000
const WALK_ENTRIES_MAX = 20_000;
const FILES_MAX = 300;
const MAX_FILE_DEPTH = 8; // [lc105] root/<proj>/.../<run-N>/session.jsonl up to depth 8
const CACHE_MS = 5_000; // spec: a 5 s result cache
const MTIME_SLACK_MS = 60_000; // spec: files modified at or after midnight minus one minute

type FileState = { size: number; spend: Map<string, number>; unpricedReplies: number; cwd: string | undefined; fork: number | undefined; lossy: boolean; skipping: boolean }; // lossy: the file lost bytes (a skipped/discarded line) some time today: partial stays on for the day; skipping: the scan ended inside a discarded over-LINE_MAX run

const midnightOf = (t: number): number => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); // local midnight, DST-safe
};
const normCwd = (cwd: string): string => (cwd.length > 1 ? cwd.replace(/\/+$/, "") : cwd);
const parseTs = (v: unknown): number | undefined => {
  if (typeof v !== "string" || v.length > 40) return undefined;
  const p = Date.parse(v);
  if (Number.isFinite(p)) return p;
  return /^\d{1,15}$/.test(v) ? Number(v) : undefined; // epoch ms as the fallback shape
};
// the read fast path: only a line carrying BOTH strings can be a parsable assistant reply
const isReplyShape = (line: string): boolean => line.includes('"role":"assistant"'); // [lc130-b1] also replies without usage/cost
/** [lc130-b2] pi stores failed and aborted replies with zero usage and cost 0; without tokens they are not unpriced replies. */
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
// [lc105] canonical pi user/toolResult message lines carry no reply cost
const skipHead = (head: string): boolean => {
  const h = piMessageHead(head);
  return h !== undefined && (h.role === "user" || h.role === "toolResult");
};

const consumeReplyLine = (line: string, spend: Map<string, number>, counts: { unpricedReplies: number }, cwd: string, mid: number, fork: number | undefined, partialOut: { partial: boolean }): boolean => { // returns true when the file LOST content
  if (line.length > LINE_MAX) {
    partialOut.partial = true; // a skipped line is degradation: the tab must say "incomplete"
    return true;
  }
  if (!isReplyShape(line)) return false;
  let r: unknown;
  try {
    r = JSON.parse(line);
  } catch {
    return false; // a broken line is hostile input, never a crash
  }
  const m = r as { type?: unknown; timestamp?: unknown; message?: { role?: unknown; stopReason?: unknown; usage?: { cost?: { total?: unknown } } } };
  if (m.type !== "message" || m.message === undefined || m.message.role !== "assistant") return false; // custom/tps duplicates carry the same cost: NOT counted
  const ts = parseTs(m.timestamp);
  if (ts === undefined || ts < mid) return false; // only today's replies, by their own timestamp
  if (fork !== undefined && ts < fork) return false; // a fork file: replies before the header timestamp are copied history
  if (failedNoTokens(m.message.stopReason, m.message.usage)) return false;
  const total = m.message.usage?.cost?.total;
  // [lc130-b1] a reply without a usable price, or with price 0, is unpriced - never $0 spend
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0 || total > MONEY_MAX || total === 0) {
    counts.unpricedReplies += 1;
    return false;
  }
  spend.set(cwd, (spend.get(cwd) ?? 0) + total);
  return false;
};

const CTRL = /[\x00-\x1f\x7f]/;
const PATH_MAX = 4096; // a header cwd over 4096 chars is hostile: invalid header

export function createDayScanner(o: { root: string; seams?: DaySeams; now?: () => number; chunk?: number }): { scan(): Promise<ScanResult> } {
  const s = o.seams ?? realSeams();
  const chunkSize = o.chunk ?? CHUNK; // injectable for tests (a tiny chunk tests chunk-boundary edges)
  const now = (): number => (o.now !== undefined ? o.now() : s.now());
  const files = new Map<string, FileState>(); // cache key is (dev,ino): offsets + per-dir sums + header facts
  let lastMid = -1;
  let inFlight: { mid: number; p: Promise<ScanResult> } | undefined; // P2-2: capture the run's own day
  let cache: { at: number; mid: number; res: ScanResult } | undefined;

  const walk = (mid: number, partialOut: { partial: boolean }): Promise<{ path: string; key: string }[]> =>
    walkJsonl(s, { root: o.root, maxFileDepth: MAX_FILE_DEPTH, minMtimeMs: mid - MTIME_SLACK_MS, filesMax: FILES_MAX, entriesMax: WALK_ENTRIES_MAX }).then((w) => {
      if (w.partial) partialOut.partial = true; // a cap or a blind root says "incomplete"
      return w.files;
    });

  const readFile = async (cand: { path: string; key: string }, mid: number, partialOut: { partial: boolean }): Promise<void> => {
    const path = cand.path;
    let fd: number | undefined;
    try {
      fd = await s.open(path); // O_NOFOLLOW: a TOCTOU swap after lstat is refused here
      const st = await s.stat(fd); // the same fd, never a second lstat
      if (st.uid !== s.uid()) return; // a foreign file is by design not ours to read
      if (`${st.dev}:${st.ino}` !== cand.key) return; // P2-1: the fd's inode is the truth; a swapped file is picked up next scan
      const key = cand.key; // from the walk's lstat: a vanished or replaced inode is purged after the scan
      // shortcut: a rewrite in place that keeps or grows the size is not detected (pi appends); upgrade by storing a header fingerprint
      const prev = files.get(key);
      const stale = (): boolean => mid !== lastMid; // P2-B: the day changed during this run: it writes and purges NOTHING
      if (stale()) return;
      const isRestart = prev === undefined || st.size < prev.size;
      if (isRestart) files.delete(key); // a restart forgets the old sums before anything is read
      let lost = isRestart ? false : prev!.lossy === true; // P2-C: the loss lives as long as the file's state does
      const start = isRestart ? 0 : Math.min(prev!.size, st.size);
      let cwd = isRestart ? undefined : prev!.cwd;
      let fork = isRestart ? undefined : prev!.fork;
      // a file that failed its header check never counts (P2-3 remembers it: skip until it shrinks or its inode changes)
      if (!isRestart && cwd === undefined) return;
      let spend = new Map<string, number>(isRestart ? [] : prev!.spend);
      const counts = { unpricedReplies: isRestart ? 0 : prev!.unpricedReplies };
      const invalid = (): void => { // P2-3: a failed header is remembered, so the file is not re-read every scan
        if (stale()) return; // P2-B
        files.set(key, { size: st.size, spend: new Map(), unpricedReplies: 0, cwd: undefined, fork: undefined, lossy: false, skipping: false }); // the file is dead either way: its dollars were never countable
      };
      const res = await readNewLines(s, fd, st.size, { pos: start, skipping: isRestart ? false : prev!.skipping }, { chunk: chunkSize, lineMax: LINE_MAX, maxBytes: Infinity, onHead: skipHead }, (line, first) => {
        if (first) {
          // the header is only ever the line at byte offset 0 (P2-4/P2-5: same validation as before)
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            parsed = undefined;
          }
          // P2-4: null / array / string "headers" are invalid, not a crash
          const h = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
          const ts = h === undefined ? undefined : parseTs(h.timestamp);
          const c = h?.cwd as string | undefined;
          // P2-5: a hostile cwd (too long, control chars or DEL, not absolute) makes the header invalid
          const cwdOk = typeof c === "string" && c.length > 0 && c.length <= PATH_MAX && !CTRL.test(c) && c.startsWith("/");
          if (h === undefined || h.type !== "session" || !cwdOk || ts === undefined) {
            invalid(); // a file without a valid first line is ignored as a whole, and remembered (P2-3)
            return false; // stop reading: the file is dead
          }
          cwd = normCwd(c as string); // trailing slashes normalised
          fork = typeof h.parentSession === "string" && (h.parentSession as string).length > 0 ? ts : undefined;
          return;
        }
        if (cwd !== undefined) {
          if (consumeReplyLine(line, spend, counts, cwd, mid, fork, partialOut)) lost = true;
        }
      });
      if (res.skipped > 0) { // the reader discarded over-LINE_MAX lines: the file lost content (P2-C)
        lost = true;
        partialOut.partial = true;
      }
      if (res.failed) { partialOut.partial = true; return; } // a read error: old counts remain, the tab says "incomplete"
      if (start === 0 && cwd === undefined && res.state.pos > 0) {
        // no header was ever delivered although bytes were consumed (an empty or dropped first line, B7.7c):
        // the file is invalid, and remembered so it is not re-read every scan
        invalid();
        return;
      }
      if (cwd !== undefined && !stale()) files.set(key, { size: res.state.pos, spend, unpricedReplies: counts.unpricedReplies, cwd, fork, lossy: lost, skipping: res.state.skipping });
    } catch {
      partialOut.partial = true; // this file failed: old counts remain (or none), and the tab says "incomplete"
    } finally {
      if (fd !== undefined) void s.close(fd).catch(() => undefined);
    }
  };

  const run = async (mid: number): Promise<ScanResult> => {
    const partialOut = { partial: false };
    const candidates = await walk(mid, partialOut);
    const seen = new Set<string>();
    for (const cand of candidates) {
      await new Promise<void>((r) => setImmediate(r)); // yield between files (spec)
      seen.add(cand.key);
      await readFile(cand, mid, partialOut);
    }
    if (mid === lastMid) { // P2-B: a stale run purges nothing
      for (const k of files.keys()) {
        if (!seen.has(k)) files.delete(k); // a file deleted or replaced since last scan: its sums go (a new inode restarts)
      }
    }
    // P2-C: partial is sticky: a file that ever lost bytes keeps the tab incomplete for the whole day
    const partial = partialOut.partial || [...files.values()].some((f) => f.lossy);
    const sums = new Map<string, number>();
    for (const f of files.values()) {
      for (const [cwd, usd] of f.spend) sums.set(cwd, (sums.get(cwd) ?? 0) + usd);
    }
    const dirs: DirSpend[] = [...sums]
      .map(([cwd, usd]) => ({ cwd, usd }))
      .sort((a, b) => (a.cwd < b.cwd ? -1 : a.cwd > b.cwd ? 1 : 0));
    let unpricedReplies = 0;
    for (const f of files.values()) unpricedReplies += f.unpricedReplies;
    if (unpricedReplies > UNPRICED_REPLIES_MAX) { unpricedReplies = UNPRICED_REPLIES_MAX; partialOut.partial = true; }
    return { dirs, partial: partial || partialOut.partial, unpricedReplies };
  };

  const scan = (): Promise<ScanResult> => {
    const t = now();
    const mid = midnightOf(t);
    if (mid !== lastMid) {
      lastMid = mid;
      files.clear(); // the local day changed: offsets, sums and the cache all reset
      cache = undefined;
    }
    if (inFlight !== undefined && inFlight.mid === mid) return inFlight.p; // ONE scan in flight per day; a STALE run's promise is never handed out (P2-2)
    if (cache !== undefined && cache.mid === mid && t - cache.at < CACHE_MS) return Promise.resolve(cache.res);
    const at = t;
    const p = run(mid).then(
      (res) => {
        if (mid === lastMid) cache = { at, mid, res }; // P2-B: a stale run never caches (and never clears: scan() already did)
        if (inFlight !== undefined && inFlight.p === p) inFlight = undefined; // never clobber a NEWER run
        return res;
      },
      () => {
        if (inFlight !== undefined && inFlight.p === p) inFlight = undefined;
        return { dirs: [], partial: true, unpricedReplies: 0 }; // a failing walk is an empty incomplete result, never a throw
      },
    );
    inFlight = { mid, p };
    return p;
  };

  return { scan };
}
