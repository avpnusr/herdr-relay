// [lc94-p8] The ONE source for who is who: members.state per session, today's rule (room/personas.ts) where the team says nothing.
import type { AvatarId } from "../../src/shared/members.ts";
import { parseMembersState, type MembersState } from "../../src/shared/membersview.ts";
import { membersHooks, send, signal } from "./store.ts";
import { faceOf, personaFor, type Persona } from "./room/personas.ts";

/** Always replaced by a NEW Map. A component that shows a person subscribes to it. */
export const members = signal<ReadonlyMap<string, MembersState>>(new Map());

/** One server message; one the parser refuses keeps the last good state. */
export function feedMembers(raw: unknown): void {
  const s = parseMembersState(raw);
  if (s !== null) members.set(new Map(members.get()).set(s.session, s));
}
export const resetMembers = (): void => { members.set(new Map()); };

/** True when the server does not know `members.get` (older than this page). */
export const membersUnsupported = signal(false);
const asked = new Set<string>(); // sessions whose members.get has no answer yet
/** Sent on every (re)connect and session switch (Shell); the server pushes each change after that. */
export function requestMembers(session: string): void {
  clearTimeout(retry);
  retry = undefined;
  retried = false;
  ask(session);
}
let last = "";
let retried = false; // a refused ask is sent once more, not for ever
let retry: ReturnType<typeof setTimeout> | undefined;
function ask(session: string): void {
  if (send({ t: "members.get", session })) { asked.add(session); last = session; }
}
membersHooks.state = (m) => {
  feedMembers(m);
  asked.delete((m as { session?: string }).session ?? "");
  retried = false;
  membersUnsupported.set(false);
};
membersHooks.error = (ref) => {
  if (ref === "members.get") { // the 4/s window refused it
    asked.clear();
    if (retry === undefined && !retried) retry = setTimeout(() => { retry = undefined; retried = true; ask(last); }, 1000);
    return;
  }
  if (ref !== undefined) { asked.delete(ref.slice("members:".length)); return; }
  asked.clear();
  membersUnsupported.set(true);
};
membersHooks.inFlight = () => asked.size > 0;
membersHooks.down = () => asked.clear();
membersHooks.reset = () => { clearTimeout(retry); retry = undefined; retried = false; asked.clear(); membersUnsupported.set(false); resetMembers(); };

export interface Chosen { readonly name: string; readonly avatar: AvatarId; readonly role?: string }
/** The team's own entry for a role key: a member, the lead, or a former member (old rows keep name and face). */
export function memberOf(session: string | undefined, role: string): Chosen | undefined {
  if (session === undefined) return undefined;
  const s = members.get().get(session) ?? [...members.get().values()].find((x) => x.prefix === session); // [B28] lanes are named by the script's prefix
  if (s === undefined) return undefined;
  const key = role.trim().toLowerCase();
  return s.members.find((m) => m.key === key) ?? (key === "lead" ? s.lead : undefined) ?? s.former.find((f) => f.key === key);
}
export const nameIn = (session: string | undefined, role: string): string | undefined => memberOf(session, role)?.name;
/** The member's role label, else the key itself: pass it to roleLabel()/roleLine(). */
export const roleIn = (session: string | undefined, role: string): string => memberOf(session, role)?.role ?? role;
export function personaIn(session: string | undefined, role: string | undefined, taken?: ReadonlySet<string>): Persona {
  const who = role === undefined ? undefined : memberOf(session, role);
  return who === undefined ? personaFor(role, taken) : faceOf(role!.trim(), who.name, who.avatar);
}
