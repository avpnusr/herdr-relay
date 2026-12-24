// The fixed people of the roles the team script knows [lc62, lc94]: one table for the browser (faces) and the server (seeding a team record).
import type { AvatarId } from "./members.ts";

export interface FixedPerson { readonly key: string; readonly name: string; readonly avatar: AvatarId; readonly role: string }
const p = (key: string, name: string, avatar: AvatarId, role: string): FixedPerson => ({ key, name, avatar, role });

/** The small team's `builder` is backend's person (BUILDER_ALIAS). */
export const FIXED_PEOPLE: readonly FixedPerson[] = [
  p("lead", "Milo", "milo", "Lead"), p("frontend", "Ada", "ada", "Frontend developer"), p("backend", "Kit", "kit", "Backend developer"), p("tests", "Pip", "pip", "Tester"),
  p("architect", "Nova", "indigo", "Architect"), p("planner", "Wren", "peach", "Planner"), p("explorer", "Scout", "teal", "Explorer"), p("reviewer", "Remy", "sky", "Reviewer"),
  p("secrev", "Sable", "slate", "Security reviewer"), p("debugger", "Buzz", "ruby", "Debugger"), p("senior", "Sage", "pearl", "Senior developer"),
  p("gate", "Vera", "lime", "Gate runner"), // [lc84] shares the lime spare's art
];
export const BUILDER_ALIAS = "builder";

/** The person shown today for a role key: the record is seeded with it, so no name or face changes. Undefined for an unknown key. */
export function fixedPerson(key: string): FixedPerson | undefined {
  if (key === BUILDER_ALIAS) {
    const kit = FIXED_PEOPLE.find((x) => x.key === "backend")!;
    return { ...kit, key, role: "Builder" };
  }
  return FIXED_PEOPLE.find((x) => x.key === key);
}
