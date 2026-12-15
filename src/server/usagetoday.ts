// [lc50 T2] the pi session scanner (usage-by-session spec): walks the sessions root
// incrementally and sums today's assistant-reply cost per header cwd. Hardening rules are
// the conversation.ts ones: O_NOFOLLOW|O_NONBLOCK, fstat the SAME fd, lstat only (never a
// link), only the server uid, realpath inside the real root, 4 MiB chunks, never throw.
// The result leaves as cwd -> dollars only (T3 maps it to session names); no path or error
// text is ever thrown out.
import { constants as fsConst } from "node:fs";
import * as fsp from "node:fs/promises";
import type { DirSpend } from "../shared/usageday.ts";

export interface LstatInfo { isDir: boolean; isFile: boolean; isLink: boolean; mtimeMs: number; uid: number; dev: number; ino: number }
export interface FdInfo { size: number; uid: number; dev: number; ino: number }

/** fs access and the clock: injectable, so tests use temp dirs, fakes and counting proxies. */
export interface DaySeams {
  readdir(dir: string): Promise<string[]>;
  lstat(path: string): Promise<LstatInfo>;
  open(path: string): Promise<number>; // hardened: O_NOFOLLOW|O_NONBLOCK (the TOCTOU guard)
  stat(fd: number): Promise<FdInfo>; // from the SAME fd, never a second lstat
  read(fd: number, buf: Buffer, position: number, length: number): Promise<{ bytes: number }>;
  close(fd: number): Promise<void>;
  realpath(path: string): Promise<string>;
  uid(): number;
  now(): number;
}

export interface ScanResult { dirs: DirSpend[]; partial: boolean }

const CHUNK = 4 * 1024 * 1024; // spec: 4 MiB chunks
const LINE_MAX = 1024 * 1024; // spec: a line over 1 MiB is skipped and sets partial
const MONEY_MAX = 1000; // spec: a reply cost is a finite number 0..1000
const WALK_ENTRIES_MAX = 20_000;
const FILES_MAX = 300;
const MAX_FILE_DEPTH = 5; // root/<proj>/.../<run-N>/session.jsonl is a file at depth 5; a deeper file is never counted
const CACHE_MS = 5_000; // spec: a 5 s result cache
const MTIME_SLACK_MS = 60_000; // spec: files modified at or after midnight minus one minute

type FileState = { size: number; spend: Map<string, number>; cwd: string | undefined; fork: number | undefined; lossy: boolean }; // lossy: the file lost bytes (a skipped/discarded line) some time today: partial stays on for the day

/** The real seams. Handles are per instance; a test that proxies one seam must reuse the instance. */
export const realSeams = (): DaySeams => {
  const handles = new Map<number, fsp.FileHandle>();
  return {
    readdir: (dir: string) => fsp.readdir(dir),
    lstat: async (path: string) => {
      const st = await fsp.lstat(path);
      return { isDir: st.isDirectory(), isFile: st.isFile(), isLink: st.isSymbolicLink(), mtimeMs: st.mtimeMs, uid: st.uid, dev: st.dev, ino: st.ino };
    },
    open: (path: string) => fsp.open(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK).then((fh) => { handles.set(fh.fd, fh); return fh.fd; }),
    stat: async (fd: number) => {
      const st = await handles.get(fd)!.stat();
      return { size: st.size, uid: st.uid, dev: st.dev, ino: st.ino };
    },
    read: async (fd: number, buf: Buffer, position: number, length: number) => ({ bytes: (await handles.get(fd)!.read(buf, 0, length, position)).bytesRead }),
    close: (fd: number) => {
      const fh = handles.get(fd);
      handles.delete(fd);
      return fh === undefined ? Promise.resolve() : fh.close();
    },
    realpath: (path: string) => fsp.realpath(path),
    uid: () => (typeof process.getuid === "function" ? process.getuid() : -1),
    now: () => Date.now(),
  };
};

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
const isReplyShape = (line: string): boolean => line.includes('"role":"assistant"') && line.includes('"usage"');

const consumeReplyLine = (line: string, spend: Map<string, number>, cwd: string, mid: number, fork: number | undefined, partialOut: { partial: boolean }): boolean => { // returns true when the file LOST content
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
  const m = r as { type?: unknown; timestamp?: unknown; message?: { role?: unknown; usage?: { cost?: { total?: unknown } } } };
  if (m.type !== "message" || m.message === undefined || m.message.role !== "assistant") return false; // custom/tps duplicates carry the same cost: NOT counted
  const ts = parseTs(m.timestamp);
  if (ts === undefined || ts < mid) return false; // only today's replies, by their own timestamp
  if (fork !== undefined && ts < fork) return false; // a fork file: replies before the header timestamp are copied history
  const total = m.message.usage?.cost?.total;
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0 || total > MONEY_MAX) return false;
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

  const walk = async (mid: number, partialOut: { partial: boolean }): Promise<{ path: string; key: string }[]> => {
    // A walk is cut at the entry cap, a file list at the file cap; both say "incomplete".
    const out: { path: string; key: string }[] = [];
    let entries = 0;
    const realRoot = await s.realpath(o.root).catch(() => null);
    if (realRoot === null) return out;
    const inside = (real: string): boolean => real === realRoot || real.startsWith(realRoot + "/");
    const stack: { dir: string; depth: number }[] = [{ dir: o.root, depth: 0 }];
    while (stack.length > 0) {
      const next = stack.shift()!;
      const names = await s.readdir(next.dir).catch((e: unknown) => {
        if (next.dir === o.root) partialOut.partial = true; // the root itself is unreadable: the walk ran blind, say "incomplete"
        return null;
      });
      if (names === null) continue; // an unreadable folder yields nothing, never a throw
      for (const name of names) {
        if (++entries > WALK_ENTRIES_MAX) {
          partialOut.partial = true;
          return out;
        }
        const path = `${next.dir === "/" ? "" : next.dir}/${name}`;
        const st = await s.lstat(path).catch(() => null);
        if (st === null || st.isLink) continue; // a link is never followed, never traversed, never opened
        if (st.isDir) {
          if (next.depth + 1 < MAX_FILE_DEPTH) stack.push({ dir: path, depth: next.depth + 1 });
          continue;
        }
        // a candidate: a regular .jsonl the scanner may claim, touched since (nearly) midnight
        if (!st.isFile || !name.endsWith(".jsonl") || next.depth + 1 > MAX_FILE_DEPTH) continue;
        if (st.mtimeMs < mid - MTIME_SLACK_MS || st.uid !== s.uid()) continue;
        if (out.length >= FILES_MAX) {
          partialOut.partial = true;
          continue;
        }
        if (inside(await s.realpath(path).catch(() => ""))) out.push({ path, key: `${st.dev}:${st.ino}` }); // the real path must stay inside the real root
      }
    }
    return out;
  };

  const readFile = async (cand: { path: string; key: string }, mid: number, buf: Buffer, partialOut: { partial: boolean }): Promise<void> => {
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
      let tail: Buffer = Buffer.alloc(0); // P1-1: bookkeeping in BYTES; the undecoded remainder of the current line
      let pos = start;
      let processedTo = start;
      let firstLine = start === 0; // the header is only read from position 0
      let skipping = false; // P1-2: inside a discarded over-LINE_MAX run of unterminated bytes
      const invalid = (): void => { // P2-3: a failed header is remembered, so the file is not re-read every scan
        if (stale()) return; // P2-B
        files.set(key, { size: st.size, spend: new Map(), cwd: undefined, fork: undefined, lossy: false }); // the file is dead either way: its dollars were never countable
      };
      while (pos < st.size) {
        const len = Math.min(chunkSize, st.size - pos);
        const r = await s.read(fd, buf, pos, len);
        if (r.bytes <= 0) break;
        pos += r.bytes;
        const carry = tail.length === 0 ? buf.subarray(0, r.bytes) : Buffer.concat([tail, buf.subarray(0, r.bytes)]);
        if (skipping) {
          // P1-2: discard bytes up to the next 0x0a; then process whatever complete lines follow
          const firstNl = carry.indexOf(0x0a);
          if (firstNl < 0) {
            processedTo = pos;
            continue;
          }
          const lastNl = carry.lastIndexOf(0x0a);
          tail = Buffer.from(carry.subarray(lastNl + 1));
          processedTo = pos - tail.length;
          skipping = false;
          const lines = carry.subarray(firstNl + 1, lastNl + 1).toString("utf8").split("\n");
          lines.pop();
          for (const line of lines) {
            if (cwd !== undefined) { // firstLine is always false here: every skipping start with it alive returned (P1-2)

              if (consumeReplyLine(line, spend, cwd, mid, fork, partialOut)) lost = true;
            }
          }
          continue;
        }
        const lastNl = carry.lastIndexOf(0x0a); // never Buffer.byteLength of decoded text (P1-1)
        if (lastNl < 0) {
          if (carry.length > LINE_MAX) {
            // P1-2: no newline and already over the line cap: drop it, discard until the next 0x0a
            skipping = true;
            lost = true; // P2-C: those bytes are gone
            tail = Buffer.alloc(0);
            processedTo = pos;
            partialOut.partial = true;
            if (firstLine) {
              firstLine = false;
              invalid(); // the giant run IS the header: the file is invalid (never JSON.parse it)
              return;
            }
          } else {
            tail = Buffer.from(carry); // no complete line yet: wait for the next scan (or chunk)
          }
          continue;
        }
        tail = Buffer.from(carry.subarray(lastNl + 1));
        processedTo = pos - tail.length;
        const head = carry.subarray(0, lastNl + 1);
        const lines = head.toString("utf8").split("\n");
        lines.pop(); // the trailing "" behind the final \n
        for (const line of lines) {
          if (firstLine) {
            firstLine = false;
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
              return;
            }
            cwd = normCwd(c as string); // trailing slashes normalised
            fork = typeof h.parentSession === "string" && (h.parentSession as string).length > 0 ? ts : undefined;
            continue;
          }
          if (cwd !== undefined) {
            if (consumeReplyLine(line, spend, cwd, mid, fork, partialOut)) lost = true;
          }
        }
        if (tail.length > LINE_MAX) {
          // P1-2: the new tail has no newline and is already oversized: drop and discard (lines above were complete and counted)
          skipping = true;
          lost = true; // P2-C: those bytes are gone
          tail = Buffer.alloc(0);
          processedTo = pos;
          partialOut.partial = true;
          if (firstLine) {
            firstLine = false;
            invalid();
            return;
          }
        }
      }
      if (cwd !== undefined && !stale()) files.set(key, { size: processedTo, spend, cwd, fork, lossy: lost });
    } catch {
      partialOut.partial = true; // this file failed: old counts remain (or none), and the tab says "incomplete"
    } finally {
      if (fd !== undefined) void s.close(fd).catch(() => undefined);
    }
  };

  const run = async (mid: number): Promise<ScanResult> => {
    const partialOut = { partial: false };
    const buf = Buffer.allocUnsafe(chunkSize);
    const candidates = await walk(mid, partialOut);
    const seen = new Set<string>();
    for (const cand of candidates) {
      await new Promise<void>((r) => setImmediate(r)); // yield between files (spec)
      seen.add(cand.key);
      await readFile(cand, mid, buf, partialOut);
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
    return { dirs, partial: partial };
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
        return { dirs: [], partial: true }; // a failing walk is an empty incomplete result, never a throw
      },
    );
    inFlight = { mid, p };
    return p;
  };

  return { scan };
}
