// The "Usage and estimated cost" sections of a mission [lc98-f8 R100, design 4.5]: nothing is read until one is opened. Then the journal of the last 30 days and the
// timeline over the same range; the timeline gets its range back when the page is left.
import { useEffect } from "preact/hooks";
import type { WorkAssignmentView } from "../../../src/shared/workproto.ts";
import { nowMs } from "../clock.ts";
import { setTimelineRange, startTimeline, timelineRange, timelineSnapshot, timelineState } from "../timeline.ts";
import { useSignal } from "../useSignal.ts";
import { journalAsk } from "./activitylogic.ts";
import type { UsageRead } from "./types.ts";
import { usageOf } from "./usage.ts";
import { useRead } from "./useRead.ts";

/** `undefined`: not asked or still reading. */
export function useUsage(session: string, asked: boolean, rows: readonly WorkAssignmentView[]): { value(id: string): UsageRead; total: UsageRead } | undefined {
  const journal = useRead(asked ? journalAsk(session, { view: "highlights", cat: "all", q: "", range: "30d" }, nowMs()) : undefined);
  const all = useRead(asked ? { t: "work.missions", session } : undefined);
  const team = useRead(asked ? { t: "work.members", session } : undefined);
  const snap = useSignal(timelineSnapshot);
  const state = useSignal(timelineState);
  useEffect(() => {
    if (!asked) return;
    const before = timelineRange.get();
    setTimelineRange("30d");
    const stop = startTimeline();
    return () => { stop(); setTimelineRange(before); };
  }, [asked]);
  if (!asked) return undefined;
  const lost = [journal, all, team].some((r) => r.error !== undefined && r.data === undefined) || (state === "noanswer" && snap?.range !== "30d");
  if (lost) return { value: () => "unread", total: "unread" };
  if (journal.data === undefined || all.data === undefined || team.data === undefined || snap?.range !== "30d") return undefined;
  const u = usageOf({ session, rows, all: all.data.assignments, events: journal.data.events, more: journal.data.more === true, lanes: snap.answer.lanes, keys: new Map(team.data.members.map((m) => [m.name, m.key])), now: nowMs() });
  return { value: (id) => u.rows.get(id) ?? null, total: u.total };
}
