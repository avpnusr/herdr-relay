// lc89 §13: daily or weekly spending under "Spending by agent", from the same answer and range. Plain <progress> bars, text nodes only.
import { useState } from "preact/hooks";
import type { TimelineAnswer } from "../../src/shared/timeline.ts";
import { spendTrend, trendValue, type TrendUnit } from "./spendtrend.ts";

const UNITS: readonly [TrendUnit, string][] = [["day", "Daily"], ["week", "Weekly"]];

export function SpendTrend({ answer, incomplete }: { answer: TimelineAnswer; incomplete: boolean }) {
  const [unit, setUnit] = useState<TrendUnit>("day");
  const rows = spendTrend(answer, unit);
  const max = Math.max(0, ...rows.map((r) => r.usd)) || 1;
  return (
    <div class="usage-trend-box" data-testid="usage-trend">
      <h4>Trend</h4>
      <div class="usage-ranges" role="group" aria-label="Trend by">
        {UNITS.map(([id, text]) => <button key={id} type="button" data-testid={`usage-trend-${id}`} aria-pressed={unit === id} onClick={() => setUnit(id)}>{text}</button>)}
      </div>
      <p class="usage-small">A stretch of work counts on the day it started. "Part" marks a {unit} only partly in the range, or still running. Estimated{incomplete ? " · incomplete" : ""}.</p>
      <ul class="usage-trend">
        {rows.map((r) => (
          <li key={r.key}>
            <span>{r.label}{r.part && <span class="usage-small"> part</span>}</span>
            <progress class="usage-progress level-ok" max={max} value={r.usd} aria-hidden="true" />
            <span class="usage-agent-usd">{trendValue(r.usd, incomplete)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
