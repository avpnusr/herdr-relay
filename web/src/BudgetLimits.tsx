// "Monthly limits" [lc55] in the Quota tab: each herdr session's list-price spend this month, its limit (an input) and a state word.
// [lc115] A paused row offers "Raise limit and resume" and "Continue without limit this month", a continued one "Re-enable limit"; the first and last open a form under the row (one at a time, saved only by its button).
// The limits are one server setting (budgetPending); spent and state come from the ask loop in budgets.ts. Every session name is herdr text and a text node. The loop runs only while this row is mounted.
import { useEffect, useRef, useState } from "preact/hooks";
import { PUT_TABLE } from "../../src/shared/settings.ts";
import { BAD_LIMIT, BUDGET_ANSWER_MS, budgetAnswer, budgetPending, budgetsStatus, budgetsValue, budgetState, continueThisMonth, enableLimit, formView, pokeBudgets, putLimit, raiseLimit, rowView, startBudgets, trackOutcome, type Follow, type FormMode } from "./budgets.ts";
import { nowMs } from "./clock.ts";
import { landOn } from "./usagepage.ts";
import { unpricedText } from "./usageformat.ts";
import { useSignal } from "./useSignal.ts";

/** `land`: the session an alert tap named, given once the page above is settled; its row gets the focus once the answer is there. */
export function BudgetLimitsControl({ land, onLanded }: { land?: string | undefined; onLanded?(): void }) {
  const snap = useSignal(budgetAnswer);
  const state = useSignal(budgetState);
  const saved = useSignal(budgetsValue);
  const st = useSignal(budgetsStatus);
  const [draft, setDraft] = useState<{ session: string; text: string } | undefined>();
  const [bad, setBad] = useState(false);
  useEffect(() => startBudgets(), []); // asks at once, loops while visible, the disposer stops it
  const [form, setForm] = useState<{ session: string; mode: FormMode; text: string } | undefined>();
  const [follow, setFollow] = useState<Follow | undefined>(); // the raise or re-enable that was sent
  const opener = useRef<HTMLElement | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, [form?.session, form?.mode]);
  useEffect(() => {
    if (follow === undefined || follow.since !== undefined || st.kind !== "saved") return;
    setFollow({ ...follow, since: nowMs() });
    pokeBudgets();
  }, [follow, st.kind]);
  useEffect(() => {
    if (follow?.since === undefined) return;
    const t = setTimeout(() => setFollow((f) => f && { ...f, late: true }), BUDGET_ANSWER_MS);
    return () => clearTimeout(t);
  }, [follow?.since]);
  useEffect(() => {
    if (follow === undefined) return;
    const next = trackOutcome(follow, snap);
    if (next !== follow) setFollow(next);
  }, [follow, snap]);

  const open = (session: string, mode: FormMode, button: HTMLElement): void => {
    opener.current = button;
    setForm({ session, mode, text: String(budgetsValue.get().sessions[session]!.limit) });
  };
  const close = (): void => { setForm(undefined); opener.current?.focus(); };

  /** blur or Enter: an invalid entry puts the shown value back and says why; an unchanged one sends nothing. */
  const commit = (session: string, text: string): void => {
    setDraft(undefined);
    const next = putLimit(saved, session, text);
    if (next === undefined) { setBad(true); return; }
    setBad(false);
    if (!PUT_TABLE.budgets.equal(next, saved)) { setFollow(undefined); budgetPending.save(next); }
  };

  const a = snap?.a;
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (land === undefined || a === undefined) return;
    const row = [...(root.current?.querySelectorAll<HTMLElement>('[data-testid="budget-row"]') ?? [])].find((e) => e.dataset.session === land);
    // a focus move would blur a field being typed in, and blur saves [lc113-a9fix2]
    if (draft === undefined) landOn(row ?? document.getElementById("usage-h-limits"));
    onLanded?.();
  }, [land, a === undefined]);
  const unpriced = unpricedText(a?.unpricedReplies);
  const loop = state === "noanswer" ? "No answer: the server is busy, or older than this app (restart it)" : a === undefined ? "Loading" : "";
  const after = follow !== undefined && st.kind === "saved"
    ? follow.done ?? (follow.late || state === "noanswer" ? { text: "Saved. The session's state is not confirmed yet.", kind: "idle" } : { text: "Saved. Checking the session…", kind: "saving" })
    : undefined;
  const status = bad ? BAD_LIMIT : st.kind === "saving" ? "Saving…" : after?.text ?? st.text ?? loop;

  return (
    <div ref={root} class="usage-block budget-limits" data-testid="budget-limits">
      <p class="usage-small">List-price estimate, not a bill. A limit cannot stop a model without a price.</p>
      {unpriced !== undefined && <p class="usage-small">{`This month, ${unpriced}.`}</p>}
      {a !== undefined && a.reading && <p class="usage-small">Still reading the session files, totals may be low.</p>}
      {a !== undefined && a.partial && <p class="usage-small">Incomplete: some files could not be read, totals may be low.</p>}
      {a?.rows.map((row) => {
        const v = rowView(row, a.month);
        const shown = row.container === true || saved.sessions[row.session] === undefined ? "" : String(saved.sessions[row.session]!.limit); // the setting is the truth for the field: the answer lags up to 30 s
        const entry = row.container !== true && Object.hasOwn(saved.sessions, row.session) ? saved.sessions[row.session] : undefined;
        const mine = entry !== undefined && form?.session === row.session ? form : undefined;
        const fv = mine && formView({ ...row, limit: entry!.limit }, a, state, mine.mode, mine.text);
        return (
          <div key={row.session} class="budget-row" data-testid="budget-row" data-session={row.session} role="group" aria-label={row.session}>
            <span class="budget-name">{row.session}</span>
            {/* [lc130-u3c] the answer counts unpriced replies for all sessions together: a row without priced cost may be one of them */}
            <span class="budget-spent">{row.spent === 0 && unpriced !== undefined ? "No cost recorded" : `$${v.spent}`}</span>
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
            {row.state === "paused" && entry !== undefined && (
              <span class="budget-acts">
                <button type="button" class="budget-act" data-testid="budget-raise" onClick={(e) => open(row.session, "raise", e.currentTarget)}>Raise limit and resume</button>
                <button type="button" class="budget-continue" data-testid="budget-continue" onClick={() => { setFollow(undefined); budgetPending.save(continueThisMonth(saved, row.session, a.month)); }}>Continue without limit this month</button>
              </span>
            )}
            {row.state === "continued" && entry !== undefined && (
              <button type="button" class="budget-act" data-testid="budget-enable" onClick={(e) => open(row.session, "enable", e.currentTarget)}>Re-enable limit</button>
            )}
            {mine && fv && (
              <form
                class="budget-form" data-testid="budget-form"
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (fv.off) return;
                  const next = mine.mode === "raise" ? raiseLimit(budgetsValue.get(), row.session, mine.text, row.spent) : enableLimit(budgetsValue.get(), row.session, mine.text);
                  if (next === undefined) return;
                  setBad(false);
                  setFollow({ session: row.session, mode: mine.mode });
                  if (budgetPending.save(next)) close(); // offline: the typed amount stays
                }}
              >
                <label class="budget-form-label">
                  <span>{`New monthly limit in USD for ${row.session}`}</span>
                  <input
                    ref={field} class="budget-input" type="text" inputMode="decimal" data-testid="budget-form-amount" aria-describedby="budget-form-note"
                    value={mine.text} onInput={(e) => setForm({ ...mine, text: (e.target as HTMLInputElement).value })}
                  />
                </label>
                <p id="budget-form-note" class="usage-small budget-form-note" data-testid="budget-form-note" aria-live="polite">{fv.note}{fv.warn !== undefined && <><br />{fv.warn}</>}</p>
                <button type="submit" class="budget-act primary" data-testid="budget-form-save" disabled={fv.off}>{fv.button}</button>
                <button type="button" class="budget-act" data-testid="budget-form-cancel" onClick={close}>Cancel</button>
              </form>
            )}
          </div>
        );
      })}
      <p class="usage-small">Counting starts when the budget guard is installed. A long model call can overshoot the limit.</p>
      <p class="usage-small budget-status" data-testid="budget-status" role="status" data-kind={bad ? "error" : after?.kind ?? st.kind}>{status}</p>
    </div>
  );
}
