// [lc130-p2b] Who uses a provider: Relay default, saved presets, personal/builtin templates and
// running session roles. Pure over validated store values; no paths, no secrets, exact provider id.
import type { Settings } from "../../shared/settings.ts";
import type { TemplatesState } from "../../shared/templates.ts";
import type { ProviderRefs } from "../../shared/providers.ts";
import { REFS_PRESETS_MAX, REFS_ROLES_MAX, REFS_SESSIONS_MAX, REFS_TEMPLATES_MAX } from "../../shared/providers.ts";

export interface RunningRoleRef { key: string; model?: string }
export interface RunningSessionRef { name: string; roles: readonly RunningRoleRef[] }
export interface ProviderRefsInput {
  settings?: Pick<Settings, "modelDefault" | "teamPresets">;
  templates?: Pick<TemplatesState, "personal" | "builtins">;
  sessions?: readonly RunningSessionRef[];
  /** [lc130-p2d] true when a running session reports no model (not listed). */
  sessionsWithoutReport?: boolean;
}

/** The provider part of a `provider/model` ref (split at the first slash). */
export function providerOfRef(ref: unknown): string | undefined {
  if (typeof ref !== "string") return undefined;
  const slash = ref.indexOf("/");
  if (slash <= 0) return undefined;
  return ref.slice(0, slash);
}

const safeName = (s: unknown): s is string => typeof s === "string" && s.length >= 1 && s.length <= 80 && s.trim() === s && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
const safeRole = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(s) && !Object.hasOwn(Object.prototype, s);
const pushUnique = (out: string[], v: unknown, max: number, check: (x: unknown) => x is string): void => {
  if (out.length < max && check(v) && !out.includes(v)) out.push(v);
};

export function providerRefs(id: string, input: ProviderRefsInput): ProviderRefs {
  const md = input.settings?.modelDefault;
  const isDefault = md?.mode === "model" && providerOfRef(md.ref) === id;
  const presets: string[] = [];
  for (const p of input.settings?.teamPresets ?? []) {
    if (p.models !== undefined && Object.values(p.models).some((ref) => providerOfRef(ref) === id)) pushUnique(presets, p.name, REFS_PRESETS_MAX, safeName);
  }
  const templates: string[] = [];
  for (const t of input.templates?.personal ?? []) {
    if (providerOfRef(t.model) === id) pushUnique(templates, t.name, REFS_TEMPLATES_MAX, safeName);
  }
  for (const t of input.templates?.builtins ?? []) {
    if (providerOfRef(t.model) === id) pushUnique(templates, t.name, REFS_TEMPLATES_MAX, safeName);
  }
  const sessions: { name: string; roles: string[] }[] = [];
  const seen = new Set<string>();
  for (const s of input.sessions ?? []) {
    if (sessions.length >= REFS_SESSIONS_MAX) break;
    if (typeof s.name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s.name) || seen.has(s.name)) continue;
    const roles: string[] = [];
    for (const r of s.roles) {
      if (providerOfRef(r.model) === id) pushUnique(roles, r.key, REFS_ROLES_MAX, safeRole);
    }
    if (roles.length === 0) continue;
    seen.add(s.name);
    sessions.push({ name: s.name, roles });
  }
  return { isDefault, presets, templates, sessions, ...(input.sessionsWithoutReport === true ? { sessionsWithoutReport: true as const } : {}) };
}
