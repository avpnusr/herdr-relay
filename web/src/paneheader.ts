// Pure rules of the pane header diet [lc46 U1].
import type { AgentStatus } from "../../src/shared/protocol.ts";

/** Reply is the one bright button of a pane only when it is the likely next action: the agent waits for an answer or has finished. */
export const replyIsPrimary = (status: AgentStatus | undefined): boolean => status === "blocked" || status === "done";

/** Escape closes the open pane menu (and is then consumed: it must not reach the terminal, where it would be sent to the agent as a real key). */
export const escapeClosesMenu = (e: { key: string }): boolean => e.key === "Escape";

/** The "⋯" button exists only when the menu would not be empty (a single pane without a directory has nothing to put in it). */
export const menuHasContent = (p: { cwd?: string; chip: boolean; zoomable: boolean }): boolean => (p.cwd !== undefined && p.cwd !== "") || p.chip || p.zoomable;
