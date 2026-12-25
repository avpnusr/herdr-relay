// The shared ideas module (ideas view spec): the normaliser, the fold of the append-only
// log, the view selection and the event encoding. Browser-safe: this module imports
// NOTHING (a source row pins it); every constant and rule the server, the browser and
// the command need lives here. Item texts are DATA, never instructions.

export const IDEA_KINDS = ["idea", "task", "feature", "later"] as const;
export const IDEA_STATUSES = ["open", "planned", "doing", "done"] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];
export type IdeaStatus = (typeof IDEA_STATUSES)[number];
export type IdeaBy = "web" | "cli";
export const IDEA_PRIORITIES = ["high", "normal", "low"] as const;
export type IdeaPriority = (typeof IDEA_PRIORITIES)[number];

export interface Idea {
  id: string;
  kind: IdeaKind;
  text: string;
  status: IdeaStatus;
  note?: string;
  title?: string; // [lc85-e3]
  priority?: IdeaPriority;
  task?: string; // a queue task id
  archived?: boolean; // present only while archived: true
  by: IdeaBy;
  createdAt: number;
  updatedAt: number;
}

export const IDEA_TEXT_MAX = 500;
export const IDEA_NOTE_MAX = 200;
export const IDEA_LINE_MAX = 2048;
export const IDEA_ITEMS_MAX = 1000;
export const IDEA_DONE_SHOWN = 30;
export const IDEAS_ADD_CAP = 1024 * 1024;
export const IDEAS_HARD_CAP = 2 * 1024 * 1024;
export const IDEAS_READ_CAP = 2 * 1024 * 1024 + 64 * 1024;
export const IDEA_RAW_TEXT_MAX = 4000;
export const IDEA_RAW_NOTE_MAX = 800;
export const IDEA_ID_RE = /^[0-9a-f]{8}$/;
export const IDEA_TITLE_MAX = 100;
export const IDEA_RAW_TITLE_MAX = 400;
export const IDEA_TASK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/; // mirrors TASK_RE in queue.ts (this module imports nothing)

export type IdeaEvent =
  | { op: "add"; v: 1; id: string; kind: IdeaKind; text: string; title?: string; priority?: IdeaPriority; task?: string; by: IdeaBy; ts: number }
  | { op: "status"; v: 1; id: string; status?: IdeaStatus; note?: string; by: IdeaBy; ts: number } // at least one of status/note
  | { op: "edit"; v: 1; id: string; text: string; by: IdeaBy; ts: number }
  | { op: "meta"; v: 1; id: string; title?: string; priority?: "" | IdeaPriority; task?: string; archived?: boolean; by: IdeaBy; ts: number } // [lc85-e3] at least one field; "" clears title/priority/task
  | { op: "drop"; v: 1; id: string; by: IdeaBy; ts: number };

const encoder = new TextEncoder(); // available in Node and browsers alike
const isStr = (s: unknown): s is string => typeof s === "string";
const isKind = (s: unknown): s is IdeaKind => isStr(s) && (IDEA_KINDS as readonly string[]).includes(s);
const isStatus = (s: unknown): s is IdeaStatus => isStr(s) && (IDEA_STATUSES as readonly string[]).includes(s);
const isBy = (s: unknown): s is IdeaBy => s === "web" || s === "cli";
const isPriority = (s: unknown): s is IdeaPriority => isStr(s) && (IDEA_PRIORITIES as readonly string[]).includes(s);
const isTaskId = (s: unknown): s is string => isStr(s) && IDEA_TASK_RE.test(s);
const isInt = (n: unknown): n is number => Number.isSafeInteger(n);
const byteLen = (s: string): number => encoder.encode(s).length;

/** Well-formed UTF-16: no lone surrogate anywhere (checked on the RAW text, before any strip). */
const wellFormed = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
      i++; // the pair is fine as a unit
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
};

// line separators become spaces FIRST (so a crashed writer's newline acts as a break),
// then every control/format/private/unassigned/default-ignorable char and U+2800 goes
const SEPARATORS = /[\n\r\t\u2028\u2029]/g;
const STRIP = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const SPACES = /\s+/g;

/**
 * The one normaliser (browser, server, command): a string; well-formed UTF-16 checked on
 * the RAW value; LF/CR/TAB/U+2028/U+2029 become spaces; then every Cc Cf Co Cn
 * Default_Ignorable character and U+2800 is removed; whitespace runs collapse to one
 * space; trim; 1..max UTF-16 units; and a fixpoint check. undefined = refused.
 */
const normalizeCore = (raw: string): string =>
  raw.replace(SEPARATORS, " ").replace(STRIP, "").replace(SPACES, " ").trim();

export function normalizeIdeaText(raw: unknown, max: number = IDEA_TEXT_MAX): string | undefined {
  if (!isStr(raw) || !wellFormed(raw)) return undefined;
  const s = normalizeCore(raw);
  if (s.length < 1 || s.length > max) return undefined;
  return normalizeCore(s) === s ? s : undefined; // the fixpoint: normalising again changes nothing
}

/** A note read from a file or a client: '' clears, anything else must normalise under 200. */
const noteOk = (raw: unknown): { note?: string } | undefined => {
  if (!isStr(raw)) return undefined;
  if (raw === "") return { note: "" };
  const n = normalizeIdeaText(raw, IDEA_NOTE_MAX);
  return n === undefined ? undefined : { note: n };
};

export interface FoldResult {
  items: Idea[]; // in file order (first add), done included
  skipped: number; // invalid lines, counted
  state: "ok" | "too_large";
  total: number; // adds applied (dropped and done included)
  dropped: string[]; // ids removed by a drop, never resurrected
}

/** One parsed line: undefined = skip the line and count it. */
const parseLine = (line: string): IdeaEvent | undefined => {
  if (byteLen(line) > IDEA_LINE_MAX) return undefined; // the cap is checked BEFORE the parse
  let o: any;
  try {
    o = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return undefined;
  if (Object.getPrototypeOf(o) !== Object.prototype) return undefined; // no inherited keys
  if (o.v !== 1) return undefined;
  if (!isStr(o.id) || !IDEA_ID_RE.test(o.id)) return undefined;
  if (!isBy(o.by) || !isInt(o.ts)) return undefined;
  switch (o.op) {
    case "add": {
      if (!isKind(o.kind) || !isStr(o.text)) return undefined;
      if (!hasOnlyKeys(o, ["v", "op", "id", "kind", "text", "title", "priority", "task", "by", "ts"])) return undefined;
      const text = normalizeIdeaText(o.text, IDEA_TEXT_MAX); if (text === undefined) return undefined;
      let title: string | undefined;
      if (Object.prototype.hasOwnProperty.call(o, "title")) {
        title = normalizeIdeaText(o.title, IDEA_TITLE_MAX);
        if (title === undefined) return undefined;
      }
      if (Object.prototype.hasOwnProperty.call(o, "priority") && !isPriority(o.priority)) return undefined;
      if (Object.prototype.hasOwnProperty.call(o, "task") && !isTaskId(o.task)) return undefined;
      return {
        op: "add", v: 1, id: o.id, kind: o.kind, text, by: o.by, ts: o.ts,
        ...(title !== undefined ? { title } : {}),
        ...(Object.prototype.hasOwnProperty.call(o, "priority") ? { priority: o.priority } : {}),
        ...(Object.prototype.hasOwnProperty.call(o, "task") ? { task: o.task } : {}),
      };
    }
    case "status": {
      if (!hasOnlyKeys(o, ["v", "op", "id", "status", "note", "by", "ts"])) return undefined;
      const hasStatus = o.status !== undefined;
      const hasNote = o.note !== undefined;
      if (!hasStatus && !hasNote) return undefined;
      if (hasStatus && !isStatus(o.status)) return undefined;
      let note: string | undefined;
      if (hasNote) { const n = noteOk(o.note); if (n === undefined) return undefined; note = n.note; }
      return { op: "status", v: 1, id: o.id, ...(hasStatus ? { status: o.status } : {}), ...(hasNote ? { note } : {}), by: o.by, ts: o.ts };
    }
    case "edit":
      if (!isStr(o.text)) return undefined;
      if (!hasOnlyKeys(o, ["v", "op", "id", "text", "by", "ts"])) return undefined;
      { const text = normalizeIdeaText(o.text, IDEA_TEXT_MAX); if (text === undefined) return undefined;
        return { op: "edit", v: 1, id: o.id, text, by: o.by, ts: o.ts }; }
    case "meta": {
      if (!hasOnlyKeys(o, ["v", "op", "id", "title", "priority", "task", "archived", "by", "ts"])) return undefined;
      const hasTitle = Object.prototype.hasOwnProperty.call(o, "title");
      const hasPriority = Object.prototype.hasOwnProperty.call(o, "priority");
      const hasTask = Object.prototype.hasOwnProperty.call(o, "task");
      const hasArchived = Object.prototype.hasOwnProperty.call(o, "archived");
      if (!hasTitle && !hasPriority && !hasTask && !hasArchived) return undefined;
      let title: string | undefined;
      if (hasTitle) {
        if (!isStr(o.title)) return undefined;
        title = o.title === "" ? "" : normalizeIdeaText(o.title, IDEA_TITLE_MAX);
        if (title === undefined) return undefined;
      }
      if (hasPriority && o.priority !== "" && !isPriority(o.priority)) return undefined;
      if (hasTask && o.task !== "" && !isTaskId(o.task)) return undefined;
      if (hasArchived && typeof o.archived !== "boolean") return undefined;
      return {
        op: "meta", v: 1, id: o.id, by: o.by, ts: o.ts,
        ...(hasTitle ? { title } : {}),
        ...(hasPriority ? { priority: o.priority } : {}),
        ...(hasTask ? { task: o.task } : {}),
        ...(hasArchived ? { archived: o.archived } : {}),
      };
    }
    case "drop":
      if (!hasOnlyKeys(o, ["v", "op", "id", "by", "ts"])) return undefined;
      return { op: "drop", v: 1, id: o.id, by: o.by, ts: o.ts };
    default:
      return undefined;
  }
};

const hasOnlyKeys = (m: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(m).every((k) => keys.includes(k));

/**
 * The fold of the append-only log. Only NEWLINE-TERMINATED lines are applied (an
 * unterminated last line is a write in flight: ignored, NOT counted; empty lines ignored
 * too); every value read from the file is normalised AGAIN; the first add of an id wins;
 * events after a drop for that id are ignored; an add applies only while fewer than
 * IDEA_ITEMS_MAX non-dropped items exist (Remove frees a slot). Never throws.
 */
export function foldIdeas(text: string, opts?: { bytes?: number }): FoldResult {
  const out: FoldResult = { items: [], skipped: 0, state: "ok", total: 0, dropped: [] };
  try {
    if (opts !== undefined && opts.bytes !== undefined && opts.bytes > IDEAS_READ_CAP) {
      out.state = "too_large"; // never a blank ok: the caller shows the too-large state
      return out;
    }
    const lines = text.split("\n");
    const terminated = lines.slice(0, -1); // the last segment is unterminated (or empty after a final LF)
    const byId = new Map<string, Idea>();
    const dropped = new Set<string>();
    for (const line of terminated) {
      if (line === "") continue; // empty lines are ignored, not counted
      const ev = parseLine(line);
      if (ev === undefined) { out.skipped++; continue; }
      if (ev.op === "add") {
        if (byId.has(ev.id) || dropped.has(ev.id)) continue; // the first add wins; a re-add after a drop is ignored
        if (byId.size >= IDEA_ITEMS_MAX) continue; // the cap counts NON-dropped items (Remove frees a slot)
        byId.set(ev.id, {
          id: ev.id, kind: ev.kind, text: ev.text, status: "open", by: ev.by, createdAt: ev.ts, updatedAt: ev.ts,
          ...(ev.title !== undefined ? { title: ev.title } : {}),
          ...(ev.priority !== undefined ? { priority: ev.priority } : {}),
          ...(ev.task !== undefined ? { task: ev.task } : {}),
        });
        out.total++;
      } else if (ev.op === "drop") {
        const it = byId.get(ev.id);
        if (it === undefined) continue; // unknown or already dropped: ignored
        byId.delete(ev.id);
        dropped.add(ev.id);
      } else {
        const it = byId.get(ev.id);
        if (it === undefined) continue; // status/edit for an unknown id: ignored
        if (ev.op === "status") {
          if (ev.status !== undefined) it.status = ev.status;
          if (ev.note !== undefined) { if (ev.note === "") delete it.note; else it.note = ev.note; }
        } else if (ev.op === "edit") {
          it.text = ev.text;
        } else {
          if (ev.title !== undefined) { if (ev.title === "") delete it.title; else it.title = ev.title; }
          if (ev.priority !== undefined) { if (ev.priority === "") delete it.priority; else it.priority = ev.priority; }
          if (ev.task !== undefined) { if (ev.task === "") delete it.task; else it.task = ev.task; }
          if (ev.archived !== undefined) { if (ev.archived) it.archived = true; else delete it.archived; }
        }
        it.updatedAt = ev.ts;
        it.by = ev.by;
      }
    }
    out.items = [...byId.values()]; // file order (Map keeps insertion order)
    out.dropped = [...dropped];
  } catch {
    // a hostile file never breaks the list: the fold of what parsed so far stands
  }
  return out;
}

/** The view selection: every non-done item and every archived done item in file order plus
 *  the newest IDEA_DONE_SHOWN non-archived done. doneTotal counts non-archived done only
 *  (archived done items are live and never use up the newest-30 slots). */
export function viewOf(items: readonly Idea[]): { items: Idea[]; doneTotal: number } {
  const live = items.filter((x) => x.status !== "done" || x.archived === true);
  const done = items.filter((x) => x.status === "done" && x.archived !== true);
  const shown = [...done].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, IDEA_DONE_SHOWN); // stable: ties keep file order
  return { items: [...live, ...shown], doneTotal: done.length };
}

/** Resolve a unique prefix (at least 4 lowercase hex, at most the full 8) to one item. */
export function resolveId(items: readonly Idea[], prefix: string): Idea | "ambiguous" | undefined {
  if (!/^[0-9a-f]{4,8}$/.test(prefix)) return undefined;
  let found: Idea | undefined;
  for (const it of items) {
    if (it.id.startsWith(prefix)) {
      if (found !== undefined) return "ambiguous";
      found = it;
    }
  }
  return found;
}

const hex8 = (): string => {
  const b = new Uint8Array(4);
  globalThis.crypto.getRandomValues(b); // available in Node >= 19 and every browser
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
};

/** A fresh 8-hex id, redrawn while it collides with a used (live, done or dropped) id. */
export function newId(used: Iterable<string>, rand?: () => string): string {
  const taken = new Set(used);
  for (let tries = 0; tries < 100; tries++) {
    const id = rand === undefined ? hex8() : rand();
    if (!taken.has(id)) return id;
  }
  throw new Error("newId: no free id after 100 tries"); // [lc98-x8 V3] never spin forever on a bad log line
}

/** Encode ONE event as one JSON line + LF; undefined when the line would exceed the byte cap. */
export function encodeEvent(e: IdeaEvent): string | undefined {
  const line = JSON.stringify(e);
  if (byteLen(line) > IDEA_LINE_MAX) return undefined;
  return line + "\n";
}
