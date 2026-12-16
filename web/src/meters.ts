// lc52: the provider-neutral meter model and its two renderings (status-bar chip, Settings rows). Pure: no DOM, no signals. Adapters (meteradapters.ts) turn a source into a Meter;
// everything here reproduces what the retired per-provider chip and row functions did, generically. Units: resetsAt and checkedAt are epoch MILLISECONDS, windowSec is seconds, pace() takes seconds.
import { clampPct, levelOf, pace, paceSentenceOf, resetFrom, type Chip, type Level, type Pace, type Row } from "./usageformat.ts";

export type MeterState = "ok" | "stale" | "unconfigured" | "unauthorized" | "rate_limited" | "unavailable";

export interface MeterWindow {
  id: string; label: string; usedPercent: number;
  resetsAt?: number; windowSec?: number; // ms; seconds. No windowSec = the app never invents a length: no tick, no pace
  chipLabel?: string; chipValue?: string; aria?: string;
  text?: string; raw?: string;
  reset?: boolean; resetNote?: string; // a window KNOWN to have reset (the adapter sets usedPercent 0)
}

export interface Meter {
  id: string; providers: string[]; title: string; source: "api" | "headers" | "budget";
  state: MeterState; checkedAt?: number; partial?: boolean; note?: string; lines?: string[]; windows: MeterWindow[];
}

/** The one table of error states: text and level of the chip (an error state wins over a good last reading, as the retired radius chip did). */
const ERROR_CHIP: Partial<Record<MeterState, { suffix: string; level: Level; dim: boolean }>> = {
  unauthorized: { suffix: "key rejected", level: "crit", dim: false },
  rate_limited: { suffix: "busy", level: "warn", dim: true },
  unavailable: { suffix: "unavailable", level: "warn", dim: true },
};

const finite = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n);

/** The pace of a window NOW; only with BOTH a reset time and a length. */
function windowPace(w: MeterWindow, nowMs: number): Pace | undefined {
  if (!finite(w.resetsAt) || !finite(w.windowSec)) return undefined;
  return pace(clampPct(w.usedPercent) / 100, w.resetsAt / 1000, w.windowSec, nowMs / 1000);
}

/** The pace sentence of a window (chip aria and row); undefined when it has no length or no reset time. */
const sentenceOf = (w: MeterWindow, nowMs: number): string | undefined =>
  finite(w.resetsAt) && finite(w.windowSec) ? paceSentenceOf(clampPct(w.usedPercent) / 100, w.resetsAt / 1000, w.windowSec, nowMs) : undefined;

/** The status-bar pill of a meter: a text chip for an error state, nothing while unconfigured or without a reading, else the FIRST window. */
export function meterChip(m: Meter, nowMs: number): Chip | undefined {
  if (m.state === "unconfigured") return undefined;
  const err = ERROR_CHIP[m.state];
  if (err !== undefined) { const text = `${m.title.toLowerCase()} ${err.suffix}`; return { label: text, value: "", level: err.level, dim: err.dim, aria: text }; }
  const w = m.windows[0];
  if (w === undefined) return undefined;
  const label = w.chipLabel ?? m.id;
  const stale = m.state === "stale";
  const aria = w.aria ?? label; // adapters always set aria: this fallback must never fire in production
  if (w.reset === true) return { label, value: w.chipValue ?? "0% · reset", percent: 0, level: "ok", dim: stale, aria }; // known reset: no stale percent, no pace
  const p = clampPct(w.usedPercent);
  if (stale) return { label, value: w.chipValue ?? `${Math.round(p)}%`, percent: p, level: levelOf(p), dim: true, aria }; // a stale reading says nothing about the pace now
  const pc = windowPace(w, nowMs);
  const sentence = sentenceOf(w, nowMs);
  return {
    label, value: w.chipValue ?? `${Math.round(p)}%${pc?.fast ? " ▲" : ""}`, percent: p, ...(pc ? { tick: pc.elapsed } : {}), level: levelOf(p), dim: false,
    aria: sentence !== undefined ? `${aria}. ${sentence}` : aria,
  };
}

/** The Settings rows of a meter: one per window, in EVERY state (an error state keeps the last reading drawn). Row percent is rounded, its level comes from the unrounded value. */
export function meterRows(m: Meter, nowMs: number): Row[] {
  return m.windows.map((w): Row => {
    if (w.reset === true) { // the reset note wins over stale, as the retired claude rows did
      return { label: w.label, percent: 0, level: "ok", text: "Reset", ...(w.resetNote !== undefined ? { pace: w.resetNote } : {}), reset: "reset", ...(finite(w.resetsAt) ? { resetAtMs: w.resetsAt } : {}) };
    }
    const p = clampPct(w.usedPercent);
    const withPace = m.state === "ok";
    const pc = withPace ? windowPace(w, nowMs) : undefined;
    const sentence = withPace ? sentenceOf(w, nowMs) : undefined;
    const reset = finite(w.resetsAt) ? resetFrom(nowMs, w.resetsAt) : undefined;
    return {
      label: w.label, percent: Math.round(p), level: levelOf(p), text: w.text ?? `${Math.round(p)}% used`,
      ...(w.raw !== undefined ? { raw: w.raw } : {}), ...(sentence !== undefined ? { pace: sentence } : {}), ...(pc ? { tick: pc.elapsed } : {}), ...reset,
    };
  });
}

/** How many meter chips the status bar shows before the `+N` chip: phone and wide screen. */
export const KEEP_PHONE = 2;
export const KEEP_WIDE = 4;

export interface MeterChip { id: string; chip: Chip }

const SEVERITY: Record<Level, number> = { crit: 0, warn: 1, ok: 2 };

/** The chips of all meters, worst level first (a text chip counts with its level); the sort is stable, so equal levels keep the meter order. */
export function orderedChips(meters: Meter[], nowMs: number): MeterChip[] {
  const chips: MeterChip[] = [];
  for (const m of meters) { const chip = meterChip(m, nowMs); if (chip !== undefined) chips.push({ id: m.id, chip }); }
  return chips.sort((a, b) => SEVERITY[a.chip.level] - SEVERITY[b.chip.level]);
}

/** The `+N` chip: how many chips do not fit after the first `keep`, coloured by the worst of those. undefined when all fit. */
export function overflowOf(chips: MeterChip[], keep: number): { n: number; level: Level } | undefined {
  if (chips.length <= keep) return undefined;
  const hidden = chips.slice(keep);
  return { n: hidden.length, level: hidden.reduce<Level>((w, c) => (SEVERITY[c.chip.level] < SEVERITY[w] ? c.chip.level : w), "ok") };
}
