// The ONE place that knows who is who in the team room [lc62]: a fixed person per team role, four spares for anything else.
export interface Persona { role: string; name: string; file: string; tint: string }

const p = (role: string, name: string, file: string, tint: string): Persona => ({ role, name, file, tint });

/** The 12 distinct fixed people (the small team's `builder` is an alias of backend's Kit, see ALIAS). */
export const PERSONAS: readonly Persona[] = [
  p("lead", "Milo", "milo", "#FFF0DF"), p("frontend", "Ada", "ada", "#EAF0FF"), p("backend", "Kit", "kit", "#F1EBFF"), p("tests", "Pip", "pip", "#E4F6EC"),
  p("architect", "Nova", "indigo", "#E7E6FA"), p("planner", "Wren", "peach", "#FFEEE4"), p("explorer", "Scout", "teal", "#E1F3F1"), p("reviewer", "Remy", "sky", "#E4F2FD"),
  p("secrev", "Sable", "slate", "#ECEEF1"), p("debugger", "Buzz", "ruby", "#FDE7E7"), p("senior", "Sage", "pearl", "#F6F1E4"),
  p("gate", "Vera", "lime", "#EEF8D8"), // [lc84] the standing gate worker; shares the lime spare's art, `taken` keeps the two apart
];
export const SPARES: readonly Persona[] = [p("", "Coral", "coral", "#FFF1E0"), p("", "Sunny", "sunny", "#FFF6D6"), p("", "Lime", "lime", "#EEF8D8"), p("", "Rose", "rose", "#FFE9EE")];

const ALIAS: Readonly<Record<string, string>> = { builder: "backend" };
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

export const avatarUrl = (x: Persona): string => `./avatars/${x.file}.webp`;
