// lc67 e2: Handoff model rows (assign/wait/queue) plus message rows, sorted and capped by the one comparator.
import { HANDOFF_MAX, buildHandoffModel, compareHandoffs, type Handoff, type HandoffModelArgs } from "./handoffmodel.ts";
import { messageHandoffs } from "./handoffmsgs.ts";

export function buildHandoffs2(args: HandoffModelArgs): Handoff[] {
  try {
    if (args === null || args === undefined || typeof args !== "object") return [];
    return [...buildHandoffModel(args), ...messageHandoffs(args)].sort(compareHandoffs).slice(0, HANDOFF_MAX);
  } catch {
    return [];
  }
}
