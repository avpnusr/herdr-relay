// The Activity view (#/activity): the last alert decisions of all sessions, newest first, grouped by day, with a "New" divider for what the owner had not seen in the feed on this device
// (held for THIS visit). Row texts come from the fixed vocabulary and validated session names, all as text nodes. It asks for the list on mount and the plumbing (badge.ts) asks again on
// every head while the view is open and visible.
import { useEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { activityEvents, activityLoaded, activityNewest, clearActivity, cursorsReady, requestList } from "./activity.ts";
import { activityModel, emptyText } from "./activityview.ts";
import { onViewMount, onViewUnmount } from "./badge.ts";
import { createArm, type ClearArm } from "./cleararm.ts";
import { push } from "./pushstore.ts";
import { useSignal } from "./useSignal.ts";

export function ActivityView() {
  const events = useSignal(activityEvents);
  const loaded = useSignal(activityLoaded);
  const newest = useSignal(activityNewest);
  const ready = useSignal(cursorsReady);
  const pushUi = useSignal(push.ui);
  const [seenUpTo, setSeenUpTo] = useState<number | undefined>(); // the feed cursor as it was BEFORE this visit, fixed for the visit
  useEffect(() => { requestList(); return () => onViewUnmount(); }, []);
  // the "clear all" chip: two taps (arms for 4 s, disarms on blur and when the view closes: cleararm.ts)
  const [armed, setArmed] = useState(false);
  const arm = useRef<ClearArm | undefined>(undefined);
  arm.current ??= createArm(() => { clearActivity(); }, setArmed);
  useEffect(() => () => arm.current?.disarm(), []);
  const clearText = armed ? "tap again to clear all" : "clear all";
  useEffect(() => { // on the FIRST head (and once the stored cursors are loaded): fix the divider and move feedSeq to newest at once
    if (seenUpTo !== undefined) return;
    const r = onViewMount();
    if (r !== undefined) setSeenUpTo(r.seenUpTo);
  }, [newest, ready, seenUpTo]);

  const model = activityModel(events, seenUpTo ?? Number.MAX_SAFE_INTEGER, Date.now()); // no cursor yet: nothing is marked new
  return (
    <div class="main-area activity-view" data-testid="activity-view">
      <div class="activity-head">
        <h2>Activity</h2>
        {events.length > 0 && <button type="button" class="chip activity-clear" data-testid="activity-clear" data-armed={armed ? "1" : undefined} aria-label={clearText} onClick={() => arm.current!.tap()} onBlur={() => arm.current!.disarm()}>{clearText}</button>}
      </div>
      {!loaded ? <p class="activity-status" role="status">Loading…</p>
        : events.length === 0 ? <p class="activity-empty" data-testid="activity-empty">{emptyText(pushUi)}</p>
        : model.days.map((day) => (
          <section key={day.label} class="activity-day" aria-label={day.label}>
            <h3>{day.label}</h3>
            <ul class="activity-list">
              {day.rows.flatMap((r) => {
                const body = (
                  <>
                    <span class="activity-time">{r.time}</span>
                    <span class="activity-text">{r.text}</span>
                    {r.session !== undefined && <span class="activity-session">{sanitizeLabel(r.session)}</span>}
                    {r.tag !== undefined && <span class="activity-tag">{r.tag}</span>}
                  </>
                );
                const li = (
                  <li key={r.seq} class="activity-item">
                    {r.href !== undefined
                      ? <a class="activity-row" href={r.href} data-testid="activity-row" data-seq={String(r.seq)} data-outcome={r.outcome}>{body}</a>
                      : <div class="activity-row" data-testid="activity-row" data-seq={String(r.seq)} data-outcome={r.outcome}>{body}</div>}
                  </li>
                );
                return r.seq === model.dividerAfterSeq ? [li, <li key={`d${r.seq}`} class="activity-divider" data-testid="activity-divider">New above</li>] : [li];
              })}
            </ul>
          </section>
        ))}
    </div>
  );
}
