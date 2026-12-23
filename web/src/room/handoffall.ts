// lc67 e2: Handoff model rows (assign/wait/queue) plus message rows, sorted and capped by the one comparator. lc85 d1: assignments are folded into lifecycles first.
import { HANDOFF_MAX, buildHandoffModel, compareHandoffs, startedByRole, type Handoff, type HandoffModelArgs } from "./handoffmodel.ts";
import { messageHandoffs } from "./handoffmsgs.ts";
import { lifecycles } from "./lifecycle.ts";

export function buildHandoffs2(args: HandoffModelArgs): Handoff[] {
  try {
    if (args === null || args === undefined || typeof args !== "object") return [];
    const { hide, of } = lifecycles(args.assignments ?? args.queue?.assignments, args.now, startedByRole(args.roles, args.now));
    const rows = buildHandoffModel({ ...args, hide }).map((h): Handoff => {
      const life = of.get(h.id);
      return life === undefined ? h : h.state === "waiting" ? { ...h, life } : { ...h, subject: life.title, life }; // a wait is about the DEPENDENCY, keep its title
    });
    return [...rows, ...messageHandoffs(args)].sort(compareHandoffs).slice(0, HANDOFF_MAX);
  } catch {
    return [];
  }
}
