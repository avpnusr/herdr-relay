// The Ideas view's client state (ideas view spec): per-session lists pushed by the server, ONE status line per session, and the five writes. Memory only (no browser storage).
// A write is PENDING until the next `ideas` push of that session, an error carrying the session's ref, `down`, or 5 s (`Not confirmed`); writes are serialised per session on the
// server, so no per-kind value is matched. Texts are DATA: normalised with the shared normaliser before they leave, rendered by the view as text nodes only.
import type { ClientMsg, ErrorCode } from "../../src/shared/protocol.ts";
import { IDEA_NOTE_MAX, IDEA_TASK_RE, IDEA_TITLE_MAX, normalizeIdeaText, type Idea, type IdeaKind, type IdeaPriority, type IdeaStatus } from "../../src/shared/ideas.ts";
import { ideasHooks, replayHooks, send, signal, type Signal } from "./store.ts";

export interface IdeasPush { session: string; items: Idea[]; doneTotal: number; skipped: number; state: "ok" | "too_large" }
export interface IdeaStatusLine { kind: "saving" | "error"; text?: string }

export const ideaLists: Signal<ReadonlyMap<string, IdeasPush>> = signal<ReadonlyMap<string, IdeasPush>>(new Map());
export const ideaStatus: Signal<ReadonlyMap<string, IdeaStatusLine>> = signal<ReadonlyMap<string, IdeaStatusLine>>(new Map());

export const SAFETY_MS = 5_000;
const NOT_CONFIRMED = "Not confirmed";
const ERROR_TEXT: Partial<Record<ErrorCode, string>> = {
  full: "The list is full. Remove some items or run herdr-ideas compact in a terminal.",
  not_found: "This session is not running any more.",
  limit: "Too many changes. Wait a moment.",
  bad_request: "That text was refused.",
};
const errorText = (code: ErrorCode): string => ERROR_TEXT[code] ?? "The list could not be saved.";

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const stopTimer = (session: string): void => { clearTimeout(timers.get(session)); timers.delete(session); };
export const ERROR_SHOWN_MS = 10_000; // an error stays through the 2 s pushes of other writers and goes after this (or at the next write)
const errTimers = new Map<string, ReturnType<typeof setTimeout>>();
const setStatus = (session: string, line: IdeaStatusLine | undefined): void => {
  clearTimeout(errTimers.get(session));
  errTimers.delete(session);
  const next = new Map(ideaStatus.get());
  if (line === undefined) next.delete(session); else next.set(session, line);
  ideaStatus.set(next);
  if (line?.kind === "error") {
    const t = setTimeout(() => { errTimers.delete(session); if (ideaStatus.get().get(session) === line) setStatus(session, undefined); }, ERROR_SHOWN_MS);
    (t as { unref?(): void }).unref?.();
    errTimers.set(session, t);
  }
};
const pending = (session: string): boolean => timers.has(session);
const fail = (session: string, text: string): void => { stopTimer(session); setStatus(session, { kind: "error", text }); };

let subscribed: string | undefined; // the session whose list this page follows (a reconnect replays it)
let activeEnv: FollowEnv | undefined;

ideasHooks.push = (m) => {
  ideaLists.set(new Map(ideaLists.get()).set(m.session, m));
  stopTimer(m.session);
  if (ideaStatus.get().get(m.session)?.kind === "saving") setStatus(m.session, undefined); // the pushed list is shown; an ERROR stays (any writer's push must not hide it)
};
ideasHooks.error = (ref, code) => {
  if (ref === "ideas") { for (const s of [...timers.keys()]) fail(s, errorText(code)); return; } // a parse failure names no session: the writes in flight did not go through
  const session = ref?.slice("ideas:".length);
  if (session !== undefined && (pending(session) || session === subscribed)) fail(session, errorText(code)); // an unrelated session's error is ignored
};
ideasHooks.down = () => { for (const s of [...timers.keys()]) fail(s, NOT_CONFIRMED); };
ideasHooks.reset = () => {
  for (const s of [...timers.keys()]) stopTimer(s);
  for (const t of errTimers.values()) clearTimeout(t);
  errTimers.clear();
  ideaLists.set(new Map());
  ideaStatus.set(new Map());
  subscribed = undefined;
  activeEnv = undefined;
};

// ---- following one session's list ----
export interface FollowEnv { visible(): boolean; listen(fn: () => void): () => void }
const docEnv: FollowEnv = {
  visible: () => document.visibilityState === "visible",
  listen: (fn) => { document.addEventListener("visibilitychange", fn); return () => document.removeEventListener("visibilitychange", fn); },
};
replayHooks.push(() => (subscribed !== undefined && activeEnv?.visible() === true ? [{ t: "ideas.sub", session: subscribed }] : []));

/** Subscribes to `session`'s list while the page is visible; the returned function unsubscribes. A hidden page costs the server nothing. */
export function followIdeas(session: string | undefined, env: FollowEnv = docEnv): () => void {
  const sync = (): void => {
    const wanted = session !== undefined && env.visible() ? session : undefined;
    if (subscribed === wanted) return;
    if (subscribed !== undefined) send({ t: "ideas.unsub", session: subscribed }); // offline: the new connection starts with none
    subscribed = wanted;
    if (wanted !== undefined) send({ t: "ideas.sub", session: wanted }); // offline: the replay hook asks again when the socket is back
  };
  activeEnv = env;
  const off = env.listen(sync);
  sync();
  return () => {
    off();
    if (subscribed !== undefined && subscribed === session) { send({ t: "ideas.unsub", session }); subscribed = undefined; }
  };
}

// ---- reading helpers ----
export const chipCounts = (items: readonly Idea[]): { open: number; doing: number } => ({
  open: items.filter((i) => i.status !== "done" && i.archived !== true).length,
  doing: items.filter((i) => i.status === "doing" && i.archived !== true).length,
});

export const ideaStateText = (state: "ok" | "too_large"): string | undefined => (state === "too_large" ? "The list is too large: run herdr-ideas compact in a terminal." : undefined);

// ---- writes ----
function write(session: string, m: ClientMsg): boolean {
  if (pending(session)) return false; // ONE write in flight per session: its own status line stays
  if (!send(m)) { setStatus(session, { kind: "error", text: "Not connected." }); return false; }
  setStatus(session, { kind: "saving" });
  const t = setTimeout(() => fail(session, NOT_CONFIRMED), SAFETY_MS);
  (t as { unref?(): void }).unref?.();
  timers.set(session, t);
  return true;
}
const refused = (session: string): false => { if (!pending(session)) setStatus(session, { kind: "error", text: "That text was refused." }); return false; };

export interface IdeaExtra { title?: string; priority?: IdeaPriority; task?: string }
/** A title as it goes on the wire: '' for blank, undefined for one the server would refuse. */
const wireTitle = (raw: string): string | undefined => (raw.trim() === "" ? "" : normalizeIdeaText(raw, IDEA_TITLE_MAX));
const wireTask = (raw: string): string | undefined => { const t = raw.trim(); return t === "" || IDEA_TASK_RE.test(t) ? t : undefined; };

export function addIdea(session: string, kind: IdeaKind, text: string, extra: IdeaExtra = {}): boolean {
  const t = normalizeIdeaText(text);
  const title = wireTitle(extra.title ?? "");
  const task = wireTask(extra.task ?? "");
  if (t === undefined || title === undefined || task === undefined) return refused(session);
  return write(session, { t: "ideas.add", session, kind, text: t, ...(title !== "" ? { title } : {}), ...(extra.priority !== undefined ? { priority: extra.priority } : {}), ...(task !== "" ? { task } : {}) });
}
export type IdeaChange = { title: string } | { priority: IdeaPriority | "" } | { task: string } | { archived: boolean };
/** ONE change per message; '' clears title, priority and task. */
export function setIdeaMeta(session: string, id: string, change: IdeaChange): boolean {
  let c: IdeaChange = change;
  if ("title" in change) { const title = wireTitle(change.title); if (title === undefined) return refused(session); c = { title }; }
  if ("task" in change) { const task = wireTask(change.task); if (task === undefined) return refused(session); c = { task }; }
  return write(session, { t: "ideas.set", session, id, ...c });
}
export function setIdeaStatus(session: string, id: string, status: IdeaStatus, note?: string): boolean {
  if (note === undefined) return write(session, { t: "ideas.set", session, id, status });
  const n = note === "" ? "" : normalizeIdeaText(note, IDEA_NOTE_MAX);
  return n === undefined ? refused(session) : write(session, { t: "ideas.set", session, id, status, note: n });
}
/** '' clears the note. */
export function setIdeaNote(session: string, id: string, note: string): boolean {
  const n = note === "" ? "" : normalizeIdeaText(note, IDEA_NOTE_MAX);
  return n === undefined ? refused(session) : write(session, { t: "ideas.set", session, id, note: n });
}
export function setIdeaText(session: string, id: string, text: string): boolean {
  const t = normalizeIdeaText(text);
  return t === undefined ? refused(session) : write(session, { t: "ideas.set", session, id, text: t });
}
export const dropIdea = (session: string, id: string): boolean => write(session, { t: "ideas.drop", session, id });
