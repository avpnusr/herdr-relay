// The view model of the Usage & budget page [lc67 C2-T1b]: one card per meter, from `metersOf` + `meterRows` (nothing is invented: a meter without window data says so).
import type { BudgetAnswer, Budgets } from "../../src/shared/budgets.ts";
import type { DayUsage } from "../../src/shared/usageday.ts";
import type { Meter, MeterState } from "./meters.ts";
import { meterRows } from "./meters.ts";
import { usd2, type Row, unpricedText } from "./usageformat.ts";
import { providerKey, type MarkKey } from "./ui/providermark.ts";
import type { Tone } from "./ui/uiview.ts";

/** The meters the quota guard knows (its summary line exists for these three only; a generated meter has none). */
export const LEGACY = ["claude", "ollama", "radius"] as const;
export type LegacyId = (typeof LEGACY)[number];
export const legacyId = (id: string): LegacyId | undefined => LEGACY.find((l) => l === id);

export const NO_DATA = "No quota data";

export interface StateWord { text: string; tone: Tone }
const WORDS: Readonly<Record<Exclude<MeterState, "ok">, StateWord>> = {
  stale: { text: "Stale reading", tone: "pause" },
  unconfigured: { text: "Not set up", tone: "neutral" },
  unauthorized: { text: "Key rejected", tone: "err" },
  rate_limited: { text: "Busy, try again later", tone: "attn" },
  unavailable: { text: "Unavailable", tone: "attn" },
};

/** The words for a meter state (the colour of a chip is never the only signal); an ok meter says nothing. */
export const stateWord = (s: MeterState): StateWord | undefined => (s === "ok" ? undefined : WORDS[s]);

export interface UsageCardView {
  id: string; title: string; mark: MarkKey; stateWord?: StateWord; rows: Row[];
  /** the guard's summary line is shown for this source */ summary?: LegacyId;
  /** No window data at all (and not merely "not set up"): the card says so instead of drawing a bar. */
  noData: boolean; showTickNote: boolean; lines: string[]; note?: string;
  /** the unrounded readings, for the card's details only */ raws: string[];
}

/** One convention on every surface [lc85 d1]: % used. A bare "% left" is the same fact and is dropped; an adapter's amount ("$8 of $10 left", "2 / 10 USD") stays as a second line. */
export function usedView(row: Row): { head: string; amount?: string } {
  if (row.text === "Reset") return { head: row.text };
  const head = `${row.percent}% used`;
  return row.text === head || /^(\d+% used, )?\d+% left$/.test(row.text) ? { head } : { head, amount: row.text };
}

export interface Stat { id: "today" | "month" | "limits"; label: string; value: string; note: string }

/** The top row of the page [lc85 d1], from what the two controls below already ask for. Unknown is a dash with the reason; an incomplete month with nothing spent is unknown, not $0. */
export function summaryStats(day: DayUsage | undefined, month: BudgetAnswer | undefined, saved: Budgets | undefined, dayDead: boolean, monthDead: boolean): Stat[] {
  const missing = (dead: boolean): string => (dead ? "No answer from the server" : "Loading");
  const known = month !== undefined && (!(month.partial || month.reading) || month.rows.some((r) => r.spent > 0)); // nothing read yet is not $0
  const container = new Set(month?.rows.filter((r) => r.container === true).map((r) => r.session));
  const limits = Object.entries(saved?.sessions ?? {}).filter(([name]) => !container.has(name)).map(([, v]) => v.limit);
  const paused = month?.rows.filter((r) => r.state === "paused").length ?? 0;
  const money = (n: number): string => `$${usd2(n)}`;
  const sum = (ns: number[]): number => ns.reduce((a, b) => a + b, 0);
  // [lc130-u3c] a total without a single priced reply is unknown, not $0.00
  const unpricedDay = unpricedText(day?.unpricedReplies);
  const unpricedMonth = unpricedText(month?.unpricedReplies);
  const spentMonth = month === undefined ? 0 : sum(month.rows.map((r) => r.spent));
  const and = (note: string, unpriced: string | undefined): string => (unpriced === undefined ? note : `${note} · ${unpriced}`);
  return [
    {
      id: "today", label: "Estimated today", value: day === undefined ? "—" : unpricedDay !== undefined && !(day.totalUsd > 0) ? "Price unknown" : money(day.totalUsd),
      note: day === undefined ? missing(dayDead) : and(`Since midnight${day.partial ? " · incomplete" : ""}`, unpricedDay),
    },
    {
      id: "month", label: "This month, estimated", value: unpricedMonth !== undefined && !(spentMonth > 0) ? "Price unknown" : known ? money(spentMonth) : "—",
      note: month === undefined ? missing(monthDead) : !known && unpricedMonth === undefined ? "Not available" : and(`Since the 1st, sessions the budget guard counts${month.partial || month.reading ? " · incomplete" : ""}`, unpricedMonth),
    },
    {
      id: "limits", label: "Monthly limits", value: saved === undefined ? "—" : limits.length === 0 ? "No limit set" : money(sum(limits)),
      note: saved === undefined ? "Loading" : limits.length === 0 ? "Set one under Monthly limits below" : `Sum of ${limits.length} session limit${limits.length === 1 ? "" : "s"}${paused > 0 ? ` · ${paused} paused` : ""}`,
    },
  ];
}

export function usageCards(meters: readonly Meter[], now: number): UsageCardView[] {
  return meters.map((m) => {
    const rows = meterRows(m, now);
    const word = stateWord(m.state);
    const legacy = legacyId(m.id);
    return {
      id: m.id, title: m.title, mark: providerKey(m.id), ...(word !== undefined ? { stateWord: word } : {}), ...(legacy !== undefined ? { summary: legacy } : {}), rows,
      noData: rows.length === 0 && m.state !== "unconfigured", showTickNote: rows.some((r) => r.tick !== undefined), lines: m.lines ?? [], ...(m.note ? { note: m.note } : {}),
      raws: m.windows.filter((w) => w.raw !== undefined).map((w) => `${w.label}: ${w.raw}`),
    };
  });
}

/** A section's request has its answer, or will not get one: its height is settled [lc113-a9fix]. */
export const requestDone = (answered: boolean, state: "idle" | "waiting" | "noanswer"): boolean => answered || state === "noanswer";

/** Where an alert tap lands [lc113-a9]: focus it (any element, made focusable) and bring it into view. */
export function landOn(el: Pick<HTMLElement, "tabIndex" | "focus" | "scrollIntoView"> | null | undefined): void {
  if (!el) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center" });
}
