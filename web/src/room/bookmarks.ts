// Bookmarked messages [lc85 D3]: per device, per session, at most 50. A mark is pane + row key + time and NO text: the conversation is the agent's private output and stays in memory only.
// Blocked or full storage keeps the marks for this page.
import { browserStore } from "../sidebarwidth.ts";
import { signal, type Signal } from "../store.ts";

export interface Mark { pane: string; key: string; at: number }
export const MARKS_MAX = 50;
export const marksKey = (session: string): string => `hw.marks.${session}`;

/** Bumped by every change: a view that shows marks reads it with useSignal. */
export const marksVersion: Signal<number> = signal(0);
const held = new Map<string, Mark[]>();

const isMark = (m: unknown): m is Mark => typeof m === "object" && m !== null && typeof (m as Mark).pane === "string" && typeof (m as Mark).key === "string" && Number.isFinite((m as Mark).at);

export function readMarks(session: string): Mark[] {
  let list = held.get(session);
  if (list !== undefined) return list;
  list = [];
  try {
    const raw: unknown = JSON.parse(browserStore().getItem(marksKey(session)) ?? "[]");
    if (Array.isArray(raw)) list = raw.filter(isMark).slice(-MARKS_MAX).map(({ pane, key, at }) => ({ pane, key, at }));
  } catch { /* blocked or broken: no marks */ }
  held.set(session, list);
  return list;
}

/** Adds the mark, or removes it when it is there. True when it is there now. */
export function toggleMark(session: string, { pane, key, at }: Mark): boolean {
  const list = readMarks(session);
  const rest = list.filter((m) => m.pane !== pane || m.key !== key);
  const added = rest.length === list.length;
  const next = added ? [...rest, { pane, key, at }].slice(-MARKS_MAX) : rest;
  held.set(session, next);
  try { browserStore().setItem(marksKey(session), JSON.stringify(next)); } catch { /* full or blocked: kept for this page */ }
  marksVersion.set(marksVersion.get() + 1);
  return added;
}
