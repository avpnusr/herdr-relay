// lc74: the "you just sent this" echo bubble (memory only; dropped on logout).
import { normalizePrompt } from "../../src/shared/prompt.ts";
import type { ThreadEntry } from "../../src/shared/teamfeed.ts";
import { signal } from "./store.ts";
import { threadOf, threads } from "./threadstore.ts";

export interface Echo { text: string; sentAt: number; afterAt: number; queued: boolean }

export const ECHO_TTL_MS = 600_000;
export const echoVersion = signal(0);
const bump = (): void => echoVersion.set(echoVersion.get() + 1);

const echoes = new Map<string, Echo[]>();
const keyOf = (session: string, pane: string): string => `${session}\u0000${pane}`;
const norm = (s: string): string => {
  const n = normalizePrompt(s);
  return n.ok ? n.text : s;
};

/** Records one sent prompt; afterAt is the at of the pane's last held thread entry, or now - 30 s when none (an old identical entry must not hide it at once). */
export function noteSent(session: string, pane: string, text: string, queued: boolean, now = Date.now()): void {
  if (text.startsWith("/")) return; // a pi command produces no matching `you` entry
  const entries = threadOf(threads.get(), session, pane)?.entries ?? [];
  const afterAt = entries.length > 0 ? entries[entries.length - 1].at : now - 30_000;
  const key = keyOf(session, pane);
  const list = echoes.get(key) ?? [];
  list.push({ text, sentAt: now, afterAt, queued });
  echoes.set(key, list);
  bump();
}

/** The echoes still visible: not expired, and not yet answered by a later `you` entry of the thread. Pure. */
export function echoesFor(session: string, pane: string, entries: readonly ThreadEntry[], now = Date.now()): Echo[] {
  const remaining = (echoes.get(keyOf(session, pane)) ?? []).filter((e) => now - e.sentAt <= ECHO_TTL_MS);
  for (const en of entries) {
    if (en.k !== "you") continue;
    const enText = norm(en.text);
    const i = remaining.findIndex((e) => en.at > e.afterAt && (en.truncated === true ? norm(e.text).startsWith(enText) : norm(e.text) === enText));
    if (i !== -1) remaining.splice(i, 1);
  }
  return remaining;
}

export function resetEchoes(): void {
  echoes.clear();
  bump();
}
