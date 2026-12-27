// [lc54 B5a] The incremental scanner state of the work timeline (work-timeline spec): pi
// session files are read with the SHARED hardened walk and reader into per-file folded
// state, and the snapshot assembles lanes. No answer, ranges, marks, links caps or ws
// message here (B5b). Guards are the usagetoday ones: fd uid, dev:ino equals the walk key,
// shrink = restart, header only at offset 0, a dead header remembered. Hostile input never
// throws; no path or error text reaches the snapshot.
import { TIMELINE_MAX_DAYS } from "../shared/timeline.ts";
import { piMessageHead, readNewLines, realReadSeams, walkJsonl, type ReadSeams } from "./pisessionread.ts";
import { allPeriods, classifyLine, foldPoint, laneOf, mergePeriods, newFold, pruneFold, type Fold, type LaneId, type Period, type Point } from "./timelinefold.ts";

export interface TimelineScanOpts { root: string; seams?: ReadSeams; now?: () => number; chunk?: number; byteBudget?: number; periodsMax?: number; statesMax?: number }
export interface LaneData { id: LaneId; periods: Period[]; sent: Map<string, number>; recv: Map<string, number> } // merged over all files of one lane
export interface ScanSnapshot { lanes: LaneData[]; partial: boolean; reading: boolean; skipped: number; at: number }

const CHUNK = 4 * 1024 * 1024; // spec: 4 MiB chunks
const LINE_MAX = 1024 * 1024; // a line over 1 MiB is skipped and COUNTED, never sticky
const BUDGET = 256 * 1024 * 1024; // the per-scan byte budget, shared by all files
const FILES_MAX = 1000;
const ENTRIES_MAX = 20_000;
const DEPTH = 2; // root/<dir>/*.jsonl only: run-N and forks subdirs cost no cap
const CACHE_MS = 5_000;
const MAP_CAP = 500; // per-file sent/recv ids kept (B7.4: was 5000)
const FOLD_KEEP = 5000; // closed periods kept per file before the merge
const PERIODS_MAX = 300_000; // total retained periods across all file states (1.5M periods did not fit the 1 GB service)
const STATES_MAX = 5000; // hard cap on tracked file states, also while the walk is partial
const PATH_MAX = 4096;
const CTRL = /[\x00-\x1f\x7f]/;
const DAY = 86_400_000;

const parseTs = (v: unknown): number | undefined => {
  if (typeof v !== "string" || v.length > 40) return undefined;
  const p = Date.parse(v);
  if (Number.isFinite(p)) return p;
  return /^\d{1,15}$/.test(v) ? Number(v) : undefined;
};

interface FileState {
  pos: number; skipping: boolean; size: number;
  name?: string; cwd?: string; forkTs?: number;
  fold: Fold;
  sent: Map<string, number>; recv: Map<string, number>;
  skipped: number;
  seen: number;
  dead?: true; // a failed header: remembered, never re-read until it shrinks or the inode changes
}

const capMap = (m: Map<string, number>): void => {
  while (m.size > MAP_CAP) {
    const first = m.keys().next().value;
    if (first === undefined) break;
    m.delete(first); // insertion order = time order: the oldest ids go
  }
};

export function createTimelineScanner(o: TimelineScanOpts): { scan(): Promise<ScanSnapshot> } {
  const s = o.seams ?? realReadSeams();
  const chunkSize = o.chunk ?? CHUNK;
  const budgetSize = o.byteBudget ?? BUDGET;
  const periodsMax = o.periodsMax ?? PERIODS_MAX;
  const statesMax = o.statesMax ?? STATES_MAX;
  const now = (): number => (o.now !== undefined ? o.now() : s.now());
  const files = new Map<string, FileState>(); // key = dev:ino
  let inFlight: Promise<ScanSnapshot> | undefined;
  let cache: { at: number; res: ScanSnapshot } | undefined;
  let startAt = 0; // rotating start index (B7.5): a budget-hogging first file must not starve the rest
  let seenTick = 0;
  let capPartial = false; // anything cut by the state or period caps is partial

  const trimPeriods = (): number => {
    let total = 0;
    const nonempty: FileState[] = [];
    for (const st of files.values()) {
      const n = st.fold.periods.length + (st.fold.open !== undefined ? 1 : 0);
      total += n;
      if (n > 0) nonempty.push(st);
    }
    if (total <= periodsMax) return 0;
    let excess = total - periodsMax;
    type Cur = { st: FileState; i: number; e: number; s: number };
    const heap: Cur[] = [];
    const less = (a: Cur, b: Cur): boolean => a.e < b.e || (a.e === b.e && (a.s < b.s || (a.s === b.s && a.i < b.i)));
    const push = (c: Cur): void => {
      heap.push(c);
      let i = heap.length - 1;
      while (i > 0) {
        const parentIdx = (i - 1) >> 1;
        const ci = heap[i]!, pi = heap[parentIdx]!;
        if (!less(ci, pi)) break;
        heap[i] = pi; heap[parentIdx] = ci; i = parentIdx;
      }
    };
    const pop = (): Cur => {
      const top = heap[0]!;
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && less(heap[l]!, heap[m]!)) m = l;
          if (r < heap.length && less(heap[r]!, heap[m]!)) m = r;
          if (m === i) break;
          const tmp = heap[i]!; heap[i] = heap[m]!; heap[m] = tmp; i = m;
        }
      }
      return top;
    };
    const curOf = (st: FileState, i: number): Cur | undefined => {
      const p = i < st.fold.periods.length ? st.fold.periods[i] : i === st.fold.periods.length ? st.fold.open : undefined;
      return p === undefined ? undefined : { st, i, e: p.e, s: p.s };
    };
    for (const st of nonempty) {
      const c = curOf(st, 0);
      if (c !== undefined) push(c);
    }
    const dropClosed = new Map<FileState, number>();
    const dropOpen = new Set<FileState>();
    let cut = 0;
    while (excess > 0 && heap.length > 0) {
      const c = pop();
      if (c.i < c.st.fold.periods.length) dropClosed.set(c.st, (dropClosed.get(c.st) ?? 0) + 1);
      else dropOpen.add(c.st);
      excess--; cut++;
      const next = curOf(c.st, c.i + 1);
      if (next !== undefined) push(next);
    }
    for (const [st, k] of dropClosed) {
      st.fold.periods.splice(0, k);
      st.fold.dropped += k;
    }
    for (const st of dropOpen) {
      st.fold.open = undefined;
      st.fold.dropped += 1;
    }
    return cut;
  };

  const readFile = async (cand: { path: string; key: string }, t: number, budgetLeft: number): Promise<{ used: number; failed: boolean; budgetHit: boolean }> => {
    let fd: number | undefined;
    try {
      fd = await s.open(cand.path); // O_NOFOLLOW: a TOCTOU swap after lstat is refused here
      const st = await s.stat(fd); // the same fd, never a second lstat
      if (st.uid !== s.uid()) return { used: 0, failed: false, budgetHit: false }; // a foreign file is not ours to read
      if (`${st.dev}:${st.ino}` !== cand.key) return { used: 0, failed: false, budgetHit: false }; // a swapped file is picked up next scan
      const prev = files.get(cand.key);
      const isRestart = prev === undefined || st.size < prev.size;
      if (prev === undefined && files.size >= statesMax) {
        let oldestKey: string | undefined;
        let oldestSeen = Infinity;
        for (const [k, st] of files) if (st.seen < oldestSeen) { oldestSeen = st.seen; oldestKey = k; }
        if (oldestKey !== undefined) { files.delete(oldestKey); capPartial = true; } // keep the most recently seen states
      }
      const st8: FileState = isRestart
        ? { pos: 0, skipping: false, size: st.size, fold: newFold(), sent: new Map(), recv: new Map(), skipped: 0, seen: ++seenTick }
        : prev!;
      if (prev !== undefined) st8.seen = ++seenTick;
      files.set(cand.key, st8);
      if (st8.dead === true) return { used: 0, failed: false, budgetHit: false }; // remembered dead: skip until it shrinks or its inode changes
      const start = Math.min(st8.pos, st.size);
      const applyPoint = (p: Point): void => {
        if (st8.forkTs !== undefined && p.kind !== "name" && p.ts < st8.forkTs) return; // a fork's copied history reaches neither the id maps nor the fold (B7.2)
        if (p.kind !== "name" && p.ts > t + 5 * 60_000) return; // a far-future entry (corrupt clock) must not clamp the file's remaining points into one bar (B7.3)
        if (p.kind === "name") { st8.name = p.name; return; } // the LAST name wins
        if (p.kind === "sent") {
          if (!st8.sent.has(p.id)) st8.sent.set(p.id, p.ts); // FIRST wins on a duplicate id
          capMap(st8.sent);
        } else if (p.kind === "recv") {
          if (!st8.recv.has(p.id)) st8.recv.set(p.id, p.ts);
          capMap(st8.recv);
        }
        foldPoint(st8.fold, p, st8.forkTs); // sent/recv fold too; name never reaches the fold
      };
      // [lc105] user/toolResult need only their kind and the outer time from the head; assistant needs the full parse
      const timelineHead = (head: string): boolean => {
        const h = piMessageHead(head);
        if (h === undefined || h.ts === undefined) return false;
        if (h.role !== "user" && h.role !== "toolResult") return false;
        applyPoint(h.role === "user" ? { kind: "user", ts: h.ts } : { kind: "tool", ts: h.ts });
        return true;
      };
      const res = await readNewLines(s, fd, st.size, { pos: start, skipping: st8.skipping }, { chunk: chunkSize, lineMax: LINE_MAX, maxBytes: budgetLeft, onHead: timelineHead }, (line, first) => {
        if (first) {
          // the header is only ever the line at byte offset 0 (same checks as usagetoday)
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
          st8.forkTs = typeof h.parentSession === "string" && (h.parentSession as string).length > 0 ? ts : undefined;
          return;
        }
        const p = classifyLine(line);
        if (p !== undefined) applyPoint(p);
      });
      st8.pos = res.state.pos; // also after a read error: the lines before it are already folded, re-reading them would count them twice
      st8.skipping = res.state.skipping;
      if (res.failed) return { used: res.state.pos - start, failed: true, budgetHit: false }; // the next scan retries from the last consumed line
      st8.pos = res.state.pos;
      st8.skipping = res.state.skipping;
      st8.size = st.size;
      st8.skipped += res.skipped; // a skipped line is a counter, never partial
      if (start === 0 && st8.cwd === undefined && res.skipped > 0) {
        st8.dead = true; // the giant run WAS the header: the file is dead
        return { used: res.state.pos - start, failed: false, budgetHit: res.budgetHit };
      }
      pruneFold(st8.fold, t - TIMELINE_MAX_DAYS * DAY, FOLD_KEEP);
      const mapFloor = t - TIMELINE_MAX_DAYS * DAY; // id maps age out with the window (B7.4)
      for (const [id2, ts] of st8.sent) if (ts < mapFloor) st8.sent.delete(id2);
      for (const [id2, ts] of st8.recv) if (ts < mapFloor) st8.recv.delete(id2);
      return { used: res.state.pos - start, failed: false, budgetHit: res.budgetHit };
    } catch (e) {
      return { used: 0, failed: true, budgetHit: false }; // this file failed: old state remains, the snapshot says partial
    } finally {
      if (fd !== undefined) void s.close(fd).catch(() => undefined);
    }
  };

  const run = async (t: number): Promise<ScanSnapshot> => {
    let partial = false;
    let reading = false;
    let budget = budgetSize;
    const w = await walkJsonl(s, { root: o.root, maxFileDepth: DEPTH, minMtimeMs: t - TIMELINE_MAX_DAYS * DAY - 60_000, filesMax: FILES_MAX, entriesMax: ENTRIES_MAX });
    if (w.partial) partial = true;
    const seen = new Set<string>();
    let visited = 0;
    let brokeOnBudget = false;
    const n = w.files.length;
    for (let i = 0; i < n; i++) {
      const cand = w.files[(startAt + i) % n]!; // round-robin over the walk (B7.5); the walk order itself is unchanged
      await new Promise<void>((r) => setImmediate(r)); // the reader yields per chunk; the loop yields per file
      if (budget <= 0) { reading = true; brokeOnBudget = true; break; } // the rest continues on the next scan
      seen.add(cand.key);
      const r = await readFile(cand, t, budget);
      budget -= r.used;
      visited++;
      if (r.failed) partial = true; // an unreadable file: the caps, the budget and unreadable files set partial
      if (r.budgetHit) reading = true; // this file is not caught up yet
      if (trimPeriods() > 0) capPartial = true; // over the total retained-periods cap: oldest periods went
    }
    startAt = brokeOnBudget ? (startAt + visited) % Math.max(n, 1) : 0; // the next scan starts after the last visited file
    if (!w.partial) {
      // a file gone from the walk loses its state — ALWAYS when the walk was complete,
      // even when the budget ended the scan early (B7.5: the purge is not gated on visitedAll)
      for (const k of [...files.keys()]) {
        if (!w.files.some((c) => c.key === k)) files.delete(k);
      }
    }
    // lanes: plain lanes and team groups never share a key
    const lanes = new Map<string, { id: LaneId; periods: Period[]; sent: Map<string, number>; recv: Map<string, number> }>();
    for (const st8 of files.values()) {
      if (st8.dead || st8.cwd === undefined) continue; // a dead or header-less file contributes nothing
      const id = laneOf(st8.name, st8.cwd);
      const key = `${id.plain === true ? "p" : "t"}\u0000${id.group}\u0000${id.role}`;
      let lane = lanes.get(key);
      if (lane === undefined) {
        lane = { id, periods: [], sent: new Map(), recv: new Map() };
        lanes.set(key, lane);
      }
      lane.periods.push(...allPeriods(st8.fold));
      for (const [id2, ts] of st8.sent) if (!lane.sent.has(id2)) lane.sent.set(id2, ts); // union, first wins
      for (const [id2, ts] of st8.recv) if (!lane.recv.has(id2)) lane.recv.set(id2, ts);
    }
    const out: LaneData[] = [...lanes.values()].map((l) => ({ id: l.id, periods: mergePeriods(l.periods), sent: l.sent, recv: l.recv }));
    out.sort((a, b) => (a.id.group < b.id.group ? -1 : a.id.group > b.id.group ? 1 : a.id.role < b.id.role ? -1 : a.id.role > b.id.role ? 1 : 0)); // stable; the client sorts again
    let skipped = 0;
    for (const st8 of files.values()) skipped += st8.skipped;
    return { lanes: out, partial: partial || capPartial, reading, skipped, at: t };
  };

  return {
    scan(): Promise<ScanSnapshot> {
      const t = now();
      if (cache !== undefined && t - cache.at < CACHE_MS) return Promise.resolve(cache.res);
      if (inFlight !== undefined) return inFlight; // ONE scan in flight
      const p = run(t).then(
        (res) => {
          cache = { at: t, res };
          if (inFlight === p) inFlight = undefined;
          return res;
        },
        () => {
          if (inFlight === p) inFlight = undefined;
          return { lanes: [], partial: true, reading: false, skipped: 0, at: t }; // a failing scan is an empty incomplete result, never a throw
        },
      );
      inFlight = p;
      return p;
    },
  };
}
