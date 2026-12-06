// The text and colour class of a state pill: pure, the component only renders it. The state is always in the label (never colour alone).
import type { AgentStatus, SessionState } from "../../src/shared/protocol.ts";

export interface PillInfo { label: string; className: string }

const KNOWN: ReadonlySet<string> = new Set<AgentStatus | SessionState>([
  "idle", "working", "blocked", "done", "unknown", "running", "stopped", "incompatible", "disconnected",
]);

export function pillFor(s: AgentStatus | SessionState): PillInfo {
  const k = KNOWN.has(s) ? s : "unknown"; // a status this client does not know must not render a broken class
  return { label: k, className: `pill-${k}` };
}
