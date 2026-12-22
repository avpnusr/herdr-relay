// [lc64 F4b] The team message feed as rows and filter chips: pure (no DOM, no signals, no clock of its own). Pane ids come from the server; the sender of an `unconfirmed` row is
// whatever the message CLAIMS (raw name, never a persona): its `fromPane` is ignored even if one is present.
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedEntry } from "../../../src/shared/teamfeed.ts";
import { ageLabel } from "../lastmessage.ts";
import type { FeedState } from "../feedstore.ts";
import { personasOf } from "./roomview.ts";

export interface FeedRow { id: string; at: number; age?: string; fromLabel: string; toLabel?: string; fromPersona?: string; toPersona?: string; state: "confirmed" | "unconfirmed" | "sent"; text: string; truncated: boolean }
export interface FeedChip { pane: string; name: string }

/** The sender's pane, only when it is the server's (an unconfirmed entry has none). */
const senderPane = (x: FeedEntry): string | undefined => (x.state === "unconfirmed" ? undefined : x.fromPane);
const okFeed = (feed: FeedState | undefined): readonly FeedEntry[] => (feed?.status === "ok" ? feed.entries : []);

export function feedChips(feed: FeedState | undefined, tree: SessionTree | undefined): FeedChip[] {
  if (tree === undefined) return [];
  const seen = new Set<string>();
  for (const x of okFeed(feed)) for (const p of [senderPane(x), x.toPane]) if (p !== undefined) seen.add(p);
  return [...personasOf(tree)].filter(([pane]) => seen.has(pane)).map(([pane, p]) => ({ pane, name: p.name }));
}

export function feedRows(feed: FeedState | undefined, tree: SessionTree | undefined, pane: string | undefined, now: number): FeedRow[] {
  const personas = tree === undefined ? new Map<string, { name: string }>() : personasOf(tree);
  return [...okFeed(feed)].reverse().sort((a, b) => b.at - a.at) // newest first; equal times: the later entry first
    .filter((x) => pane === undefined || senderPane(x) === pane || x.toPane === pane)
    .map((x): FeedRow => {
      const from = senderPane(x) === undefined ? undefined : personas.get(senderPane(x)!)?.name;
      const to = x.toPane === undefined ? undefined : personas.get(x.toPane)?.name;
      const toLabel = to ?? x.to;
      const age = ageLabel(x.at, now);
      return {
        id: x.id, at: x.at, ...(age !== undefined ? { age } : {}), fromLabel: from ?? x.from, ...(toLabel !== undefined ? { toLabel } : {}),
        ...(from !== undefined ? { fromPersona: from } : {}), ...(to !== undefined ? { toPersona: to } : {}), state: x.state, text: x.text, truncated: x.truncated === true,
      };
    });
}
