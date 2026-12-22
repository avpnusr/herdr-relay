// The ONE computation of the room's cards [lc67 C1-T4b]: the Team Room page and the sidebar's "My team" both read it, so a person has the same name, role and state in both places.
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { QuotaGuard } from "../../../src/shared/quotaguard.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import type { Usage } from "../../../src/shared/usage.ts";
import type { FeedState } from "../feedstore.ts";
import type { LastMessage } from "../lastmessage.ts";
import { asksFor } from "./askview.ts";
import { providerPausedUntil } from "./providerpause.ts";
import { reportedDoneOf } from "./reporteddone.ts";
import { askingLeads, buildCards, type Card, type CardFacts } from "./roomview.ts";

/** What only the room page has: the `today` timeline (the models), the usage and guard (the provider pause), the team feed with its lead pane (reported done), the last messages (a lead that waits for an answer [lc67 fx9]), the asks the owner already answered (`hidden`). The sidebar passes none of it. */
export interface CardExtra { timeline?: TimelineAnswer; usage?: Usage; guard?: QuotaGuard; feed?: Pick<FeedState, "entries" | "leadPane">; last?: ReadonlyMap<string, LastMessage>; hidden?: ReadonlySet<string> }

/** `qa` is the queue signal's value: an answer for ANOTHER session is not this session's queue and is ignored. */
export function cardsFor(tree: SessionTree | undefined, qa: { a: QueueAnswer; session: string } | undefined, session: string, now: number, extra?: CardExtra): Card[] {
  if (tree === undefined) return [];
  const q = qa?.session === session ? qa.a : undefined;
  const usage = extra?.usage;
  const guard = extra?.guard;
  const feed = extra?.feed;
  const facts: CardFacts = {
    ...(extra?.timeline !== undefined ? { timeline: extra.timeline } : {}),
    ...(usage !== undefined && guard !== undefined ? { pausedUntil: (model: string | undefined) => providerPausedUntil(model, usage, guard, now) } : {}),
    ...(feed !== undefined ? { reportedDone: (paneId: string) => reportedDoneOf(feed.entries, paneId, feed.leadPane) } : {}),
  };
  const asking = new Set(extra?.last !== undefined ? askingLeads(tree, extra.last) : []); // the fx9 question rule ...
  for (const a of asksFor(qa, session, tree, feed?.leadPane, extra?.hidden)) asking.add(a.paneId); // ... and the lead's explicit ask [lc67 p5]: the same card state, "Waiting for your answer"
  if (asking.size > 0) facts.asks = (paneId: string) => asking.has(paneId);
  return buildCards({ tree, queue: q, waits: q?.waits ?? [], now, facts });
}
