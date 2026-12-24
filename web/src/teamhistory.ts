// [lc94-p12] Who has left, and what changed in a team: only what members.state recorded.
import type { AvatarId } from "../../src/shared/members.ts";
import type { MembersState } from "../../src/shared/membersview.ts";
import { signal } from "./store.ts";

/** The session whose Team history is open. */
export const historyFor = signal<string | undefined>(undefined);

export const formerList = (s: MembersState | undefined): MembersState["former"] => [...(s?.former ?? [])].sort((a, b) => b.leftAt - a.leftAt);

export interface ChangeRow { at: number; kind: MembersState["history"][number]["kind"]; key: string; name: string; avatar?: AvatarId; text: string }
const WORDS = { joined: "joined the team", edited: "was edited", leaving: "leaves when the current work is done", left: "left the team" } as const;

/** Newest first. A name that is in neither list any more (the oldest former members are dropped) stays the key. */
export function changeRows(s: MembersState | undefined, from: number, to: number): ChangeRow[] {
  if (s === undefined) return [];
  return s.history.filter((h) => h.at >= from && h.at <= to).reverse().sort((a, b) => b.at - a.at).map((h) => {
    const who = h.key === "lead" ? s.lead : s.members.find((m) => m.key === h.key) ?? s.former.find((f) => f.key === h.key);
    const fields = (h.fields ?? []).map((f) => (f === "text" ? "instructions" : f));
    return {
      at: h.at, kind: h.kind, key: h.key, name: who?.name ?? h.key, ...(who !== undefined ? { avatar: who.avatar } : {}),
      text: fields.length > 0 ? `${WORDS[h.kind]}: ${fields.join(", ")}` : WORDS[h.kind],
    };
  });
}
