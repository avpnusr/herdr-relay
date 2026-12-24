// The pure view model of the agent drawer [lc62 B1]: only what herdr, the queue and the declared waits give. Nothing is guessed.
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { ageText } from "../age.ts";
import { nameIn, personaIn } from "../members.ts";
import { fixedIndex } from "./personas.ts";
import { statusLabel, type Card } from "./roomview.ts";
import type { CardTask } from "./taskview.ts";

export const DRAWER_QUEUED_MAX = 5;
export interface DrawerView {
  title: string; role: string; statusLine: string;
  assignment: string; assignmentSrc?: string; none: boolean; hasTitle: boolean; // `hasTitle`: the card is working and the lead's message gave a short title (the block is then headed "Current task")

  queued: { task: string; state: string }[]; queuedMore: number;
  waiting?: string;
  technical: { paneId: string; model?: string };
}

/** The name of a known team role's person, otherwise the name exactly as declared (a spare's name would invent a person). */
function whoIs(session: string, on: string): string {
  return nameIn(session, on) ?? (fixedIndex(on) >= 0 ? personaIn(undefined, on).name : on);
}

export function drawerSections(card: Card, queue: QueueAnswer | undefined, now: number, task?: CardTask): DrawerView {
  const w = queue?.state === "ok" ? queue.workers.find((x) => x.worker === card.role) : undefined;
  const shown = (w?.queued ?? []).slice(0, DRAWER_QUEUED_MAX).map((e) => ({ task: e.task, state: w?.held === true ? "Held" : "Queued" }));
  const total = Math.max(w?.queuedCount ?? 0, w?.queued.length ?? 0);
  return {
    title: card.label,
    role: card.role,
    statusLine: statusLabel(card, now),
    assignment: task?.title ?? card.task ?? "No current task",
    ...(task?.src !== undefined ? { assignmentSrc: task.src } : {}),
    none: task === undefined && card.task === undefined,
    hasTitle: task !== undefined,
    queued: shown,
    queuedMore: total - shown.length,
    ...(card.waiting !== undefined ? { waiting: `Waiting for ${whoIs(card.session, card.waiting.on)}: ${card.waiting.text}, declared ${ageText(Math.max(60_000, now - card.waiting.since))} ago` } : {}),
    technical: { paneId: card.paneId, ...(card.model !== undefined ? { model: card.model } : {}) },
  };
}

/** The scrollTop Overview opens at: its technical details when asked for, else the place the reader left. */
export function overviewScrollTop(saved: number, details: number, scrollHeight: number): number {
  return details > 0 ? scrollHeight : Math.max(0, saved);
}

/** The Tab trap: the index to focus instead of the browser's own move, or undefined to let the browser move (`active` -1 = focus is outside the drawer). */
export function trapIndex(active: number, count: number, shift: boolean): number | undefined {
  if (count <= 0) return undefined;
  if (active < 0) return shift ? count - 1 : 0;
  if (shift && active === 0) return count - 1;
  if (!shift && active === count - 1) return 0;
  return undefined;
}

/** [lc94-p16] design part 7: what the server knows about a member's role instructions, in its words. */
const INSTRUCTIONS = { in_use: "in use", next_task: "apply with the next task", not_confirmed: "not confirmed" } as const;
export const instructionsText = (v: keyof typeof INSTRUCTIONS | undefined): string | undefined => (v === undefined ? undefined : `Role instructions: ${INSTRUCTIONS[v]}`);
