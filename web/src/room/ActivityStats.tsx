// The numbers of one agent's activity [lc85 B1: moved off the Working now card to the top of the drawer's Activity tab]. The words come from activityview.ts; no data = nothing.
import { activities, activityOf } from "../activitystore.ts";
import { useSignal } from "../useSignal.ts";
import { cardActivity } from "./activityview.ts";

export function ActivityStats({ session, pane, now }: { session: string; pane: string; now: number }) {
  useSignal(activities); // the page holds the poll; a new frame redraws
  const a = cardActivity(activityOf(session, pane), now);
  if (a === undefined) return null;
  return (
    <div class="r-act">
      <small class="r-act-cap">Recent activity</small>
      <span class="r-act-row">
        <span class="r-abars" aria-hidden="true" data-testid="card-activity-bars">{a.bars.map((l, i) => <i key={i} class={`r-abar lv${l}`} />)}</span>
        {a.summary !== undefined && <span class="r-act-sum" dir="auto" data-testid="card-activity-summary">{a.summary}</span>}
      </span>
      {(a.hourLine !== undefined || a.dayLine !== undefined || a.since !== undefined) && (
        <span class="r-act-meta">
          {a.hourLine !== undefined && <small data-testid="card-activity-count">{a.hourLine}</small>}
          {a.dayLine !== undefined && <small data-testid="card-activity-day">{a.dayLine}</small>}
          {a.since !== undefined && <small data-testid="card-activity-since">{a.since}</small>}
        </span>
      )}
    </div>
  );
}
