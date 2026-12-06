// "Needs you": panes whose agent is blocked, plus panes that turned done recently. A pure filter over the trees the client already has.
import type { PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { paneKey } from "./panes.ts";

/** How long a finished pane stays in the list (a builder call, spec "Left to the builder"). */
export const DONE_WINDOW_MS = 10 * 60_000;

export interface AttentionItem { session: string; pane: PaneNode }
export interface AttentionOpts { doneWindowMs: number; now: number; doneSince: ReadonlyMap<string, number> }


/**
 * Tracks when each pane turned `done`: only a seen transition counts. A pane first seen as `done` (it finished before this
 * browser looked) gets 0 = long ago, so opening the app never lists old finished work. Entries of panes that left `done` or vanished go.
 */
export function updateDoneSince(trees: readonly SessionTree[], prev: ReadonlyMap<string, number>, seen: ReadonlySet<string>, now: number): Map<string, number> {
  const next = new Map<string, number>();
  for (const t of trees) {
    for (const p of Object.values(t.panes)) {
      if (p.status !== "done") continue;
      const key = paneKey(t.name, p.paneId);
      next.set(key, prev.get(key) ?? (seen.has(key) ? now : 0));
    }
  }
  return next;
}

export function attentionItems(trees: readonly SessionTree[], opts: AttentionOpts): AttentionItem[] {
  const blocked: AttentionItem[] = [];
  const done: { item: AttentionItem; since: number }[] = [];
  for (const t of trees) {
    for (const pane of Object.values(t.panes)) {
      if (pane.status === "blocked") blocked.push({ session: t.name, pane });
      else if (pane.status === "done") {
        const since = opts.doneSince.get(paneKey(t.name, pane.paneId));
        if (since !== undefined && opts.now - since <= opts.doneWindowMs) done.push({ item: { session: t.name, pane }, since });
      }
    }
  }
  const byName = (a: AttentionItem, b: AttentionItem) =>
    a.session.localeCompare(b.session) || a.pane.paneId.localeCompare(b.pane.paneId, undefined, { numeric: true });
  blocked.sort(byName);
  done.sort((a, b) => b.since - a.since || byName(a.item, b.item)); // newest finished first
  return [...blocked, ...done.map((d) => d.item)];
}
