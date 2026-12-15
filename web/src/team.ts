// The team picker's state machine [lc51]: pure functions over a plain state object, no DOM, no signals, nothing stored. The dialog keeps one `PickerState` in memory and
// clears it when it closes. A preset sets the roles and resets every model; after that the owner changes roles and models independently. `models` holds DEVIATIONS from
// the catalogue default only (that is also exactly what goes on the wire).
import { TEAM_MODEL_RE, type TeamResult, type TeamRole } from "../../src/shared/team.ts";
import { formProblems } from "./lifecycle.ts";

export type Preset = "small" | "medium" | "full";
/** Role keys per preset. Full is today's nine and has no `senior` (the owner can still tick it). */
export const PRESETS: Record<Preset, readonly string[]> = {
  small: ["backend", "senior", "tests", "reviewer"],
  medium: ["backend", "senior", "tests", "reviewer", "frontend", "secrev"],
  full: ["architect", "planner", "explorer", "backend", "frontend", "tests", "reviewer", "secrev", "debugger"],
};
const PRESET_ORDER: readonly Preset[] = ["small", "medium", "full"];

export interface PickerState { selected: string[]; models: Record<string, string> } // models: key = role or "lead", value = a model id that differs from the default

export const pickerInit = (): PickerState => ({ selected: [], models: {} });

const LABELS: Readonly<Record<string, string>> = { backend: "Main developer", tests: "Tester", senior: "Senior developer", reviewer: "Reviewer", secrev: "Security reviewer", frontend: "Frontend developer" };
/** The dialog's friendly name of a role key; other keys show themselves. Own-property lookup: `__proto__` and `constructor` are plain keys. */
export const roleLabel = (key: string): string => (Object.hasOwn(LABELS, key) ? LABELS[key]! : key);

const usable = (key: string, catalog: readonly TeamRole[]): boolean => catalog.some((r) => r.key === key && r.available);

/** The preset's roles this server can offer (a missing or unavailable role is skipped). */
const offered = (p: Preset, catalog: readonly TeamRole[]): string[] => PRESETS[p].filter((k) => usable(k, catalog));

/** The preset's roles that the server cannot offer; the dialog says what a preset skipped. */
export const skippedByPreset = (p: Preset, catalog: readonly TeamRole[]): string[] => PRESETS[p].filter((k) => !usable(k, catalog));

/** A preset sets the checkboxes and resets every model to its default. */
export const applyPreset = (p: Preset, catalog: readonly TeamRole[]): PickerState => ({ selected: offered(p, catalog), models: {} });

/** The preset the state equals: the same roles as the preset MINUS the unavailable ones, and no model deviation; undefined = "Custom". */
export function presetOf(s: PickerState, catalog: readonly TeamRole[]): Preset | undefined {
  const picked = pickedRoles(s, catalog);
  if (picked.length === 0 || Object.keys(s.models).length > 0) return undefined;
  return PRESET_ORDER.find((p) => {
    const want = offered(p, catalog);
    return want.length === picked.length && want.every((k) => picked.includes(k));
  });
}

/** A tap on a role checkbox; an unavailable or unknown key changes nothing (the same object). Unchecking drops that role's model override. */
export function toggleRole(s: PickerState, key: string, catalog: readonly TeamRole[]): PickerState {
  if (!usable(key, catalog)) return s;
  if (!s.selected.includes(key)) return { ...s, selected: [...s.selected, key] };
  const { [key]: _gone, ...models } = s.models;
  return { selected: s.selected.filter((k) => k !== key), models };
}

/**
 * Chooses a model for a picked role or for the lead. A value equal to the default removes the entry (only deviations are kept); an unknown or unpicked key, a lead without
 * a known default (an old server) and a malformed id change nothing.
 */
export function setModel(s: PickerState, key: string, model: string, defaults: { roles: readonly TeamRole[]; lead?: string }): PickerState {
  if (!TEAM_MODEL_RE.test(model)) return s;
  const def = key === "lead" ? defaults.lead : s.selected.includes(key) ? defaults.roles.find((r) => r.key === key)?.model : undefined;
  if (def === undefined) return s;
  const { [key]: _old, ...rest } = s.models;
  return { ...s, models: model === def ? rest : { ...rest, [key]: model } };
}

/** The options of a model menu: the default FIRST (and once, also when it is on the list), then the rest; a default off the list is added. */
export const modelOptions = (def: string | undefined, list: readonly string[]): readonly string[] => (def === undefined ? list : [def, ...list.filter((m) => m !== def)]);

/**
 * What the dialog shows and sends about models. `listed` = the server offered a model list. A container team cannot change models (the server refuses it), so then: no menus, no models
 * on the wire (a choice made before ticking the box stays in the picker, unsent) and one hint; unticked again everything is back.
 */
export function modelsView(listed: boolean, container: boolean, team: boolean, s: PickerState, catalog: readonly TeamRole[]): { menus: boolean; models: Record<string, string> | undefined; hint: boolean } {
  const menus = listed && !container;
  return { menus, models: team && menus ? modelsToSend(s, catalog) : undefined, hint: listed && container };
}

/** The roles to start: catalogue order, available only (a key the catalogue no longer has is dropped); empty = Solo. */
export const pickedRoles = (s: PickerState, catalog: readonly TeamRole[]): string[] =>
  catalog.filter((r) => r.available && s.selected.includes(r.key)).map((r) => r.key);

/** The `models` of the request: deviations of the lead and of the roles that will really start; undefined when there are none (the request then stays as before). */
export function modelsToSend(s: PickerState, catalog: readonly TeamRole[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const key of pickedRoles(s, catalog)) {
    const m = Object.hasOwn(s.models, key) ? s.models[key] : undefined;
    if (m !== undefined && m !== catalog.find((r) => r.key === key)?.model) out[key] = m;
  }
  if (Object.hasOwn(s.models, "lead")) out.lead = s.models.lead!;
  return Object.keys(out).length === 0 ? undefined : out;
}

/** The last path segment of a model id (`ollama-cloud/glm-5.3-flash` -> `glm-5.3-flash`). */
export const modelLabel = (model: string): string => model.slice(model.lastIndexOf("/") + 1);
export const modelFamily = (model: string): "opus" | "sonnet" | "other" => {
  const m = model.toLowerCase();
  return m.includes("opus") ? "opus" : m.includes("sonnet") ? "sonnet" : "other";
};

/**
 * The confirm screen: the count INCLUDES the lead (workers + 1), so it is never lower than the agents that will run. `lines` = "<label>: <model>" for the lead (when its model
 * is known) and every role, with the CHOSEN model; the tally counts the chosen worker models.
 */
export function confirmView(roles: readonly string[], models: Readonly<Record<string, string>> | undefined, catalog: readonly TeamRole[], lead?: string): { agents: number; text: string; lines: string[] } {
  const chosen = (key: string): string => (models !== undefined && Object.hasOwn(models, key) ? models[key]! : catalog.find((r) => r.key === key)?.model ?? "");
  const tally = { opus: 0, sonnet: 0, other: 0 };
  for (const key of roles) tally[modelFamily(chosen(key))] += 1;
  const agents = roles.length + 1;
  const leadModel = models !== undefined && Object.hasOwn(models, "lead") ? models.lead : lead;
  const lines = [...(leadModel === undefined ? [] : [`Lead: ${leadModel}`]), ...roles.map((key) => `${roleLabel(key)}: ${chosen(key)}`)];
  return { agents, lines, text: `Start ${agents} agents (the lead + ${roles.length} ${roles.length === 1 ? "worker" : "workers"})? Models: Opus x${tally.opus}, Sonnet x${tally.sonnet}, other x${tally.other} (+ the lead). They cost money while they work.` };
}

export const GUIDELINES_LINE = "Ask the lead to read .herdr-team/lead-guidelines.md.";

/** The result panel's lines (plain strings, rendered as text nodes). The guidelines line is last and only when workers started (`up` writes the file only then). */
export function teamResultText(r: TeamResult): { lines: string[] } {
  const lines: string[] = [];
  if (r.failed.length > 0) lines.push(`These roles did not start: ${r.failed.join(", ")}. The session and its lead are fine.`);
  else if (r.reason === undefined) lines.push(`Team started: ${r.started} ${r.started === 1 ? "worker" : "workers"}.`);
  if (r.reason === "timeout") lines.push("The team start ran out of time.");
  else if (r.reason === "script_failed") lines.push("The team script reported a failure.");
  else if (r.reason === "stopped") lines.push("The team start was stopped.");
  if (r.started > 0) lines.push(GUIDELINES_LINE);
  return { lines };
}

/** A team start keeps the dialog open on `done` (the result panel); Solo closes and navigates as before. */
export const closeOnDone = (submittedRoles: readonly string[] | undefined): boolean => submittedRoles === undefined || submittedRoles.length === 0;

/**
 * "Use this path" after the server resolved a symlinked directory: the SAME request on the resolved path, roles and models included (a team request must never turn into a
 * silent Solo start, and a model choice must never be dropped). The team path rule is checked again on the resolved path; a problem comes back instead of the request.
 */
export function resendArgs(submitted: { name: string; cwd: string; roles?: string[]; models?: Record<string, string> }, resolved: string):
  { ok: true; name: string; cwd: string; roles?: string[]; models?: Record<string, string> } | { ok: false; problems: { name?: string; dir?: string } } {
  const team = submitted.roles !== undefined && submitted.roles.length > 0;
  const problems = formProblems(submitted.name, resolved, [], team);
  if (problems.name !== undefined || problems.dir !== undefined) return { ok: false, problems };
  if (!team) return { ok: true, name: submitted.name, cwd: resolved };
  const withModels = submitted.models !== undefined && Object.keys(submitted.models).length > 0;
  return withModels ? { ok: true, name: submitted.name, cwd: resolved, roles: submitted.roles!, models: submitted.models! } : { ok: true, name: submitted.name, cwd: resolved, roles: submitted.roles! };
}
