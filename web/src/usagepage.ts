// The view model of the Usage & budget page [lc67 C2-T1b]: one card per meter, from `metersOf` + `meterRows` (nothing is invented: a meter without window data says so).
import type { Meter, MeterState } from "./meters.ts";
import { meterRows } from "./meters.ts";
import type { Row } from "./usageformat.ts";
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
}

export function usageCards(meters: readonly Meter[], now: number): UsageCardView[] {
  return meters.map((m) => {
    const rows = meterRows(m, now);
    const word = stateWord(m.state);
    const legacy = legacyId(m.id);
    return {
      id: m.id, title: m.title, mark: providerKey(m.id), ...(word !== undefined ? { stateWord: word } : {}), ...(legacy !== undefined ? { summary: legacy } : {}), rows,
      noData: rows.length === 0 && m.state !== "unconfigured", showTickNote: rows.some((r) => r.tick !== undefined), lines: m.lines ?? [], ...(m.note ? { note: m.note } : {}),
    };
  });
}
