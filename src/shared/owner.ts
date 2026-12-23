// [lc90-t3] The owner setting `owner: { name, avatar }`. Browser-safe: no node: imports.
// name is "" or the saved-preset name rule (no controls, bidi or invisible characters);
// avatar is "" or a background picture v (BG_V_RE). Bad input refuses the whole object.
import { BG_V_RE } from "./background.ts";
import { TEAM_PRESET_NAME_RE } from "./teampresets.ts";

export const OWNER_NAME_MAX = 40;

export interface Owner {
  readonly name: string;
  readonly avatar: string;
}

export const DEFAULT_OWNER: Owner = Object.freeze({ name: "", avatar: "" });

const isOwnerName = (v: unknown): v is string =>
  v === "" || (typeof v === "string" && v.length <= OWNER_NAME_MAX && v.trim() === v
    && TEAM_PRESET_NAME_RE.test(v) && /[\p{L}\p{N}]/u.test(v));

/** Strict validator: exactly { name, avatar }; returns a frozen copy or undefined. */
export function validOwner(v: unknown): Owner | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (Object.keys(r).length !== 2 || !Object.prototype.hasOwnProperty.call(r, "name") || !Object.prototype.hasOwnProperty.call(r, "avatar")) return undefined;
  if (!isOwnerName(r.name)) return undefined;
  if (typeof r.avatar !== "string" || (r.avatar !== "" && !BG_V_RE.test(r.avatar))) return undefined;
  return Object.freeze({ name: r.name, avatar: r.avatar });
}
