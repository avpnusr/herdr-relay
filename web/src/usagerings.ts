// The header's usage rings [lc76-1c]: which window a ring shows, its level and words, the popover's facts and today's spending. Pure; no new calculation (meters.ts, usageview.ts).
import type { Failover, QuotaGuard } from "../../src/shared/quotaguard.ts";
import type { DayUsage } from "../../src/shared/usageday.ts";
import { meterChip, meterRows, type Meter, type MeterWindow } from "./meters.ts";
import { usageRows } from "./room/usageview.ts";
import { providerKey, type MarkKey } from "./ui/providermark.ts";
import { clampPct, levelOf, usd2, type Level, type Row } from "./usageformat.ts";

export interface Ring {
  id: string; mark: MarkKey; title: string;
  percent?: number; window?: string; // both absent in an error state: no number is invented
  level: Level; dim: boolean;
  alt: boolean; // a window other than the shortest one is shown
  aria: string;
}

const SHORT: Record<string, string> = { "5h": "5h", session: "5h", "7d": "wk", week: "wk", credit: "credit", credits: "credit" };
const shortName = (w: MeterWindow): string => (Object.hasOwn(SHORT, w.id) ? SHORT[w.id]! : (w.chipLabel?.split(" ")[1] ?? w.id));
const WORDS: Record<Level, string> = { ok: "", warn: "Running high: ", crit: "Nearly used up: " };
const RANK: Record<Level, number> = { ok: 0, warn: 1, crit: 2 };

/** The ring of one meter; none while unconfigured or without a reading. The shortest window (the adapters list it first), unless another is >= 80 % AND higher. */
export function ringOf(m: Meter, nowMs: number): Ring | undefined {
  const chip = meterChip(m, nowMs);
  if (chip === undefined) return undefined;
  const base = { id: m.id, mark: providerKey(m.id), title: m.title };
  const first = m.windows[0];
  if (first === undefined || (m.state !== "ok" && m.state !== "stale")) return { ...base, level: chip.level, dim: chip.dim, alt: false, aria: chip.aria };
  const w = m.windows.reduce((a, b) => (b.usedPercent >= 80 && b.usedPercent > a.usedPercent ? b : a), first);
  const own = meterChip({ ...m, windows: [w] }, nowMs)!;
  const percent = Math.round(clampPct(w.usedPercent));
  const level = levelOf(clampPct(w.usedPercent));
  return { ...base, percent, window: shortName(w), level, dim: own.dim, alt: w !== first, aria: `${WORDS[level]}${w.aria === undefined ? `${m.title} ${w.label} ${percent} % used` : own.aria}` };
}

export const ringsOf = (meters: readonly Meter[], nowMs: number): Ring[] => meters.flatMap((m) => ringOf(m, nowMs) ?? []);

/** Worst level first, then the higher percent: the one ring a narrow phone shows. */
export const mostCritical = (rings: readonly Ring[]): Ring | undefined =>
  rings.reduce<Ring | undefined>((a, b) => (a === undefined || RANK[b.level] - RANK[a.level] > 0 || (b.level === a.level && (b.percent ?? -1) > (a.percent ?? -1)) ? b : a), undefined);

/** What the popover says about a meter: every window as a usage bar (with what is left), the near-limit sentence, the meter's note and lines. */
export function ringDetail(m: Meter, nowMs: number): { sentence?: string; note?: string; rows: Row[]; lines: string[] } {
  const rows = meterRows(m, nowMs).map((r, i): Row => {
    const w = m.windows[i]!;
    const text = w.text ?? (w.reset === true ? r.text : `${r.text}, ${100 - r.percent}% left`);
    return { ...r, text: m.state === "ok" ? text : `${text} · last reading` };
  });
  const sentence = usageRows({ meters: [m], budget: undefined, quota: undefined, today: undefined, now: nowMs }).sentence;
  return { ...(sentence !== undefined ? { sentence } : {}), ...(m.note !== undefined ? { note: m.note } : {}), rows, lines: m.lines ?? [] };
}

/** The quota guard's switching setting in words; nothing while it is off or not loaded. */
export const switchingLine = (quota: { guard: QuotaGuard; failover: Failover } | undefined, nowMs: number): string | undefined =>
  usageRows({ meters: [], budget: undefined, quota, today: undefined, now: nowMs }).rows.find((r) => r.id === "failover")?.detail;

const SPEND_STALE_MS = 3 * 60_000; // asked every 30 s: an older answer is from before a lost connection, maybe from yesterday

/** Today's estimated spend of all sessions; nothing without a recent answer or with nothing spent. */
export function spendOf(today: { day: DayUsage; at: number } | undefined, nowMs: number): { amount: string; aria: string } | undefined {
  const day = today && nowMs - today.at <= SPEND_STALE_MS ? today.day : undefined;
  if (day === undefined || !Number.isFinite(day.totalUsd) || !(day.totalUsd > 0)) return undefined;
  const usd = `$${usd2(day.totalUsd)}`;
  const more = day.partial || (day.unpricedReplies ?? 0) > 0; // [lc130-u3c] replies without a price are not in the total
  return { amount: more ? `${usd}+` : usd, aria: `Estimated spending today: ${more ? "at least " : ""}${usd}` };
}
