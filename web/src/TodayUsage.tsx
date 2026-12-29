// "Today by session" [lc50]: each herdr session's share of today's estimated pi spend, in the Quota tab. The shares come from shares() (rows add to 100);
// every name is herdr text and is rendered as a text node. The loop runs only while this row is mounted (the Quota tab is shown).
import { useEffect } from "preact/hooks";
import { daySnapshot, dayState, shares, startDay } from "./usagetoday.ts";
import { unpricedText, usd2 } from "./usageformat.ts";
import { useSignal } from "./useSignal.ts";

export function TodayUsageControl() {
  const snap = useSignal(daySnapshot);
  const state = useSignal(dayState);
  useEffect(() => startDay(), []); // asks at once, loops while visible, the disposer stops it
  const rows = snap === undefined ? [] : shares(snap.day);
  const unpriced = unpricedText(snap?.day.unpricedReplies); // [lc130-u3c]
  const status = state === "noanswer" ? "No answer: the server is busy, or older than this app (restart it)" : snap === undefined ? "Loading" : rows.length === 0 && unpriced === undefined ? "No usage yet today" : "";

  return (
    <div class="usage-block" data-testid="today-usage">
      {snap !== undefined && <p class="today-total">{unpriced !== undefined && !(snap.day.totalUsd > 0) ? "Price unknown" : `$${usd2(snap.day.totalUsd)}`}{snap.day.partial ? " · incomplete" : ""}</p>}
      {unpriced !== undefined && <p class="usage-small">{`${unpriced}, not in the total`}</p>}
      {rows.map((r, i) => (
        <div key={`${i}:${r.label}`} class={r.other ? "today-row today-other" : "today-row"} data-testid="today-row">
          <div class="today-head"><span class="today-label">{r.label}</span><span class="today-pct">{r.percent} %</span></div>
          <progress class="usage-progress today-progress" max={100} value={r.percent} aria-label={`${r.label}: ${r.percent} %`} />
        </div>
      ))}
      <p class="usage-small" data-testid="today-status" role="status">{status}</p>
      <p class="usage-small">Estimated cost at API prices, all providers, since midnight; not a bill</p>
    </div>
  );
}
