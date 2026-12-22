import type { SessionTree } from "../shared/protocol.ts";

export type SinceMap = Map<string, { status: string; gen?: string; since?: number; workedAt?: number }>;

/**
 * Stamps "time in state" on agent panes (those with a status). The only source
 * of a since value is `prev` or `now`: a since already on the incoming tree is
 * always overwritten or deleted (hostile container trees may carry one).
 * Mutates `tree.panes[*].since` in place and returns the new map; never
 * mutates `prev`.
 */
export function stampSince(prev: SinceMap | undefined, tree: SessionTree, now: number): SinceMap {
  const map: SinceMap = new Map();
  for (const [id, pane] of Object.entries(tree.panes)) {
    const status = pane.status;
    if (status === undefined) { delete pane.since; continue; } // shell pane: never stamped, never in the map, a hostile since is dropped
    const old = prev?.get(id);
    let since: number | undefined;
    let workedAt: number | undefined;
    if (prev === undefined) {
      since = undefined; // first tree of an instance: no age is known, none is invented
    } else if (old && old.gen === pane.gen) {
      if (status === "unknown") {
        // transient glitch: not a new state, keep the old entry exactly as it was
        since = old.since;
        map.set(id, {
          status: old.status,
          gen: pane.gen,
          since,
          ...(old.workedAt !== undefined ? { workedAt: old.workedAt } : {}),
        });
        if (since === undefined) delete pane.since;
        else pane.since = since;
        continue;
      }
      since = status === old.status ? old.since : now;
      // [lc62] workedAt = the last time the pane ENTERED working; leaving working keeps it
      workedAt = status === "working" && old.status !== "working" ? now : old.workedAt;
    } else {
      // new pane or a reused id (gen changed)
      since = status === "unknown" ? undefined : now;
      workedAt = status === "working" ? now : undefined; // a relaunched agent starting working
    }
    map.set(id, {
      status,
      gen: pane.gen,
      since,
      ...(workedAt !== undefined ? { workedAt } : {}),
    });
    if (since === undefined) delete pane.since;
    else pane.since = since;
  }
  return map;
}
