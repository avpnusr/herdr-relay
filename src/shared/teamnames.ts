// lc64 F0: the shared name rule. A conversation name is <session>.<role>; the role maps to
// exactly one agent pane of the session's tree. Pure and browser-safe; nothing is guessed.
import { TIMELINE_NAME_RE } from "./timeline.ts";
import type { PaneNode, SessionTree } from "./protocol.ts";

/** The pane id of `<session>.<role>`: the role of an agent pane is its non-empty agentName,
 *  else "lead"; EXACTLY ONE matching agent pane -> its paneId; zero or two+ -> undefined. */
export function paneOfName(tree: SessionTree | undefined, session: string, name: string): string | undefined {
  if (typeof name !== "string" || !TIMELINE_NAME_RE.test(name)) return undefined;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined; // no dot, empty group or empty role
  const group = name.slice(0, dot);
  const role = name.slice(dot + 1);
  if (group !== session) return undefined;
  if (tree === undefined || tree === null || typeof tree !== "object") return undefined;
  if (tree.name !== session) return undefined;
  const panes = (tree as { panes?: unknown }).panes;
  if (panes === null || typeof panes !== "object" || Array.isArray(panes)) return undefined;
  const matches: string[] = [];
  for (const id of Object.keys(panes as Record<string, unknown>)) {
    const p = (panes as Record<string, unknown>)[id];
    if (p === null || typeof p !== "object") continue;
    const rec = p as PaneNode;
    if (rec.agent === undefined) continue; // a plain shell pane is never matched (even with an agentName)
    const paneRole = typeof rec.agentName === "string" && rec.agentName !== "" ? rec.agentName : "lead";
    if (paneRole === role) matches.push(rec.paneId);
  }
  return matches.length === 1 ? matches[0] : undefined; // ambiguous is never guessed
}

export const leadPaneOf = (tree: SessionTree | undefined, session: string): string | undefined =>
  paneOfName(tree, session, `${session}.lead`);
