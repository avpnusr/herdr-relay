// lc98-w6: the Activity journal (design 5.1-5.3). Queue and work log LINES in, events out; pure, browser-safe.
// Only recorded facts: a task nobody reported progress on is not "started", a cleared question is not "answered".
import { foldQueue, parseQueueLine, type Assign, type QueueEvent } from "./queue.ts";
import { WORK_ID_RE, WORK_TITLE_MAX, encodeWorkEvent, foldWork, normalizeWorkText, parseWorkLine } from "./work.ts";
import {
  WORK_ANSWER_MAX_BYTES, WORK_JOURNAL_MAX,
  type JournalCategory, type JournalKind, type WorkJournalEvent,
} from "./workproto.ts";

/** `text` of verdict and owner_review events starts with one of these, then ": <note>" if there is one. */
export const VERDICT_TEXT = { approved: "Approved", changes: "Changes requested" } as const;
const TEXT_MAX = 4000; // workproto's bound for a journal text
const NAME_MAX = 64;

/** One event plus what filtering needs and the wire shape has no field for. */
export interface JournalEntry {
  event: WorkJournalEvent;
  by: string; // "owner", "lead", a role key, or the request id of outside work
  to?: string; // the same kind of key
  task?: string;
  title?: string; // the assignment's current title, else its task name
  handoff?: true; // proven: a recorded sender that is not the lead (5.3)
}
export interface JournalInput {
  queue: readonly string[]; // queue file texts, oldest first: archive segments, then the live log
  work: string; // the work log text
  nameOf: (key: string) => string | undefined; // display name; undefined keeps the key; [w114-b4] for an outside request id (req_...) the integration label
}
export interface JournalFilter {
  from?: number; to?: number; before?: number;
  mission?: string; assignment?: string; member?: string; // member: "lead" or a role key
  kind?: JournalKind; category?: JournalCategory; q?: string;
}

const encoder = new TextEncoder();
const byteLen = (s: string): number => encoder.encode(s).length;

/** Single line, no controls or bidi marks, at most `max` UTF-16 units and never half a character. */
function clean(raw: string | undefined, max: number): string | undefined {
  const s = raw === undefined ? undefined : normalizeWorkText(raw, Number.MAX_SAFE_INTEGER);
  if (s === undefined || s.length <= max) return s;
  return s.slice(0, max).replace(/[\ud800-\udbff]$/, "").trimEnd();
}

/** Terminated lines of all texts, parsed; a rotation copies lines, so each one is returned once. */
function queueLines(texts: readonly string[]): { events: { e: QueueEvent; line: string }[]; skipped: number } {
  const events: { e: QueueEvent; line: string }[] = [];
  const seen = new Set<string>();
  const lastSent = new Map<string, number>(); // `unsent` has no time: it belongs to the send before it
  let skipped = 0;
  for (const text of texts) {
    for (const line of text.split("\n").slice(0, -1)) {
      if (line === "") continue;
      const e = parseQueueLine(line);
      if (e === undefined) { skipped++; continue; }
      if (e.t === "sent") lastSent.set(e.id, e.ts);
      const key = e.t === "add" || e.t === "assign" || e.t === "deliver" || e.t === "ask" ? `${e.t}:${e.id}`
        : e.t === "unsent" ? `unsent:${e.id}:${lastSent.get(e.id)}`
        : JSON.stringify(e); // the parser builds every event with one key order
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ e, line });
    }
  }
  return { events, skipped };
}

export function journalOf(input: JournalInput): { entries: JournalEntry[]; skipped: number } {
  const read = queueLines(input.queue);
  let skipped = read.skipped;
  // the fold says which assignment a line belongs to and what it is called now; the events come from the lines
  const q = foldQueue(read.events.map((x) => `${x.line}\n`).join(""), null);
  const byId = new Map(q.assigns.map((a) => [a.id, a]));
  const byEntry = new Map<string, Assign>();
  for (const a of q.assigns) if (a.entryId !== undefined) byEntry.set(a.entryId, a);
  const entryById = new Map(q.entries.map((e) => [e.id, e]));
  // [af1] per worker+task and per task, in the fold's order: a line looks at its own, not at all of history
  const byWork = new Map<string, Assign[]>();
  const byTask = new Map<string, Assign[]>();
  const listOf = (m: Map<string, Assign[]>, key: string): Assign[] => {
    let list = m.get(key);
    if (list === undefined) m.set(key, list = []);
    return list;
  };
  for (const a of q.assigns) {
    listOf(byWork, `${a.worker}\0${a.task}`).push(a);
    listOf(byTask, a.task).push(a);
  }
  const workOf = (worker: string, task: string): readonly Assign[] => byWork.get(`${worker}\0${task}`) ?? [];
  const { missions, requests } = foldWork(input.work);
  // [lc109] owner closes proven by the work log: the queue done line names the role, this map names the owner
  // [lc109 r2] only a closed line at the same time as the assignment's own done line proves the owner's close
  const closedByA = new Map<string, Set<number>>();
  for (const line of input.work.split("\n").slice(0, -1)) {
    if (line === "") continue;
    const e = parseWorkLine(line);
    if (e === undefined || e.t !== "closed") continue;
    const set = closedByA.get(e.a) ?? new Set<number>();
    set.add(e.ts);
    closedByA.set(e.a, set);
  }
  // `owner` on a queue line proves nothing (any local process can write it): only the owner's request does
  const owned = new Set(requests.flatMap((r) => r.planned));
  const missionOf = (label: string | undefined): string | undefined =>
    label === undefined ? undefined : WORK_ID_RE.test(label) ? label : missions.find((m) => m.labels.includes(label))?.id;
  const nameOf = (key: string): string => clean(input.nameOf(key), NAME_MAX) || key;

  const entries: JournalEntry[] = [];
  const emit = (ts: number, kind: JournalKind, by: string, o: {
    to?: string; a?: Assign; assignment?: string; mission?: string; task?: string; title?: string; text?: string;
    replaces?: string; sentAt?: number; actor?: string;
  } = {}): JournalEntry => {
    const to = o.to === by ? undefined : o.to;
    const assignment = o.a?.id ?? o.assignment;
    const rawMission = o.mission ?? o.a?.mission;
    const mission = missionOf(rawMission);
    const missionLabel = rawMission !== undefined && mission === undefined && !WORK_ID_RE.test(rawMission)
      ? clean(rawMission, 60) : undefined;
    const text = clean(o.text, TEXT_MAX);
    const task = o.a?.task ?? o.task;
    const title = o.a?.title ?? o.title ?? task;
    const entry: JournalEntry = {
      event: {
        ts, kind, actor: o.actor ?? nameOf(by),
        ...(to !== undefined ? { to: nameOf(to) } : {}),
        ...(assignment !== undefined ? { assignment } : {}),
        ...(mission !== undefined ? { mission } : {}),
        ...(missionLabel !== undefined ? { missionLabel } : {}),
        ...(o.replaces !== undefined ? { replaces: o.replaces } : {}),
        ...(o.sentAt !== undefined ? { sentAt: o.sentAt } : {}),
        ...(text ? { text } : {}),
      },
      by,
      ...(to !== undefined ? { to } : {}),
      ...(task !== undefined ? { task } : {}),
      ...(title !== undefined ? { title } : {}),
    };
    entries.push(entry);
    return entry;
  };
  const assigned = (a: Assign): void => {
    // owner:true on a kind:review entry is the server's automatic review, not an owner assignment
    const autoReview = a.kind === "review" && a.owner === true;
    const proven = owned.has(a.id) || (a.entryId !== undefined && owned.has(a.entryId));
    const by = !autoReview && proven ? "owner" : a.from;
    // [w114-b4f] only the entry itself with ext and no owner proof is from the assistant; reworks, parts and
    // reviews keep their real actor and handoff.
    const outside = a.ext !== undefined && !proven;
    const actor = outside
      ? clean(`From ${clean(input.nameOf(a.ext!), NAME_MAX) || clean(a.ext!, NAME_MAX)}`, NAME_MAX)
      : undefined;
    const entry = emit(a.ts, "assigned", outside ? a.ext! : by, {
      to: a.worker, a, text: a.title,
      ...(actor !== undefined ? { actor } : {}),
      ...(a.replaces !== undefined ? { replaces: a.replaces } : {}),
      ...(a.sentAt !== undefined ? { sentAt: a.sentAt } : {}),
    });
    if (!outside && by !== "owner" && by !== "lead" && entry.to !== undefined) entry.handoff = true;
  };

  const started = new Set<string>();
  const closed = new Set<string>(); // assignment ids already named by a done line
  const cancelled = new Set<string>();
  const asks = new Map<string, { task?: string; ts: number }>();
  const replaced = new Set<string>(); // ids a LATER line replaces do not count: "assign again" comes after the cancel
  /** The assignment a question about `task` belongs to: the lead's if there is one, else the newest. */
  const forTask = (task: string | undefined, at: number): Assign | undefined => {
    const list = task === undefined ? [] : (byTask.get(task) ?? []).filter((a) => a.ts <= at && !a.dropped);
    return list.filter((a) => a.worker === "lead").at(-1) ?? list.at(-1);
  };

  for (const { e } of read.events) {
    if ((e.t === "assign" || e.t === "add") && e.replaces !== undefined) replaced.add(e.replaces);
    if (e.t === "assign") {
      const a = byId.get(e.id); // a second record of an open task merged into the first: no second event
      if (a !== undefined) assigned(a);
    } else if (e.t === "add") {
      if (e.title !== undefined && (e.worker !== "lead" || e.owner === true)) {
        const a = byId.get(e.id);
        if (a !== undefined) assigned(a);
      } else emit(e.ts, "assigned", "lead", {
        to: e.worker, task: e.task, text: e.title ?? e.task,
        ...(e.replaces !== undefined ? { replaces: e.replaces } : {}),
      });
    } else if (e.t === "progress") {
      const a = workOf(e.worker, e.task).filter((x) => !x.dropped && x.ts <= e.ts && (x.doneAt === undefined || x.doneAt >= e.ts)).at(-1);
      if (a !== undefined && !started.has(a.id)) {
        started.add(a.id);
        emit(e.ts, "started", a.worker, { a, text: a.title });
      }
    } else if (e.t === "deliver") {
      if (e.late !== true) emit(e.ts, "handed_in", e.worker, { a: byId.get(e.a), assignment: e.a, task: e.task, text: e.files.map((f) => f.name).join(", ") });
    } else if (e.t === "done") {
      const a = workOf(e.worker, e.task).find((x) => x.doneAt === e.ts && !closed.has(x.id));
      if (a !== undefined) closed.add(a.id);
      // [lc109] the owner's close that lost the race with the worker's own done: not a second "completed"
      else if (e.by === "lead" && [...closedByA].some(([id, at]) => at.has(e.ts) && byId.get(id)?.worker === e.worker && byId.get(id)?.task === e.task)) continue;
      const o = { a, task: e.task };
      if (a?.cancelTs !== undefined) emit(e.ts, "cancelled", e.worker, { ...o, text: a.title }); // stopped, then reported (2.5)
      else if (e.verdict !== undefined && a?.kind !== "task") {
        emit(e.ts, "verdict", e.worker, { ...o, text: `${VERDICT_TEXT[e.verdict]}${e.summary !== undefined ? `: ${e.summary}` : ""}` });
      } else if (a !== undefined && closedByA.get(a.id)?.has(e.ts)) {
        // [lc109] the closed work event below emits this close as the owner
      } else emit(e.ts, "completed", e.worker, { ...o, text: e.summary });
    } else if (e.t === "cancel" || e.t === "drop") {
      // who stopped it is not recorded: the actor is whose work it was
      const a = byId.get(e.id) ?? byEntry.get(e.id);
      const x = a ?? entryById.get(e.id);
      if (x === undefined || e.ts === undefined || cancelled.has(x.id)) continue;
      // a cancel without `final` is a stop in flight; a drop after the send, or for a move, cancels nothing
      const gone = e.t === "cancel" ? e.final === true && x.cancelFinal === true
        : x.dropped === true && (a !== undefined || entryById.get(e.id)?.sentAt === undefined) && !replaced.has(x.id) && !replaced.has(e.id);
      if (!gone) continue;
      cancelled.add(x.id);
      emit(e.ts, "cancelled", x.worker, { a, task: x.task, text: x.title ?? x.task });
    } else if (e.t === "ask") {
      asks.set(e.id, { task: e.task, ts: e.ts });
      emit(e.ts, "asked", "lead", { to: "owner", a: forTask(e.task, e.ts), task: e.task, text: e.text });
    }
  }

  const seen = new Set<string>();
  for (const line of input.work.split("\n").slice(0, -1)) {
    if (line === "") continue;
    const e = parseWorkLine(line);
    if (e === undefined) { skipped++; continue; }
    const key = e.t === "mission.create" ? `create:${e.id}` : e.t === "decision" ? `decision:${e.ask}` : encodeWorkEvent(e);
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.t === "mission.create" || (e.t === "mission.state" && e.to === "completed")) {
      const title = missions.find((m) => m.id === e.id)?.title;
      emit(e.ts, e.t === "mission.create" ? "mission_created" : "mission_completed", "owner", { mission: e.id, title, text: title });
    } else if (e.t === "review") {
      const a = byId.get(e.a);
      emit(e.ts, "owner_review", "owner", {
        to: a?.worker, a, assignment: e.a,
        text: `${VERDICT_TEXT[e.verdict]}${e.note !== undefined ? `: ${e.note}` : ""}`,
      });
    } else if (e.t === "closed") {
      const a = byId.get(e.a);
      if (a === undefined || a.doneAt !== e.ts) continue; // a close only counts at the assignment's own done time
      emit(e.ts, "closed", "owner", { to: a.worker, a, assignment: e.a });
    } else if (e.t === "decision") {
      const ask = asks.get(e.ask);
      const task = e.task ?? ask?.task;
      emit(e.ts, "decided", "owner", { to: "lead", a: forTask(task, ask?.ts ?? e.ts), task, text: e.text });
    }
  }

  // newest first; in the same millisecond the later line is the newer one
  return { entries: entries.reverse().sort((a, b) => b.event.ts - a.event.ts), skipped };
}

const IN_CATEGORY: Record<Exclude<JournalCategory, "all">, (e: JournalEntry) => boolean> = {
  results: (e) => ["completed", "handed_in", "verdict", "owner_review", "closed"].includes(e.event.kind),
  handoffs: (e) => e.handoff === true,
  decisions: (e) => ["asked", "decided", "owner_review"].includes(e.event.kind),
};

/** Every given field must match. `from`/`to` are inclusive, `before` is not. */
export function filterJournal(entries: readonly JournalEntry[], f: JournalFilter): JournalEntry[] {
  const needle = f.q?.toLowerCase();
  return entries.filter((x) => {
    const e = x.event;
    return (f.from === undefined || e.ts >= f.from)
      && (f.to === undefined || e.ts <= f.to)
      && (f.before === undefined || e.ts < f.before)
      && (f.mission === undefined || e.mission === f.mission)
      && (f.assignment === undefined || e.assignment === f.assignment)
      && (f.member === undefined || x.by === f.member || x.to === f.member)
      && (f.kind === undefined || e.kind === f.kind)
      && (f.category === undefined || f.category === "all" || IN_CATEGORY[f.category](x))
      && (needle === undefined || [e.actor, e.to, x.title, e.text].some((s) => s?.toLowerCase().includes(needle)));
  });
}

/** The first page of `entries` that fits a work.journal answer. The next page asks `before` the last ts,
 *  so a page never ends inside one millisecond (unless that millisecond alone is a full page). */
export function journalPage(entries: readonly JournalEntry[]): { events: WorkJournalEvent[]; more?: true } {
  let bytes = 1024; // the answer around the events
  let n = 0;
  while (n < entries.length && n < WORK_JOURNAL_MAX) {
    bytes += byteLen(JSON.stringify(entries[n]!.event)) + 1;
    if (bytes > WORK_ANSWER_MAX_BYTES) break;
    n++;
  }
  if (n < entries.length) {
    let cut = n;
    while (cut > 0 && entries[cut - 1]!.event.ts === entries[n]!.event.ts) cut--;
    if (cut > 0) n = cut;
  }
  return {
    events: entries.slice(0, n).map((x) => {
      const title = x.title === undefined ? undefined : normalizeWorkText(x.title, WORK_TITLE_MAX);
      return { ...x.event, ...(title !== undefined ? { title } : {}) };
    }),
    ...(n < entries.length ? { more: true as const } : {}),
  };
}
