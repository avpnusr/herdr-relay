// The "last message of the agent" [lc61, lc62 C1]: a bounded Map keyed by session+pane (the reply dialog and the room read it). The dialog asks when it opens and once more
// when the pane turns idle/done; the text is the agent's private output: memory only, dropped on logout. Nothing here ever reaches the page banner.
import { ageText } from "./age.ts";
import type { AgentStatus, ErrorCode } from "../../src/shared/protocol.ts";
import { containersStatus, isContainerSession } from "./containers.ts";
import { fenceAtCut, fenceLine, openFenceAfter, type Fence } from "./md.ts";
import { defaultView } from "./scrollhistory.ts";
import { lastMessageHooks, send, signal, trees } from "./store.ts";

export interface LastMessage { key: string; status: "loading" | "ok" | "none"; text: string; truncated: boolean; at?: number }

export const LAST_MESSAGES_MAX = 8;
/** Always replaced by a NEW Map (so useSignal re-renders), never mutated in place. */
export const lastMessages = signal<ReadonlyMap<string, LastMessage>>(new Map());

export const lastMessageKey = (session: string, pane: string): string => `${session}\u0000${pane}`;
const keyOf = lastMessageKey;
export const lastMessageOf = (m: ReadonlyMap<string, LastMessage>, session: string, pane: string): LastMessage | undefined => m.get(keyOf(session, pane));

/** Sets one entry; a 9th NEW key evicts the oldest inserted one (a re-set of an existing key keeps its position). */
function put(e: LastMessage): void {
  const next = new Map(lastMessages.get());
  next.set(e.key, e);
  if (next.size > LAST_MESSAGES_MAX) next.delete(next.keys().next().value as string);
  lastMessages.set(next);
}
export function clearLastMessage(session: string, pane: string): void {
  const key = keyOf(session, pane);
  if (!lastMessages.get().has(key)) return;
  const next = new Map(lastMessages.get());
  next.delete(key);
  lastMessages.set(next);
}
export const clearAllLastMessages = (): void => { users.clear(); if (lastMessages.get().size > 0) lastMessages.set(new Map()); };

/** Asks for the pane's last message. Only for a pi pane of a host session with a known instance (anything else would earn a bare bad_request); otherwise nothing is sent or set. */
export function askLastMessage(session: string, pane: string): void {
  const tree = trees.get().get(session);
  const agent = tree?.panes[pane]?.agent;
  if (tree === undefined || tree.instance === "" || defaultView(agent, isContainerSession(containersStatus.get(), session)) !== "conversation") return;
  const key = keyOf(session, pane);
  const keep = lastMessages.get().get(key)?.status === "ok"; // a re-ask must not flicker
  if (!keep) put({ key, status: "loading", text: "", truncated: false });
  if (!send({ t: "pane.lastmessage", session, pane, instance: tree.instance }) && !keep) put({ key, status: "none", text: "", truncated: false });
}

/** Counted users of one key [lc62 X2]: the hero, the drawer and the phone chat may show the same pane. The first (or any user of an unanswered key) asks; a user of an answered key reuses it;
 *  the LAST release clears. The disposer counts once. (The terminals' Reply dialog keeps ask/clear: it never runs with the room.) */
const users = new Map<string, number>();
export function holdLastMessage(session: string, pane: string): () => void {
  const key = keyOf(session, pane);
  const before = users.get(key) ?? 0;
  users.set(key, before + 1);
  if (before === 0 || lastMessages.get().get(key)?.status !== "ok") askLastMessage(session, pane);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (users.get(key) ?? 0) - 1;
    if (n > 0) { users.set(key, n); return; }
    users.delete(key);
    clearLastMessage(session, pane);
  };
}

const isCalm = (s: AgentStatus | undefined): boolean => s === "idle" || s === "done";
/** One re-ask when a pane that was busy (or blocked) becomes idle/done, at least 1.5 s after the first ask (the server's cooldown per pane is 1 s; the rest is margin for a delayed first frame). */
export const shouldReask = (prev: AgentStatus | undefined, next: AgentStatus | undefined, firstAskAt: number, now: number): boolean =>
  prev !== undefined && !isCalm(prev) && isCalm(next) && now - firstAskAt >= 1500;

const MAX_LINES = 5;
const MAX_UNITS = 400;
/**
 * The END of the message: the last 5 lines, leading lines dropped while the text is over 400 UTF-16 units, one line over 400 keeps its last 400 (never starting on a lone low
 * surrogate). `…` leads when the preview cut anything or the server did (`truncated`). `cut` = this preview cut something; `fits` = nothing was cut anywhere (no toggle).
 * `fence` = the code fence the kept text begins INSIDE of (the cut fell in a block), or undefined: markdown views repeat it after the marker so the block's closing fence does not open a new one.
 */
export function preview(text: string, truncated: boolean): { text: string; cut: boolean; fits: boolean; fence?: Fence } {
  const all = text.trimEnd().split("\n");
  let lines = all;
  let cut = false;
  if (lines.length > MAX_LINES) { lines = lines.slice(-MAX_LINES); cut = true; }
  while (lines.length > 1 && lines.join("\n").length > MAX_UNITS) { lines.shift(); cut = true; }
  let out = lines.join("\n");
  if (out.length > MAX_UNITS) {
    let from = out.length - MAX_UNITS;
    const c = out.charCodeAt(from);
    if (c >= 0xdc00 && c <= 0xdfff) from++;
    out = out.slice(from);
    cut = true;
  }
  const fence = cut || truncated ? openFenceAfter(all.slice(0, all.length - lines.length), truncated ? fenceAtCut(all) : undefined) : undefined; // a server cut leaves the real head unknown: its parity decides
  return { text: cut || truncated ? `…${out}` : out, cut, fits: !cut && !truncated, ...(fence !== undefined ? { fence } : {}) };
}

/** What the dialog shows for an entry: the collapsed `text`, whether it `fits` (no toggle) and the `full` text (led by `…` when the server cut its start). */
export function viewOf(e: LastMessage): { text: string; fits: boolean; full: string } {
  const p = preview(e.text, e.truncated);
  // the cut marker is a line of its own: glued to the text it would swallow a block mark (`>`, `-`, `#`, a fence) when the views render markdown
  const lead = (f: Fence | undefined): string => (f === undefined ? "" : `${fenceLine(f)}\n`); // the cut fell inside a code block: reopen it, else its closing fence would open a new block
  const full = e.truncated ? `…\n\n${lead(fenceAtCut(e.text.split("\n")))}${e.text}` : e.text;
  return { text: p.cut || e.truncated ? `…\n\n${lead(p.fence)}${p.text.slice(1)}` : p.text, fits: p.fits, full };
}

/** "just now" / "N min ago" / "N h ago" / "N days ago" from the entry's own time `at` (host clock) and `now` (nowMs()); undefined when `at` is missing or more than 60 s ahead. */
export function ageLabel(at: number | undefined, now: number): string | undefined {
  if (at === undefined || !Number.isFinite(at)) return undefined;
  const d = now - at;
  if (d < -60_000) return undefined;
  if (d < 60_000) return "just now";
  const min = Math.floor(d / 60_000);
  return min < 60 ? `${min} min ago` : min < 1440 ? `${Math.floor(min / 60)} h ago` : `${ageText(d)} ago`;
}

const refKey = (ref: string): string | undefined => {
  const rest = ref.slice("lastmessage:".length);
  const slash = rest.indexOf("/"); // session names contain no "/"
  return slash > 0 && slash < rest.length - 1 ? keyOf(rest.slice(0, slash), rest.slice(slash + 1)) : undefined;
};
/** Errors, an empty answer and a dropped connection only end a wait (loading -> none) of the given keys (all when none given); they never clear a message that is shown. */
const toNone = (only?: string): void => {
  const cur = lastMessages.get();
  const next = new Map(cur);
  for (const [k, e] of cur) if (e.status === "loading" && (only === undefined || only === k)) next.set(k, { ...e, status: "none" });
  if ([...cur].some(([k, e]) => next.get(k) !== e)) lastMessages.set(next);
};

lastMessageHooks.answer = (m) => {
  const key = keyOf(m.session, m.pane);
  const e = lastMessages.get().get(key);
  if (e === undefined) return; // a late answer for a cleared entry never shows (an ok answer may still replace a `none`, as in lc61)
  if (m.text === "") { toNone(key); return; }
  put({ key, status: "ok", text: m.text, truncated: m.truncated, ...(m.at !== undefined ? { at: m.at } : {}) });
};
lastMessageHooks.error = (ref: string, _code: ErrorCode) => {
  if (ref === "lastmessage") { toNone(); return; } // the bare ref (malformed frame) has no key: it ends every wait
  const key = refKey(ref);
  if (key !== undefined) toNone(key);
};
lastMessageHooks.down = () => toNone();
lastMessageHooks.reset = clearAllLastMessages;
