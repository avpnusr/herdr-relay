// The ONLY ideas file rules (ideas view spec, I1): ONE absolute dir checked with
// lstat/uid/0700 and a realpath compare, bounded reads (the size from fstat FIRST),
// ONE O_APPEND write per record (with the LF prefix after an unterminated line), the
// three caps, and the atomic compact. Used by the server store AND the command.
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { constants as fsConst } from "node:fs";
import { resolve } from "node:path";
import { isSessionName } from "./ids.ts";
import {
  IDEAS_ADD_CAP, IDEAS_HARD_CAP, IDEAS_READ_CAP, IDEA_ITEMS_MAX, encodeEvent, foldIdeas, newId,
  viewOf, type Idea, type IdeaBy, type IdeaEvent, type IdeaKind, type IdeaPriority, type IdeaStatus,
} from "../shared/ideas.ts";

export interface IdeasRead {
  items: Idea[];
  skipped: number;
  state: "ok" | "too_large";
  total: number; // adds applied (dropped and done included): ONLY the compact guard reads it (the add gate counts items)
  dropped: string[];
  bytes: number; // the fstat size at the read
}

/** The one derivation of the ideas dir: <home>/.local/share/herdr-webui/ideas. No env, no XDG, no config.
 *  The home is canonicalised ONCE (resolve + realpath, n2): a HOME behind a symlink (e.g. /home ->
 *  /var/home) or with a //, a trailing slash or a /./ component yields the same canonical path in the
 *  server and the CLI. A missing home falls back to the resolved form: the dir check below refuses.
 *  The IDEAS DIR ITSELF keeps the strict symlink refusal (ensureIdeasDir). */
export const ideasDir = (home: string): string => {
  let root = resolve(home);
  try { root = realpathSync(root); } catch { /* a missing home: the dir check below refuses */ }
  return `${root}/.local/share/herdr-webui/ideas`;
};

/** The shared add gate: under the item cap AND a readable list (the store and the command use it). */
export const addAllowed = (r: IdeasRead): boolean => r.items.length < IDEA_ITEMS_MAX && r.state === "ok";

/** One write, already normalised by the caller: exactly what the wire parser or the CLI produced. */
export type IdeaInput =
  | { op: "add"; kind: IdeaKind; text: string; title?: string; priority?: IdeaPriority; task?: string }
  | { op: "status"; id: string; status?: IdeaStatus; note?: string } // at least one of status/note
  | { op: "edit"; id: string; text: string }
  | { op: "meta"; id: string; title?: string; priority?: "" | IdeaPriority; task?: string; archived?: boolean } // [lc85-e3] at least one field
  | { op: "drop"; id: string };

/** Build the ONE event for an input against the current fold - the store AND the CLI share it
 *  (review C): 'full' when the add gate refuses, 'not_found' when the id is not in items
 *  (a dropped id is never resurrected). The id of an add is drawn against items AND dropped. */
export function eventFor(r: IdeasRead, input: IdeaInput, by: IdeaBy, ts: number, rand?: () => string): IdeaEvent | "full" | "not_found" {
  if (input.op === "add") {
    if (!addAllowed(r)) return "full";
    const id = newId([...r.items.map((x) => x.id), ...r.dropped], rand);
    return {
      op: "add", v: 1, id, kind: input.kind, text: input.text, by, ts,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.task !== undefined ? { task: input.task } : {}),
    };
  }
  if (!r.items.some((x) => x.id === input.id)) return "not_found";
  if (input.op === "status") {
    return { op: "status", v: 1, id: input.id, ...(input.status !== undefined ? { status: input.status } : {}), ...(input.note !== undefined ? { note: input.note } : {}), by, ts };
  }
  if (input.op === "edit") return { op: "edit", v: 1, id: input.id, text: input.text, by, ts };
  if (input.op === "meta") {
    return {
      op: "meta", v: 1, id: input.id, by, ts,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.task !== undefined ? { task: input.task } : {}),
      ...(input.archived !== undefined ? { archived: input.archived } : {}),
    };
  }
  return { op: "drop", v: 1, id: input.id, by, ts };
}

/** The compact read cap: a file over 64 MiB is refused before any read. */
const COMPACT_CAP = 64 * 1024 * 1024;
const encoder = new TextEncoder();

/**
 * Create the ideas dir when missing (and MISSING PARENTS: mkdir -p, 0700 for what it
 * creates; an existing parent is left as it is), then check the leaf: a real directory,
 * not a symlink anywhere in the chain (realpath), owned by uid, mode 0700.
 */
export function ensureIdeasDir(dir: string, uid: number = process.getuid?.() ?? 0): "ok" | "bad_dir" {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir); // lstat: the leaf itself must not be a symlink
    if (!st.isDirectory()) return "bad_dir";
    if (st.uid !== uid) return "bad_dir";
    if ((st.mode & 0o077) !== 0) return "bad_dir";
    if (realpathSync(dir) !== dir) return "bad_dir"; // no symlink anywhere in the chain
    return "ok";
  } catch {
    return "bad_dir";
  }
}

/** The file path for a session: only a valid session name reaches a path. */
export const ideasPath = (dir: string, session: string): string | undefined =>
  isSessionName(session) ? `${dir}/${session}.jsonl` : undefined;

/** The raw result of one bounded log read: ok (never empty: a missing file is "", size 0)
 *  or too_large (the fd is closed, nothing was read). undefined = unreadable. */
export type LogText = { state: "ok"; text: string; size: number } | { state: "too_large"; size: number };

/**
 * The bounded, symlink-safe log read shared by every session log (ideas, worker queue).
 * undefined = unreadable (a bad session name, a symlink, a FIFO, a directory, an I/O
 * error); a missing file is an EMPTY ok text. The size comes from fstat BEFORE the read
 * and exactly that many bytes are returned (a writer's tail in flight is not). Over the
 * read cap: state too_large, never the text.
 */
export function readLogText(dir: string, session: string, o?: { afterStat?(): void }): LogText | undefined {
  const p = ideasPath(dir, session);
  if (p === undefined) return undefined;
  let fd: number | undefined;
  try {
    try {
      fd = openSync(p, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "ok", text: "", size: 0 }; // a missing file is an EMPTY ok text
      return undefined; // a symlink (ELOOP), a permission problem: unreadable
    }
    const st = fstatSync(fd); // the fd is checked, not the path: no TOCTOU
    if (!st.isFile()) { closeSync(fd); return undefined; } // a FIFO, a directory, a device
    if (st.size > IDEAS_READ_CAP) {
      closeSync(fd);
      return { state: "too_large", size: st.size };
    }
    o?.afterStat?.();
    const buf = Buffer.alloc(st.size);
    let read = 0;
    while (read < st.size) { // reads EXACTLY the fstat size: the tail in flight is not applied
      const n = readSync(fd, buf, read, st.size - read, read);
      if (n <= 0) break;
      read += n;
    }
    closeSync(fd);
    fd = undefined;
    return { state: "ok", text: buf.toString("utf8", 0, read), size: st.size };
  } catch {
    return undefined; // a bad dir, EIO, a vanished file: unreadable, never a throw
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

/**
 * Read one session's ideas log: the shared readLogText folded into an IdeasRead.
 * undefined = unreadable (a bad dir, a symlink, a FIFO, a directory, an I/O error);
 * a missing file is an EMPTY ok list. Over the read cap: state too_large, never a
 * blank ok list.
 */
export function readIdeas(dir: string, session: string, o?: { afterStat?(): void }): IdeasRead | undefined {
  const r = readLogText(dir, session, o);
  if (r === undefined) return undefined;
  if (r.state === "too_large") return { items: [], skipped: 0, state: "too_large", total: 0, dropped: [], bytes: r.size };
  // no bytes option: too_large is already filtered out above, the fold cannot flip state
  return { ...foldIdeas(r.text), bytes: r.size };
}

/**
 * Append ONE record. The append is a single write() on an O_RDWR|O_APPEND|O_CREAT|O_NOFOLLOW
 * fd (O_RDWR because pread reads the last byte); a crashed writer's unterminated line gets
 * an LF PREFIX so it can never swallow this record; a short write is a failure. Caps: an
 * 'add' at/over 1 MiB -> full; any record that would reach the 2 MiB hard cap -> full.
 * Every error is 'failed', never a throw. `follow` (the queue log, lc98): a file renamed away between the open
 * and the write (rotation) gets the record once more, in the file that is at the path now.
 */
export function appendIdeaLine(
  dir: string, session: string, line: string, kind: "add" | "other",
  o?: { follow?: boolean; write?(fd: number, data: Buffer): number; pread?(fd: number, buf: Buffer, length: number, position: number): number },
): "ok" | "full" | "failed" {
  const p = ideasPath(dir, session);
  if (p === undefined) return "failed";
  const lineBytes = encoder.encode(line);
  let fd: number | undefined;
  try {
    fd = openSync(p, fsConst.O_RDWR | fsConst.O_APPEND | fsConst.O_CREAT | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK, 0o600);
    const st = fstatSync(fd); // the fd is checked, not the path
    if (!st.isFile()) { closeSync(fd); return "failed"; } // a FIFO at the path fails at once (O_NONBLOCK|O_RDWR never hangs)
    const size = st.size;
    if (kind === "add" && size >= IDEAS_ADD_CAP) { closeSync(fd); return "full"; }
    if (size + lineBytes.length >= IDEAS_HARD_CAP) { closeSync(fd); return "full"; }
    let record = line;
    if (size > 0) {
      // the LF prefix: a file whose last byte is not LF must not swallow this record
      const last = Buffer.alloc(1);
      const pread = o?.pread ?? ((f: number, buf: Buffer, len: number, pos: number) => readSync(f, buf, 0, len, pos));
      const n = pread(fd, last, 1, size - 1);
      if (n !== 1) { closeSync(fd); return "failed"; } // the prefix check never completed: never a write
      if (last[0] !== 0x0a) record = "\n" + line;
    }
    const data = Buffer.from(record, "utf8");
    const write = o?.write ?? ((f: number, d: Buffer) => writeSync(f, d));
    const written = write(fd, data); // ONE write per record, atomic under O_APPEND
    let moved = false;
    if (o?.follow === true) {
      const now = lstatSync(p);
      moved = now.ino !== st.ino || now.dev !== st.dev;
    }
    closeSync(fd);
    fd = undefined;
    if (written !== data.length) return "failed"; // a short write is a failure
    return moved ? appendIdeaLine(dir, session, line, kind, { ...o, follow: false }) : "ok";
  } catch {
    return "failed";
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

/**
 * The atomic compact: fold, keep every non-done item, every archived done item and the
 * newest 30 non-archived done, re-encode each as ONE add line (ts = createdAt) plus ONE
 * status line (status, note when present, ts = updatedAt, by = the last writer) and, for
 * an archived item, ONE meta line (archived: true), write a 0600 'wx' temp in the same
 * dir, fsync and rename over the file. Archived items are kept; remove them to free slots.
 * Any failure removes the temp. Over 64 MiB: too_large (the size is taken from fstat
 * BEFORE the read).
 */
export function compactIdeas(
  dir: string, session: string,
  o?: { rename?(from: string, to: string): void; write?(fd: number, data: Buffer): number; force?: boolean },
): { result: "ok"; live: number; done: number } | { result: "failed" | "too_large" | "skipped_lines"; skipped?: number } {
  const p = ideasPath(dir, session);
  if (p === undefined) return { result: "failed" };
  let fd: number | undefined;
  try {
    fd = openSync(p, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile()) { closeSync(fd); return { result: "failed" }; } // a symlink or a non-file: refused
    if (st.size > COMPACT_CAP) { closeSync(fd); return { result: "too_large" }; }
    const buf = Buffer.alloc(st.size);
    let read = 0;
    while (read < st.size) {
      const n = readSync(fd, buf, read, st.size - read, read);
      if (n <= 0) break;
      read += n;
    }
    closeSync(fd);
    fd = undefined;
    // the fold runs on the WHOLE file: the 64 MiB compact cap is enforced from fstat above,
    // and the bytes option (the READ cap) must NOT apply here or a file over the read cap
    // would fold to items: [] and the compact would WIPE the very list it exists to repair
    const fold = foldIdeas(buf.toString("utf8", 0, read));
    // (n3) adds the item cap ignored during the fold (the cap race) are NOT counted in
    // `skipped` and NOT kept: a compact keeps exactly what the fold shows, nothing more.
    // (m1) data the fold SKIPPED is never silently dropped: refuse with the count unless force
    // (the CLI --force is the explicit ask); force does NOT bypass the empty-file guard below
    if (fold.skipped > 0 && o?.force !== true) return { result: "skipped_lines", skipped: fold.skipped };
    const kept = viewOf(fold.items).items; // live + the newest 30 done
    // a SAFETY GUARD: a non-empty file may only compact to an empty list when EVERY add in
    // it was dropped (that is the true fold). A garbage-only or half-broken file refuses:
    // a compact can never turn a non-empty list into an empty file by mistake
    if (st.size > 0 && kept.length === 0 && !(fold.total > 0 && fold.dropped.length === fold.total)) {
      return { result: "failed" };
    }
    let out = "";
    for (const it of kept) {
      const add = encodeEvent({
        op: "add", v: 1, id: it.id, kind: it.kind, text: it.text, by: it.by, ts: it.createdAt,
        ...(it.title !== undefined ? { title: it.title } : {}),
        ...(it.priority !== undefined ? { priority: it.priority } : {}),
        ...(it.task !== undefined ? { task: it.task } : {}),
      });
      const status = encodeEvent({ op: "status", v: 1, id: it.id, status: it.status, ...(it.note !== undefined ? { note: it.note } : {}), by: it.by, ts: it.updatedAt });
      const meta = it.archived === true ? encodeEvent({ op: "meta", v: 1, id: it.id, archived: true, by: it.by, ts: it.updatedAt }) : "";
      if (add === undefined || status === undefined || meta === undefined) return { result: "failed" }; // cannot happen: the values came from a 2 KiB-capped file
      out += add + status + meta;
    }
    const temp = `${dir}/.${session}.${newId([])}.tmp`; // 'wx': never over an existing temp
    let tfd: number | undefined;
    try {
      tfd = openSync(temp, "wx", 0o600);
      const data = Buffer.from(out, "utf8");
      // (M1) write in a LOOP: a short count that does not progress is a failure - a truncated
      // temp must never reach fsync or the rename
      const write = o?.write ?? ((f: number, d: Buffer) => writeSync(f, d));
      let off = 0;
      while (off < data.length) {
        const n = write(tfd, data.subarray(off));
        if (n <= 0) throw new Error("short write");
        off += n;
      }
      fsyncSync(tfd);
      closeSync(tfd);
      tfd = undefined;
      (o?.rename ?? renameSync)(temp, p);
    } catch {
      try { if (tfd !== undefined) closeSync(tfd); } catch { /* already closed */ }
      try { unlinkSync(temp); } catch { /* nothing to clean */ }
      return { result: "failed" };
    }
    return { result: "ok", live: kept.filter((x) => x.status !== "done").length, done: kept.filter((x) => x.status === "done").length };
  } catch {
    return { result: "failed" };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}
