// Step 5's rules (and what step 8 reads from them): which roles, which model each gets, and which features a team needs.
import { DEFAULT_MODEL_DEFAULT, type EffectiveModel, type ModelDefault } from "../../../src/shared/launchmodels.ts";
import { startable, type ModelList } from "../../../src/shared/models.ts";
import type { SetupAnswers, SetupFeatureId, SetupTeamRole } from "../../../src/shared/setup.ts";
import { validTeamPresets, type TeamPreset } from "../../../src/shared/teampresets.ts";
import { startReason, refOf } from "../modelpicker.ts";
import { applyPreset, teamPlan, type PickerState } from "../team.ts";

export const DEFAULT_TEAM = "Default team";

/** What the owner chose; without a choice the Small preset. */
export function teamState(a: SetupAnswers, roles: readonly SetupTeamRole[]): PickerState {
  const preset = a["team.preset"];
  const selected = a["team.roles"] ?? applyPreset(preset === undefined || preset === "custom" ? "small" : preset, roles).selected;
  return { selected, models: { ...a["team.models"] } };
}

/** A role whose standard model pi does not list gets the step 4 default, and `notes` says so for its row. No list = nothing is claimed. */
export function withFallback(s: PickerState, roles: readonly SetupTeamRole[], lead: string, fallback: string | undefined, list: ModelList | undefined): { state: PickerState; notes: Record<string, string> } {
  const models = { ...s.models };
  const notes: Record<string, string> = {};
  if (list !== undefined) {
    const offered = new Set(list.models.filter((m) => startReason(list, m) === undefined).map(refOf));
    for (const key of ["lead", ...s.selected]) {
      if (Object.hasOwn(models, key)) continue;
      const std = key === "lead" ? lead : roles.find((r) => r.key === key)?.model;
      if (std === undefined || offered.has(std)) continue;
      if (fallback !== undefined && startable(list, fallback)) {
        models[key] = fallback;
        notes[key] = `standard model not available, using ${fallback}`;
      } else notes[key] = "standard model not available: choose one";
    }
  }
  return { state: { ...s, models }, notes };
}

/**
 * A container team sends no model (the server cannot change one there yet): no fallback and no note. Once a default is chosen [lc130] the launch resolver says what
 * starts (`plan`) and the state keeps only the owner's choices, so a saved preset holds nothing else.
 */
export function effectiveTeam(own: PickerState, inContainer: boolean, roles: readonly SetupTeamRole[], lead: string, fallback: string | undefined, list: ModelList | undefined, def: ModelDefault = DEFAULT_MODEL_DEFAULT, stale?: boolean): { state: PickerState; notes: Record<string, string>; plan?: ReadonlyMap<string, EffectiveModel> } {
  if (inContainer) return { state: own, notes: {} };
  if (def.mode === "unset") return withFallback(own, roles, lead, fallback, list);
  return { state: own, notes: {}, plan: teamPlan({ def, list, stale }, own, roles, lead).team };
}

export const runsInContainer = (a: SetupAnswers, features: readonly SetupFeatureId[]): boolean => features.includes("containers") && a["team.run"] === "container";

/** The same preset, whatever the order of its keys. */
export const samePreset = (a: TeamPreset, b: TeamPreset): boolean => JSON.stringify(validTeamPresets([a])) === JSON.stringify(validTeamPresets([b]));

const WITH_TEAM: SetupFeatureId[] = ["team", "ideas", "quota"];

/** A team needs assignments (ideas) and the quota guard. Off takes them out again, except what is installed: it has no uninstaller. */
export function teamFeatures(on: boolean, features: SetupFeatureId[], installed: SetupFeatureId[]): SetupFeatureId[] {
  if (on) return [...features, ...WITH_TEAM.filter((f) => !features.includes(f))];
  return features.filter((f) => !WITH_TEAM.includes(f) || (f !== "team" && installed.includes(f)));
}
