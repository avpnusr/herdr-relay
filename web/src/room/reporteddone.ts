// "Reported done (not recorded)" [lc67 D3a]: a CONFIRMED agent-to-lead `DONE <task>` message in the team feed. Unconfirmed entries are not authenticated, so they never count.
// The task is the second token and must pass the queue's own TASK_RE (a loose id must never match an assignment). Pure, never throws on a malformed feed.
import { TASK_RE } from "../../../src/shared/queue.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";

const HEAD = 200; // the message's first words only: a long text is not scanned

export function reportedDoneOf(feed: readonly FeedEntry[], paneId: string, leadPane: string | undefined): { task: string; at: number } | undefined {
  if (!Array.isArray(feed) || leadPane === undefined) return undefined;
  let best: { task: string; at: number } | undefined;
  for (const x of feed as unknown[]) {
    if (typeof x !== "object" || x === null) continue;
    const r = x as Record<string, unknown>;
    if (r.state !== "confirmed" || r.fromPane !== paneId || r.toPane !== leadPane) continue;
    if (typeof r.text !== "string" || typeof r.at !== "number" || !Number.isFinite(r.at) || r.at < 0) continue;
    const [first, task] = r.text.slice(0, HEAD).split(/[ \t\r\n]+/).filter((t) => t !== "");
    if (first !== "DONE" || task === undefined || !TASK_RE.test(task)) continue;
    if (best === undefined || r.at > best.at) best = { task, at: r.at };
  }
  return best;
}
