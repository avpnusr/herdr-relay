// lc89 §13: spending by provider and by model, from the same timeline answer and range as "Spending by agent". Provider and model ids are recorded text: text nodes only.
import type { TimelineAnswer } from "../../src/shared/timeline.ts";
import { spendSplit, spendText, type SplitRow } from "./agentspend.ts";

export function SpendSplit({ answer, incomplete }: { answer: TimelineAnswer; incomplete: boolean }) {
  const { providers, models, unattributed } = spendSplit(answer);
  const groups: [string, string, SplitRow[]][] = [["provider", "By provider", providers], ["model", "By model", models]];
  if (providers.length === 0 && unattributed === 0) return null; // no cost recorded: the agent list already says so
  return (
    <div class="usage-split" data-testid="usage-split">
      {groups.map(([id, title, rows]) => (
        <div key={id} data-testid={`usage-split-${id}`}>
          <h4>{title}</h4>
          <ul class="usage-agents">
            {rows.map((r) => (
              <li key={r.name}>
                <span class="usage-agent-name" dir="auto">{r.name}</span>
                <span class="usage-agent-usd">{spendText(r.usd) ?? <span class="usage-small">no cost recorded</span>}</span>
              </li>
            ))}
            {spendText(unattributed) !== undefined && (
              <li>
                <span class="usage-agent-name">Unattributed <span class="usage-small">no provider and model recorded</span></span>
                <span class="usage-agent-usd">{spendText(unattributed)}</span>
              </li>
            )}
          </ul>
        </div>
      ))}
      <p class="usage-small">The same estimated amounts, grouped two ways. Estimated{incomplete ? " · incomplete" : ""}.</p>
    </div>
  );
}
