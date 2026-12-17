// "Monthly limits" [lc55] in the Quota tab: each herdr session's list-price spend this month, its limit (an input), a state word and, for a paused session, "Continue this month".
// The limits are one server setting (budgetPending); spent and state come from the ask loop in budgets.ts. Every session name is herdr text and a text node. The loop runs only while this row is mounted.
import { useEffect, useState } from "preact/hooks";
import { PUT_TABLE } from "../../src/shared/settings.ts";
import { budgetAnswer, budgetPending, budgetsStatus, budgetsValue, budgetState, continueThisMonth, putLimit, rowView, startBudgets } from "./budgets.ts";
import { useSignal } from "./useSignal.ts";

const BAD_LIMIT = "Enter an amount from 0.01 to 100000 with at most 2 decimals, or leave it empty for no limit.";

export function BudgetLimitsControl() {
  const snap = useSignal(budgetAnswer);
  const state = useSignal(budgetState);
  const saved = useSignal(budgetsValue);
  const st = useSignal(budgetsStatus);
  const [draft, setDraft] = useState<{ session: string; text: string } | undefined>();
  const [bad, setBad] = useState(false);
  useEffect(() => startBudgets(), []); // asks at once, loops while visible, the disposer stops it

  /** blur or Enter: an invalid entry puts the shown value back and says why; an unchanged one sends nothing. */
  const commit = (session: string, text: string): void => {
    setDraft(undefined);
    const next = putLimit(saved, session, text);
    if (next === undefined) { setBad(true); return; }
    setBad(false);
    if (!PUT_TABLE.budgets.equal(next, saved)) budgetPending.save(next);
  };

  const a = snap?.a;
  const loop = state === "noanswer" ? "No answer: the server is busy, or older than this app (restart it)" : a === undefined ? "Loading" : "";
  const status = bad ? BAD_LIMIT : st.kind === "saving" ? "Saving…" : st.text ?? loop;

  return (
    <div class="usage-block budget-limits" data-testid="budget-limits">
      <p class="usage-small">List-price estimate, not a bill.</p>
      {a !== undefined && a.reading && <p class="usage-small">Still reading the session files, totals may be low.</p>}
      {a !== undefined && a.partial && <p class="usage-small">Incomplete: some files could not be read, totals may be low.</p>}
      {a?.rows.map((row) => {
        const v = rowView(row, a.month);
        const shown = row.container === true || saved.sessions[row.session] === undefined ? "" : String(saved.sessions[row.session]!.limit); // the setting is the truth for the field: the answer lags up to 30 s
        return (
          <div key={row.session} class="budget-row" data-testid="budget-row">
            <span class="budget-name">{row.session}</span>
            <span class="budget-spent">{`$${v.spent}`}</span>
            {row.container !== true && (
              <input
                class="budget-input" type="text" inputMode="decimal" data-testid="budget-input" aria-label={`Monthly limit in USD for ${row.session}`}
                value={draft?.session === row.session ? draft.text : shown}
                onInput={(e) => setDraft({ session: row.session, text: (e.target as HTMLInputElement).value })}
                onBlur={(e) => commit(row.session, (e.target as HTMLInputElement).value)}
                onKeyDown={(e) => { if (e.key === "Enter") commit(row.session, (e.target as HTMLInputElement).value); }}
              />
            )}
            <span class="budget-state" data-tone={v.tone}>{v.text}</span>
            {row.state === "paused" && row.container !== true && (
              <button type="button" class="budget-continue" data-testid="budget-continue" onClick={() => budgetPending.save(continueThisMonth(saved, row.session, a.month))}>Continue this month</button>
            )}
          </div>
        );
      })}
      <p class="usage-small">Counting starts when the budget guard is installed. A long model call can overshoot the limit.</p>
      <p class="usage-small budget-status" data-testid="budget-status" role="status" data-kind={bad ? "error" : st.kind}>{status}</p>
    </div>
  );
}
