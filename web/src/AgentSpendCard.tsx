// The usage page's card [lc85 e1]: estimated spending per agent for today / 7 / 30 days, from the Activity page's timeline answer (agentspend.ts). Every name is a text node.
import { useEffect } from "preact/hooks";
import { TIMELINE_RANGES, type TimelineRange } from "../../src/shared/timeline.ts";
import { agentSpend, spendText } from "./agentspend.ts";
import { members, personaIn, roleIn } from "./members.ts";
import { roleLine } from "./room/rolelabel.ts";
import { SpendSplit } from "./SpendSplit.tsx";
import { SpendTrend } from "./SpendTrend.tsx";
import { setTimelineRange, startTimeline, timelineRange, timelineSnapshot, timelineState } from "./timeline.ts";
import { groupText } from "./timelinefeed.ts";
import { useSignal } from "./useSignal.ts";

const RANGE_TEXT: Readonly<Record<TimelineRange, string>> = { today: "Today", "7d": "7 days", "30d": "30 days" };

/** Spending by agent [lc85 e1]: the Activity page's own request loop and range, running while this page is open. */
export function AgentSpendCard() {
  useSignal(members);
  const snap = useSignal(timelineSnapshot);
  const state = useSignal(timelineState);
  const range = useSignal(timelineRange);
  useEffect(() => startTimeline(), []);
  const spend = snap !== undefined && snap.range === range ? agentSpend(snap.answer) : undefined;
  return (
    <section class="usage-sec" aria-labelledby="usage-h-agents" data-testid="usage-agents">
      <h3 id="usage-h-agents">Spending by agent</h3>
      <div class="usage-block">
        <div class="usage-ranges" role="group" aria-label="Range">
          {TIMELINE_RANGES.map((r) => <button key={r} type="button" data-testid={`usage-agents-${r}`} aria-pressed={range === r} onClick={() => setTimelineRange(r)}>{RANGE_TEXT[r]}</button>)}
        </div>
        <p class="usage-small">Estimated, from recorded agent activity{spend?.incomplete === true ? " · incomplete" : ""}. Work that began before the range counts in full. Not part of the totals above: the two count differently.</p>
        {state === "noanswer" ? <p class="usage-small" role="status">No answer from the server</p> : spend === undefined && <p class="usage-small" role="status">Loading</p>}
        {spend !== undefined && spend.rows.length === 0 && <p class="usage-small">{spend.incomplete ? "Nothing read yet." : "No agent work in this range."}</p>}
        {spend !== undefined && spend.rows.length > 0 && (
          <ul class="usage-agents">
            {spend.rows.map((r) => {
              const session = r.plain === true ? undefined : r.group;
              const name = personaIn(session, r.role).name;
              const role = roleLine(name, roleIn(session, r.role));
              return (
                <li key={r.key}>
                  <span class="usage-agent-name" dir="auto">{name}{role !== undefined && ` · ${role}`} <span class="usage-small">{groupText(r.group, r.plain)}</span></span>
                  <span class="usage-agent-usd">{spendText(r.usd) ?? <span class="usage-small">no cost recorded</span>}</span>
                </li>
              );
            })}
          </ul>
        )}
        {snap !== undefined && spend !== undefined && spend.rows.length > 0 && <SpendSplit answer={snap.answer} incomplete={spend.incomplete} />}
        {snap !== undefined && spend !== undefined && spend.rows.length > 0 && <SpendTrend answer={snap.answer} incomplete={spend.incomplete} />}
      </div>
    </section>
  );
}
