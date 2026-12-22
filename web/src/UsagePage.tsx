// The Usage & budget page (#/usage) [lc67 C2-T1b]: the meters right now, today's spend by session and the monthly limits. Existing data and controls only; the phone's one drawer toggle is the bottom bar's More.
// A provider name is text next to its mark (the mark is decorative); every name and line is a text node.
import { Chip } from "./ui/Chip.tsx";
import { Card } from "./ui/Card.tsx";
import { ProviderMark } from "./ui/ProviderMark.tsx";
import { BudgetLimitsControl } from "./BudgetLimits.tsx";
import { metersOf } from "./meteradapters.ts";
import { usage } from "./store.ts";
import { QuotaSummaryLine } from "./QuotaGuardControl.tsx";
import { TodayUsageControl } from "./TodayUsage.tsx";
import { UsageBar } from "./UsageBar.tsx";
import { NO_DATA, usageCards } from "./usagepage.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";

export function UsagePage() {
  const u = useSignal(usage);
  const [now] = useNow(30_000); // a countdown, an "as of" and a reset flip while the page stays open
  return (
    <div class="main-area usage-page" data-testid="usage-page">
      <div class="usage-head"><h2>Usage &amp; budget</h2></div>
      <section class="usage-sec" aria-labelledby="usage-h-now">
        <h3 id="usage-h-now">Right now</h3>
        <div class="usage-cards">
          {usageCards(metersOf(u, now), now).map((c) => (
            <Card as="article" class="usage-card" key={c.id} data-testid={`usage-panel-${c.id}`}>
              <div class="usage-card-head">
                <ProviderMark provider={c.id} />
                <h4 class="usage-card-title" dir="auto">{c.title}</h4>
                {c.stateWord !== undefined && <Chip tone={c.stateWord.tone}>{c.stateWord.text}</Chip>}
              </div>
              {c.rows.map((r) => <UsageBar key={r.label} row={r} />)}
              {c.noData && <p class="usage-small">{NO_DATA}</p>}
              {c.showTickNote && <p class="usage-small">tick = time elapsed in the window</p>}
              {c.lines.map((l) => <p key={l} class="usage-small">{l}</p>)}
              {c.summary !== undefined && <QuotaSummaryLine source={c.summary} />}
              {c.note !== undefined && <p class="usage-note">{c.note}</p>}
            </Card>
          ))}
        </div>
      </section>
      <section class="usage-sec" aria-labelledby="usage-h-today">
        <h3 id="usage-h-today">Today by session</h3>
        <TodayUsageControl />
      </section>
      <section class="usage-sec" aria-labelledby="usage-h-limits">
        <h3 id="usage-h-limits">Monthly limits</h3>
        <BudgetLimitsControl />
      </section>
    </div>
  );
}
