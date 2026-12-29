// [lc85 E2] Saved team presets, the web half: a server setting (the whole list per write). Unknown until the first `settings` push, so a save can never overwrite what was
// not read yet. Applying a preset never changes a team: it fills the picker, and names what this server cannot offer.
import { TEAM_MODEL_RE, type TeamRole } from "../../src/shared/team.ts";
import { TEAM_PRESET_NAME_MAX, TEAM_PRESETS_MAX, validTeamPresets, type TeamPreset } from "../../src/shared/teampresets.ts";
import { createPending, type PendingStatus } from "./pendingsetting.ts";
import { DEFAULT_MODEL_DEFAULT, type ModelDefault } from "../../src/shared/launchmodels.ts";
import { PUT_TABLE } from "../../src/shared/settings.ts";
import type { Signal } from "./store.ts";
import { modelsToSend, pickedRoles, type PickerState } from "./team.ts";

type List = readonly TeamPreset[] | undefined;
const same = (a: List, b: List): boolean => JSON.stringify(a) === JSON.stringify(b); // both sides are canonical (validTeamPresets)
const pending = createPending<List>({
  key: "teamPresets", noun: "the presets", initial: undefined,
  encode: (v) => ({ t: "settings.put", key: "teamPresets", value: v! }),
  equal: same,
});

export const presets: Signal<List> = pending.value;

// [lc130] the Relay default model: unset (also what an old server never sends) = as before. It lives here because the presets' meaning depends on it.
const defaultPending = createPending<ModelDefault>({
  key: "modelDefault", noun: "the default model", initial: DEFAULT_MODEL_DEFAULT,
  encode: (v) => ({ t: "settings.put", key: "modelDefault", value: v }),
  equal: PUT_TABLE.modelDefault.equal,
});
export const modelDefault: Signal<ModelDefault> = defaultPending.value;
export const modelDefaultStatus: Signal<PendingStatus> = defaultPending.status;
/** A default is chosen: every choice is kept, even one equal to the role table. */
const explicit = (): boolean => modelDefault.get().mode !== "unset";
export const presetStatus: Signal<PendingStatus> = pending.status;

/** False = nothing sent: the list is unknown, invalid, unchanged (the server would not answer) or the socket is down. */
export function savePresets(next: readonly TeamPreset[]): boolean {
  const v = validTeamPresets(next);
  if (presets.get() === undefined || v === undefined || same(v, presets.get())) return false;
  return pending.save(v);
}

/** The current choice as a preset; `menus` false = the models are not shown here, so the replaced preset (`old`) keeps its own for the lead and the roles still picked. */
export function presetFrom(name: string, state: PickerState, catalog: readonly TeamRole[], menus: boolean, old?: TeamPreset): TeamPreset {
  const roles = pickedRoles(state, catalog);
  const kept = Object.entries(old?.models ?? {}).filter(([key]) => key === "lead" || roles.includes(key));
  const shown = explicit() ? Object.fromEntries(Object.entries(state.models).filter(([key]) => key === "lead" || roles.includes(key))) : modelsToSend(state, catalog) ?? {};
  const models = menus ? (Object.keys(shown).length > 0 ? shown : undefined) : kept.length > 0 ? Object.fromEntries(kept) : undefined;
  return { name: name.trim(), roles, ...(models !== undefined ? { models } : {}) };
}

export interface Offered { lead?: string | undefined }
export interface Applied { state: PickerState; skippedRoles: string[]; skippedModels: { key: string; model: string }[] }

/** A preset's model stays in its slot even when pi no longer lists it: the launch screen marks it and blocks Start [lc130]. Skipped only: a lead model where the server names no lead. */
export function applySaved(p: TeamPreset, catalog: readonly TeamRole[], offered: Offered): Applied {
  const usable = (key: string): boolean => catalog.some((r) => r.key === key && r.available);
  const selected = p.roles.filter(usable);
  const models: Record<string, string> = {};
  const skippedModels: Applied["skippedModels"] = [];
  for (const key of ["lead", ...selected]) {
    const model = p.models !== undefined && Object.hasOwn(p.models, key) ? p.models[key]! : undefined;
    const def = key === "lead" ? offered.lead : catalog.find((r) => r.key === key)!.model;
    if (model === undefined || (model === def && !explicit())) continue;
    if (def !== undefined && TEAM_MODEL_RE.test(model)) models[key] = model;
    else skippedModels.push({ key, model });
  }
  return { state: { selected, models, ...(Object.keys(models).length > 0 ? { saved: { ...models } } : {}) }, skippedRoles: p.roles.filter((k) => !usable(k)), skippedModels };
}

/** Replaces the preset of that name in place, else appends. */
export const saved = (list: readonly TeamPreset[], p: TeamPreset): TeamPreset[] =>
  list.some((x) => x.name === p.name) ? list.map((x) => (x.name === p.name ? p : x)) : [...list, p];
export const renamed = (list: readonly TeamPreset[], from: string, to: string): TeamPreset[] => list.map((x) => (x.name === from ? { ...x, name: to.trim() } : x));
export const removed = (list: readonly TeamPreset[], name: string): TeamPreset[] => list.filter((x) => x.name !== name);
export function duplicated(list: readonly TeamPreset[], name: string): TeamPreset[] {
  const i = list.findIndex((x) => x.name === name);
  if (i < 0) return [...list];
  let copy = "";
  for (let n = 1; copy === "" || list.some((x) => x.name === copy); n++) {
    const tail = n === 1 ? " (copy)" : ` (copy ${n})`;
    copy = `${name.slice(0, TEAM_PRESET_NAME_MAX - tail.length).trimEnd()}${tail}`;
  }
  return [...list.slice(0, i + 1), { ...list[i]!, name: copy }, ...list.slice(i + 1)];
}

/** Why a name cannot be used (undefined = fine). `from` = the entry being renamed; without it an existing name replaces that preset. */
export function presetNameProblem(raw: string, list: readonly TeamPreset[], from?: string): string | undefined {
  const name = raw.trim();
  if (validTeamPresets([{ name, roles: ["x"] }]) === undefined) return "Use 1 to 40 letters, digits, spaces or common punctuation.";
  const taken = list.some((x) => x.name === name);
  if (from !== undefined) return taken && name !== from ? "A preset with this name already exists." : undefined;
  return !taken && list.length >= TEAM_PRESETS_MAX ? `${TEAM_PRESETS_MAX} presets is the limit. Delete one first.` : undefined;
}
