// The team picker's state machine (start-team spec): pure functions over a plain state object, no DOM, no signals, nothing stored. The dialog keeps one `PickerState` in memory and
// clears it when it closes. The suggestion is a PROPOSAL: while the owner has not touched a role chip the selection follows it; after the first touch the owner's selection never
// moves again (the new suggestion is still shown) until "Reset to suggestion".
import type { TeamResult, TeamRole } from "../../src/shared/team.ts";
import { formProblems } from "./lifecycle.ts";
import { sizeLabel, suggestTeam, type Job, type Length, type Suggestion, type Touch } from "../../src/shared/teamsuggest.ts";

export interface PickerAnswers { job?: Job; touches: Touch[]; length?: Length }
export interface PickerState { answers: PickerAnswers; selected: string[]; touched: boolean; suggestion?: Suggestion }

export const pickerInit = (): PickerState => ({ answers: { touches: [] }, selected: [], touched: false });

/** The suggestion exists once job AND length are set (touches may stay empty). */
function suggestionOf(a: PickerAnswers, catalog: readonly TeamRole[]): Suggestion | undefined {
  return a.job !== undefined && a.length !== undefined ? suggestTeam({ job: a.job, touches: a.touches, length: a.length }, catalog) : undefined;
}

export function setAnswers(s: PickerState, patch: Partial<PickerAnswers>, catalog: readonly TeamRole[]): PickerState {
  const answers: PickerAnswers = { ...s.answers, ...patch };
  const suggestion = suggestionOf(answers, catalog);
  const next: PickerState = { answers, selected: s.touched || suggestion === undefined ? s.selected : suggestion.picks.map((p) => p.key), touched: s.touched };
  if (suggestion !== undefined) next.suggestion = suggestion;
  return next;
}

const usable = (key: string, catalog: readonly TeamRole[]): boolean => catalog.some((r) => r.key === key && r.available);

/** A tap on a role chip; an unavailable or unknown key changes nothing (not even `touched`). */
export function toggleRole(s: PickerState, key: string, catalog: readonly TeamRole[]): PickerState {
  if (!usable(key, catalog)) return s;
  const selected = s.selected.includes(key) ? s.selected.filter((k) => k !== key) : [...s.selected, key];
  return { ...s, selected, touched: true };
}

export function resetToSuggestion(s: PickerState, catalog: readonly TeamRole[]): PickerState {
  const suggestion = suggestionOf(s.answers, catalog);
  const next: PickerState = { answers: s.answers, selected: suggestion === undefined ? [] : suggestion.picks.map((p) => p.key), touched: false };
  if (suggestion !== undefined) next.suggestion = suggestion;
  return next;
}

/** The roles to start: catalogue order, available only (a key the catalogue no longer has is dropped); empty = Solo. */
export const pickedRoles = (s: PickerState, catalog: readonly TeamRole[]): string[] =>
  catalog.filter((r) => r.available && s.selected.includes(r.key)).map((r) => r.key);

/** The one line of the closed roles fold: how many roles and which. */
export const rolesSummary = (picked: readonly string[]): string => (picked.length === 0 ? "Roles (0)" : `Roles (${picked.length}): ${picked.join(", ")}`);

/** `Suggested: <label>` once there is a suggestion, `Your pick: <label>` once a chip was touched. */
export function labelLines(s: PickerState, catalog: readonly TeamRole[]): string[] {
  const lines: string[] = [];
  if (s.suggestion !== undefined) lines.push(`Suggested: ${s.suggestion.label}`);
  if (s.touched) lines.push(`Your pick: ${sizeLabel(pickedRoles(s, catalog), catalog)}`);
  return lines;
}

/** The last path segment of a model id (`ollama-cloud/glm-5.3-flash` -> `glm-5.3-flash`). */
export const modelLabel = (model: string): string => model.slice(model.lastIndexOf("/") + 1);
export const modelFamily = (model: string): "opus" | "sonnet" | "other" => {
  const m = model.toLowerCase();
  return m.includes("opus") ? "opus" : m.includes("sonnet") ? "sonnet" : "other";
};

/** The confirm screen: the count INCLUDES the lead (workers + 1), so it is never lower than the agents that will run. */
export function confirmView(roles: readonly string[], catalog: readonly TeamRole[]): { agents: number; text: string } {
  const tally = { opus: 0, sonnet: 0, other: 0 };
  for (const key of roles) tally[modelFamily(catalog.find((r) => r.key === key)?.model ?? "")] += 1;
  const agents = roles.length + 1;
  return { agents, text: `Start ${agents} agents (the lead + ${roles.length} ${roles.length === 1 ? "worker" : "workers"})? Models: Opus x${tally.opus}, Sonnet x${tally.sonnet}, other x${tally.other} (+ the lead). They cost money while they work.` };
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
 * "Use this path" after the server resolved a symlinked directory: the SAME request on the resolved path, roles included (a team request must never turn into a silent Solo start).
 * The team path rule is checked again on the resolved path; a problem comes back instead of the request.
 */
export function resendArgs(submitted: { name: string; cwd: string; roles?: string[] }, resolved: string):
  { ok: true; name: string; cwd: string; roles?: string[] } | { ok: false; problems: { name?: string; dir?: string } } {
  const team = submitted.roles !== undefined && submitted.roles.length > 0;
  const problems = formProblems(submitted.name, resolved, [], team);
  if (problems.name !== undefined || problems.dir !== undefined) return { ok: false, problems };
  return team ? { ok: true, name: submitted.name, cwd: resolved, roles: submitted.roles! } : { ok: true, name: submitted.name, cwd: resolved };
}
