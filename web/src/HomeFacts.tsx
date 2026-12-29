// [lc130] Home's side column: the Diagnostics verdict with its numbers, today's spend, budget warnings and provider limits. It runs the three existing ask loops
// (ref counted, paused while the page is hidden). A number that is not known says "Not available", never 0.
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { Ago } from "./Ago.tsx";
import { budgetAnswer, rowView, startBudgets } from "./budgets.ts";
import { nowMs } from "./clock.ts";
import { ageText, diagSnapshot, diagState, startDiag } from "./diag.ts";
import { diskLine, gb, nextStep, quotaReadings, verdict, versionSummary } from "./diagverdict.ts";
import { browserCommit, LEVEL_TEXT, SUMMARY_TEXT } from "./DiagnosticsTab.tsx";
import { openPanel } from "./panelstate.ts";
import { activityHref, usageHref } from "./route.ts";
import { connection, sessions, usage } from "./store.ts";
import { unpricedText, usd2 } from "./usageformat.ts";
import { daySnapshot, startDay } from "./usagetoday.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";

const NA = "Not available";
const PROVIDERS = [["claude", "Claude"], ["ollama", "Ollama"], ["radius", "Radius"], ["openai", "OpenAI"]] as const;

/** `at`: when the answer behind the value arrived; the loops can stop, so an old amount must show its age. */
function Fact({ label, value, at }: { label: string; value: string; at?: number }) {
  return (
    <div class="home-fact">
      <dt>{label}</dt>
      <dd>
        {value}
        {at !== undefined && <span class="home-dim home-age">Updated <Ago at={at} text={ageText(nowMs(), at)} /></span>}
      </dd>
    </div>
  );
}

/** A render helper: on a phone the block is closed, with `summary` as what stays visible. */
function block(kind: string, title: string, fold: boolean, summary: ComponentChildren, body: ComponentChildren) {
  return fold ? (
    <details class={`home-box home-${kind}`}>
      <summary>{title}{summary}</summary>
      {body}
    </details>
  ) : (
    <section class={`home-box home-${kind}`} aria-label={title}>
      <h2>{title}</h2>
      <p class="home-summary">{summary}</p>
      {body}
    </section>
  );
}

export function HomeHealth({ fold }: { fold: boolean }) {
  const snap = useSignal(diagSnapshot);
  const state = useSignal(diagState);
  const conn = useSignal(connection);
  const sess = useSignal(sessions);
  const u = useSignal(usage);
  useNow(5_000); // a reading that went old turns the verdict to Unknown
  useEffect(() => startDiag(), []);
  const now = nowMs();
  const v = verdict({ diag: snap?.diag, snapshotAt: snap?.at, now, connection: conn, sessions: sess, usage: u });
  const d = snap?.diag;
  const version = d === undefined ? "same" : versionSummary({ ...d.versions, browser: browserCommit() });
  return block("health", "Health", fold,
    <strong class="home-verdict" data-testid="home-verdict" data-level={v.level}> {LEVEL_TEXT[v.level]}</strong>,
    <>
      {v.reasons.length > 0 && <ul class="home-reasons">{v.reasons.map((r) => <li key={r}>{r} <span class="home-dim">{nextStep(r)}</span></li>)}</ul>}
      <dl class="home-facts">
        <Fact label="Memory" value={d === undefined || d.memTotalB <= 0 ? NA : `${gb(d.memFreeB)} free of ${gb(d.memTotalB)}`} />
        {d === undefined || d.disks.length === 0 ? <Fact label="Disk" value={NA} /> : d.disks.map((k) => <Fact key={k.id} label={`Disk ${k.id}`} value={diskLine(k)} />)}
        <Fact label="Load" value={d?.load5 === undefined || d.cores <= 0 ? NA : `${(d.load5 / d.cores).toFixed(2)} per core, ${d.cores} cores`} />
        <Fact label="Connection" value={conn === "up" ? "Connected" : "Lost"} />
      </dl>
      {version !== "same" && <p class="home-dim">{SUMMARY_TEXT[version]}</p>}
      <p class="home-dim" role="status">
        {state === "noanswer" ? "No answer: the server is probably older than this app." : snap === undefined ? "No reading yet" : <>Updated <Ago at={snap.at} text={ageText(now, snap.at)} /></>}
      </p>
      <button type="button" class="home-act link" data-testid="home-diag-open" onClick={() => openPanel("diagnostics")}>Diagnostics</button>
    </>,
  );
}

export function HomeSpend({ fold }: { fold: boolean }) {
  const today = useSignal(daySnapshot);
  const day = today?.day;
  const budgeted = useSignal(budgetAnswer);
  const budget = budgeted?.a;
  const u = useSignal(usage);
  useNow(30_000);
  useEffect(() => startDay(), []);
  useEffect(() => startBudgets(), []);
  const readings = quotaReadings(u, nowMs());
  const limits = PROVIDERS.flatMap(([key, name]) => { const q = readings[key]; return q === undefined ? [] : [`${name} ${Math.round(q.percent)} % used`]; }).join("; ");
  // zero without a single row is not "$0.00": nothing was recorded, or (partial) nothing could be read
  // [lc130-u3c] a reply without a price is named, never counted as zero
  const unpriced = unpricedText(day?.unpricedReplies);
  const amount = day !== undefined && day.totalUsd > 0 ? `$${usd2(day.totalUsd)}` : undefined;
  const spent = day === undefined ? NA : amount === undefined && unpriced === undefined ? (day.partial ? NA : "Nothing recorded today")
    : [amount, unpriced, day.partial ? "incomplete" : undefined].filter(Boolean).join(" · ");
  const warned = budget?.rows.filter((r) => r.state === "warn" || r.state === "paused").map((r) => `${sanitizeLabel(r.session)}: ${rowView(r, budget.month).text}`).join("; ");
  const budgets = budget === undefined ? NA
    : [warned || (budget.rows.some((r) => r.limit !== undefined) ? "No budget warnings" : "No limits set"), unpricedText(budget.unpricedReplies), budget.partial ? "incomplete" : undefined].filter(Boolean).join(" · ");
  return block("spend", "Spend and limits", fold, null,
    <>
      <dl class="home-facts">
        <Fact label="Spend today (estimated, Pi sessions)" value={spent} at={today?.at} />
        <Fact label="Budgets" value={budgets} at={budgeted?.at} />
        <Fact label="Provider limits" value={limits || NA} />
      </dl>
      <p class="home-links">
        <a class="home-act" href={usageHref()}>Usage &amp; budget</a>
        <a class="home-act" href={activityHref()}>Activity</a>
      </p>
    </>,
  );
}
