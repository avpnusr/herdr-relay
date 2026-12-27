// The model overview [lc85 e1]: one row per agent, from modelFacts() (the only judge of what a model is) and the usage meters. Pure; display only, nothing here switches a model.
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { meterRows, type Meter } from "../meters.ts";
import { fmtWhen } from "../timelinefeed.ts";
import { NO_DATA, stateWord, usedView } from "../usagepage.ts";
import { configuredModelOf, modelFacts, type ModelFacts, type ShownModel } from "./modelfacts.ts";
import { modelChip } from "./modelview.ts";
import type { Card } from "./roomview.ts";

export interface ModelName { short: string; id: string }
export type ModelStatus = "confirmed" | "set" | "fallback" | "differs" | "unconfirmed";
export interface ModelRow { card: Card; facts: ModelFacts; configured?: ModelName; current?: ModelName; status: { kind: ModelStatus; text: string }; note?: string }

const named = (id: string): ModelName => ({ short: modelChip(id.slice(id.indexOf("/") + 1)).short, id });

export function modelRows(cards: readonly Card[], models: readonly ShownModel[] | undefined, queue: QueueAnswer | undefined, now: number): ModelRow[] {
  return cards.map((card) => {
    const pane = models?.find((m) => m.pane === card.paneId);
    const configured = configuredModelOf(queue, card.role);
    const facts = modelFacts(pane, configured, card.model);
    const status: ModelRow["status"] = facts.model === undefined ? { kind: "unconfirmed", text: "Not confirmed yet" }
      : facts.fallback !== undefined ? { kind: "fallback", text: pane?.home !== undefined ? `Fallback since ${fmtWhen(pane.home.at, now)}` : "Fallback" }
      : facts.configured !== undefined ? { kind: "differs", text: "Different from configured" }
      : facts.set === true ? { kind: "set", text: facts.lastReply === undefined ? "Set, no reply yet" : "Set" }
      : { kind: "confirmed", text: "Confirmed" };
    const note = [
      facts.fallback,
      facts.set === true && status.kind !== "set" ? "No reply yet" : undefined,
      facts.lastReply !== undefined ? `Last reply: ${facts.lastReply}` : undefined,
      facts.lastUsed !== undefined ? `Last used: ${facts.lastUsed}` : undefined,
    ].filter((s) => s !== undefined).join(" · ") || undefined;
    return {
      card, facts, status, ...(note !== undefined ? { note } : {}),
      ...(configured !== undefined ? { configured: named(configured) } : {}),
      ...(facts.model !== undefined ? { current: { short: facts.model.short, id: `${facts.provider}/${facts.model.id}` } } : {}),
    };
  });
}

/** What the usage meter of the current provider reports; no meter for it, nothing to say. */
export function quotaOf(meters: readonly Meter[], provider: string, now: number): string | undefined {
  const m = meters.find((x) => x.providers.includes(provider));
  if (m === undefined) return undefined;
  const word = stateWord(m.state)?.text;
  const rows = meterRows(m, now).map((r) => `${r.label} ${usedView(r).head}`);
  return [word, ...rows].filter((s) => s !== undefined).join(" · ") || NO_DATA;
}
