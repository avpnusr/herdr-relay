// [lc85-e2] Saved team presets: the settings.put value `teamPresets`. Browser-safe: no node:
// imports. Role keys and model ids go through the existing team validators (team.ts); bad
// input refuses the WHOLE list, never repairs it. A preset is roles + optional model choices.
import { TEAM_MODEL_RE, validRoleKeys, validTeamModels } from "./team.ts";

export const TEAM_PRESETS_MAX = 12;
export const TEAM_PRESET_NAME_MAX = 40;
/** Plain characters: letters, digits, single spaces inside (no two in a row), common punctuation, no controls/bidi/invisible. */
export const TEAM_PRESET_NAME_RE = /^(?!.*[\u115F\u1160\u3164\uFFA0\u202A-\u202E\u2066-\u2069])(?!.*  )[\p{L}\p{N} .,:;'()\/+_&!?%#@-]{1,40}$/u;

export interface TeamPreset {
  name: string;
  roles: readonly string[];
  models?: Readonly<Record<string, string>>;
}

export const DEFAULT_TEAM_PRESETS: readonly TeamPreset[] = Object.freeze([]);

const isPresetName = (v: unknown): v is string =>
  typeof v === "string" && v.length <= TEAM_PRESET_NAME_MAX && v.trim() === v
  && TEAM_PRESET_NAME_RE.test(v) && /[\p{L}\p{N}]/u.test(v);

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Validate the whole list: 0..12 presets, unique names, exactly name + roles (+ optional models), unknown keys refused. Frozen fresh copies; models keys sorted so equal is a plain JSON compare. */
export function validTeamPresets(v: unknown): readonly TeamPreset[] | undefined {
  if (!Array.isArray(v) || v.length > TEAM_PRESETS_MAX || Object.keys(v).length !== v.length) return undefined;
  const out: TeamPreset[] = [];
  const names = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (!own(v, String(i))) return undefined;
    const raw = v[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return undefined;
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(r)) if (k !== "name" && k !== "roles" && k !== "models") return undefined;
    if (!own(r, "name") || !own(r, "roles")) return undefined;
    if (!isPresetName(r.name) || names.has(r.name)) return undefined;
    names.add(r.name);
    const roles = validRoleKeys(r.roles);
    if (roles === undefined) return undefined;
    let models: Readonly<Record<string, string>> | undefined;
    if (own(r, "models")) {
      const m = validTeamModels(r.models, roles);
      if (m === undefined) return undefined;
      const canon: Record<string, string> = {};
      for (const k of Object.keys(m).sort()) canon[k] = m[k]!;
      models = Object.freeze(canon);
    }
    out.push(Object.freeze({ name: r.name, roles: Object.freeze(roles), ...(models !== undefined ? { models } : {}) }));
  }
  return Object.freeze(out);
}

// re-exported for the web builder (one source for the model pattern)
export { TEAM_MODEL_RE };
