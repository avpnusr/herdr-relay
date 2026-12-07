// The ONLY activity log file rules (activity feed spec, T2): ONE absolute dir checked with
// the ideas rules (0700, uid, realpath - WITHOUT mkdir on the read path), bounded reads
// (fstat isFile FIRST, a 1 MiB cap answered from the tail), the append copied from
// ideasfile.appendIdeaLine (O_APPEND, the LF prefix, ONE write) and the atomic rewrite.
// Fully synchronous: no async, no await, no promises anywhere in this file.
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeSync, constants as fsConst } from "node:fs";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { foldActivity, type ActivityEvent } from "../shared/activity.ts";
import { ensureIdeasDir, ideasDir } from "./ideasfile.ts";

const FILE = "events.jsonl";
export const ACTIVITY_READ_CAP = 1024 * 1024; // a bigger file is answered from its tail

/** The one derivation of the activity dir: the ideas dir's parent, one canonicalisation. */
export const activityDir = (home: string): string => join(dirname(ideasDir(home)), "activity");

/** The same dir checks as ensureIdeasDir WITHOUT mkdir: lstat/uid/0700/realpath. */
const dirOk = (dir: string): boolean => {
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory()) return false;
    if (st.uid !== (process.getuid?.() ?? 0)) return false;
    if ((st.mode & 0o077) !== 0) return false;
    return realpathSync(dir) === dir;
  } catch {
    return false;
  }
};

/**
 * Read the log's tail. "missing" = no dir or no file (NOTHING is created); "bad" = a
 * symlinked/foreign/loose dir, a non-regular file, an unreadable file. A file over the cap
 * is read from its last 1 MiB and the first partial line dropped. `tornSeq` recovers the seq
 * of an unterminated last line so it is never reused; `lines` is the full line count only
 * when the whole file was read.
 */
export function readActivityTail(dir: string): { state: "ok" | "missing" | "bad"; events: ActivityEvent[]; tornSeq?: number; lines?: number } {
  let st;
  try {
    st = lstatSync(dir);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing", events: [] } : { state: "bad", events: [] };
  }
  if (!st.isDirectory() || !dirOk(dir)) return { state: "bad", events: [] };
  let fd: number | undefined;
  try {
    try {
      fd = openSync(join(dir, FILE), fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing", events: [] } : { state: "bad", events: [] };
    }
    const fst = fstatSync(fd); // the fd is checked, not the path: no TOCTOU
    if (!fst.isFile()) return { state: "bad", events: [] }; // a FIFO, a directory, a device
    const whole = fst.size <= ACTIVITY_READ_CAP;
    const len = whole ? fst.size : ACTIVITY_READ_CAP;
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) { // reads EXACTLY the fstat size: a writer's tail in flight is not applied
      const n = readSync(fd, buf, off, len - off, whole ? off : fst.size - len + off);
      if (n <= 0) break;
      off += n;
    }
    let text = buf.subarray(0, off).toString("utf8");
    let lines: number | undefined;
    if (whole) {
      lines = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    } else {
      // the window starts mid-line: always drop the first (possibly partial) line. The window
      // holds >= 2000 lines and the ring keeps the last 500, so keeping it could never change
      // the ring, the newest or tornSeq - not worth the extra read (secrev re-review)
      const nl = text.indexOf("\n");
      text = nl === -1 ? "" : text.slice(nl + 1);
    }
    const events = foldActivity(text);
    const out: { state: "ok" | "missing" | "bad"; events: ActivityEvent[]; tornSeq?: number; lines?: number } = { state: "ok", events };
    if (whole) out.lines = lines;
    if (!text.endsWith("\n")) {
      // a torn last line: recover its seq so the next append never reuses it
      const m = /"seq"\s*:\s*(\d+)/.exec(text.slice(text.lastIndexOf("\n") + 1));
      const torn = m === null ? undefined : Number(m[1]);
      if (torn !== undefined && torn > 0 && torn < 2 ** 31) {
        const maxSeq = events.length > 0 ? events[events.length - 1]!.seq : 0;
        if (torn > maxSeq) out.tornSeq = torn;
      }
    }
    return out;
  } catch {
    return { state: "bad", events: [] };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

/**
 * Append ONE line (already encoded, no newline). Copies ideasfile.appendIdeaLine: the ideas
 * dir rules, O_RDWR|O_APPEND|O_CREAT|O_NOFOLLOW|O_NONBLOCK 0600, fstat isFile, pread the
 * last byte for the LF prefix (a crashed partial line can never swallow this line), ONE
 * write. "partial" = a short write: bytes may have reached the file, so the caller must
 * not reuse the seq.
 */
export function appendActivityLine(dir: string, line: string): "ok" | "failed" | "partial" {
  let fd: number | undefined;
  try {
    if (ensureIdeasDir(dir) !== "ok") return "failed";
    fd = openSync(join(dir, FILE), fsConst.O_RDWR | fsConst.O_APPEND | fsConst.O_CREAT | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK, 0o600);
    const st = fstatSync(fd); // the fd is checked, not the path
    if (!st.isFile()) return "failed"; // a FIFO at the name fails at once (O_NONBLOCK|O_RDWR never hangs)
    let record = line;
    if (st.size > 0) {
      const last = Buffer.alloc(1);
      const n = readSync(fd, last, 0, 1, st.size - 1); // pread the last byte
      if (n !== 1) return "failed"; // the prefix check never completed: never a write
      if (last[0] !== 0x0a) record = "\n" + line;
    }
    const data = Buffer.from(record + "\n", "utf8");
    const written = writeSync(fd, data); // ONE write per line, atomic under O_APPEND
    return written === data.length ? "ok" : written > 0 ? "partial" : "failed";
  } catch {
    return "failed";
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

/**
 * The count rewrite: all lines in one atomic temp ("wx" 0600, fsync, rename); the temp is
 * removed on any failure.
 */
export function rewriteActivity(dir: string, lines: readonly string[]): "ok" | "failed" {
  if (ensureIdeasDir(dir) !== "ok") return "failed";
  const temp = join(dir, `.events.${randomBytes(6).toString("hex")}.tmp`);
  let tfd: number | undefined;
  try {
    tfd = openSync(temp, "wx", 0o600);
    const data = Buffer.from(lines.map((l) => `${l}\n`).join(""), "utf8");
    let off = 0;
    while (off < data.length) { // a short count that does not progress is a failure
      const n = writeSync(tfd, data.subarray(off));
      if (n <= 0) throw new Error("short write");
      off += n;
    }
    fsyncSync(tfd);
    closeSync(tfd);
    tfd = undefined;
    renameSync(temp, join(dir, FILE));
    return "ok";
  } catch {
    return "failed";
  } finally {
    if (tfd !== undefined) { try { closeSync(tfd); } catch { /* already closed */ } }
    try { unlinkSync(temp); } catch { /* never created or already renamed */ }
  }
}
