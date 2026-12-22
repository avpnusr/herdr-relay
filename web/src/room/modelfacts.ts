// The model facts of one agent [lc76 MODEL RULES]: ONE source for tile, active card, list and drawer header. The logo comes from the CONFIRMED access provider only, never from a model name;
// a configured or a last used model is only ever text. The strings are agent-writable (secrules 20): display only. Pure.
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { PaneModel } from "../../../src/shared/teamfeed.ts";
import { providerKey, type MarkKey } from "../ui/providermark.ts";
import { modelChip } from "./modelview.ts";

export interface ModelFacts {
  /** closed result of providerKey(): the only thing a logo, class or colour may come from (secrules 19) */
  mark: MarkKey;
  /** the confirmed access provider id, "" when nothing is confirmed */
  provider: string;
  providerName: string;
  /** the confirmed model */
  model?: { id: string; short: string };
  /** the configured id: shown while nothing is confirmed, or when the confirmed model really differs */
  configured?: string;
  /** what the timeline saw last; only while nothing is confirmed */
  lastUsed?: string;
  /** "Fallback, normally …": a confirmed switch away from `home` */
  fallback?: string;
  /** the reserved model line of a card */
  line: { text: string; confirmed: boolean };
}

const NAMES: Readonly<Record<Exclude<MarkKey, "letter">, string>> = { claude: "Anthropic", ollama: "Ollama", openai: "OpenAI", radius: "Radius" };
const nameOf = (provider: string): string => { const k = providerKey(provider); return k === "letter" ? provider : NAMES[k]; };
const shortOf = (id: string): string => modelChip(id.slice(id.indexOf("/") + 1)).short;
const norm = (s: string): string => s.trim().toLowerCase();

export function modelFacts(pane: PaneModel | undefined, configured: string | undefined, lastUsed?: string): ModelFacts {
  const used = pane?.used;
  if (used === undefined) {
    return {
      mark: "letter", provider: "", providerName: "",
      ...(configured !== undefined ? { configured } : {}), ...(lastUsed !== undefined ? { lastUsed } : {}),
      line: { text: configured !== undefined ? `Configured: ${shortOf(configured)}` : "Not confirmed", confirmed: false },
    };
  }
  const home = pane?.home;
  const fallback = home !== undefined && (home.provider !== used.provider || home.model !== used.model) ? `Fallback, normally ${modelChip(home.model).short} (${nameOf(home.provider)})` : undefined;
  const differs = configured !== undefined && fallback === undefined && norm(configured) !== norm(used.model) && norm(configured) !== norm(`${used.provider}/${used.model}`);
  const short = modelChip(used.model).short;
  return {
    mark: providerKey(used.provider), provider: used.provider, providerName: nameOf(used.provider), model: { id: used.model, short },
    ...(differs ? { configured } : {}), ...(fallback !== undefined ? { fallback } : {}),
    line: { text: short, confirmed: true },
  };
}

/** The configured model of a role in `.herdr-team/state.json`, as the queue answer carries it. */
export function configuredModelOf(queue: QueueAnswer | undefined, role: string): string | undefined {
  if (queue?.state !== "ok") return undefined;
  return queue.roles?.find((r) => norm(r.role) === norm(role))?.model;
}
