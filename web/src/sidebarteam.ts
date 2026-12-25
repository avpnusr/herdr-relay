// "My team" of the 2.0 sidebar [lc67 C1-T4a]: pure rows and the stored open flag (SidebarTeam.tsx only renders them). The people, roles and states are the room's own (buildCards): one mapping for the whole app.
import type { MembersState, MemberView } from "../../src/shared/membersview.ts";
import type { RecordSort } from "../../src/shared/members.ts";
import type { MemberEditPatch, SessionTree } from "../../src/shared/protocol.ts";
import { completedLine } from "./room/cardview.ts";
import type { IconName } from "./room/icons.ts";
import { roleLabel } from "./room/rolelabel.ts";
import { chipWord } from "./room/roomchip.ts";
import { statusLabel, type Card, type CardState } from "./room/roomview.ts";

type AvatarBadge = "work" | "done" | "attn" | "pause"; // a subset of what Avatar accepts

/** Own key, same convention as sidebarwidth.ts: browserStore(), blocked storage means the default. */
export const TEAM_KEY = "hw.sidebar.team";
type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

/** Expanded unless the stored value is exactly "0". The Sessions section folds the same way, under its own key. */
export function readTeamOpen(store: Reader, key: string = TEAM_KEY): boolean {
  try { return store.getItem(key) !== "0"; } catch { return true; }
}
/** Only the collapsed state is stored; opening removes the key. */
export function commitTeamOpen(store: Writer, open: boolean, key: string = TEAM_KEY): void {
  try { if (open) store.removeItem(key); else store.setItem(key, "0"); } catch { /* blocked or full: the choice still applies for this page */ }
}

/** The corner glyph of the avatar for a state; idle, queued and unknown get none (no new state names). */
export function badgeFor(s: CardState): AvatarBadge | undefined {
  switch (s) {
    case "working": return "work";
    case "done": return "done";
    case "waiting": case "input": case "blocked": return "attn";
    case "paused": return "pause";
    default: return undefined;
  }
}

export interface TeamRow { paneId: string; testid: string; card: Card; label: string; role: string; status: string; /** what the narrow row shows */ word: string; badge?: AvatarBadge; done?: { title: string; age: string }; name: string }

/** The filter matches what a row says about who it is: the person's name and the role (as shown, and its key). */
export function filterRows(rows: readonly TeamRow[], query: string): readonly TeamRow[] {
  const q = query.trim().toLowerCase();
  if (q === "") return rows;
  return rows.filter((r) => [r.label, r.role, roleLabel(r.role), r.card.role].some((s) => s.toLowerCase().includes(q)));
}

export function teamRows(cards: readonly Card[], now: number): TeamRow[] {
  return cards.map((c) => {
    const status = statusLabel(c, now);
    const badge = badgeFor(c.state);
    const done = completedLine(c, now);
    const spoken = done === undefined ? status : `${status}, Completed ${done.title}, ${done.age}`;
    return { paneId: c.paneId, testid: `side-team-${c.paneId}`, card: c, label: c.label, role: c.roleName ?? c.role, status, word: chipWord(c), ...(badge !== undefined ? { badge } : {}), ...(done !== undefined ? { done } : {}), name: `${c.label}, ${roleLabel(c.roleName ?? c.role)}, ${spoken}. Open details.` }; // spoken: "Security reviewer", never "secrev"
  });
}

// ---- [lc94-p10b] the team record on top of the rows ----

export interface TeamEntry {
  /** The pane id, or `off:<key>` for a member with no running agent. */
  id: string;
  /** The record key; "lead" for a recorded lead; absent for an agent that is not in the record. */
  key?: string;
  member?: MemberView;
  row?: TeamRow;
  label: string;
  role: string;
  away?: "Offline" | "Joining" | "Leaving";
  /** Its pane is there with no agent in it: pi can be started again. */
  dead?: true;
}

const awayOf = (m: MemberView): NonNullable<TeamEntry["away"]> => (m.state === "joining" ? "Joining" : m.state === "leaving" ? "Leaving" : "Offline");

function inOrder(members: readonly MemberView[], sort: RecordSort, order: readonly string[], tree: SessionTree | undefined): MemberView[] {
  const at = (m: MemberView): number => { const i = order.indexOf(m.key); return i < 0 ? order.length : i; };
  const since = (m: MemberView): number => (m.pane !== undefined ? tree?.panes[m.pane]?.since ?? 0 : 0);
  const by: Record<RecordSort, (a: MemberView, b: MemberView) => number> = {
    manual: (a, b) => at(a) - at(b),
    name: (a, b) => a.name.localeCompare(b.name),
    role: (a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name),
    activity: (a, b) => since(b) - since(a),
  };
  return [...members].sort(by[sort]);
}

/** The lead first, then the members in the team's chosen order (away ones included), then agents the record does not know. */
export function teamEntries(rows: readonly TeamRow[], state: MembersState | undefined, tree: SessionTree | undefined, leadPane: string | undefined): TeamEntry[] {
  const entry = (row: TeamRow, more: Partial<TeamEntry> = {}): TeamEntry => ({ id: row.paneId, row, label: row.label, role: row.role, ...more });
  const left = new Set(rows);
  const take = (row: TeamRow | undefined): TeamRow | undefined => { if (row !== undefined) left.delete(row); return row; };
  const lead = take(rows.find((r) => r.paneId === leadPane));
  const out: TeamEntry[] = lead === undefined ? [] : [entry(lead, state?.lead !== undefined ? { key: "lead" } : {})];
  if (state !== undefined) {
    for (const m of inOrder(state.members, state.sort, state.order, tree)) {
      const names = [m.key, `${state.prefix}.${m.key}`];
      const row = take([...left].find((r) => names.includes(r.card.role)) ?? [...left].find((r) => r.paneId === m.pane));
      if (row !== undefined) { out.push(entry(row, { key: m.key, member: m })); continue; }
      const pane = m.pane !== undefined ? tree?.panes[m.pane] : undefined;
      out.push({ id: `off:${m.key}`, key: m.key, member: m, label: m.name, role: m.role, away: awayOf(m), ...(pane !== undefined && pane.agent === undefined ? { dead: true as const } : {}) });
    }
  }
  return [...out, ...rows.filter((r) => left.has(r)).map((r) => entry(r))];
}

/** [lc94-p17] TASK §9: who has no running agent (and so no card in the roster), one line per state. */
export function awayLines(list: readonly TeamEntry[]): { head: string; names: string[] }[] {
  return (["Offline", "Joining", "Leaving"] as const).flatMap((away) => {
    const names = list.flatMap((e) => (e.away === away ? [e.label] : []));
    return names.length === 0 ? [] : [{ head: `${names.length} member${names.length === 1 ? "" : "s"} ${away.toLowerCase()}`, names }];
  });
}

export function filterEntries(list: readonly TeamEntry[], query: string): readonly TeamEntry[] {
  const q = query.trim().toLowerCase();
  if (q === "") return list;
  return list.filter((e) => (e.row !== undefined ? filterRows([e.row], q).length > 0 : [e.label, e.role].some((v) => v.toLowerCase().includes(q))));
}

/** While a row has the focus or a menu is open, nothing moves under the pointer. */
export function keepOrder(ids: readonly string[], list: readonly TeamEntry[]): TeamEntry[] {
  const at = (e: TeamEntry): number => { const i = ids.indexOf(e.id); return i < 0 ? ids.length : i; };
  return [...list].sort((a, b) => at(a) - at(b));
}

export function movedTo(order: readonly string[], key: string, to: number): string[] {
  const rest = order.filter((k) => k !== key);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key);
  return rest;
}

export type ActionId = "open" | "message" | "assign" | "edit" | "model" | "duplicate" | "template" | "restart" | "remove" | "keep";
export interface Action { id: ActionId; label: string; icon: IconName; danger?: true }
const ACTIONS: Record<ActionId, [string, IconName]> = {
  open: ["Open details", "info"], message: ["Send message", "chat"], assign: ["Assign a task", "send"], edit: ["Edit team member", "user"], model: ["Change model", "sliders"],
  duplicate: ["Duplicate team member", "copy"], template: ["Save as template", "bookmark"], restart: ["Restart", "bolt"],
  remove: ["Remove from team", "logout"], keep: ["Cancel removal", "restore"],
};
/** "busy" passes, so it hides nothing; the server answers busy itself. */
export const changeable = (state: MembersState | undefined): boolean => state?.manageable === true || state?.manageable === "busy";

/** ONE list for the sidebar's row menu and the drawer's More actions. An item that cannot work is left out. */
export function memberActions(e: Pick<TeamEntry, "key" | "member" | "row" | "dead">, o: { state: MembersState | undefined; canMessage: boolean; templates: boolean; drawer?: boolean }): Action[] {
  const can = changeable(o.state);
  const managed = e.member?.foreign !== true;
  const show: Record<ActionId, boolean> = {
    open: o.drawer !== true && e.row !== undefined,
    message: o.canMessage,
    assign: e.member !== undefined && managed && e.member.state !== "leaving",
    edit: e.key !== undefined && can,
    model: e.key !== undefined && can && managed,
    duplicate: e.member !== undefined && can && managed,
    template: e.member !== undefined && o.templates && managed,
    restart: e.member?.state === "active" && e.dead === true && can && managed,
    remove: e.member !== undefined && e.member.state !== "leaving" && can && managed, // never the lead: it has no member entry
    keep: e.member?.state === "leaving" && can && managed,
  };
  return (Object.keys(ACTIONS) as ActionId[]).filter((id) => show[id]).map((id) => ({ id, label: ACTIONS[id][0], icon: ACTIONS[id][1], ...(id === "remove" ? { danger: true as const } : {}) }));
}

export function teamActions(state: MembersState | undefined): { order: boolean; activate: boolean; history: boolean; sort: RecordSort } {
  return { order: (state?.members.length ?? 0) >= 2, activate: state?.lead !== undefined && changeable(state), history: state !== undefined, sort: state?.sort ?? "manual" };
}

export function activatedText(state: MembersState | undefined, activated: readonly string[] | undefined, waiting: readonly string[] | undefined): string[] {
  const name = (key: string): string => (key === "lead" ? state?.lead?.name : state?.members.find((m) => m.key === key)?.name) ?? key;
  const foreign = new Set((state?.members ?? []).filter((m) => m.foreign === true).map((m) => m.key));
  const lines = [
    ["Activated for", activated ?? []],
    ["Waiting (busy, unsent text or not running):", (waiting ?? []).filter((k) => !foreign.has(k))],
    ["Not managed by the team script:", (waiting ?? []).filter((k) => foreign.has(k))],
  ] as const;
  const out = lines.filter(([, keys]) => keys.length > 0).map(([head, keys]) => `${head} ${keys.map(name).join(", ")}.`);
  return out.length > 0 ? out : ["Nobody needed it."];
}

export function savedText(patch: MemberEditPatch, name: string, lead: boolean): string {
  const parts = ["Saved."];
  if (patch.text !== undefined) parts.push(`Applies with ${name}'s next task.`);
  if (patch.model !== undefined) parts.push(lead ? "For this session only: the model changes after the current task." : "A running agent changes the model after its current task.");
  return parts.join(" ");
}
