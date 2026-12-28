// The ideas store (ideas view spec, I1): the lazily-ensured dir, the append path (the id,
// ts and by of the web writer, the shared addAllowed gate) and ONE refcounted watcher
// per session (a size+mtime+ino lstat poll only while a subscriber exists, a poke that
// pre-empts the poll, once-a-minute failure logging). Nothing throws out of a timer.
import { lstatSync } from "node:fs";
import { encodeEvent } from "../shared/ideas.ts";
import { appendIdeaLine, ensureIdeasDir, eventFor, ideasDir, readIdeas, type IdeaInput, type IdeasRead } from "./ideasfile.ts";

export type { IdeaInput }; // the type lives in ideasfile.ts next to eventFor (the CLI imports it from there)

export interface IdeasStore {
  read(session: string): IdeasRead | undefined;
  append(session: string, input: IdeaInput): "ok" | "full" | "failed" | "not_found";
  watch(session: string, cb: (r: IdeasRead | undefined) => void): () => void;
  poke(session: string): void;
}

/** What the poll remembers: a change in ANY of the three signals re-reads (a compact rename changes the ino). */
interface WatchState {
  count: number;
  cbs: Set<(r: IdeasRead | undefined) => void>;
  timer: unknown;
  size: number; // -1: the file does not exist
  mtimeMs: number;
  ino: number;
  lastFailLog: number; // the clock of the last ideas_read_failed line
}

export function createIdeasStore(o: {
  home: string;
  now?: () => number;
  log(event: string, fields: Record<string, string | number>): void;
  pollMs?: number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  rand?: () => string; // test seam: the id source (passed through to eventFor)
  readIdeas?: (dir: string, session: string, o?: { afterStat?(): void }) => IdeasRead | undefined; // test seam: the fold counter
}): IdeasStore {
  const dir = ideasDir(o.home);
  const now = o.now ?? Date.now;
  const pollMs = o.pollMs ?? 2_000;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t; });
  const clearTimer = o.clearTimer ?? ((h: unknown) => { clearTimeout(h as NodeJS.Timeout); });
  const watches = new Map<string, WatchState>();

  // (m3) only an OK ensure is cached; a bad dir is re-checked at most once per minute
  let ensuredOk = false;
  let lastBadCheck = -Infinity;
  const ensure = (): "ok" | "bad_dir" => {
    if (ensuredOk) return "ok";
    if (now() - lastBadCheck < 60_000) return "bad_dir";
    lastBadCheck = now();
    if (ensureIdeasDir(dir) === "ok") ensuredOk = true;
    return ensuredOk ? "ok" : "bad_dir";
  };

  const pathOf = (session: string): string => `${dir}/${session}.jsonl`;

  /** The lstat signature of the moment: a missing file is size -1. */
  const signature = (session: string): { size: number; mtimeMs: number; ino: number } => {
    try {
      const st = lstatSync(pathOf(session)); // sync: fake-timer friendly, no await in a tick
      return { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino };
    } catch {
      return { size: -1, mtimeMs: 0, ino: 0 };
    }
  };

  // (M2a) ONE fold per file state: the read is cached per session keyed by the
  // (size, mtimeMs, ino) signature - 200 subscriptions of a 2 MiB list fold once.
  // The cached IdeasRead is SHARED: treat it as immutable. (n1) The cache is an LRU of
  // CACHE_MAX sessions: entries do not live for ever after the last unsubscribe.
  const CACHE_MAX = 8;
  const cache = new Map<string, { size: number; mtimeMs: number; ino: number; read: IdeasRead }>();
  const doRead = (session: string): IdeasRead | undefined => {
    const sig = signature(session); // BEFORE the read: a tail landing during it is a change next time
    const c = cache.get(session);
    if (c !== undefined && c.size === sig.size && c.mtimeMs === sig.mtimeMs && c.ino === sig.ino) {
      cache.delete(session); cache.set(session, c); // the LRU touch
      return c.read;
    }
    const r = (o.readIdeas ?? readIdeas)(dir, session);
    if (r === undefined) cache.delete(session);
    else {
      cache.delete(session);
      cache.set(session, { size: sig.size, mtimeMs: sig.mtimeMs, ino: sig.ino, read: r });
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string); // evict the oldest
    }
    return r;
  };

  const read = (session: string): IdeasRead | undefined => {
    if (ensure() !== "ok") return undefined;
    return doRead(session);
  };

  /** Read now and hand every watcher the result; the failure keeps the last good list and logs.
   *  The signature is taken BEFORE the read (A): a tail written between the two is in neither
   *  the pushed list nor the change detection - the NEXT tick sees the size change and pushes. */
  const pushNow = (session: string): void => {
    const w = watches.get(session);
    if (w === undefined || w.count === 0) return;
    const sig = signature(session);
    const r = doRead(session);
    if (r === undefined) {
      // a failing read keeps the last good list: no call, one log line per minute
      if (now() - w.lastFailLog >= 60_000) {
        w.lastFailLog = now();
        o.log("ideas_read_failed", { session });
      }
      return;
    }
    w.size = sig.size;
    w.mtimeMs = sig.mtimeMs;
    w.ino = sig.ino;
    for (const cb of w.cbs) {
      try { cb(r); } catch { /* a hostile callback never breaks the watcher */ }
    }
  };

  const arm = (session: string): void => {
    const w = watches.get(session);
    if (w === undefined || w.count === 0 || w.timer !== undefined) return;
    w.timer = setTimer(() => {
      w.timer = undefined;
      try {
        if (w.count === 0) return;
        const sig = signature(session);
        if (sig.size !== w.size || sig.mtimeMs !== w.mtimeMs || sig.ino !== w.ino) pushNow(session);
      } catch { /* nothing throws out of a timer */ }
      if (w.count > 0) arm(session); // re-arm while a subscriber exists
    }, pollMs);
  };

  return {
    read,
    append(session: string, input: IdeaInput): "ok" | "full" | "failed" | "not_found" {
      if (ensure() !== "ok") return "failed";
      const r = doRead(session);
      if (r === undefined) return "failed";
      if (r.state === "too_large") return "full";
      if (input.op === "status" && input.status === undefined && input.note === undefined) return "failed"; // never reaches the log
      if (input.op === "meta" && input.title === undefined && input.priority === undefined && input.task === undefined && input.archived === undefined) return "failed"; // [lc85-e3]
      const ev = eventFor(r, input, "web", now(), o.rand); // the ONE builder shared with the CLI
      if (ev === "full" || ev === "not_found") return ev;
      const lineStr = encodeEvent(ev);
      if (lineStr === undefined) return "failed"; // an oversized line is never written
      const res = appendIdeaLine(dir, session, lineStr, input.op === "add" ? "add" : "other");
      if (res === "ok") pushNow(session); // (B) direct: `this.poke` throws after a successful write on a detached call
      return res;
    },
    watch(session: string, cb: (r: IdeasRead | undefined) => void): () => void {
      let w = watches.get(session);
      if (w === undefined) {
        w = { count: 0, cbs: new Set(), timer: undefined, size: -2, mtimeMs: -1, ino: -1, lastFailLog: -Infinity };
        watches.set(session, w);
      }
      w.count++;
      w.cbs.add(cb);
      arm(session);
      const sig = signature(session); // (A) stored BEFORE the initial read: the first tick compares against it
      try { cb(doRead(session)); } catch { /* the initial answer never breaks the watch */ }
      w.size = sig.size;
      w.mtimeMs = sig.mtimeMs;
      w.ino = sig.ino;
      let gone = false;
      return () => {
        if (gone) return; // idempotent
        gone = true;
        w!.count--;
        w!.cbs.delete(cb);
        if (w!.count > 0) return;
        if (w!.timer !== undefined) {
          clearTimer(w!.timer);
          w!.timer = undefined;
        }
        watches.delete(session);
      };
    },
    poke(session: string): void {
      pushNow(session); // re-reads now and updates the signature: the poll does not repeat the push
    },
  };
}
