// The room's handoff rows [lc67 E4b]: recomputed when an input changes (by reference) or the 30 s bucket of `now` turns. No timer, no signal: the page passes what it holds.
import { useMemo } from "preact/hooks";
import { buildHandoffs2 } from "./handoffall.ts";
import { handoffArgs, type HandoffInput } from "./handoffinput.ts";
import type { Handoff } from "./handoffmodel.ts";

export function useHandoffs(i: HandoffInput): Handoff[] {
  const bucket = Math.floor(i.now / 30_000);
  // deps are the fields, not `i` (a fresh object every render) and the bucket, not `now`
  return useMemo(() => buildHandoffs2(handoffArgs(i)), [i.session, i.qa, i.qa?.a?.roles, i.snap, i.feed, i.leadPane, i.cards, bucket]);
}
