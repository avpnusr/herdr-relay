// The input of the handoff model, built from what the room page already holds [lc67 E4b]. Pure: no signal, no clock but `now`.
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import type { FeedState } from "../feedstore.ts";
import type { HandoffModelArgs } from "./handoffmodel.ts";
import type { Card } from "./roomview.ts";

export interface HandoffInput {
  session: string;
  now: number;
  qa?: { a: QueueAnswer; session: string };
  snap?: { range: string; answer: TimelineAnswer };
  feed?: FeedState;
  leadPane?: string;
  cards: readonly Card[];
}

/** The room's role rule (roomview.ts roleKey, the one cardsFor matches assignment roles with): lower-case, trimmed. */
const roleKey = (r: string): string => r.trim().toLowerCase();

/** role -> pane id; a role with MORE than one card maps to an array: the model reads that as ambiguous (no `reported`, never the wrong agent). */
function paneOfRoles(cards: readonly Card[]): Map<string, string | string[]> {
  const byRole = new Map<string, string[]>();
  for (const c of Array.isArray(cards) ? cards : []) {
    if (c === null || typeof c !== "object" || typeof c.role !== "string" || typeof c.paneId !== "string" || c.paneId === "" || roleKey(c.role) === "") continue;
    const key = roleKey(c.role);
    const ids = byRole.get(key) ?? [];
    if (!ids.includes(c.paneId)) ids.push(c.paneId);
    byRole.set(key, ids);
  }
  return new Map([...byRole].map(([k, ids]) => [k, ids.length === 1 ? ids[0] : ids]));
}

export function handoffArgs(i: HandoffInput): HandoffModelArgs {
  const session = i?.session;
  const q = i?.qa?.session === session ? i?.qa?.a : undefined;
  const feed = i?.feed?.session === session ? i?.feed : undefined;
  const leadPane = typeof i?.leadPane === "string" ? i.leadPane : feed?.leadPane;
  return {
    session,
    now: i?.now,
    waits: q?.waits ?? [],
    paneOf: paneOfRoles(i?.cards),
    ...(q !== undefined ? { queue: q } : {}),
    ...(Array.isArray(q?.roles) ? { roles: q.roles } : {}),
    ...(i?.snap?.range === "today" ? { links: i?.snap?.answer } : {}),
    ...(feed !== undefined ? { feed: feed.entries } : {}),
    ...(leadPane !== undefined ? { leadPane } : {}),
  };
}
