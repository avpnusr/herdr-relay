// The team picker's state machine [lc51]: pure functions over a plain state object, no DOM, no signals, nothing stored. The dialog keeps one `PickerState` in memory and
// clears it when it closes. A preset sets the roles and resets every model; after that the owner changes roles and models independently. `models` holds DEVIATIONS from
// the catalogue default only (that is also exactly what goes on the wire).
import { roleLabel } from "./room/rolelabel.ts";
import { TEAM_MODEL_RE, type TeamResult, type TeamRole } from "../../src/shared/team.ts";
import { launchProblem, resolveLaunch, splitLaunchRef, type EffectiveModel, type LaunchedModel, type LaunchSlot, type ModelDefault } from "../../src/shared/launchmodels.ts";
import { providerFacts } from "../../src/shared/providers.ts";
import type { ModelList } from "../../src/shared/models.ts";
import type { TemplatesState } from "../../src/shared/templates.ts";
import type { TemplateChoice } from "./memberadd.ts";
import { formProblems } from "./lifecycle.ts";

export type Preset = "small" | "medium" | "full" | "pair";
/** Role keys per preset. Full is today's nine and has no `senior` (the owner can still tick it). */
export const PRESETS: Record<Preset, readonly string[]> = {
  pair: ["reviewer"], // [lc130] every entry of PRESET_ORDER needs a card: TeamPicker names a preset by it
  small: ["backend", "senior", "tests", "reviewer"],
  medium: ["backend", "senior", "tests", "reviewer", "frontend", "secrev"],
  full: ["architect", "planner", "explorer", "backend", "frontend", "tests", "reviewer", "secrev", "debugger"],
};
const PRESET_ORDER: readonly Preset[] = ["pair", "small", "medium", "full"];
/** The preset cards [lc90]: `face` = the role whose person stands for the size. */
export const PRESET_CARDS: readonly { id: Preset; name: string; face: string; use: string }[] = [
  { id: "pair", name: "Pair", face: "reviewer", use: "A second pair of eyes: the reviewer only reads." },
  { id: "small", name: "Small", face: "tests", use: "Build, test and review one change." },
  { id: "medium", name: "Medium", face: "backend", use: "Adds frontend work and a security review." },
  { id: "full", name: "Full", face: "architect", use: "Large jobs: design, planning, debugging." },
];

export interface PickerState { selected: string[]; models: Record<string, string>; extraModel?: string; saved?: Readonly<Record<string, string>> } // models: key = role or "lead", value = a model id that differs from the default (once a default is chosen [lc130]: any choice); extraModel: one model for all "More specialists" [lc94-p20w]; saved: the entries of `models` that a saved preset put there

export const pickerInit = (): PickerState => ({ selected: [], models: {} });


const usable = (key: string, catalog: readonly TeamRole[]): boolean => catalog.some((r) => r.key === key && r.available);

/** The preset's roles this server can offer (a missing or unavailable role is skipped). */
const offered = (p: Preset, catalog: readonly TeamRole[]): string[] => PRESETS[p].filter((k) => usable(k, catalog));

/** The preset's roles that the server cannot offer; the dialog says what a preset skipped. */
export const skippedByPreset = (p: Preset, catalog: readonly TeamRole[]): string[] => PRESETS[p].filter((k) => !usable(k, catalog));

/** How many agents the preset would really start: the lead plus its available roles. */
export const presetMembers = (p: Preset, catalog: readonly TeamRole[]): number => offered(p, catalog).length + 1;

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
  return { ...s, selected: s.selected.filter((k) => k !== key), models };
}

/** The role table's models; `explicit` = a Relay default is chosen [lc130], so a choice equal to the table is a choice too. */
export interface ModelDefaults { roles: readonly TeamRole[]; lead?: string; explicit?: boolean }

/**
 * Chooses a model for a picked role or for the lead. A value equal to the default removes the entry (only deviations are kept); an unknown or unpicked key, a lead without
 * a known default (an old server) and a malformed id change nothing.
 */
export function setModel(s: PickerState, key: string, model: string, defaults: ModelDefaults): PickerState {
  if (!TEAM_MODEL_RE.test(model)) return s;
  const def = key === "lead" ? defaults.lead : s.selected.includes(key) ? defaults.roles.find((r) => r.key === key)?.model : undefined;
  if (def === undefined) return s;
  const { [key]: _old, ...rest } = s.models;
  return { ...s, models: model === def && defaults.explicit !== true ? rest : { ...rest, [key]: model } };
}

/** "Use one model for all": the lead and every picked role, plus the specialists when some are chosen (`extras`); with specialists only the lead stays on pi's default. */
export function setModelForAll(s: PickerState, model: string, defaults: ModelDefaults, extras: boolean): PickerState {
  if (!TEAM_MODEL_RE.test(model)) return s;
  const roles = pickedRoles(s, defaults.roles);
  const keys = defaults.lead !== undefined && (roles.length > 0 || (extras && defaults.explicit === true)) ? ["lead", ...roles] : roles;
  const { extraModel: _old, ...next } = keys.reduce((n, key) => setModel(n, key, model, defaults), s);
  return extras ? { ...next, extraModel: model } : next;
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

/** [lc94-p13w] "More specialists": the built-ins the script table has no row for, then My templates. */
export const extraChoices = (offered: TemplatesState | undefined, catalog: readonly TeamRole[]): TemplateChoice[] =>
  offered === undefined ? [] : [...offered.builtins.filter((b) => !catalog.some((r) => r.key === b.base)), ...offered.personal];

/** The last path segment of a model id (`ollama-cloud/glm-5.3-flash` -> `glm-5.3-flash`). */
export const modelLabel = (model: string): string => model.slice(model.lastIndexOf("/") + 1);
export const modelFamily = (model: string): "opus" | "sonnet" | "other" => {
  const m = model.toLowerCase();
  return m.includes("opus") ? "opus" : m.includes("sonnet") ? "sonnet" : "other";
};

// [lc130] What will start. The one resolver (launchmodels.ts) says it; the screen shows it and, once a default is chosen, sends exactly it.
export interface LaunchContext { def: ModelDefault; list?: ModelList | undefined; stale?: boolean | undefined; container?: boolean | undefined }
export interface LaunchPlan { team: Map<string, EffectiveModel>; extras: Map<string, EffectiveModel> } // team: "lead" and role keys; extras: template ids

const resolve = (ctx: LaunchContext, slots: LaunchSlot[]): EffectiveModel[] => resolveLaunch({
  default: ctx.def, slots,
  ...(ctx.list !== undefined ? { list: ctx.list } : {}), ...(ctx.stale === true ? { stale: true as const } : {}), ...(ctx.container === true ? { container: true as const } : {}),
});

export function teamPlan(ctx: LaunchContext, s: PickerState, catalog: readonly TeamRole[], lead: string | undefined, extras: readonly TemplateChoice[] = []): LaunchPlan {
  const slot = (key: string, kind: "lead" | "role", builtin: string | undefined): LaunchSlot => {
    const model = Object.hasOwn(s.models, key) ? s.models[key] : undefined;
    const own = model === undefined ? {} : s.saved?.[key] === model ? { preset: model } : { choice: model };
    return { key, kind, ...own, ...(builtin !== undefined ? { builtin } : {}) };
  };
  const roles = pickedRoles(s, catalog);
  const withLead = roles.length > 0 || (ctx.def.mode !== "unset" && extras.length > 0);
  const team = [...(withLead ? [slot("lead", "lead", lead)] : []), ...roles.map((key) => slot(key, "role", catalog.find((r) => r.key === key)?.model))];
  // a built-in's template model is the role table's: it counts only while no default is chosen; a personal template (it has a rev) always
  const specialists = extras.map((t): LaunchSlot => ({ key: t.id, kind: "specialist", ...(s.extraModel !== undefined ? { choice: s.extraModel } : {}), ...(t.model !== undefined && (t.rev !== undefined || ctx.def.mode === "unset") ? { template: t.model } : {}) }));
  const byKey = (rows: EffectiveModel[]) => new Map(rows.map((e) => [e.key, e]));
  return { team: byKey(resolve(ctx, team)), extras: byKey(resolve(ctx, specialists)) };
}

/** The model of every role that could be picked (and the lead), for the picker's rows. */
export const rowPlan = (ctx: LaunchContext, s: PickerState, catalog: readonly TeamRole[], lead: string | undefined): ReadonlyMap<string, EffectiveModel> =>
  teamPlan(ctx, { ...s, selected: catalog.filter((r) => r.available).map((r) => r.key) }, catalog, lead).team;

export const soloPlan = (ctx: LaunchContext, choice: string | undefined): EffectiveModel =>
  resolve(ctx, [{ key: "solo", kind: "solo", ...(choice !== undefined ? { choice } : {}) }])[0]!;

/**
 * [lc130-u2c] Under `unset` the role table runs as it is: the standard models of this start (lead, roles, built-in specialists) that pi does not list, to be said before
 * Start. A container runs its own pi, and a chosen default blocks instead. undefined = there is no fresh list, so none were checked.
 */
export function unlistedStandard(ctx: LaunchContext, plan: LaunchPlan, extras: readonly TemplateChoice[]): { key: string; ref: string }[] | undefined {
  if (ctx.def.mode !== "unset" || ctx.container === true) return [];
  const standard = [...plan.team.values()].filter((e) => e.source === "builtin")
    .concat([...plan.extras.values()].filter((e) => e.source === "template" && extras.find((t) => t.id === e.key)?.rev === undefined));
  const slots = standard.flatMap((e) => (e.ref === undefined ? [] : [{ key: e.key, ref: e.ref }]));
  if (slots.length > 0 && (ctx.list === undefined || ctx.stale === true)) return undefined;
  return slots.filter((s) => launchProblem(ctx.list, s.ref) === "not_listed");
}

/** A gone or unusable model blocks Start; while no default is chosen only one the owner or a preset picked. A list that was not read blocks only a slot that has no ref. */
export function blocks(e: EffectiveModel, def: ModelDefault, required = true): boolean {
  if (e.problem !== undefined && e.problem !== "not_checked") return def.mode !== "unset" || e.source === "choice" || e.source === "preset";
  return required && def.mode !== "unset" && e.ref === undefined;
}

export function problemText(e: EffectiveModel, listRead: boolean): string {
  if (e.ref === undefined) return listRead ? "There is no default model here: choose one." : "Waiting for pi's model list.";
  const why = e.problem === "twin" ? "another listed model has the same id apart from capital letters" : e.problem === "bad_id" ? "Relay cannot pass this id to pi" : "it is not in pi's list now";
  return `${e.ref} cannot be used here: ${why}.`;
}

const SOURCE_TEXT: Record<EffectiveModel["source"], string> = { choice: "your choice", preset: "from the saved preset", template: "the template's model", relay: "Relay default", pi: "Pi's default on this computer", builtin: "standard role model" };
export const sourceText = (e: EffectiveModel, mix: boolean): string => (mix && e.source === "choice" ? "Built-in mix" : SOURCE_TEXT[e.source]);

/** The exact refs of a team start once a default is chosen. */
export function planWire(plan: LaunchPlan): { models?: Record<string, string>; extraModels?: Record<string, string> } {
  const refs = (m: Map<string, EffectiveModel>): Record<string, string> | undefined => {
    const out = [...m].flatMap(([k, e]) => (e.ref === undefined ? [] : [[k, e.ref] as const]));
    return out.length === 0 ? undefined : Object.fromEntries(out);
  };
  const models = refs(plan.team);
  const extraModels = refs(plan.extras);
  return { ...(models ? { models } : {}), ...(extraModels ? { extraModels } : {}) };
}

const mixOf = (s: PickerState, catalog: readonly TeamRole[], lead: string | undefined): [string, string][] => [
  ...(lead !== undefined ? [["lead", lead] as [string, string]] : []),
  ...pickedRoles(s, catalog).map((k): [string, string] => [k, catalog.find((r) => r.key === k)!.model]),
];
/** "Built-in mix": the role table's models as the owner's explicit choices, for the lead and the picked roles; a second tap takes them out. */
export function toggleMix(s: PickerState, catalog: readonly TeamRole[], lead: string | undefined): PickerState {
  const mix = mixOf(s, catalog, lead);
  const on = mix.every(([k, m]) => s.models[k] === m);
  const rest = Object.fromEntries(Object.entries(s.models).filter(([k]) => !mix.some(([key]) => key === k)));
  return { ...s, models: on ? rest : { ...rest, ...Object.fromEntries(mix) } };
}
export function isMix(team: ReadonlyMap<string, EffectiveModel>, roles: readonly string[], catalog: readonly TeamRole[], lead: string | undefined): boolean {
  return roles.length > 0 && [...(team.has("lead") ? ["lead"] : []), ...roles].every((k) => team.get(k)?.ref === (k === "lead" ? lead : catalog.find((r) => r.key === k)?.model));
}

/** Said before a team starts: how many requests run at once, and what that means for a model on the owner's own computer. */
export function loadLines(agents: number, refs: readonly string[]): string[] {
  const unknown = [...new Set(refs.flatMap((r) => splitLaunchRef(r)?.provider ?? []))].filter((p) => providerFacts(p) === undefined);
  return [
    `Up to ${agents} model requests can run at the same time, one per agent.`,
    ...(unknown.length > 0 ? [`If ${unknown.join(" or ")} runs on your own computer, it may answer one at a time: the others wait, and each one needs memory.`] : []),
    ...(agents >= 5 ? ["This is a large team: costs add up and rate limits are reached sooner."] : []),
  ];
}

/** The launch check's rows as lines; only `same` is a confirmation. */
export function resultModels(rows: readonly LaunchedModel[], templates: readonly TemplateChoice[], roles: readonly string[] = []): { key: string; text: string; state: LaunchedModel["state"] }[] {
  return rows.map(({ key, want, got, state }) => {
    const t = roles.includes(key) ? undefined : templates.find((c) => c.id === key); // a built-in specialist may share a table role's id
    const label = key === "lead" ? "Lead" : key === "solo" ? "pi" : t !== undefined ? `${t.role} (${t.name})` : roleLabel(key);
    return { key, state, text: state === "same" ? `${label}: ${got}` : state === "different" ? `${label}: asked for ${want}, runs ${got}` : `${label}: ${want}, not confirmed` };
  });
}

export const SAMPLE_TASK = "Read this project's README, check the setup instructions against the files, and hand in a short report with three findings. Do not change project files.";

/**
 * The confirm screen: the count INCLUDES the lead (workers + 1), so it is never lower than the agents that will run. `lines` = "<label>: <model>" for the lead (when its model
 * is known) and every role, with the CHOSEN model; the tally counts the chosen worker models.
 */
export function confirmView(roles: readonly string[], models: Readonly<Record<string, string>> | undefined, catalog: readonly TeamRole[], lead?: string, extras: readonly TemplateChoice[] = [], extraModel?: string, plan?: LaunchPlan): { agents: number; text: string; lines: string[] } {
  const chosen = (key: string): string => (models !== undefined && Object.hasOwn(models, key) ? models[key]! : catalog.find((r) => r.key === key)?.model ?? "");
  const extra = (t: TemplateChoice): string | undefined => (plan !== undefined ? plan.extras.get(t.id)?.ref : extraModel ?? t.model);
  const mix = plan !== undefined && isMix(plan.team, roles, catalog, lead);
  const from = (e: EffectiveModel | undefined): string => (e === undefined ? "" : ` (${sourceText(e, mix)})`);
  const tally = { opus: 0, sonnet: 0, other: 0 };
  for (const key of roles) tally[modelFamily(chosen(key))] += 1;
  for (const t of extras) tally[modelFamily(extra(t) ?? "")] += 1;
  const counts = ([["Opus", tally.opus], ["Sonnet", tally.sonnet], ["other", tally.other]] as const).filter(([, n]) => n > 0).map(([k, n]) => `${k} x${n}`).join(", ");
  const workers = roles.length + extras.length;
  const agents = workers + 1;
  // specialists only: the server starts a plain pi as lead, so no model can be chosen for it
  const leadModel = models !== undefined && Object.hasOwn(models, "lead") ? models.lead : roles.length === 0 ? "pi's default model" : lead;
  const lines = [...(leadModel === undefined ? [] : [`Lead: ${leadModel}${from(plan?.team.get("lead"))}`]), ...roles.map((key) => `${roleLabel(key)}: ${chosen(key)}${from(plan?.team.get(key))}`), ...extras.map((t) => `${t.role} (${t.name}): ${extra(t)}${from(plan?.extras.get(t.id))}`)];
  return { agents, lines, text: `Start ${agents} agents (the lead + ${workers} ${workers === 1 ? "worker" : "workers"})? Models: ${counts} (+ the lead). They cost money while they work.` };
}

export const GUIDELINES_LINE = "Ask the lead to read .herdr-team/lead.md.";

/** The result panel's lines (plain strings, rendered as text nodes). The guidelines line is last and only when workers started (`up` writes the file only then). */
export function teamResultText(r: TeamResult, added: readonly string[] = []): { lines: string[] } {
  const lines: string[] = [];
  if (r.failed.length > 0) lines.push(`These roles did not start: ${r.failed.join(", ")}. The session and its lead are fine.`);
  else if (r.reason === undefined && (r.started > 0 || r.extras === undefined)) lines.push(`Team started: ${r.started} ${r.started === 1 ? "worker" : "workers"}.`);
  if (r.reason === "timeout") lines.push("The team start ran out of time.");
  else if (r.reason === "script_failed") lines.push("The team script reported a failure.");
  else if (r.reason === "stopped") lines.push("The team start was stopped.");
  if (r.extras !== undefined) lines.push(`Specialists added: ${r.extras.filter((e) => e.ok || added.includes(e.id)).length} of ${r.extras.length}.`);
  if (r.started > 0) lines.push(GUIDELINES_LINE);
  return { lines };
}

/** A team start keeps the dialog open on `done` (the result panel); Solo closes and navigates as before. */
export const closeOnDone = (submittedRoles: readonly string[] | undefined, extras?: readonly unknown[]): boolean => (submittedRoles?.length ?? 0) === 0 && (extras?.length ?? 0) === 0;

/**
 * "Use this path" after the server resolved a symlinked directory: the SAME request on the resolved path, roles and models included (a team request must never turn into a
 * silent Solo start, and a model choice must never be dropped). The team path rule is checked again on the resolved path; a problem comes back instead of the request.
 */
export function resendArgs(submitted: { name: string; cwd: string; roles?: string[]; models?: Record<string, string>; extras?: readonly unknown[] }, resolved: string):
  { ok: true; name: string; cwd: string; roles?: string[]; models?: Record<string, string> } | { ok: false; problems: { name?: string; dir?: string } } {
  const team = !closeOnDone(submitted.roles, submitted.extras);
  const problems = formProblems(submitted.name, resolved, [], team);
  if (problems.name !== undefined || problems.dir !== undefined) return { ok: false, problems };
  const models = submitted.models !== undefined && Object.keys(submitted.models).length > 0 ? { models: submitted.models } : {}; // specialists only can carry the lead's [lc130]
  if (submitted.roles === undefined || submitted.roles.length === 0) return { ok: true, name: submitted.name, cwd: resolved, ...((submitted.extras?.length ?? 0) > 0 ? models : {}) }; // Solo never carries models; specialists only may carry the lead's
  return { ok: true, name: submitted.name, cwd: resolved, roles: submitted.roles, ...models };
}
