// The shared worker-queue model (lc56): the event types, the strict line parser, the fold
// of the append-only log and the ONE delivery-text builder. Browser-safe and pure: this
// module imports NOTHING, no fs, no process, no timers. Bad log lines are counted (never
// thrown); goText throws on PROGRAMMER input, never on file data. Item texts are DATA.

export const QUEUE_WORKERS = ["backend", "frontend", "tests", "debugger"] as const;
export const QUEUE_READ_ONLY_ROLES = ["architect", "planner", "explorer", "reviewer", "secrev"] as const;
export const QUEUE_PER_WORKER = 20;
export const QUEUE_PER_SESSION = 200;
export const QUEUE_LINE_MAX = 4096;
export const BRIEF_MAX_BYTES = 256 * 1024;
export const ROLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/; // also the prefix rule
export const TASK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/; // the first char is not '-' or '.' (secrev P2-3)
export const BRIEF_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.md$/; // same first-char rule
export const PROJECT_DIR_RE = /^\/[A-Za-z0-9._/@+:=,-]*$/; // the team script's HT_PATH_RE
export const ENTRY_ID_RE = /^[0-9a-f]{8}$/;
// the delivery-text chars: no space, no newline, no "!" - the same class as PROJECT_DIR_RE
export const GO_BRIEF_RE = /^[A-Za-z0-9._/@+:=,-]+$/;

export type QueueBy = "lead" | "worker";
export type QueueEvent =
  | { t: "add"; id: string; worker: string; brief: string; task: string; dir: string; by: QueueBy; ts: number }
  | { t: "sent"; id: string; ts: number }
  | { t: "unsent"; id: string }
  | { t: "done"; task: string; worker: string; by: QueueBy; ts: number }
  | { t: "drop"; id: string }
  | { t: "hold"; worker: string } // a role or "*"
  | { t: "release"; worker: string }; // a role or "*"

const encoder = new TextEncoder(); // available in Node and browsers alike
const byteLen = (s: string): number => encoder.encode(s).length;
const isStr = (s: unknown): s is string => typeof s === "string";
const isTs = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0; // epoch ms
const isBy = (s: unknown): s is QueueBy => s === "lead" || s === "worker"; // v2.1: never "server"
const isRole = (s: unknown): s is string => isStr(s) && ROLE_RE.test(s);
const isId = (s: unknown): s is string => isStr(s) && ENTRY_ID_RE.test(s);
const isTask = (s: unknown): s is string => isStr(s) && TASK_RE.test(s);

// a brief path: absolute, no NUL, no newline, <= 1024 chars
const isBrief = (s: unknown): s is string =>
  isStr(s) && s.startsWith("/") && s.length <= 1024 && !s.includes("\0") && !s.includes("\n") && !s.includes("\r");

// hold/release accept exactly "*"; add/done need a real role
const isWorkerOrStar = (s: unknown, allowStar: boolean): s is string =>
  isStr(s) && (s === "*" ? allowStar : ROLE_RE.test(s));

/** One JSON line + "\n", the keys in the order of the type above. */
export function encodeQueueEvent(e: QueueEvent): string {
  const o: Record<string, unknown> = { t: e.t };
  if (e.t === "add") Object.assign(o, { id: e.id, worker: e.worker, brief: e.brief, task: e.task, dir: e.dir, by: e.by, ts: e.ts });
  else if (e.t === "sent") Object.assign(o, { id: e.id, ts: e.ts });
  else if (e.t === "unsent") Object.assign(o, { id: e.id });
  else if (e.t === "done") Object.assign(o, { task: e.task, worker: e.worker, by: e.by, ts: e.ts });
  else if (e.t === "drop") Object.assign(o, { id: e.id });
  else Object.assign(o, { worker: e.worker }); // hold | release
  return JSON.stringify(o) + "\n";
}

/** Strict line parser: undefined = refused (a bad line is skipped and counted by the fold,
 *  never thrown). One trailing CR/LF is trimmed; the cap is checked BEFORE the parse; the
 *  parsed event carries ONLY the known keys of its type (extra keys are dropped). */
export function parseQueueLine(line: string): QueueEvent | undefined {
  if (line.endsWith("\n")) line = line.slice(0, -1);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  if (byteLen(line) > QUEUE_LINE_MAX) return undefined;
  let o: any;
  try {
    o = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return undefined;
  if (Object.getPrototypeOf(o) !== Object.prototype) return undefined; // no inherited keys
  switch (o.t) {
    case "add":
      if (!isId(o.id) || !isRole(o.worker)) return undefined; // "*" is a hold/release-only form
      // the brief in the log must already be delivery-safe: goText can never see a worse one
      if (!isBrief(o.brief) || !GO_BRIEF_RE.test(o.brief) || !isTask(o.task)) return undefined;
      if (!isStr(o.dir) || !PROJECT_DIR_RE.test(o.dir)) return undefined;
      if (!isBy(o.by) || !isTs(o.ts)) return undefined;
      return { t: "add", id: o.id, worker: o.worker, brief: o.brief, task: o.task, dir: o.dir, by: o.by, ts: o.ts };
    case "sent":
      if (!isId(o.id) || !isTs(o.ts)) return undefined;
      return { t: "sent", id: o.id, ts: o.ts };
    case "unsent":
      if (!isId(o.id)) return undefined;
      return { t: "unsent", id: o.id };
    case "done":
      if (!isTask(o.task) || !isRole(o.worker)) return undefined;
      if (!isBy(o.by) || !isTs(o.ts)) return undefined;
      return { t: "done", task: o.task, worker: o.worker, by: o.by, ts: o.ts };
    case "drop":
      if (!isId(o.id)) return undefined;
      return { t: "drop", id: o.id };
    case "hold":
    case "release":
      if (!isWorkerOrStar(o.worker, true)) return undefined;
      return o.t === "hold" ? { t: "hold", worker: o.worker } : { t: "release", worker: o.worker };
    default:
      return undefined;
  }
}

export interface QueueEntry {
  id: string;
  worker: string;
  brief: string;
  task: string;
  dir: string;
  by: QueueBy;
  ts: number;
  sentAt?: number;
  unsent?: boolean;
  doneAt?: number;
  dropped?: boolean;
}

export interface QueueState {
  entries: QueueEntry[]; // in file order (first add): the FIFO is this order
  holdAll: boolean;
  holds: Set<string>;
  skipped: number; // invalid lines, counted
}

/** The fold of the append-only log. Only NEWLINE-TERMINATED lines are applied (an
 *  unterminated last line is a write in flight: ignored, NOT counted); empty lines are
 *  ignored; every invalid line adds 1 to skipped. The first add of an id wins. */
export function foldQueue(text: string): QueueState {
  const s: QueueState = { entries: [], holdAll: false, holds: new Set(), skipped: 0 };
  const terminated = text.split("\n").slice(0, -1);
  const seen = new Set<string>(); // every add id (dropped entries included): a duplicate add is ignored
  for (const line of terminated) {
    if (line === "") continue;
    const e = parseQueueLine(line);
    if (e === undefined) { s.skipped++; continue; }
    if (e.t === "add") {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      s.entries.push({ id: e.id, worker: e.worker, brief: e.brief, task: e.task, dir: e.dir, by: e.by, ts: e.ts });
    } else if (e.t === "sent") {
      const en = s.entries.find((x) => x.id === e.id);
      if (en === undefined || en.sentAt !== undefined) continue; // unknown id, or the first sentAt stays
      en.sentAt = e.ts;
    } else if (e.t === "unsent") {
      const en = s.entries.find((x) => x.id === e.id);
      if (en !== undefined) en.sentAt = undefined; // the ONLY effect: the entry is open again
    } else if (e.t === "drop") {
      const en = s.entries.find((x) => x.id === e.id);
      if (en !== undefined) en.dropped = true; // sentAt stays: the worker may already have it
    } else if (e.t === "done") {
      // the LAST entry of this worker with this task that is sent and not yet done
      let en: QueueEntry | undefined;
      for (let i = s.entries.length - 1; i >= 0; i--) {
        const x = s.entries[i]!;
        if (x.worker === e.worker && x.task === e.task && x.sentAt !== undefined && x.doneAt === undefined) { en = x; break; }
      }
      if (en !== undefined) en.doneAt = e.ts;
    } else if (e.t === "hold") {
      if (e.worker === "*") s.holdAll = true;
      else s.holds.add(e.worker);
    } else { // release
      if (e.worker === "*") s.holdAll = false; // lifts ONLY holdAll
      else s.holds.delete(e.worker); // lifts ONLY this role
    }
  }
  return s;
}

/** Open = not sent, not dropped (an unsent-cancelled entry is open again), FIFO. */
export const openEntries = (s: QueueState, worker: string): QueueEntry[] =>
  s.entries.filter((e) => e.worker === worker && e.sentAt === undefined && !e.dropped);

/** The LAST entry with sentAt set (and not unsent), file order. */
export const lastSent = (s: QueueState, worker: string): QueueEntry | undefined => {
  let last: QueueEntry | undefined;
  for (const e of s.entries) if (e.worker === worker && e.sentAt !== undefined && !e.unsent) last = e;
  return last;
};

export const isHeld = (s: QueueState, worker: string): boolean => s.holdAll || s.holds.has(worker);

/** The ONE delivery-text builder. Throws on programmer input: every part that reaches the
 *  pane must pass the regexes (task, prefix) or the absolute-path char class (brief). */
export function goText(a: { task: string; brief: string; prefix: string }): string {
  if (!isTask(a.task) || !isRole(a.prefix) || !isBrief(a.brief) || !GO_BRIEF_RE.test(a.brief)) {
    throw new Error("bad goText input");
  }
  return `GO ${a.task}: read ${a.brief} and follow it. When it is DONE (not blocked), run herdr-queue done ${a.task}, then send DONE ${a.task} to ${a.prefix}.lead with intercom send.`;
}
