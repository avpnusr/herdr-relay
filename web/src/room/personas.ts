// The ONE place that knows the fixed faces of the team room [lc62]: the people come from src/shared/people.ts, four spares serve anything else; the tints live here.
import type { AvatarId } from "../../../src/shared/members.ts";
import { BUILDER_ALIAS, FIXED_PEOPLE } from "../../../src/shared/people.ts";

export interface Persona { role: string; name: string; file: string; tint: string }

const TINTS: Readonly<Record<AvatarId, string>> = {
  milo: "#FFF0DF", ada: "#EAF0FF", kit: "#F1EBFF", pip: "#E4F6EC", indigo: "#E7E6FA", peach: "#FFEEE4", teal: "#E1F3F1", sky: "#E4F2FD",
  slate: "#ECEEF1", ruby: "#FDE7E7", pearl: "#F6F1E4", lime: "#EEF8D8", coral: "#FFF1E0", sunny: "#FFF6D6", rose: "#FFE9EE",
};
const p = (role: string, name: string, file: AvatarId): Persona => ({ role, name, file, tint: TINTS[file] });
/** A person with a chosen name and face [lc94]. */
export const faceOf = (role: string, name: string, file: AvatarId): Persona => p(role, name, file);

/** The 12 distinct fixed people (the small team's `builder` is an alias of backend's Kit, see ALIAS). */
export const PERSONAS: readonly Persona[] = FIXED_PEOPLE.map((x) => p(x.key, x.name, x.avatar));
export const SPARES: readonly Persona[] = [p("", "Coral", "coral"), p("", "Sunny", "sunny"), p("", "Lime", "lime"), p("", "Rose", "rose")];

const ALIAS: Readonly<Record<string, string>> = { [BUILDER_ALIAS]: "backend" };
const MAX_ROLE = 40;
const MAX_NAME = 40; // the card ellipsises what is visible (CSS); the clamp only bounds hostile text

/** FNV-1a, 32 bit, over the UTF-16 code units. */
function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}
/** At most `n` UTF-16 units, never ending in half of a surrogate pair. */
function clamp(s: string, n: number): string {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
/** The first free spare from the hash one (wrapping); the hash one when all are taken. */
function spareFor(key: string, taken: ReadonlySet<string> | undefined): Persona {
  const h = fnv(key) % SPARES.length;
  for (let i = 0; i < SPARES.length; i++) {
    const s = SPARES[(h + i) % SPARES.length];
    if (taken === undefined || !taken.has(s.file)) return s;
  }
  return SPARES[h];
}

/** The person of an agent: a fixed role (exact, case-sensitive, trimmed) or a spare chosen by the name's hash. `taken` = avatar FILE names already in the room: a fixed person whose avatar is taken yields to a free spare. Never throws. */
export function personaFor(agentName: string | undefined, taken?: ReadonlySet<string>): Persona {
  const key = typeof agentName === "string" ? agentName.trim() : "";
  const target = Object.hasOwn(ALIAS, key) ? ALIAS[key] : key;
  const fixed = PERSONAS.find((x) => x.role === target);
  if (fixed !== undefined) {
    if (taken?.has(fixed.file) !== true || SPARES.every((s) => taken.has(s.file))) return { ...fixed, role: key };
    return { ...spareFor(key, taken), role: key };
  }
  return { ...spareFor(key, taken), role: clamp(key, MAX_ROLE) || "agent", name: clamp(key, MAX_NAME) || "Agent" };
}

/** The place of a role among the fixed people (builder = backend), -1 for anything else. By ROLE: two share a face, and an agent may be named like a person. */
export function fixedIndex(role: string): number {
  const key = role.trim();
  return PERSONAS.findIndex((x) => x.role === (Object.hasOwn(ALIAS, key) ? ALIAS[key] : key));
}

export const avatarUrl = (x: Pick<Persona, "file">): string => `./avatars/${x.file}.webp`;
