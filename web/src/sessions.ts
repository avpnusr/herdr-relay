import type { SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { isLeadPane } from "../../src/shared/push.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { Progress } from "./store.ts";

const STATE_RANK: Record<SessionState, number> = { running: 0, disconnected: 1, incompatible: 2, stopped: 3 };

const byName = (a: SessionSummary, b: SessionSummary): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The sidebar order. With the owner's `order` (session names, [] = automatic) it wins completely: the listed sessions by their position (blocked counts and states do not matter),
 * the unlisted ones after them sorted by name, names that are not listed are ignored. Without an order: blocked agents first (most blocked on top), then running before the rest,
 * then by name. Returns a new array.
 */
export function sortSessions(list: SessionSummary[], order: readonly string[]): SessionSummary[] {
  if (order.length === 0) {
    return [...list].sort((a, b) => b.counts.blocked - a.counts.blocked || STATE_RANK[a.state] - STATE_RANK[b.state] || byName(a, b));
  }
  const at = new Map<string, number>();
  order.forEach((n, i) => { if (!at.has(n)) at.set(n, i); }); // a duplicate (defensive): the first wins
  const listed = list.filter((s) => at.has(s.name)).sort((a, b) => at.get(a.name)! - at.get(b.name)!);
  return [...listed, ...list.filter((s) => !at.has(s.name)).sort(byName)];
}

/** The stop button is enabled only when the user typed the exact session name. */
export const canConfirm = (name: string, typed: string): boolean => name !== "" && typed === name;

export const canStart = (s: SessionSummary): boolean => s.state === "stopped";
/** Never a running session, never herdr's default one. */
export const canDelete = (s: SessionSummary): boolean => s.state === "stopped" && s.default !== true;

const DIRS_MAX = 3;
const DIR_CHARS = 160;
/** The distinct working directories the session's panes recorded [lc89], the lead's first. An agent controls its cwd: cleaned, and cut from the front (the end names the project). */
export function projectDirs(tree: SessionTree | undefined): { dirs: string[]; more: number } {
  const panes = Object.values(tree?.panes ?? {}).sort((a, b) => Number(isLeadPane(b)) - Number(isLeadPane(a)));
  const all = [...new Set(panes.map((p) => sanitizeLabel(p.cwd, Infinity)).filter((d) => d !== ""))];
  return { dirs: all.slice(0, DIRS_MAX).map((d) => (d.length > DIR_CHARS ? `…${d.slice(-DIR_CHARS).replace(/^[\uDC00-\uDFFF]/, "")}` : d)), more: Math.max(0, all.length - DIRS_MAX) };
}

/** Client-side rows for operations in flight whose session is not in the list yet (non-links: never a route). */
export const pendingRows = (p: ReadonlyMap<string, Progress>, list: SessionSummary[]): { name: string; step: Exclude<Progress["step"], "failed"> }[] =>
  [...p].flatMap(([name, e]) => (e.step !== "failed" && !list.some((s) => s.name === name) ? [{ name, step: e.step }] : [])).sort((a, b) => (a.name < b.name ? -1 : 1));

export const failedProgress = (p: ReadonlyMap<string, Progress>): [string, Progress][] => [...p].filter(([, e]) => e.step === "failed");
