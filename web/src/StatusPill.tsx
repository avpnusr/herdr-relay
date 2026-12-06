// One-line state. The state is in the text (and a glyph), never in colour alone; the glyph is decorative.
import type { AgentStatus, SessionState } from "../../src/shared/protocol.ts";
import { pillFor } from "./pill.ts";

const GLYPH: Record<string, string> = {
  blocked: "⏳", working: "⚙", idle: "💤", done: "✓", unknown: "?",
  running: "●", stopped: "○", incompatible: "⚠", disconnected: "⚡",
};

export function StatusPill({ state, count }: { state: AgentStatus | SessionState; count?: number }) {
  const p = pillFor(state);
  return (
    <span class={`pill ${p.className}`}>
      <span class="pill-glyph" aria-hidden="true">{GLYPH[state] ?? GLYPH.unknown}</span>
      <span class="pill-text">{count === undefined ? p.label : `${count} ${p.label}`}</span>
    </span>
  );
}
