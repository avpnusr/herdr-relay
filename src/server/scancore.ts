// lc65 A2a: generic incremental scan core, extracted unchanged from feedscan.ts (lc64 F3b1).
// State is keyed by FILE PATH (the guarded reader refuses symlinks/hard links, so a path is
// one file); dev:ino is only the output fileKey. Scans are serialised server-wide; one poll
// reads only appended bytes.
import type { ReadFromOpts, ScanState, ThreadReader } from "./conversation.ts";
import { LINE_MAX, SCAN_FILES_MAX, SCAN_SESSIONS_MAX } from "../shared/teamfeed.ts";

export interface ScanFile { pane: string; path: string }
/** `marks`: last-wins values of a claimed file, kept OUTSIDE the time-window pruning of entries */
export interface ScanOutOf<E> { pane: string; fileKey: string; entries: E[]; marks?: Record<string, unknown> }
export interface ScanResultOf<E> { files: ScanOutOf<E>[]; budgetHit: boolean }
export interface ScanCore<E extends { at: number }> {
  /** one scan: files of ONE herdr session, read one after another; livePanes = every pane id the session tree has now */
  scan(session: string, files: ScanFile[], livePanes: ReadonlySet<string>, now: number): Promise<ScanResultOf<E>>;
  stats(): { sessions: number; files: number }; // test hook: map sizes
}

const DEFAULT_CHUNK = 256 * 1024;
const DEFAULT_BUDGET = 64 * 1024 * 1024;
const DEFAULT_FIRST = 64 * 1024 * 1024;
const SESSION_IDLE_MS = 10 * 60_000;

type Rec<E> = { pane: string; state?: ScanState; entries: E[]; marks?: Record<string, unknown>; partial?: boolean };
type SessionState<E> = { lastUsed: number; recs: Map<string, Rec<E>> };
const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
// natural pane order: w1:p2 < w1:p10 (stable, locale-independent)
const natCmp = (a: string, b: string): number => {
  const ax = a.match(/\d+|\D+/g) ?? [];
  const bx = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
    const x = ax[i]!, y = bx[i]!;
    if (x === y) continue;
    const xn = x.charCodeAt(0) >= 48 && x.charCodeAt(0) <= 57;
    const yn = y.charCodeAt(0) >= 48 && y.charCodeAt(0) <= 57;
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    return strCmp(x, y);
  }
  return ax.length !== bx.length ? ax.length - bx.length : strCmp(a, b);
};

export function createScanCore<E extends { at: number }>(o: {
  reader: ThreadReader; root: string; wrapSeam?: ReadFromOpts["wrapSeam"]; budget?: number; first?: number; chunk?: number;
  onFresh?: (len: number) => void;
  maxEntries: number; // prune cap AND the 2x fresh trim
  windowMs: number;
  accept: (line: string) => E[]; // the per-line prefilter + parse; returns [] for lines it does not want
  mark?: (line: string, seen: Readonly<Record<string, unknown>>) => Record<string, unknown> | undefined; // last-wins per key, null removes the key; `seen`: the values so far
}): ScanCore<E> {
  const first = o.first ?? DEFAULT_FIRST;
  const chunk = o.chunk ?? DEFAULT_CHUNK;
  const budget = o.budget ?? DEFAULT_BUDGET;
  const sessions = new Map<string, SessionState<E>>();
  let chain: Promise<unknown> = Promise.resolve();

  const prune = (entries: E[], now: number): E[] => {
    const minAt = now - o.windowMs;
    let out = entries.filter((e) => e.at >= minAt);
    if (out.length > o.maxEntries) out = out.slice(out.length - o.maxEntries);
    return out;
  };

  const run = async (session: string, files: ScanFile[], livePanes: ReadonlySet<string>, now: number): Promise<ScanResultOf<E>> => {
    try {
      // 2. idle sessions (>10 min) are dropped; a zero-file unknown session creates NOTHING
      for (const [name, st] of [...sessions]) if (now - st.lastUsed > SESSION_IDLE_MS) sessions.delete(name);
      let sess = sessions.get(session);
      if (files.length === 0 && sess === undefined) return { files: [], budgetHit: false };
      if (sess === undefined) {
        sess = { lastUsed: now, recs: new Map() };
        sessions.set(session, sess);
      } else {
        sess.lastUsed = now;
        sessions.delete(session);
        sessions.set(session, sess); // touch LRU
      }
      while (sessions.size > SCAN_SESSIONS_MAX) sessions.delete(sessions.keys().next().value!);
      const recs = sess.recs;

      // 3. cap claimed files stably to SCAN_FILES_MAX (natural pane order) so claimed recs never evict each other
      const capped = files.slice().sort((a, b) => natCmp(a.pane, b.pane) || strCmp(a.path, b.path)).slice(0, SCAN_FILES_MAX);
      // group files by PATH (read once per path; last claiming pane on the rec)
      const groups = new Map<string, string[]>();
      for (const f of capped) {
        let panes = groups.get(f.path);
        if (panes === undefined) groups.set(f.path, panes = []);
        if (!panes.includes(f.pane)) panes.push(f.pane);
      }
      let remaining = budget;
      let budgetHit = false;
      for (const [path, panes] of groups) {
        if (remaining <= 0) { budgetHit = true; break; }
        const lastPane = panes[panes.length - 1]!;
        let rec = recs.get(path);
        if (rec === undefined) rec = { pane: lastPane, entries: [] };
        rec.pane = lastPane;
        const prevPos = rec.state?.pos ?? 0;
        const fresh: E[] = [];
        const marks: Record<string, unknown> = {};
        const r = await o.reader.readFrom(path, o.root, rec.state, {
          first, chunk, budget: remaining, lineMax: LINE_MAX,
          onLine: (line: string) => {
            if (o.mark !== undefined) Object.assign(marks, o.mark(line, { ...rec.marks, ...marks }));
            const got = o.accept(line);
            if (got.length === 0) return; // refused or nothing wanted on this line
            for (const e of got) {
              fresh.push(e);
              if (fresh.length > 2 * o.maxEntries) fresh.splice(0, fresh.length - o.maxEntries);
            }
            o.onFresh?.(fresh.length);
          },
          ...(o.wrapSeam !== undefined ? { wrapSeam: o.wrapSeam } : {}),
        });
        if (!r.ok) {
          recs.delete(path); // a refused file contributes nothing
          continue;
        }
        rec.state = r.state;
        if (r.reset) rec.entries = fresh;
        else for (const e of fresh) rec.entries.push(e); // loop push, not spread
        rec.entries = prune(rec.entries, now);
        const kept = Object.entries({ ...(r.reset ? {} : rec.marks), ...marks }).filter(([, v]) => v !== null);
        rec.marks = kept.length > 0 ? Object.fromEntries(kept) : undefined;
        rec.partial = r.budgetHit || r.failed; // unread bytes may hold a newer marker: show none until caught up
        recs.delete(path);
        recs.set(path, rec); // touch for the recs LRU
        // upper-bound byte estimate: on reset at most `first` bytes were in the window
        // (and never more than the resulting pos); otherwise the pos delta. A live tail may
        // be re-read on the next call (<= lineMax over-count), so this stays approximate.
        const spent = r.reset ? Math.min(first, r.state.pos) : Math.max(0, r.state.pos - prevPos);
        remaining -= spent;
        if (r.budgetHit) { budgetHit = true; break; }
      }

      // 4. retired recs (path NOT in files): keep while the pane is live, prune to the window
      const claimed = new Set(groups.keys());
      for (const [path, rec] of [...recs]) {
        if (claimed.has(path)) continue;
        if (rec.state === undefined || !livePanes.has(rec.pane)) { recs.delete(path); continue; }
        const pruned = prune(rec.entries, now);
        if (pruned.length === 0) recs.delete(path);
        else rec.entries = pruned;
      }
      // at most the 2 most recently scanned retired recs per pane (Map order = scan recency)
      const retiredByPane = new Map<string, string[]>();
      for (const [path, rec] of recs) {
        if (claimed.has(path) || rec.state === undefined) continue;
        let list = retiredByPane.get(rec.pane);
        if (list === undefined) retiredByPane.set(rec.pane, list = []);
        list.push(path);
      }
      for (const list of retiredByPane.values()) {
        for (let i = 0; i < list.length - 2; i++) recs.delete(list[i]!);
      }

      // 5. recs LRU per session: evict retired recs first, then the least recently scanned
      while (recs.size > SCAN_FILES_MAX) {
        let victim: string | undefined;
        for (const k of recs.keys()) if (!claimed.has(k)) { victim = k; break; }
        if (victim === undefined) victim = recs.keys().next().value!;
        recs.delete(victim);
      }

      // 6. output: one ScanOut per claiming pane for a claimed path; retired recs too; sorted
      const out: ScanOutOf<E>[] = [];
      for (const [path, panes] of groups) {
        const rec = recs.get(path);
        if (rec?.state === undefined) continue;
        const fileKey = `${rec.state.dev}:${rec.state.ino}`;
        for (const pane of panes) out.push({ pane, fileKey, entries: rec.entries, ...(rec.marks !== undefined && !rec.partial ? { marks: rec.marks } : {}) });
      }
      for (const [path, rec] of recs) {
        if (claimed.has(path) || rec.state === undefined) continue;
        out.push({ pane: rec.pane, fileKey: `retired:${rec.state.dev}:${rec.state.ino}`, entries: rec.entries });
      }
      out.sort((a, b) => strCmp(a.pane, b.pane) || strCmp(a.fileKey, b.fileKey));
      return { files: out, budgetHit };
    } catch {
      return { files: [], budgetHit: false };
    }
  };

  return {
    scan(session, files, livePanes, now) {
      const p = chain.then(() => run(session, files, livePanes, now), () => run(session, files, livePanes, now));
      chain = p.then(() => {}, () => {});
      return p;
    },
    stats() {
      let files = 0;
      for (const st of sessions.values()) files += st.recs.size;
      return { sessions: sessions.size, files };
    },
  };
}
