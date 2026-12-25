// Queue log rotation (lc98 design 1.5): the old log becomes an archive segment, the live log is rewritten with what
// is still needed. Only the server may call this, fully synchronous: the one concurrent writer is the CLI.
// The carry-over is made of the ORIGINAL lines, kept per (worker, task): every fold rule that matches an event to
// an entry or assignment stays inside that pair, so nothing is re-derived. Holds, waits and asks are rewritten.
import { closeSync, constants as fsConst, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, readSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { encodeQueueEvent, foldQueue, isClosed, lastSent, openEntries, parseQueueLine, type QueueEvent, type QueueState } from "../shared/queue.ts";
import { ensureIdeasDir, ideasPath } from "./ideasfile.ts";

export const ROTATE_AT = 384 * 1024;
export const ROTATE_MIN_GAIN = 48 * 1024; // else open work alone would make a new segment on every tick
export const DONE_KEPT = 20;
const READ_MAX = 16 * 1024 * 1024;
const SEGMENT_RE = /^[0-9]{6,}\.jsonl$/;

export const archiveDir = (dir: string, session: string): string => `${dir}/archive/${session}`;

/** The segment names, oldest first. Throws when the folder is missing or unreadable. */
export const segmentNames = (folder: string): string[] =>
  readdirSync(folder).filter((n) => SEGMENT_RE.test(n)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

/** An fd on a regular file of this user, never through a symlink. Throws otherwise (ENOENT included). */
export const openOwn = (path: string, uid: number): number => {
  const fd = openSync(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
  const st = fstatSync(fd);
  if (st.isFile() && st.uid === uid) return fd;
  closeSync(fd);
  throw new Error("not an own regular file");
};

export const readRange = (fd: number, from: number, to: number): Buffer => {
  const buf = Buffer.alloc(to - from);
  let read = 0;
  while (read < buf.length) {
    const n = readSync(fd, buf, read, buf.length - read, from + read);
    if (n <= 0) break;
    read += n;
  }
  return buf.subarray(0, read);
};

const key = (x: { worker: string; task: string }): string => `${x.worker} ${x.task}`;

/** The (worker, task) pairs the live log must still know. */
function neededPairs(q: QueueState): Set<string> {
  const keep = new Set<string>();
  const need = (x: { worker: string; task: string } | undefined): void => { if (x !== undefined) keep.add(key(x)); };
  for (const e of q.entries) if (!isClosed(e) && !(e.dropped && e.sentAt === undefined)) need(e);
  // without the last sent one an older unacknowledged brief would be "last" and block that worker for good
  for (const w of new Set(q.entries.map((e) => e.worker))) need(lastSent(q, w));
  need(q.entries.at(-1)); // the latest add and assignment name the project dir
  need(q.assigns.at(-1));
  for (const a of q.assigns) if (!isClosed(a) && !a.dropped) need(a);
  q.assigns.filter(isClosed)
    .sort((a, b) => (b.doneAt ?? b.cancelTs ?? 0) - (a.doneAt ?? a.cancelTs ?? 0))
    .slice(0, DONE_KEPT).forEach(need);
  return keep;
}

/** The original lines of the needed pairs, in file order. `prune` leaves only the progress lines that still show. */
function neededLines(lines: string[], keep: Set<string>, prune: boolean): string {
  const events = lines.map(parseQueueLine);
  const entries = new Map<string, string>(), assigns = new Map<string, string>(); // id -> pair
  const first = (m: Map<string, string>, id: string, pair: string): void => { if (!m.has(id)) m.set(id, pair); };
  const lastDone = new Map<string, number>(), newest = new Map<string, { i: number; ts: number }>(), complete = new Map<string, number>();
  events.forEach((e, i) => {
    if (e?.t === "add") { first(entries, e.id, key(e)); if (e.title !== undefined) first(assigns, e.id, key(e)); }
    else if (e?.t === "assign") first(assigns, e.id, key(e));
    else if (e?.t === "done") lastDone.set(key(e), i);
  });
  events.forEach((e, i) => {
    if (e?.t !== "progress" || i < (lastDone.get(key(e)) ?? -1)) return;
    const n = newest.get(key(e));
    if (n === undefined || e.ts >= n.ts) newest.set(key(e), { i, ts: e.ts });
    if (e.done !== undefined && e.done === e.total && !complete.has(key(e))) complete.set(key(e), i);
  });
  const pairs = (e: QueueEvent): (string | undefined)[] => {
    switch (e.t) {
      case "add": case "assign": case "done": case "progress": return [key(e)];
      case "sent": case "unsent": case "drop": return [entries.get(e.id)];
      case "amend": case "cancel": return [entries.get(e.id), assigns.get(e.id)];
      case "deliver": return [assigns.get(e.a)];
      default: return []; // hold, release, wait, resume, ask, askclear: rewritten from the state
    }
  };
  let out = "";
  events.forEach((e, i) => {
    if (e === undefined || !pairs(e).some((p) => p !== undefined && keep.has(p))) return;
    if (prune && e.t === "progress" && newest.get(key(e))?.i !== i && complete.get(key(e)) !== i) return;
    out += lines[i] + "\n";
  });
  return out;
}

/** After the entries, because `sent` and `done` delete waits. */
function stateLines(q: QueueState): string {
  const events: QueueEvent[] = [];
  if (q.holdAll) events.push({ t: "hold", worker: "*" });
  for (const worker of q.holds) events.push({ t: "hold", worker });
  for (const [worker, w] of q.waits) events.push({ t: "wait", worker, ...w });
  for (const a of q.asks.values()) events.push({ t: "ask", ...a });
  return events.map(encodeQueueEvent).join("");
}

/** The self-check: the carry-over folds to exactly the needed part of the old log, and no open work is missing. */
function sameWork(old: QueueState, next: QueueState, keep: Set<string>): boolean {
  const needed = (x: { worker: string; task: string }): boolean => keep.has(key(x));
  return isDeepStrictEqual(next.entries, old.entries.filter(needed))
    && isDeepStrictEqual(next.assigns, old.assigns.filter(needed))
    && next.holdAll === old.holdAll && isDeepStrictEqual(next.holds, old.holds)
    && isDeepStrictEqual(next.waits, old.waits) && isDeepStrictEqual([...next.asks], [...old.asks])
    // checked apart from the selection above: what delivery decides from
    && old.entries.every((e) => isDeepStrictEqual(openEntries(next, e.worker), openEntries(old, e.worker))
      && isDeepStrictEqual(lastSent(next, e.worker), lastSent(old, e.worker)))
    && old.assigns.every((a) => isClosed(a) || a.dropped || next.assigns.some((b) => b.id === a.id));
}

export type RotateResult =
  | { result: "below" | "no_gain" | "busy" } // busy: a CLI wrote meanwhile; nothing changed, try again
  // late: it failed AFTER the rename; a line written meanwhile may be in the archive segment only
  | { result: "failed"; why: "read" | "self_check" | "write" | "late" }
  | { result: "rotated"; segment: string; before: number; after: number };

export interface RotateOptions {
  threshold?: number;
  minGain?: number;
  uid?: number;
  step?(done: "temp" | "synced" | "link" | "rename"): void; // test seam: a crash or a late writer between the steps
}

const fsyncDir = (path: string): void => {
  const fd = openSync(path, fsConst.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
};

export function rotateQueue(dir: string, session: string, o: RotateOptions = {}): RotateResult {
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const live = ideasPath(dir, session);
  if (live === undefined) return { result: "failed", why: "read" };
  let fd: number;
  try {
    fd = openOwn(live, uid);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { result: "below" } : { result: "failed", why: "read" };
  }
  const temp = `${dir}/.${session}.rotate.tmp`;
  let renamed = false;
  try {
    const st = fstatSync(fd);
    if (st.size < (o.threshold ?? ROTATE_AT)) return { result: "below" };
    if (st.size > READ_MAX) return { result: "failed", why: "read" };
    const archive = archiveDir(dir, session);
    for (const d of [dir, `${dir}/archive`, archive]) if (ensureIdeasDir(d, uid) !== "ok") return { result: "failed", why: "write" };
    // a crash between link and rename left a second name for the live file
    for (const n of segmentNames(archive)) {
      const s = lstatSync(`${archive}/${n}`);
      if (s.ino === st.ino && s.dev === st.dev) unlinkSync(`${archive}/${n}`);
    }
    rmSync(temp, { force: true });

    const bytes = readRange(fd, 0, st.size);
    const end = bytes.lastIndexOf(10) + 1; // an unterminated last line is a write in flight
    const text = bytes.toString("utf8", 0, end);
    const old = foldQueue(text, null);
    const keep = neededPairs(old);
    const lines = text.split("\n").slice(0, -1);
    let carry: string | undefined;
    // the unpruned second try covers a log whose progress lines are out of the usual order
    for (const prune of [true, false]) {
      const next = neededLines(lines, keep, prune) + stateLines(old);
      if (sameWork(old, foldQueue(next, null), keep)) { carry = next; break; }
    }
    if (carry === undefined) return { result: "failed", why: "self_check" };
    const data = Buffer.from(carry, "utf8");
    if (end - data.length < (o.minGain ?? ROTATE_MIN_GAIN)) return { result: "no_gain" };

    const tfd = openSync(temp, "wx", 0o600);
    try {
      let off = 0;
      while (off < data.length) {
        const n = writeSync(tfd, data.subarray(off));
        if (n <= 0) throw new Error("short write");
        off += n;
      }
      fsyncSync(tfd);
    } finally {
      closeSync(tfd);
    }
    o.step?.("temp");
    fchmodSync(fd, 0o600);
    const last = segmentNames(archive).at(-1);
    const segment = `${String((last === undefined ? 0 : parseInt(last, 10)) + 1).padStart(6, "0")}.jsonl`;
    linkSync(live, `${archive}/${segment}`); // never over an existing segment; the live path always exists
    fsyncDir(archive);
    o.step?.("synced");
    // checked after the slow sync, so the late copy below only covers a few microseconds
    if (fstatSync(fd).size !== st.size) {
      unlinkSync(`${archive}/${segment}`); // only the new name: the live path keeps the file
      return { result: "busy" };
    }
    o.step?.("link");
    renameSync(temp, live);
    renamed = true;
    // lines a CLI wrote into the old file meanwhile, before anything else can fail (a newer CLI also repeats its
    // own: see appendIdeaLine)
    const size = fstatSync(fd).size;
    const tail = size > end ? readRange(fd, end, size) : Buffer.alloc(0);
    const whole = tail.subarray(0, tail.lastIndexOf(10) + 1);
    if (whole.length > 0) {
      const afd = openSync(live, fsConst.O_WRONLY | fsConst.O_APPEND | fsConst.O_NOFOLLOW);
      try { if (writeSync(afd, whole) !== whole.length) throw new Error("short write"); } finally { closeSync(afd); }
    }
    fsyncDir(dir);
    o.step?.("rename");
    return { result: "rotated", segment, before: st.size, after: data.length };
  } catch {
    return { result: "failed", why: renamed ? "late" : "write" };
  } finally {
    closeSync(fd);
    try { rmSync(temp, { force: true }); } catch { /* the next run removes it */ }
  }
}
