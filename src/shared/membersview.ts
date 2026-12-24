// [lc94-p8] The members.state message (server -> browser): a team record without role texts, paths, tabs or the folder.
// Browser-safe and strict: an unknown key or a wrong value refuses the whole message; never throws.
import { parseRecord, type FormerMember, type HistoryRow, type LeadEntry, type Member, type RecordSort, type TeamRecord } from "./members.ts";

/** The closed list of member refusals; the UI has one sentence for each. */
export const MEMBER_CODES = ["off", "container", "no_lead", "many_leads", "busy", "rate", "cap", "full", "model", "name", "text", "changed", "working", "open_work", "lead", "gone", "start_failed", "not_confirmed", "pane_busy", "pane_text", "failed"] as const;
export type MemberCode = (typeof MEMBER_CODES)[number];

// [lc94-p16] proof of role instructions for a live member: in_use (current promptRev proved in the system
// prompt), next_task (older rev or not run since the change), not_confirmed (loaded but the proof failed).
// Absent = unknown, never guessed.
export const INSTRUCTIONS_STATES = ["in_use", "next_task", "not_confirmed"] as const;
export type InstructionsState = (typeof INSTRUCTIONS_STATES)[number];
const isInstructions = (v: unknown): v is InstructionsState => (INSTRUCTIONS_STATES as readonly unknown[]).includes(v);

export type MemberView = Omit<Member, "tab" | "sessionFile"> & { readonly instructions?: InstructionsState };
export type LeadView = Pick<LeadEntry, "name" | "avatar"> & { readonly instructions?: InstructionsState };
export type FormerView = Omit<FormerMember, "sessionFile">;
export interface MembersState {
  readonly t: "members.state";
  readonly session: string;
  readonly rev: number;
  /** true, or why this team cannot be changed here */
  readonly manageable: true | MemberCode;
  /** absent where there is no team record */
  readonly lead?: LeadView;
  /** [lc94-p5a B28] the script prefix when it differs from the session name (optional for older senders) */
  readonly prefix?: string;
  readonly members: readonly MemberView[];
  readonly former: readonly FormerView[];
  readonly history: readonly HistoryRow[];
  readonly order: readonly string[];
  readonly sort: RecordSort;
}

/** What the server sends for a record. `instructions` is optional proof per member key (and "lead"). */
export function membersStateOf(r: TeamRecord, manageable: true | MemberCode = true, instructions?: ReadonlyMap<string, InstructionsState>): MembersState {
  const leadInstr = instructions?.get("lead");
  return {
    t: "members.state", session: r.session, rev: r.rev, manageable,
    lead: { name: r.lead.name, avatar: r.lead.avatar, ...(leadInstr !== undefined ? { instructions: leadInstr } : {}) },
    prefix: r.prefix,
    members: r.members.map(({ tab, sessionFile, ...m }) => {
      const instr = instructions?.get(m.key);
      return { ...m, ...(instr !== undefined ? { instructions: instr } : {}) };
    }),
    former: r.former.map(({ sessionFile, ...f }) => f),
    history: r.history, order: r.order, sort: r.sort,
  };
}

const REQUIRED = ["t", "session", "rev", "manageable", "members", "former", "history", "order", "sort"];
const PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const has = (o: unknown, keys: readonly string[]): boolean => keys.some((k) => Object.hasOwn(o as object, k));

export function parseMembersState(v: unknown): MembersState | null {
  try {
    const m = v as Record<string, unknown>;
    if (m.t !== "members.state" || !REQUIRED.every((k) => Object.hasOwn(m, k)) || Object.keys(m).some((k) => k !== "lead" && k !== "prefix" && !REQUIRED.includes(k))) return null;
    const hasPrefix = Object.hasOwn(m, "prefix");
    if (hasPrefix && (typeof m.prefix !== "string" || !PREFIX_RE.test(m.prefix))) return null;
    if (m.manageable !== true && !(MEMBER_CODES as readonly unknown[]).includes(m.manageable)) return null;
    const lead = m.lead as Record<string, unknown> | undefined;
    if (Object.hasOwn(m, "lead")) {
      if (typeof lead !== "object" || lead === null || Array.isArray(lead)) return null;
      const keys = Object.keys(lead);
      if (!keys.every((k) => k === "avatar" || k === "name" || k === "instructions") || !keys.includes("avatar") || !keys.includes("name")) return null;
      if (Object.hasOwn(lead, "instructions") && !isInstructions(lead.instructions)) return null;
    }
    if ((m.members as unknown[]).some((x) => has(x, ["tab", "sessionFile"])) || (m.former as unknown[]).some((x) => has(x, ["sessionFile"]))) return null;
    // [lc94-p16] instructions live only in the view: validate strictly, strip before parseRecord, restore after
    const rawMembers = m.members;
    let memberInstr: (InstructionsState | undefined)[] | undefined;
    let membersForRecord: unknown = rawMembers;
    if (Array.isArray(rawMembers)) {
      let bad = false;
      memberInstr = rawMembers.map((x) => {
        if (typeof x !== "object" || x === null || Array.isArray(x)) return undefined;
        const o = x as Record<string, unknown>;
        if (!Object.hasOwn(o, "instructions")) return undefined;
        if (!isInstructions(o.instructions)) { bad = true; return undefined; }
        return o.instructions;
      });
      if (bad) return null;
      membersForRecord = rawMembers.map((x) => {
        if (typeof x !== "object" || x === null || Array.isArray(x) || !Object.hasOwn(x, "instructions")) return x;
        const { instructions: _drop, ...rest } = x as Record<string, unknown>;
        return rest;
      });
    }
    const leadInstr = lead !== undefined && Object.hasOwn(lead, "instructions") ? lead.instructions as InstructionsState : undefined;
    const leadForRecord = lead !== undefined
      ? Object.fromEntries(Object.entries(lead).filter(([k]) => k !== "instructions"))
      : { name: "Lead", avatar: "milo" };
    // the view is a part of the record: its parser holds every validator and limit
    const r = parseRecord({
      v: 1, session: m.session, dir: "/", prefix: hasPrefix ? m.prefix as string : "x", rev: m.rev, order: m.order, sort: m.sort, members: membersForRecord, former: m.former, history: m.history,
      lead: { ...leadForRecord, pane: "w1:p1", rules: false },
    });
    if (r === null) return null;
    const members = r.members.map(({ tab: _tab, sessionFile: _sf, ...rest }, i) => {
      const instr = memberInstr?.[i];
      return { ...rest, ...(instr !== undefined ? { instructions: instr } : {}) };
    });
    return {
      t: "members.state", session: r.session, rev: r.rev, manageable: m.manageable as true | MemberCode,
      ...(lead !== undefined ? { lead: { name: r.lead.name, avatar: r.lead.avatar, ...(leadInstr !== undefined ? { instructions: leadInstr } : {}) } } : {}),
      ...(hasPrefix ? { prefix: r.prefix } : {}),
      members, former: r.former, history: r.history, order: r.order, sort: r.sort,
    };
  } catch {
    return null;
  }
}
