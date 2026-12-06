// Which panes are agents. herdr gives non-agent panes (plain shells) no status; they render as "shell" without a pill and are never counted or listed as agents.
import type { AgentStatus, PaneNode } from "../../src/shared/protocol.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";

export const isAgentPane = (p: PaneNode): boolean => p.status !== undefined;

export type PaneKind = { kind: "shell" } | { kind: "agent"; name: string; status: AgentStatus };

export function paneKind(p: PaneNode): PaneKind {
  if (p.status === undefined) return { kind: "shell" };
  return { kind: "agent", name: sanitizeLabel(p.agent ?? "") || "agent", status: p.status };
}

/** The name a pane goes by in headers: agent name, else title, else the agent kind; a shell shows its title or "shell". All sanitized text. */
export function paneLabel(p: PaneNode): string {
  const name = sanitizeLabel(p.agentName ?? "") || sanitizeLabel(p.title) || sanitizeLabel(p.agent ?? "");
  return name || (isAgentPane(p) ? "agent" : "shell");
}

/** The title line of a pane header: the terminal's own title (OSC 0/2, hostile) else the title herdr reports, as sanitized text. */
export const headerText = (oscTitle: string, fallback: string): string => sanitizeLabel(oscTitle || fallback);

/** The identity of a pane across sessions (component keys, extra-key registry, attention bookkeeping). Session names and pane ids contain no "/". */
export const paneKey = (session: string, pane: string): string => `${session}/${pane}`;
