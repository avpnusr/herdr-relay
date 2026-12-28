// lc98-w4a: the server-only mission work log under <data>/work/<session>/log.jsonl.
// Follows memberstore.ts/privatefile.ts: 0700 dirs, 0600 file, O_NOFOLLOW, own uid, regular
// file, bounded read before decode; a file that cannot be read safely is corrupt and is
// never overwritten or appended to. The store is the only writer, so each session is folded
// once on first use and kept in memory. No timer, no watcher, no content in logs.
// shortcut: no compaction, add segments like the queue when a log passes 12 MiB.
import {
  closeSync, constants as fsConst, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeSync, fsyncSync,
} from "node:fs";
import { resolve } from "node:path";
import { isSessionName } from "./ids.ts";
import {
  encodeWorkEvent, foldWork, parseWorkLine,
  type WorkDecision, type WorkEvent, type WorkFoldResult, type WorkRequest, type WorkReview,
} from "../shared/work.ts";

export type LogFn = (event: string, fields: Record<string, string | number>) => void;

export const WORK_LOG_FILE = "log.jsonl";
export const WORK_LOG_MAX_BYTES = 16 * 1024 * 1024;
export const WORK_NEAR_FULL_RATIO = 0.8;
export const WORK_LOG_NEAR_FULL_BYTES = Math.floor(WORK_LOG_MAX_BYTES * WORK_NEAR_FULL_RATIO);

export type WorkAppendResult = "ok" | "full" | "corrupt" | "failed";
export type WorkReadResult =
  | { ok: true; fold: WorkFoldResult; size: number; nearFull: boolean }
  | { ok: false; code: "bad" | "corrupt" | "failed" };

export interface WorkStore {
  /** The folded log of a session (empty ok when no log exists yet). Never creates files. */
  read(session: string): WorkReadResult;
  /** Append one parsed event; a corrupt or over-cap file is refused before any write. */
  append(session: string, event: WorkEvent): WorkAppendResult;
  /** True at 80 % of the 16 MiB file cap (false when the file is missing or corrupt). */
  nearFull(session: string): boolean;
  /** Current log size in bytes (0 when missing or corrupt). */
  size(session: string): number;
  /** The first `request` event with this op, or undefined. */
  requestByOp(session: string, op: string): WorkRequest | undefined;
  /** The newest `brief` event's sha for an assignment, or undefined. */
  briefSha(session: string, a: string): string | undefined;
  /** True only when `id` is in a `request` event's planned ids (Sable S5). */
  isOwnerEntry(session: string, id: string): boolean;
  /** Owner `review` events for one assignment, in log order. */
  reviewsOf(session: string, a: string): WorkReview[];
  /** [lc98-w4e] the raw log text of the folded state ("" when absent), undefined when bad/corrupt. */
  text(session: string): string | undefined;
  /** [af2] lets go of what is cached for a session (its log text and fold); the next read reads the file again. */
  forget(session: string): void;
}

/** The one derivation of the work dir: <canonical home>/.local/share/herdr-webui/work. */
export const workDir = (home: string): string => {
  let root = resolve(home);
  try { root = realpathSync(root); } catch { /* a missing home: store checks refuse it */ }
  return `${root}/.local/share/herdr-webui/work`;
};

type Cached =
  | { kind: "ok"; fold: WorkFoldResult; size: number; tail: string | undefined; text: string }
  | { kind: "corrupt" };

const cloneFold = (f: WorkFoldResult): WorkFoldResult => ({
  missions: f.missions.map((m) => ({
    ...m, criteria: [...m.criteria], ideas: [...m.ideas], labels: [...m.labels],
  })),
  requests: f.requests.map((r) => ({ ...r, planned: [...r.planned] })),
  briefs: f.briefs.map((b) => ({ ...b })),
  reviews: f.reviews.map((r) => ({ ...r })),
  decisions: f.decisions.map((d) => ({ ...d })),
  skipped: f.skipped,
});

/** Apply one already-parsed event to a fold with the same rules as foldWork. */
const applyEvent = (out: WorkFoldResult, e: WorkEvent): void => {
  switch (e.t) {
    case "mission.create": {
      if (out.missions.some((m) => m.id === e.id)) return; // first create wins
      out.missions.push({
        id: e.id, title: e.title, objective: e.objective,
        criteria: e.criteria !== undefined ? [...e.criteria] : [],
        ideas: e.ideas !== undefined ? [...e.ideas] : [],
        labels: e.labels !== undefined ? [...e.labels] : [],
        state: "active", rev: 1, createdAt: e.ts, updatedAt: e.ts,
      });
      return;
    }
    case "mission.edit": {
      const m = out.missions.find((x) => x.id === e.id);
      if (m === undefined || m.rev !== e.rev) return; // stale base revision ignored
      if (e.title !== undefined) m.title = e.title;
      if (e.objective !== undefined) m.objective = e.objective;
      if (e.criteria !== undefined) m.criteria = [...e.criteria];
      if (e.ideas !== undefined) m.ideas = [...e.ideas];
      if (e.labels !== undefined) m.labels = [...e.labels];
      m.rev++;
      m.updatedAt = e.ts;
      return;
    }
    case "mission.state": {
      const m = out.missions.find((x) => x.id === e.id);
      if (m === undefined) return;
      m.state = e.to;
      m.updatedAt = e.ts;
      return;
    }
    case "request":
      out.requests.push({ ts: e.ts, op: e.op, hash: e.hash, planned: [...e.planned] });
      return;
    case "brief":
      out.briefs.push({ ts: e.ts, op: e.op, a: e.a, sha: e.sha });
      return;
    case "review":
      out.reviews.push({
        ts: e.ts, op: e.op, a: e.a, rev: e.rev, digest: e.digest, verdict: e.verdict,
        ...(e.note !== undefined ? { note: e.note } : {}),
      });
      return;
    case "decision": {
      const d: WorkDecision = { ts: e.ts, op: e.op, ask: e.ask, ...(e.task !== undefined ? { task: e.task } : {}), text: e.text };
      out.decisions.push(d);
      return;
    }
  }
};

export function createWorkStore(o: { dir: string; uid?: number; log?: LogFn }): WorkStore {
  const root = typeof o.dir === "string" && o.dir.length > 1 ? o.dir.replace(/\/+$/, "") : o.dir;
  const uid = o.uid ?? (process.getuid?.() ?? 0);
  const log: LogFn = o.log ?? (() => {});
  const cache = new Map<string, Cached>();

  const readFailed = (): void => { log("work_read_failed", { reason: "corrupt" }); };
  const writeFailed = (reason: "corrupt" | "full" | "failed"): void => { log("work_write_failed", { reason }); };
  const markCorrupt = (session: string): Cached => {
    const c: Cached = { kind: "corrupt" };
    cache.set(session, c);
    readFailed();
    return c;
  };

  /** A real, canonical 0700 dir owned by uid: "ok" | "missing" | "bad". */
  const dirState = (path: string): "ok" | "missing" | "bad" => {
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o777) !== 0o700) return "bad";
      if (realpathSync(path) !== path) return "bad";
      return "ok";
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "bad";
    }
  };

  const ensurePrivateDirs = (paths: readonly string[]): "ok" | "corrupt" | "failed" => {
    for (const p of paths) {
      const s = dirState(p);
      if (s === "bad") return "corrupt";
      if (s === "ok") continue;
      try { mkdirSync(p, { recursive: true, mode: 0o700 }); } catch { return "failed"; }
      if (dirState(p) !== "ok") return "corrupt";
    }
    return "ok";
  };

  const readSafeText = (file: string): { ok: true; text: string; size: number } | { ok: false; code: "missing" | "corrupt" } => {
    let fd: number | undefined;
    try {
      try {
        fd = openSync(file, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, code: "missing" };
        return { ok: false, code: "corrupt" }; // ELOOP (symlink), permission, anything else
      }
      const st = fstatSync(fd);
      if (!st.isFile() || st.uid !== uid || (st.mode & 0o777) !== 0o600 || st.size > WORK_LOG_MAX_BYTES) {
        return { ok: false, code: "corrupt" };
      }
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < st.size) {
        const n = readSync(fd, buf, off, st.size - off, off);
        if (n <= 0) break;
        off += n;
      }
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, off)); }
      catch { return { ok: false, code: "corrupt" }; }
      return { ok: true, text, size: off };
    } catch {
      return { ok: false, code: "corrupt" };
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
    }
  };

  const load = (session: string): { kind: "bad" } | Cached => {
    if (!isSessionName(session)) return { kind: "bad" };
    const hit = cache.get(session);
    if (hit !== undefined) return hit;
    const rs = dirState(root);
    if (rs === "bad") return markCorrupt(session);
    if (rs === "missing") {
      const empty: Cached = { kind: "ok", fold: foldWork(""), size: 0, tail: undefined, text: "" };
      cache.set(session, empty);
      return empty;
    }
    const sessionDir = `${root}/${session}`;
    const ss = dirState(sessionDir);
    if (ss === "bad") return markCorrupt(session);
    if (ss === "missing") {
      const empty: Cached = { kind: "ok", fold: foldWork(""), size: 0, tail: undefined, text: "" };
      cache.set(session, empty);
      return empty;
    }
    const r = readSafeText(`${sessionDir}/${WORK_LOG_FILE}`);
    if (!r.ok) {
      if (r.code === "missing") {
        const empty: Cached = { kind: "ok", fold: foldWork(""), size: 0, tail: undefined, text: "" };
        cache.set(session, empty);
        return empty;
      }
      return markCorrupt(session);
    }
    // foldWork ignores an unterminated tail; remember it so a later append can account for it
    const tail = !r.text.endsWith("\n") && r.text.length > 0 ? r.text.slice(r.text.lastIndexOf("\n") + 1) : undefined;
    const loaded: Cached = { kind: "ok", fold: foldWork(r.text), size: r.size, tail, text: r.text };
    cache.set(session, loaded);
    return loaded;
  };

  const read = (session: string): WorkReadResult => {
    const c = load(session);
    if (c.kind === "bad") return { ok: false, code: "bad" };
    if (c.kind === "corrupt") return { ok: false, code: "corrupt" };
    return { ok: true, fold: cloneFold(c.fold), size: c.size, nearFull: c.size >= WORK_LOG_NEAR_FULL_BYTES };
  };

  const append = (session: string, event: WorkEvent): WorkAppendResult => {
    if (!isSessionName(session)) return "failed";
    let line = "";
    let parsed: WorkEvent | undefined;
    try {
      line = encodeWorkEvent(event);
      parsed = parseWorkLine(line);
    } catch {
      parsed = undefined;
    }
    if (parsed === undefined) {
      writeFailed("failed"); // never write a line the parser refuses
      return "failed";
    }
    const c = load(session);
    if (c.kind === "bad") return "failed";
    if (c.kind === "corrupt") { writeFailed("corrupt"); return "corrupt"; }
    const sessionDir = `${root}/${session}`;
    const dirs = ensurePrivateDirs([root, sessionDir]);
    if (dirs !== "ok") {
      if (dirs === "corrupt") markCorrupt(session);
      writeFailed(dirs);
      return dirs;
    }
    let fd: number | undefined;
    let wrote = false;
    try {
      try {
        fd = openSync(`${sessionDir}/${WORK_LOG_FILE}`, fsConst.O_RDWR | fsConst.O_APPEND | fsConst.O_CREAT | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK, 0o600);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ELOOP" || code === "EISDIR" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") {
          markCorrupt(session);
          writeFailed("corrupt");
          return "corrupt";
        }
        writeFailed("failed");
        return "failed";
      }
      const st = fstatSync(fd); // the fd is checked, not the path
      if (!st.isFile() || st.uid !== uid || (st.mode & 0o777) !== 0o600) {
        markCorrupt(session);
        writeFailed("corrupt");
        return "corrupt";
      }
      if (st.size > WORK_LOG_MAX_BYTES) {
        markCorrupt(session);
        writeFailed("corrupt");
        return "corrupt";
      }
      if (st.size !== c.size) {
        cache.delete(session); // the file changed behind the fold; re-read before writing on
        writeFailed("failed");
        return "failed";
      }
      let prefix = "";
      if (st.size > 0) {
        // a file whose last byte is not LF must not swallow this record
        const last = Buffer.alloc(1);
        const n = readSync(fd, last, 0, 1, st.size - 1);
        if (n !== 1) { writeFailed("failed"); return "failed"; }
        if (last[0] !== 0x0a) prefix = "\n";
      }
      const data = Buffer.from(prefix + line, "utf8");
      if (st.size + data.length > WORK_LOG_MAX_BYTES) {
        writeFailed("full");
        return "full";
      }
      const written = writeSync(fd, data); // ONE append write
      if (written !== data.length) {
        cache.delete(session); // a short write may leave a partial tail
        writeFailed("failed");
        return "failed";
      }
      wrote = true;
      fsyncSync(fd);
      // success: update the in-memory fold exactly as foldWork would on the new file
      if (prefix === "\n" && c.tail !== undefined) {
        const prev = parseWorkLine(c.tail);
        if (prev !== undefined) applyEvent(c.fold, prev);
        else c.fold.skipped++;
      }
      applyEvent(c.fold, parsed);
      cache.set(session, { kind: "ok", fold: c.fold, size: st.size + data.length, tail: undefined, text: c.text + prefix + line });
      return "ok";
    } catch {
      if (wrote) cache.delete(session); // disk may hold a line the cached fold lacks
      writeFailed("failed");
      return "failed";
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
    }
  };

  const queryFold = (session: string): WorkFoldResult | undefined => {
    const c = load(session);
    return c.kind === "ok" ? c.fold : undefined;
  };

  const text = (session: string): string | undefined => {
    const c = load(session);
    return c.kind === "ok" ? c.text : undefined;
  };

  return {
    read,
    append,
    text,
    forget(session) { cache.delete(session); },
    nearFull(session) {
      const c = load(session);
      return c.kind === "ok" && c.size >= WORK_LOG_NEAR_FULL_BYTES;
    },
    size(session) {
      const c = load(session);
      return c.kind === "ok" ? c.size : 0;
    },
    requestByOp(session, op) {
      if (typeof op !== "string") return undefined;
      const f = queryFold(session);
      const r = f?.requests.find((x) => x.op === op);
      return r === undefined ? undefined : { ...r, planned: [...r.planned] };
    },
    briefSha(session, a) {
      if (typeof a !== "string") return undefined;
      const f = queryFold(session);
      if (f === undefined) return undefined;
      for (let i = f.briefs.length - 1; i >= 0; i--) if (f.briefs[i]!.a === a) return f.briefs[i]!.sha;
      return undefined;
    },
    isOwnerEntry(session, id) {
      if (typeof id !== "string") return false;
      const f = queryFold(session);
      return f !== undefined && f.requests.some((r) => r.planned.includes(id));
    },
    reviewsOf(session, a) {
      if (typeof a !== "string") return [];
      const f = queryFold(session);
      if (f === undefined) return [];
      return f.reviews.filter((r) => r.a === a).map((r) => ({ ...r }));
    },
  };
}
