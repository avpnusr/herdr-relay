// The reply box's client state (reply box spec "Client"): ONE composer slot (the dialog), a per-pane draft map and the state of the one prompt in flight.
// Memory only: no browser storage of any kind; everything is cleared in resetOnLogout. The prompt text lives here and goes out in exactly one message (`pane.prompt`);
// it is never logged, never put in an error and never resent by itself: every doubt about delivery ends in `unconfirmed`, and only the next tap sends again.
import { speaksWork } from "./work/workclient.ts";
import type { AttachLine } from "./attach.ts";
import type { AgentStatus } from "../../src/shared/protocol.ts";
import { answersIn } from "../../src/shared/askanswer.ts";
import { normalizePrompt, promptAllowed, promptRef } from "../../src/shared/prompt.ts";
import { pokeQueue } from "./queueview.ts";
import { paneKey } from "./panes.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { renameField } from "./tabrename.ts";
import { promptHooks, send, signal, trees, type Signal } from "./store.ts";
import { noteSent, resetEchoes } from "./sentecho.ts";

export type ComposerStatus = "idle" | "sending" | "sent" | "failed" | "unconfirmed";
/** `key` = the paneKey of the prompt this state belongs to (the dialog of another pane must not show it). */
/** `source: "chip"` + `chip` (the sent text): the state of a quick-reply tap, which is a flight of its own (it never touches a draft). */
export interface ComposerState { status: ComposerStatus; reason?: string; key?: string; source?: "chip"; chip?: string; named?: boolean /* on `sent`: the message named a question */ }

export const PROMPT_TIMEOUT_MS = 15_000;
export const UNCONFIRMED_TEXT = "Not confirmed: it may have been delivered. Check the pane before you send it again.";
export const UNBOUND_NOTE = "The pane changed, not sent";
export const REBOUND_NOTE = "The pane changed since you wrote this: check the text";

export const composerSlot: Signal<{ session: string; pane: string } | undefined> = signal(undefined);
export const composerState: Signal<ComposerState> = signal<ComposerState>({ status: "idle" });
/** Bumps whenever a draft changes (text, binding, removal): the dialog re-reads `draftOf`. */
export const draftVersion: Signal<number> = signal(0);

/** `rebound`: the owner reopened an unbound draft and it was bound to the pane as it is now; the dialog asks for a re-read until the next edit. */
interface Draft { text: string; bound?: { instance: string; gen: string }; unbound: boolean; rebound?: boolean; note?: string }
const drafts = new Map<string, Draft>();
const bump = (): void => draftVersion.set(draftVersion.get() + 1);

/** The prompt in flight or the last one (kept after `unconfirmed` so a late result can still be matched). */
let flight: { session: string; pane: string; text: string; source?: "chip" } | undefined;
/** The chip fields of a state that belongs to a chip flight. */
const chipOf = (f: { text: string; source?: "chip" }): Pick<ComposerState, "source" | "chip"> => (f.source === "chip" ? { source: "chip", chip: f.text } : {});
export const chipUnconfirmed = (text: string): string => `Not confirmed: "${text}" may have been delivered. Check the pane before you tap it again.`;
let timer: ReturnType<typeof setTimeout> | undefined;
const stopTimer = (): void => { clearTimeout(timer); timer = undefined; };

/** What the current tree says about a pane: its instance and generation, or undefined when it is not (or not yet verifiably) an agent pane. */
function current(session: string, pane: string): { instance: string; gen: string; status: AgentStatus; agent?: string } | undefined {
  const t = trees.get().get(session);
  const n = t?.panes[pane];
  if (t === undefined || t.instance === "" || n === undefined || n.status === undefined || n.gen === undefined) return undefined;
  return { instance: t.instance, gen: n.gen, status: n.status, ...(typeof n.agent === "string" ? { agent: n.agent } : {}) };
}

// A draft is unbound (sticky) when its pane's instance or gen changed, the pane is gone or it is no longer an agent. Status flips never unbind; text is never deleted.
// A session whose tree is absent (not followed) says nothing: no unbinding on missing data.
trees.subscribe(() => {
  let changed = false;
  for (const [key, d] of drafts) {
    if (d.unbound || d.bound === undefined) continue;
    const i = key.indexOf("/");
    const t = trees.get().get(key.slice(0, i));
    if (t === undefined || t.instance === "") continue;
    const n = t.panes[key.slice(i + 1)];
    if (t.instance !== d.bound.instance || n === undefined || n.status === undefined || n.gen !== d.bound.gen) { d.unbound = true; delete d.rebound; changed = true; }
  }
  if (changed) bump();
});

/** Opens THE dialog on a pane (a replaced slot keeps the other pane's draft). An unbound draft of a present agent pane is rebound: the owner acted on the pane on screen. */
export function openComposer(session: string, pane: string): void {
  const key = paneKey(session, pane);
  const now = current(session, pane);
  const d = drafts.get(key);
  if (d === undefined) drafts.set(key, { text: "", ...(now ? { bound: { instance: now.instance, gen: now.gen } } : {}), unbound: now === undefined });
  else if (d.unbound && now !== undefined) { d.bound = { instance: now.instance, gen: now.gen }; d.unbound = false; d.rebound = true; } // the text may refer to the old pane: a note until the next edit
  const cur = composerState.get();
  if (cur.status === "sent" || cur.status === "failed") composerState.set({ status: "idle" }); // a finished attempt is not shown again (sending and unconfirmed stay until resolved)
  else if (cur.status === "unconfirmed" && cur.source === "chip" && cur.key === key) composerState.set({ status: "idle" }); // reopening after "Check the pane" acknowledges a chip's doubt (a draft's stays: its Send again is the explicit way out)
  composerSlot.set({ session, pane });
  bump();
}

export const closeComposer = (): void => composerSlot.set(undefined);
export function closeComposerFor(session: string, pane: string): void {
  const s = composerSlot.get();
  if (s !== undefined && s.session === session && s.pane === pane) composerSlot.set(undefined);
}

export function draftOf(session: string, pane: string): { text: string; unbound: boolean; rebound?: true; note?: string } {
  const d = drafts.get(paneKey(session, pane));
  return d === undefined ? { text: "", unbound: false } : { text: d.text, unbound: d.unbound, ...(d.rebound ? { rebound: true as const } : {}), ...(d.note !== undefined ? { note: d.note } : {}) };
}

/** Whether any pane has unsent text, shown or not: drafts live in memory only, a reload would lose them [lc77]. */
export const hasDraft = (): boolean => [...drafts].some(([key, d]) => {
  if (d.text.trim() === "") return false;
  const i = key.indexOf("/");
  const t = trees.get().get(key.slice(0, i));
  return t === undefined || t.instance === "" || t.panes[key.slice(i + 1)] !== undefined; // a pane that is gone has no reply box left to send or clear it
});

export function setDraft(session: string, pane: string, text: string): void {
  const key = paneKey(session, pane);
  const d = drafts.get(key);
  if (d !== undefined) { d.text = text; delete d.rebound; if (text.trim() === "") delete d.note; bump(); return; } // an edit means the owner re-read it; a note goes with the text it is about
  const now = current(session, pane);
  drafts.set(key, { text, ...(now ? { bound: { instance: now.instance, gen: now.gen } } : {}), unbound: now === undefined });
  bump();
}

/** [lc115] The draft became an assignment: it goes only if it is still that very text, and with it its note; an old refusal of it goes too. */
export function clearDraftIf(session: string, pane: string, text: string): boolean {
  const key = paneKey(session, pane);
  if (drafts.get(key)?.text !== text) return false;
  drafts.delete(key);
  const st = composerState.get();
  if (st.key === key && (st.status === "idle" || st.status === "failed")) composerState.set({ status: "idle" });
  bump();
  return true;
}

/** [lc115] A line under the pane's composer about this draft. It is kept with the draft, so no prompt to any pane can drop or replace it, and it goes when the text does. */
export function noteDraft(session: string, pane: string, note: string): void {
  const d = drafts.get(paneKey(session, pane));
  if (d === undefined || d.text.trim() === "") return;
  d.note = note;
  bump();
}

const MAYBE_SENT = "This text may already have been sent. Check the conversation first.";

/** [lc116] One flight client-wide: a prompt to another pane drops a draft's doubt with its flight, so the warning moves to that draft first. Call it before `flight` is replaced. */
function keepDoubt(next: string): void {
  if (composerState.get().status !== "unconfirmed" || flight === undefined || flight.source === "chip") return;
  if (paneKey(flight.session, flight.pane) !== next) noteDraft(flight.session, flight.pane, MAYBE_SENT);
}

/** [lc115] May this draft be turned into an assignment? `mine` is the composer state of its pane. A chip's flight is not the draft's. */
export function draftAssignBlock(text: string, picture: AttachLine | undefined, mine: ComposerState): { off: boolean; why?: string } {
  const flight = mine.source === "chip" ? "idle" : mine.status;
  if (flight === "sending") return { off: true };
  if (flight === "unconfirmed") return { off: true, why: MAYBE_SENT };
  // an assignment closes no question: the answer would sit inside a task. The server's own parser, per line; the `x` stands for an answer still to be typed
  if (text.split("\n").some((l) => answersIn(`${l} x`).length > 0)) return { off: true, why: "This draft answers a question. Send it first, or take the answer line out." };
  if (picture !== undefined && picture.kind !== "added" && picture.kind !== "error") return { off: true, why: "Wait until the picture is added." };
  return { off: text.trim() === "" };
}

/** A quick reply put into a draft [lc74 T9a]: on a new line after what is written, nothing is sent. */
export const appendDraft = (draft: string, text: string): string => (draft === "" ? text : `${draft.replace(/\n+$/, "")}\n${text}`);

/** Why Send is disabled for a pane's status (undefined = allowed). */
export function promptBlock(status: AgentStatus | undefined, agent?: string): string | undefined {
  if (promptAllowed(status, agent)) return undefined; // the ONE gate (shared with the server): idle/done, and a working pi agent; the terminals' Reply dialog passes no agent kind, so a working pane stays refused there
  switch (status) {
    case "blocked": return "Blocked: answer in the terminal (Take control).";
    case "working": return "The agent is working. Wait until it is waiting for you.";
    case "unknown": return "The agent's state is unknown. Try again when it shows idle or done.";
    case undefined: return "This pane has no agent.";
    default: return "The agent is not waiting for a prompt.";
  }
}

const REASONS: Record<string, string> = {
  blocked: "The agent is blocked. Answer in the terminal.",
  not_found: "The pane changed, not sent.",
  limit: "Too many prompts. Wait a moment.",
  busy: "Not sent: this agent is being removed from the team. Your text is kept.",
  bad_request: "Refused: empty, too long or the agent is not waiting.",
  failed: "Herdr could not take it. Not sent.",
  draft: "The terminal has unsent text or an open dialog. Not sent. Finish it in the terminal first.",
};

const unconfirm = (): void => {
  stopTimer();
  composerState.set({ status: "unconfirmed", reason: flight?.source === "chip" ? chipUnconfirmed(flight.text) : UNCONFIRMED_TEXT, ...(flight ? { key: paneKey(flight.session, flight.pane), ...chipOf(flight) } : {}) });
};

/** "Answer to <ask id>: ..." carries the id, so the server can record the decision [lc98-f1w]. */
const askOf = (text: string): { ask?: string } => {
  const id = speaksWork() ? /(?:^|\n)Answer to ([0-9a-f]{8}): \S/.exec(text)?.[1] : undefined;
  return id === undefined ? {} : { ask: id };
};

/** The tap on Send. The state is `sending` BEFORE the message goes out; one prompt in flight client-wide. */
export function sendPrompt(session: string, pane: string): void {
  const st = composerState.get();
  if (st.status === "sending") return;
  const key = paneKey(session, pane);
  // a chip of this pane in doubt: sending now would replace the flight, and the chip's late result would then be taken as the draft's (the draft deleted, "Sent" shown for another text).
  // Reopening the dialog clears a chip's doubt; a DRAFT's own doubt keeps its `Send again`.
  if (st.status === "unconfirmed" && st.source === "chip" && st.key === key) return;
  const d = drafts.get(key);
  if (d === undefined || d.unbound || d.bound === undefined) return;
  const now = current(session, pane);
  if (now === undefined || now.instance !== d.bound.instance || now.gen !== d.bound.gen) { d.unbound = true; delete d.rebound; bump(); return; } // the pane changed since the draft was bound
  if (promptBlock(now.status, now.agent) !== undefined || !normalizePrompt(d.text).ok) return;
  stopTimer();
  keepDoubt(key);
  flight = { session, pane, text: d.text };
  composerState.set({ status: "sending", key });
  if (!send({ t: "pane.prompt", session, pane, instance: now.instance, gen: now.gen, text: d.text, ...askOf(d.text) })) { // the raw draft: the server normalises with the same module
    flight = undefined;
    composerState.set({ status: "failed", reason: "Not connected", key });
    return;
  }
  timer = setTimeout(() => { timer = undefined; if (composerState.get().status === "sending") unconfirm(); }, PROMPT_TIMEOUT_MS);
  (timer as { unref?(): void }).unref?.();
}

/**
 * The tap on a quick-reply chip (a flight SEPARATE from the draft's): it needs no bound draft and never creates, reads, compares or clears one. Nothing while a prompt is in flight, when the
 * pane is no real agent pane, when the status does not allow a prompt, or when the text is no valid prompt. The state is `sending` BEFORE the message goes out; `text` is sent byte for byte
 * (it is the stored, already normalised reply); nothing is ever resent by itself.
 */
export function sendQuick(session: string, pane: string, text: string): void {
  const st = composerState.get();
  if (st.status === "sending") return;
  // an unconfirmed prompt of this pane (draft or chip) must be resolved first: a chip would replace the flight, and the late result of the old prompt would then be shown as `Sent: <this chip>`
  if (st.status === "unconfirmed" && st.key === paneKey(session, pane)) return;
  if (!settingsLoaded.get()) return; // the owner's list is unknown until the first `settings` push: the starters must never be tappable (a deleted reply could come back)
  const now = current(session, pane);
  if (now === undefined || promptBlock(now.status, now.agent) !== undefined || !normalizePrompt(text).ok) return;
  stopTimer();
  const key = paneKey(session, pane);
  keepDoubt(key);
  flight = { session, pane, text, source: "chip" };
  composerState.set({ status: "sending", key, source: "chip", chip: text });
  if (!send({ t: "pane.prompt", session, pane, instance: now.instance, gen: now.gen, text, ...askOf(text) })) {
    flight = undefined;
    composerState.set({ status: "failed", reason: "Not connected", key });
    return;
  }
  timer = setTimeout(() => { timer = undefined; if (composerState.get().status === "sending") unconfirm(); }, PROMPT_TIMEOUT_MS);
  (timer as { unref?(): void }).unref?.();
}

/** The terminal never takes the keyboard while the reply dialog or the tab rename field is open. */
export const terminalMayFocus = (): boolean => composerSlot.get() === undefined && renameField.get() === undefined;
export const sendLabel = (s: ComposerStatus): string => (s === "unconfirmed" ? "Send again" : s === "sending" ? "Sending…" : "Send");

export function resetComposer(): void {
  stopTimer();
  drafts.clear();
  flight = undefined;
  composerSlot.set(undefined);
  composerState.set({ status: "idle" });
  resetEchoes();
  bump();
}

/** The server delivered it (also a result that arrives after `unconfirmed`): the draft goes only if it was not edited meanwhile. */
function delivered(): void {
  const f = flight;
  if (f === undefined) return;
  stopTimer();
  const key = paneKey(f.session, f.pane);
  noteSent(f.session, f.pane, f.text, current(f.session, f.pane)?.status === "working");
  pokeQueue(); // it may have answered a question [lc113-a3fix]: the server recorded that before it answered
  const named: { named?: true } = answersIn(f.text).length > 0 ? { named: true } : {};
  if (f.source === "chip") { composerState.set({ status: "sent", key, ...chipOf(f), ...named }); return; } // a chip never touches the draft: not compared, not cleared
  const d = drafts.get(key);
  if (d === undefined || d.text === f.text) {
    drafts.delete(key);
    composerState.set({ status: "sent", key, ...named });
  } else {
    composerState.set({ status: "idle", reason: "Sent; your newer edit is kept", key });
  }
  bump();
}

promptHooks.result = (m) => {
  const st = composerState.get().status;
  if (flight === undefined || (st !== "sending" && st !== "unconfirmed")) return;
  if (m.session === flight.session && m.pane === flight.pane) delivered();
};
promptHooks.error = (ref, code) => {
  const f = flight;
  if (f === undefined || composerState.get().status !== "sending") return; // nothing in flight, or `unconfirmed` already: a late error says nothing new
  if (ref === "prompt") { stopTimer(); composerState.set({ status: "failed", reason: "The request was refused. Not sent.", key: paneKey(f.session, f.pane), ...chipOf(f) }); return; } // malformed: never delivered
  if (ref !== promptRef(f.session, f.pane)) return; // another pane's refusal is not ours
  if (code === "unconfirmed") { unconfirm(); return; }
  stopTimer();
  composerState.set({ status: "failed", reason: REASONS[code] ?? REASONS.failed, key: paneKey(f.session, f.pane), ...chipOf(f) });
};
promptHooks.down = () => { if (composerState.get().status === "sending") unconfirm(); }; // the answer can no longer arrive: it may or may not have been delivered
promptHooks.reset = resetComposer;

/**
 * The key repeat of the `r` that opened the dialog: the dialog focuses its textarea at once, so holding `r` would type r's into it (the first keydown was prevented, the repeats target the
 * textarea). While the draft is still empty a repeated plain `r` is swallowed; once something is typed, or for a fresh press, `r` types normally.
 */
export const swallowOpenRepeat = (e: { key: string; repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, draft: string): boolean =>
  e.repeat && e.key === "r" && !e.ctrlKey && !e.metaKey && !e.altKey && draft === "";
