// The client side of work.* [lc98-f1w]: what the screens hold open (reads) and what they send (writes). Memory only, dropped on logout. Nothing here reaches lastError or the banner.
// Reads: one in flight per kind, at most 8 a second, asked again when `work.head` moves. Writes: routed by `op`; the same intent keeps its op while the outcome is unknown.
import type { ErrorCode } from "../../../src/shared/protocol.ts";
import { parseWorkServerMsg, type WorkClientMsg, type WorkResultMsg, type WorkResultCode, type WorkServerMsg } from "../../../src/shared/workproto.ts";
import { connection, replayHooks, send, signal, workHooks } from "../store.ts";
import type { AssignmentInitial } from "./types.ts";

export const ANSWER_MS = 15_000;
const LATE_MS = 4 * ANSWER_MS; // see overdue()
export const READS_PER_SEC = 8;

export type ReadAsk =
  | { t: "work.missions" | "work.members" | "work.decisions"; session: string }
  | { t: "work.mission" | "work.assignment"; session: string; id: string }
  | Extract<WorkClientMsg, { t: "work.deliverables" | "work.journal" }>;
type Kind = ReadAsk["t"];
export type Answer<K extends Kind> = Extract<WorkServerMsg, { t: K }>;
/** `unavailable`: the server never answered work.*; `noanswer`: it did before. */
export type ReadError = "unavailable" | "noanswer" | "refused" | "unreadable" | "not_found";
/** `error` beside `data`: the data shown is the last good one. */
export interface ReadState<K extends Kind = Kind> { phase: "loading" | "ok" | "error"; data?: Answer<K>; error?: ReadError }

export const workReads = signal<ReadonlyMap<string, ReadState>>(new Map());
/** Whether this connection's server knows work.* (a field it does not know would be refused). */
export const speaksWork = (): boolean => answered;
export const readKey = (a: ReadAsk): string => `${a.session}|${a.t}|${a.t === "work.deliverables" || a.t === "work.journal" ? JSON.stringify(a) : "id" in a ? a.id : ""}`;
export const readOf = <K extends Kind>(reads: ReadonlyMap<string, ReadState>, a: ReadAsk & { t: K }): ReadState<K> =>
  (reads.get(readKey(a)) as ReadState<K> | undefined) ?? { phase: "loading" };

type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;
type Write = Extract<WorkClientMsg, { op: string }>;
export type WriteMsg = DistributiveOmit<Write, "op">;
export interface WriteState {
  op: string; type: Write["t"];
  phase: "sending" | "noanswer" | "offline" | "ok" | "refused";
  code?: WorkResultCode; perMember?: WorkResultMsg["perMember"];
}
export const workWrites = signal<ReadonlyMap<string, WriteState>>(new Map());

/** [lc115] The composer draft a dialog was opened from: whose it is, the text that was taken, and how to bring the composer back. Never part of the message. */
export interface DraftSource { pane: string; text: string; back?: () => void }

/** The one open "New assignment" dialog: every entry point opens it here, AssignHost shows it. */
export const assigning = signal<{ session: string; initial: AssignmentInitial; n: number; from?: DraftSource } | undefined>(undefined);
let opened = 0;
export const openAssign = (session: string, initial: AssignmentInitial = {}, from?: DraftSource): void => assigning.set({ session, initial, n: ++opened, ...(from !== undefined ? { from } : {}) });

interface Held { ask: ReadAsk; refs: number; dirty: boolean }
const held = new Map<string, Held>();
const inflight = new Map<Kind, { key: string; timer: ReturnType<typeof setTimeout>; late?: true }>();
const revs = new Map<string, number>(); // session -> the last work.head
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
let sentAt: number[] = [];
let later: ReturnType<typeof setTimeout> | undefined;
let answered = false; // this connection has answered a work.* message
let owed = 0; // messages sent before that: an old server refuses each of them with a bare bad_request
const post = (m: WorkClientMsg): boolean => {
  const ok = send(m);
  if (ok && !answered) owed++;
  return ok;
};

const after = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
  const t = setTimeout(fn, ms);
  (t as { unref?(): void }).unref?.();
  return t;
};
const put = (key: string, state: ReadState): void => { workReads.set(new Map(workReads.get()).set(key, state)); };
const sessionsHeld = (): string[] => [...new Set([...held.values()].map((h) => h.ask.session))];

function pumpLater(ms: number): void {
  later ??= after(() => { later = undefined; pump(); }, ms);
}

function pump(): void {
  for (const [key, h] of held) {
    if (!h.dirty || inflight.has(h.ask.t)) continue;
    const now = Date.now();
    sentAt = sentAt.filter((t) => now - t < 1000);
    if (sentAt.length >= READS_PER_SEC) { pumpLater(1000 - (now - sentAt[0]!)); return; }
    if (!post(h.ask)) return; // offline: asked again when the socket is back
    h.dirty = false;
    sentAt.push(now);
    const kind = h.ask.t;
    inflight.set(kind, { key, timer: after(() => overdue(kind), ANSWER_MS) });
    if (workReads.get().get(key)?.data === undefined) put(key, { phase: "loading" });
  }
}

const take = (kind: Kind): string | undefined => {
  const f = inflight.get(kind);
  if (f === undefined) return undefined;
  clearTimeout(f.timer);
  inflight.delete(kind);
  return f.key;
};

const showError = (key: string, error: ReadError): void => {
  if (!held.has(key)) return;
  const data = workReads.get().get(key)?.data;
  put(key, data === undefined ? { phase: "error", error } : { phase: "ok", data, error });
};

/** The read in flight ended without an answer. */
function fail(kind: Kind, error: ReadError): void {
  const key = take(kind);
  if (key !== undefined) showError(key, error);
  pump();
}

/** ANSWER_MS without an answer. A journal or deliverables answer names no filter, so that read keeps its slot: the late answer is then its own, never the next read's [af2 A5-1]. */
function overdue(kind: Kind): void {
  const error = answered ? "noanswer" : "unavailable";
  const f = inflight.get(kind)!;
  if (kind !== "work.journal" && kind !== "work.deliverables") return fail(kind, error);
  f.late = true;
  f.timer = after(() => { take(kind); pump(); }, LATE_MS); // the kind is never blocked for good
  showError(f.key, error);
}

/** Keeps one read on screen; the returned function releases it. */
export function holdRead(ask: ReadAsk): () => void {
  const key = readKey(ask);
  const h = held.get(key);
  if (h !== undefined) h.refs++;
  else {
    if (!sessionsHeld().includes(ask.session)) post({ t: "work.sub", session: ask.session }); // offline: the replay hook asks
    held.set(key, { ask, refs: 1, dirty: true });
    pump();
  }
  return () => {
    const cur = held.get(key);
    if (cur === undefined || --cur.refs > 0) return;
    held.delete(key);
    if (workReads.get().has(key)) { const next = new Map(workReads.get()); next.delete(key); workReads.set(next); }
    if (!sessionsHeld().includes(ask.session)) { revs.delete(ask.session); post({ t: "work.unsub", session: ask.session }); }
  };
}

/** "Try again". */
export function retryReads(session: string): void {
  for (const [key, h] of held) {
    if (h.ask.session !== session) continue;
    h.dirty = true;
    if (inflight.get(h.ask.t)?.late !== true) continue;
    // a late read keeps its kind's slot, so nothing is sent yet: show it as being asked
    const data = workReads.get().get(key)?.data;
    put(key, data === undefined ? { phase: "loading" } : { phase: "loading", data });
  }
  pump();
}

// --- writes ------------------------------------------------------------------------------------

const newOp = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const putWrite = (intent: string, state: WriteState): void => { workWrites.set(new Map(workWrites.get()).set(intent, state)); };
const stopWrite = (intent: string): void => { clearTimeout(writeTimers.get(intent)); writeTimers.delete(intent); };

/** `intent` names what the person is doing (a form, a button). One of each in flight; while its outcome is unknown the op stays, so the server cannot do it twice. */
export function submitWork(intent: string, msg: WriteMsg): void {
  const last = workWrites.get().get(intent);
  if (last?.phase === "sending") return;
  // after a partial success the same op completes what is missing (design 2.7); a new one would make the rest a second time
  const keep = last !== undefined && (last.phase === "noanswer" || last.phase === "offline" || last.code === "failed" || last.perMember?.some((p) => p.ok) === true);
  const op = keep ? last.op : newOp();
  stopWrite(intent);
  if (!post({ ...msg, op } as Write)) { putWrite(intent, { op, type: msg.t, phase: "offline" }); return; }
  putWrite(intent, { op, type: msg.t, phase: "sending" });
  writeTimers.set(intent, after(() => {
    const cur = workWrites.get().get(intent);
    if (cur?.phase === "sending") putWrite(intent, { ...cur, phase: "noanswer" });
  }, ANSWER_MS));
}

export function forgetWrite(intent: string): void {
  stopWrite(intent);
  if (!workWrites.get().has(intent)) return;
  const next = new Map(workWrites.get());
  next.delete(intent);
  workWrites.set(next);
}

function result(m: WorkResultMsg): void {
  for (const [intent, w] of workWrites.get()) {
    if (w.op !== m.op) continue;
    stopWrite(intent);
    const all = m.ok && (m.perMember ?? []).every((p) => p.ok);
    const code = all ? undefined : m.code ?? m.perMember?.find((p) => !p.ok)?.code;
    putWrite(intent, { op: w.op, type: w.type, phase: all ? "ok" : "refused", ...(code !== undefined ? { code } : {}), ...(m.perMember !== undefined ? { perMember: m.perMember } : {}) });
  }
}

/** The kinds whose read in flight is not overdue: what an answer without a `ref` can be about. */
const waiting = (): Kind[] => [...inflight].flatMap(([kind, f]) => (f.late === true ? [] : [kind]));

/** Ends the writes in flight that `pick` names. */
function settleWrites(pick: (w: WriteState) => boolean, end: Pick<WriteState, "phase" | "code">): void {
  for (const [intent, w] of workWrites.get()) {
    if (w.phase !== "sending" || !pick(w)) continue;
    stopWrite(intent);
    putWrite(intent, { op: w.op, type: w.type, ...end });
  }
}

// --- what the server says ------------------------------------------------------------------------

function onHead(session: string, rev: number): void {
  const prev = revs.get(session);
  if (prev === rev) return;
  revs.set(session, rev);
  // the first head after subscribing: what is in flight is new enough; a later one may overtake it
  const flying = new Set([...inflight.values()].map((f) => f.key));
  for (const [key, h] of held) if (h.ask.session === session && (prev !== undefined || !flying.has(key))) h.dirty = true;
  pump();
}

workHooks.msg = (raw) => {
  const m = parseWorkServerMsg(JSON.stringify(raw)); // the same strict parser as the server's: nothing unchecked is rendered
  if (m === undefined) {
    const kind = (raw as { t: Kind }).t;
    if (inflight.has(kind)) fail(kind, "unreadable");
    return;
  }
  if (m.t === "work.result") return result(m);
  answered = true;
  owed = 0;
  if (m.t === "work.head") return onHead(m.session, m.rev);
  if (m.t === "work.deliverables" || m.t === "work.journal") {
    // the answer names no filter: it belongs to the one read in flight (the server answers in order)
    // shortcut: an answer later than ANSWER_MS + LATE_MS would be taken for the next filter's; an echo on the wire would end that
    // shortcut: a bare `limit` for another message (over 200 a second) frees this read's slot too; asked again, the second of its two answers is taken for the next read's
    const key = take(m.t);
    if (key !== undefined && held.get(key)?.ask.session === m.session) put(key, { phase: "ok", data: m });
  } else {
    if (m.t !== "work.missions" && m.t !== "work.mission" && m.t !== "work.assignment" && m.t !== "work.members" && m.t !== "work.decisions") return;
    const key = `${m.session}|${m.t}|${m.t === "work.mission" ? m.mission.id : m.t === "work.assignment" ? m.id : ""}`;
    if (inflight.get(m.t)?.key === key) take(m.t);
    if (held.has(key)) put(key, { phase: "ok", data: m });
  }
  pump();
};

workHooks.error = (ref: string | undefined, code: ErrorCode) => {
  if (ref === undefined) { // a server older than work.* (or its message budget) names nothing
    if (owed > 0) owed--;
    if (code === "limit") {
      for (const kind of waiting()) { const key = take(kind)!; const h = held.get(key); if (h !== undefined) h.dirty = true; }
      pumpLater(1000);
      settleWrites(() => true, { phase: "noanswer" }); // [af2 A5-2] the dropped message need not be a write: the op stays, so a retry cannot write twice
      return;
    }
    for (const kind of waiting()) fail(kind, answered ? "refused" : "unavailable");
    settleWrites(() => true, { phase: "refused", code: "failed" });
    return;
  }
  if (inflight.has(ref as Kind)) {
    const kind = ref as Kind;
    if (code === "limit") { const h = held.get(take(kind)!); if (h !== undefined) h.dirty = true; pumpLater(1000); }
    else fail(kind, code === "not_found" ? "not_found" : "refused");
    return;
  }
  settleWrites((w) => w.type === ref, { phase: "refused", code: code === "limit" ? "rate" : "failed" });
};

workHooks.inFlight = () => owed > 0 || waiting().length > 0 || [...workWrites.get().values()].some((w) => w.phase === "sending");

const drop = (): void => {
  for (const kind of [...inflight.keys()]) take(kind);
  clearTimeout(later);
  later = undefined;
  revs.clear();
  sentAt = [];
  answered = false;
  owed = 0;
};
workHooks.down = () => {
  drop();
  settleWrites(() => true, { phase: "noanswer" });
};
workHooks.reset = () => {
  drop();
  for (const t of writeTimers.values()) clearTimeout(t);
  writeTimers.clear();
  held.clear();
  workReads.set(new Map());
  workWrites.set(new Map());
  assigning.set(undefined);
};
connection.subscribe(() => {
  if (connection.get() !== "up") return;
  for (const [key, h] of held) {
    h.dirty = true;
    // [lc116] the inbox claims "all read" from these: what was read before the outage does not count until it is read again
    const data = workReads.get().get(key)?.data;
    if (h.ask.t === "work.decisions" && data !== undefined) put(key, { phase: "loading", data });
  }
  queueMicrotask(pump);
});
replayHooks.push(() => sessionsHeld().map((session) => {
  if (!answered) owed++; // ws.ts sends what this returns
  return { t: "work.sub" as const, session };
}));
