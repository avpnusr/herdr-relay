// "Needs you": panes whose agent is blocked, plus panes that turned done recently. A pure filter over the trees the client already has;
// the times are the server's (`PaneNode.since`), so a reload or a second browser shows the same list.
import type { PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { ageOf } from "./age.ts";

/** How long a finished pane stays in the list (a builder call, spec "Left to the builder"). */
export const DONE_WINDOW_MS = 10 * 60_000;

export interface AttentionItem { session: string; pane: PaneNode }
export interface AttentionOpts { doneWindowMs: number; now: number }

export function attentionItems(trees: readonly SessionTree[], opts: AttentionOpts): AttentionItem[] {
  const blocked: AttentionItem[] = [];
  const done: { item: AttentionItem; since: number }[] = [];
  for (const t of trees) {
    for (const pane of Object.values(t.panes)) {
      if (pane.status === "blocked") blocked.push({ session: t.name, pane });
      else if (pane.status === "done") {
        const age = ageOf(pane, opts.now); // no valid `since` (an old server, a garbage value): not listed, like a pane that finished long ago
        if (age !== undefined && age <= opts.doneWindowMs) done.push({ item: { session: t.name, pane }, since: pane.since! }); // the age is clamped at 0 on a stale tick (two fresh finishes tie): order by the stamp itself
      }
    }
  }
  const byName = (a: AttentionItem, b: AttentionItem) =>
    a.session.localeCompare(b.session) || a.pane.paneId.localeCompare(b.pane.paneId, undefined, { numeric: true });
  blocked.sort(byName);
  done.sort((a, b) => b.since - a.since || byName(a.item, b.item)); // newest finished first
  return [...blocked, ...done.map((d) => d.item)];
}
