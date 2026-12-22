// The ONE holder of the timeline loop for the Team Room [lc67 D3b]: the room asks for `today` (the model of a card, the handoff strip's links) and gives the previous range back when it goes.
// It used to be HandoffStrip's effect; the cards need the answer too, so the page holds it once. `holdRoomTimeline` is plain (testable); the hook only wraps it in an effect.
import { useEffect } from "preact/hooks";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { setTimelineRange, startTimeline, timelineRange, timelineSnapshot } from "../timeline.ts";
import { useSignal } from "../useSignal.ts";

/** Range `today` and the loop; the disposer stops this holder and restores the range it found (idempotent: a second call does nothing). */
export function holdRoomTimeline(): () => void {
  const before = timelineRange.get();
  setTimelineRange("today");
  const stop = startTimeline();
  let released = false;
  return () => { if (released) return; released = true; stop(); setTimelineRange(before); };
}

/** The `today` answer, only when the snapshot really is the `today` one (another range's picture is never a card's model). */
export function todayAnswer(snap: { range: string; answer: TimelineAnswer } | undefined): TimelineAnswer | undefined {
  return snap?.range === "today" ? snap.answer : undefined;
}

export function useRoomTimeline(): TimelineAnswer | undefined {
  useEffect(() => holdRoomTimeline(), []);
  return todayAnswer(useSignal(timelineSnapshot));
}
