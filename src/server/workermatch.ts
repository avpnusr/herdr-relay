// lc59 Q3: the ONE pure worker matcher shared by the delivery loop and the notice facts.
// A recorded pane matches worker `w` when that pane exists (own key only), is a pi agent
// named `w` and its gen equals the gen of the recorded terminal.
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { paneGen } from "./hub.ts";

export interface WorkerMatch { p: PaneNode | undefined; matches: boolean; panes: number }
export interface LeadMatch { p: PaneNode | undefined; matches: boolean }

export function matchWorker(tree: SessionTree, rec: { pane: string; terminal: string }, w: string): WorkerMatch {
  // Object.hasOwn: a "__proto__"/"constructor" pane key is never found
  const p: PaneNode | undefined = Object.hasOwn(tree.panes, rec.pane) ? tree.panes[rec.pane] : undefined;
  const matches = p !== undefined && p.agent === "pi" && p.agentName === w && p.gen === paneGen(rec.terminal);
  // count pi panes carrying this worker's name only when the recorded pane matched, else 0
  const panes = matches ? Object.values(tree.panes).filter((x) => x.agent === "pi" && x.agentName === w).length : 0;
  return { p, matches, panes };
}

/** fx13: the recorded LEAD pane identity for asks: the pane exists (own key), is a pi agent and its
 *  gen matches the recorded lead terminal. NO agent-name requirement and NO name-uniqueness count:
 *  the real lead is unnamed, and another pane named "lead" is irrelevant. */
export function matchLead(tree: SessionTree, rec: { pane: string; terminal: string }): LeadMatch {
  const p: PaneNode | undefined = Object.hasOwn(tree.panes, rec.pane) ? tree.panes[rec.pane] : undefined;
  const matches = p !== undefined && p.agent === "pi" && p.gen === paneGen(rec.terminal);
  return { p, matches };
}
