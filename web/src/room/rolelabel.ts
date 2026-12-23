// The role label of a card [lc67 D3a]: "Security reviewer" for `secrev`. A closed map of the real role keys (personas.ts PERSONAS + the small team's `builder`);
// any other role is shown capitalised, cut to 40 characters. Pure, text only, never throws.
const LABELS: ReadonlyMap<string, string> = new Map([
  ["lead", "Lead"], ["frontend", "Frontend developer"], ["backend", "Backend developer"], ["tests", "Tester"], ["secrev", "Security reviewer"], ["reviewer", "Reviewer"],
  ["architect", "Architect"], ["planner", "Planner"], ["explorer", "Explorer"], ["debugger", "Debugger"], ["senior", "Senior developer"], ["gate", "Gate runner"], ["builder", "Builder"],
]);
const MAX = 40; // the card cuts what is visible with a CSS ellipsis; this only bounds the text
const HIDDEN = /[\p{C}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu; // control, format (bidi, zero-width) and unassigned characters

export function roleLabel(role: string): string {
  if (typeof role !== "string") return "Agent";
  const key = role.replace(HIDDEN, "").trim();
  if (key === "") return "Agent";
  const known = LABELS.get(key);
  if (known !== undefined) return known;
  const chars = Array.from(key); // code points: a pair is never cut in half
  return (chars[0]!.toUpperCase() + chars.slice(1).join("")).slice(0, MAX).replace(/[\ud800-\udbff]$/, "");
}

/** The role line under a name [fx7]: undefined when it only repeats the name (an agent outside the catalogue is named after its role): same label, case-insensitive. */
export function roleLine(name: string, role: string): string | undefined {
  const r = roleLabel(role);
  return roleLabel(name).toLowerCase() === r.toLowerCase() ? undefined : r;
}
