// The Usage & budget page (#/usage) [lc67 C2-T1b, lc85 d1]: today / this month / limits, provider health, today's spend by session and the monthly limits. Existing data and controls only.
// A provider name is text next to its mark (the mark is decorative); every name and line is a text node.
import { AgentSpendCard } from "./AgentSpendCard.tsx";
import { Chip } from "./ui/Chip.tsx";
import { Card } from "./ui/Card.tsx";
import { ProviderMark } from "./ui/ProviderMark.tsx";
import { useEffect, useRef } from "preact/hooks";
import { usageHref } from "./route.ts";
import { BudgetLimitsControl } from "./BudgetLimits.tsx";
import { budgetAnswer, budgetState, budgetsValue } from "./budgets.ts";
import { metersOf } from "./meteradapters.ts";
import { UNKNOWN_USAGE, usage } from "./store.ts";
import { QuotaSummaryLine } from "./QuotaGuardControl.tsx";
import { TodayUsageControl } from "./TodayUsage.tsx";
import { UsageBar } from "./UsageBar.tsx";
import { landOn, NO_DATA, requestDone, summaryStats, usageCards } from "./usagepage.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { daySnapshot, dayState } from "./usagetoday.ts";
import { timelineRange, timelineSnapshot, timelineState } from "./timeline.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";

// one shot: the query leaves the address, so a second tap on the same alert is a new hash again
const landed = (): void => location.replace(usageHref());

export function UsagePage({ limit, meter }: { limit?: string | undefined; meter?: string | undefined }) {
  const root = useRef<HTMLDivElement>(null);
  const u = useSignal(usage);
  const [now] = useNow(30_000); // a countdown, an "as of" and a reset flip while the page stays open
  // read only: TodayUsageControl and BudgetLimitsControl below run the ask loops
  const limits = useSignal(budgetsValue);
  const loaded = useSignal(settingsLoaded); // before the first `settings` message there is no limit to report, not "none"
  const day = useSignal(daySnapshot)?.day;
  const dayAsk = useSignal(dayState);
  const stats = summaryStats(day, useSignal(budgetAnswer)?.a, loaded ? limits : undefined, dayAsk === "noanswer", useSignal(budgetState) === "noanswer");
  // the two sections above the limits grow when their answers arrive: a limit is landed on only after that
  const timeline = useSignal(timelineSnapshot);
  const range = useSignal(timelineRange);
  const timelineAsk = useSignal(timelineState);
  const settled = requestDone(day !== undefined, dayAsk) && requestDone(timeline?.range === range, timelineAsk);
  useEffect(() => {
    if (meter === undefined || u === UNKNOWN_USAGE) return;
    landOn(root.current?.querySelector<HTMLElement>(`[data-testid="usage-panel-${meter}"]`));
    landed();
  }, [meter, u === UNKNOWN_USAGE]);
  return (
    <div ref={root} class="main-area usage-page" data-testid="usage-page">
      <div class="usage-head"><h2>Usage &amp; budget</h2></div>
      <dl class="usage-summary" data-testid="usage-summary">
        {stats.map((t) => (
          <div class="usage-stat" key={t.id} data-testid={`usage-stat-${t.id}`}>
            <dt>{t.label}</dt>
            <dd class="usage-stat-value">{t.value}</dd>
            <dd class="usage-stat-note">{t.note}</dd>
          </div>
        ))}
      </dl>
      <p class="usage-small">Spending is estimated at API list prices from local session records, not a bill. Provider health is what each provider reports.</p>
      <section class="usage-sec" aria-labelledby="usage-h-now">
        <h3 id="usage-h-now">Provider health</h3>
        <div class="usage-cards">
          {usageCards(metersOf(u, now), now).map((c) => (
            <Card as="article" class="usage-card" key={c.id} data-testid={`usage-panel-${c.id}`}>
              <div class="usage-card-head">
                <ProviderMark provider={c.id} />
                <h4 class="usage-card-title" dir="auto">{c.title}</h4>
                {c.stateWord !== undefined && <Chip tone={c.stateWord.tone}>{c.stateWord.text}</Chip>}
              </div>
              {c.rows.length > 0 && <div class="usage-windows">{c.rows.map((r) => <UsageBar key={r.label} row={r} />)}</div>}
              {c.noData && <p class="usage-small">{NO_DATA}</p>}
              {c.lines.map((l) => <p key={l} class="usage-small">{l}</p>)}
              {c.summary !== undefined && <QuotaSummaryLine source={c.summary} />}
              {c.note !== undefined && <p class="usage-note">{c.note}</p>}
              {(c.showTickNote || c.raws.length > 0) && (
                <details class="usage-details">
                  <summary>Details</summary>
                  {c.showTickNote && <p class="usage-small">The mark on a bar: tick = time elapsed in the window.</p>}
                  {c.raws.map((r) => <p key={r} class="usage-small">raw reading, {r}</p>)}
                </details>
              )}
            </Card>
          ))}
        </div>
      </section>
      <section class="usage-sec" aria-labelledby="usage-h-today">
        <h3 id="usage-h-today">Today by session</h3>
        <TodayUsageControl />
      </section>
      <AgentSpendCard />
      <section class="usage-sec" aria-labelledby="usage-h-limits">
        <h3 id="usage-h-limits">Monthly limits</h3>
        <BudgetLimitsControl land={settled ? limit : undefined} onLanded={landed} />
      </section>
    </div>
  );
}
