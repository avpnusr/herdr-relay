// The directory -> session mapping ([lc50] usage-by-session spec, "Matching"). Pure: no fs,
// no hub — the caller passes the scan's DirSpend list and the running panes' cwds. Only
// names and dollar amounts are used; a hostile path never becomes a name, it just fails to
// match and lands in Other.
import { DAY_MONEY_MAX, DAY_NAME_MAX, DAY_NAMES_MAX, DAY_ROWS_MAX, UNPRICED_REPLIES_MAX, type DayUsage, type DirSpend } from "../shared/usageday.ts";

export interface PaneDirs { session: string; cwds: string[] } // from hub.tree(name): the pane cwds of one session

const PATH_MAX = 4096;
// the limits come from the shared validator (T4c): the mapper can never out-agree it
const CTRL = /[\x00-\x1f\x7f]/;

const validPath = (p: string): boolean => p.length > 0 && p.length <= PATH_MAX && !CTRL.test(p);
const validName = (n: string): boolean => n.length > 0 && n.length <= DAY_NAME_MAX;
const norm = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p); // trailing slashes off, "/" stays "/"
const midnightOf = (t: number): number => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const below = (key: string, cwd: string): boolean => cwd === key || key === "/" || cwd.startsWith(key + "/"); // never a bare startsWith: /a/bc is NOT below /a/b
const cmpNames = (a: string[], b: string[]): number => {
  const ja = a.join("\u0000");
  const jb = b.join("\u0000");
  return ja < jb ? -1 : ja > jb ? 1 : 0;
};

const MEM_MAX = 4096; // seen-today memory: at most 4096 cwd keys
const NAME_SET_MAX = 64; // seen-today memory: at most 64 names per key

/** [lc50 T4b P2-A] the RUNNING HOST sessions' pane cwds: container sessions are excluded (their
 * herdr server is adversarial: a cwd "/" would become the catch-all key and steal all host spend
 * from Other). Pure: the caller supplies the session list, a sync tree getter and the container
 * check; one failing tree never fails the whole answer. */
export const panesOfHost = (
  sessions: { name: string; state: string }[],
  treeOf: (n: string) => { panes: Record<string, { cwd: string }> } | undefined,
  isContainer: (n: string) => boolean,
): PaneDirs[] => {
  const out: PaneDirs[] = [];
  for (const s of sessions) {
    if (s.state !== "running" || isContainer(s.name)) continue; // only RUNNING HOST sessions contribute
    try {
      const t = treeOf(s.name); // the session vanished between read and tree => undefined
      if (t === undefined) continue;
      const cwds: string[] = [];
      for (const p of Object.values(t.panes)) if (p.cwd.length > 0) cwds.push(p.cwd); // skip panes without a cwd
      if (cwds.length > 0) out.push({ session: s.name, cwds });
    } catch { /* one failing tree never fails the whole answer */ }
  }
  return out;
};

export function createDayMapper(o?: { now?: () => number }): {
  map(dirs: DirSpend[], panes: PaneDirs[], partial: boolean, unpricedReplies?: number): DayUsage;
  /** [lc50 T4c] background feed of the seen-today memory (a 60 s timer): a session that ran and
   * stopped BEFORE anyone opened the tab still owns its spend. map() calls it first. */
  observe(panes: PaneDirs[]): void;
} {
  const now = (): number => (o?.now !== undefined ? o.now() : Date.now());
  let lastMid = -1;
  // "seen today": a session that stopped loses its panes, but keeps its share until midnight
  const memory = new Map<string, Set<string>>(); // cwd key -> every session name mapped there since midnight

  const observe = (panes: PaneDirs[]): void => {
    const mid = midnightOf(now());
    if (mid !== lastMid) {
      lastMid = mid;
      memory.clear(); // the seen-today memory is a per-day memory
    }
    for (const p of panes) {
      if (!validName(p.session)) continue; // a hostile name never enters any mapping
      for (const raw of p.cwds) {
        const key = norm(raw);
        if (!validPath(key)) continue; // a hostile cwd is ignored as a key
        // shortcut: the seen-today memory stops taking NEW keys beyond 4096 (and names beyond 64 per key);
        // a pi day rarely touches that many distinct directories; upgrade to an LRU when it does
        let seen = memory.get(key);
        if (seen === undefined && memory.size >= MEM_MAX) continue;
        if (seen === undefined) memory.set(key, seen = new Set());
        if (seen.size < NAME_SET_MAX) seen.add(p.session);
      }
    }
  };

  const map = (dirs: DirSpend[], panes: PaneDirs[], partial: boolean, unpricedReplies = 0): DayUsage => {
    observe(panes); // the memory half first (T4c): map's behaviour is unchanged
    const t = now();
    // CURRENT keys win: pane cwd -> names (one key can carry several sessions)
    const current = new Map<string, Set<string>>();
    for (const p of panes) {
      if (!validName(p.session)) continue; // a hostile name never enters any mapping
      for (const raw of p.cwds) {
        const key = norm(raw);
        if (!validPath(key)) continue; // a hostile cwd is ignored as a key
        let set = current.get(key);
        if (set === undefined) current.set(key, set = new Set());
        set.add(p.session);
      }
    }
    // longest key wins, on one side at a time (current first, then memory)
    const best = (keys: Map<string, Set<string>>, cwd: string): { key: string; names: Set<string> } | undefined => {
      let hit: { key: string; names: Set<string> } | undefined;
      for (const [key, names] of keys) {
        if (below(key, cwd) && (hit === undefined || key.length > hit.key.length)) hit = { key, names };
      }
      return hit;
    };
    const byKey = new Map<string, { names: Set<string>; usd: number }>();
    let otherUsd = 0;
    for (const d of dirs) {
      const cwd = norm(d.cwd);
      if (!validPath(cwd)) {
        otherUsd += d.usd; // a hostile cwd goes to Other, it never becomes a name
        continue;
      }
      const hit = best(current, cwd) ?? best(memory, cwd);
      if (hit === undefined) {
        otherUsd += d.usd;
        continue;
      }
      let row = byKey.get(hit.key);
      if (row === undefined) byKey.set(hit.key, (row = { names: new Set(), usd: 0 }));
      for (const n of hit.names) row.names.add(n);
      row.usd += d.usd;
    }
    // one row per SESSION SET, not per directory: the same session with panes in two folders
    // is one row. Rows with different name sets ({A} vs {A,B}) stay separate — accepted.
    const bySet = new Map<string, { names: string[]; usd: number }>();
    for (const row of byKey.values()) {
      const names = [...row.names].sort(); // the FULL list (names were validated on entry), before the 8-name cap
      const setKey = names.join("\u0000");
      const merged = bySet.get(setKey);
      if (merged === undefined) bySet.set(setKey, { names, usd: row.usd });
      else merged.usd += row.usd;
    }
    // zero spend stays out; names capped at 8; only the 64 largest rows survive, the rest folds into Other
    const sorted = [...bySet.values()]
      .filter((r) => r.usd > 0)
      .map((r) => ({ names: r.names.slice(0, DAY_NAMES_MAX), usd: r.usd }))
      .sort((a, b) => b.usd - a.usd || cmpNames(a.names, b.names));
    const rows = sorted.slice(0, DAY_ROWS_MAX);
    for (const r of sorted.slice(DAY_ROWS_MAX)) otherUsd += r.usd;
    // the total is computed FROM what is returned, so it can never disagree with it
    const totalUsd = rows.reduce((sum, r) => sum + r.usd, 0) + otherUsd;
    // T4c: a hostile file can push any sum over the validator's money limit: clamp instead
    // of losing the whole tab; the clamped total is computed BEFORE the clamp, so it never
    // comes out smaller than one of its parts
    let clamped = false;
    const cap = (v: number): number => (v > DAY_MONEY_MAX ? ((clamped = true), DAY_MONEY_MAX) : v);
    const outRows = rows.map((r) => ({ names: r.names, usd: cap(r.usd) }));
    const outOther = cap(otherUsd);
    const outTotal = cap(totalUsd);
    const count = typeof unpricedReplies === "number" && Number.isFinite(unpricedReplies) && unpricedReplies > 0 ? Math.floor(unpricedReplies) : 0;
    const outUnpriced = Math.min(count, UNPRICED_REPLIES_MAX);
    if (count > outUnpriced) clamped = true;
    if (clamped) partial = true;
    return { totalUsd: outTotal, rows: outRows, otherUsd: outOther, partial, unpricedReplies: outUnpriced };
  };

  return { map, observe };
}
