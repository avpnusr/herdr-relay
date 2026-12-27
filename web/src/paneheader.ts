// Pure rules of the pane header diet [lc46 U1].
import type { AgentStatus } from "../../src/shared/protocol.ts";

/** At most one bright button per pane, the likely next action: Reply when the agent has finished, [lc115] Take control when it is blocked (an approval is answered in the terminal). */
export const replyIsPrimary = (status: AgentStatus | undefined): boolean => status === "done";
export const controlIsPrimary = (status: AgentStatus | undefined, controlling: boolean): boolean => status === "blocked" && !controlling;

/** Escape closes the open pane menu (and is then consumed: it must not reach the terminal, where it would be sent to the agent as a real key). */
export const escapeClosesMenu = (e: { key: string }): boolean => e.key === "Escape";

/** The "⋯" button exists only when the menu would not be empty (a single pane without a directory has nothing to put in it). */
export const menuHasContent = (p: { cwd?: string; chip: boolean; zoomable: boolean }): boolean => (p.cwd !== undefined && p.cwd !== "") || p.chip || p.zoomable;
