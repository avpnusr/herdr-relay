// [lc90-t8] The model picker's pure part: what each step lists, what can be chosen, where it opens, the keys and the status words. No DOM, no signals.
import { startable, type ModelList, type ModelRow } from "../../src/shared/models.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { quotaReadings } from "./diagverdict.ts";
import { clock } from "./room/threadview.ts";
import type { ModelsState } from "./store.ts";

/** Rows shown before "Show all N". */
export const CUT = 200;

export interface ModelRef { p: string; id: string }
export const refOf = (m: ModelRef): string => `${m.p}/${m.id}`;
/** "provider/id" split at the FIRST slash (an id may contain more). */
export function splitRef(ref: string | undefined): ModelRef | undefined {
  const i = ref === undefined ? -1 : ref.indexOf("/");
  return i <= 0 ? undefined : { p: ref!.slice(0, i), id: ref!.slice(i + 1) };
}
export const sameRef = (a: ModelRef | undefined, b: ModelRef | undefined): boolean => a !== undefined && b !== undefined && a.p === b.p && a.id === b.id;
export const findModel = (list: ModelList | undefined, ref: ModelRef | undefined): ModelRow | undefined => (ref === undefined ? undefined : list?.models.find((m) => sameRef(m, ref)));

export interface Tile { p: string; name: string; n: number }
const has = (query: string, ...texts: string[]): boolean => { const q = query.trim().toLowerCase(); return texts.some((t) => t.toLowerCase().includes(q)); };

/** Only providers with a model: the server's order, then any it sent no row for. `n` = the rows that can really be opened. */
export function providerTiles(list: ModelList, query = ""): Tile[] {
  const n = new Map<string, number>();
  for (const m of list.models) n.set(m.p, (n.get(m.p) ?? 0) + 1);
  const names = new Map(list.providers.map((r) => [r.p, r.name]));
  return [...new Set([...names.keys(), ...n.keys()])].flatMap((p) => {
    const count = n.get(p);
    const name = names.get(p) ?? p;
    return count !== undefined && has(query, name, p) ? [{ p, name, n: count }] : [];
  });
}

export const modelRows = (list: ModelList, p: string, query = ""): ModelRow[] => list.models.filter((m) => m.p === p && has(query, m.name, m.id));

export const ctxText = (n: number): string => (n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(1))}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);

/** Only what the list says; a missing field is not "no". */
export const facts = (m: ModelRow): string[] => [...(m.ctx !== undefined ? [`${ctxText(m.ctx)} context`] : []), ...(m.reasoning ? ["Reasoning"] : []), ...(m.image ? ["Images"] : [])];

const twins = new WeakMap<ModelList, Map<string, number>>();
/** Why a LISTED model cannot be chosen for a new session; `startable` decides (the server asks the same question). */
export function startReason(list: ModelList, m: ModelRef): string | undefined {
  let count = twins.get(list);
  if (count === undefined) {
    count = new Map();
    for (const x of list.models) { const k = refOf(x).toLowerCase(); count.set(k, (count.get(k) ?? 0) + 1); }
    twins.set(list, count);
  }
  if ((count.get(refOf(m).toLowerCase()) ?? 0) > 1) return "Cannot be chosen: another model in this list has the same id apart from capital letters.";
  return startable({ providers: [], models: [{ p: m.p, id: m.id, name: m.id }] }, refOf(m)) ? undefined : "Cannot be chosen: Relay cannot pass this id to pi when it starts a session.";
}

/** What a closed model button adds about its `ref`: whether it was checked against the list. A default is never refused. */
export function buttonNote(list: ModelList | undefined, ref: string | undefined, isDefault: boolean): string | undefined {
  if (ref === undefined) return undefined;
  if (list === undefined) return isDefault ? undefined : "not checked";
  const m = findModel(list, splitRef(ref));
  if (m === undefined) return isDefault ? "Not in pi's list right now: it may not start or not answer." : "Not in pi's list: choose another.";
  return isDefault ? undefined : startReason(list, m);
}

/** pi's listed default as `provider/id`; pi's own `unknown/unknown` is none. */
export function knownDefault(list: ModelList | undefined): string | undefined {
  const d = list?.default;
  return d === undefined || d.p === "unknown" || d.id === "unknown" ? undefined : refOf(d);
}

/** Where the picker opens: the current model's provider; `missing` names a current model the list does not have. */
export function openAt(list: ModelList | undefined, current: ModelRef | undefined): { provider?: string; missing?: string } {
  if (list === undefined || current === undefined) return {};
  return findModel(list, current) !== undefined ? { provider: current.p } : { missing: refOf(current) };
}

/** The option a key moves to; -1 = back to the search field; undefined = not a movement key. */
export function moveTo(key: string, at: number, length: number): number | undefined {
  if (key === "ArrowDown" || key === "ArrowRight") return Math.min(at + 1, length - 1);
  if (key === "ArrowUp" || key === "ArrowLeft") return at - 1;
  if (key === "Home") return 0;
  return key === "End" ? length - 1 : undefined;
}

const QUOTA_OF = new Map(Object.entries({ "claude-bridge": "claude", "ollama-cloud": "ollama", radius: "radius", "openai-codex": "openai" } as const)); // a Map: "constructor" is not a provider

/** "Quota used up" only where the usage reading already says so: a usable reading at 100 % with no money left. */
export function quotaUsedUp(u: Usage, provider: string, now: number): boolean {
  const key = QUOTA_OF.get(provider);
  const q = key === undefined ? undefined : quotaReadings(u, now)[key];
  return q !== undefined && q.percent >= 100 && !q.moneyLeft;
}

export interface Status { text: string; action?: "Retry" | "Refresh" | "Try again"; refresh?: true }
/** Rows the parsers left out [lc90-t18]. */
export const droppedNote = (n: number | undefined): string | undefined => (n === undefined ? undefined : `${n} ${n === 1 ? "entry" : "entries"} could not be shown.`);

/** The one status line of the picker. A fresh list says when it was read, so a new provider need not wait for the server's cache [lc90-t18].
 * A list without a time is the running agent's own, read just now: nothing to say. "limited" (asked too often) is never called a failure. */
export function statusOf(s: ModelsState | undefined, now: number): Status | undefined {
  const from = s?.at === undefined ? "" : ` List from ${clock(s.at, now)}.`;
  if (s?.phase === "limited") return { text: "Asked too often. Try again in a moment.", action: "Try again" };
  if (s?.list === undefined) return s?.phase === "failed" ? { text: "The model list could not be read.", action: "Retry", refresh: true } : { text: "Loading the model list…" };
  if (s.phase === "loading") return { text: "Refreshing…" };
  if (s.phase === "failed") return { text: `Could not refresh.${from}`, action: "Refresh", refresh: true };
  if (s.stale) return { text: from.trim(), action: "Refresh", refresh: true };
  if (s.list.models.length === 0) return { text: "pi reports no models. Set one up in pi, then refresh.", action: "Refresh", refresh: true };
  return from === "" ? undefined : { text: `${from.trim()}${s.refused ? " Refresh works once every 30 seconds." : ""}`, action: "Refresh", refresh: true };
}
