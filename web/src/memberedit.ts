// [lc94-p10b] Changing an existing member: the edit form behind MemberEditor.tsx, the start of a duplicate, and the one-off team operations (activate, restart, keep the running model, order).
// Memory only. One running request of each kind; nothing is sent without a press, except the retry of an edit whose own fields nobody else changed.
import type { AvatarId, RecordSort } from "../../src/shared/members.ts";
import type { MemberCode, MembersState, MemberView } from "../../src/shared/membersview.ts";
import type { ModelList } from "../../src/shared/models.ts";
import type { MemberEditPatch, ServerMsg } from "../../src/shared/protocol.ts";
import { newOp, openCopy, problemsOf, takeCopyText, adding, type AddFields, type Problems } from "./memberadd.ts";
import type { UsedFace } from "./avatarpicker.ts";
import { members, requestMembers } from "./members.ts";
import { memberOpHooks, send, signal, trees } from "./store.ts";

// ---- one member's own instructions ----
export type TextReply = { text: string; code?: undefined } | { text?: undefined; code: MemberCode };
const reading = new Map<string, { session: string; key: string; done(r: TextReply): void }>();
let retry: ReturnType<typeof setTimeout> | undefined;
let retried = false;
export function wantMemberText(session: string, key: string, done: (r: TextReply) => void): void {
  retried = false;
  reading.set(`${session}\n${key}`, { session, key, done });
  if (!send({ t: "member.text", session, key })) failReads();
}
function failReads(): void {
  const all = [...reading.values()];
  reading.clear();
  for (const r of all) r.done({ code: "failed" });
}
/** The 4/s window refused a read: once more after a second, then give up. */
function readAgain(): void {
  if (retry !== undefined) return;
  if (retried) { failReads(); return; }
  retried = true;
  retry = setTimeout(() => { retry = undefined; for (const r of reading.values()) send({ t: "member.text", session: r.session, key: r.key }); }, 1000);
}

// ---- duplicate: Add, prefilled ----
export function openDuplicate(session: string, m: MemberView, used: readonly UsedFace[]): void {
  if (openCopy(session, m, used)) readCopyText();
}
export function readCopyText(): void {
  const a = adding.get();
  const key = a?.copy?.key;
  if (a === undefined || key === undefined) return;
  wantMemberText(a.session, key, (r) => takeCopyText(a.session, key, r));
}

// ---- edit ----
export interface Editing {
  readonly session: string;
  readonly key: string;
  readonly lead: boolean;
  /** Not managed by the team script: no instructions, no model. */
  readonly foreign: boolean;
  /** The record rev the form was built from. */
  readonly rev: number;
  /** The member as last read; a field that differs was typed by the owner. */
  readonly base: Readonly<AddFields>;
  readonly fields: Readonly<AddFields>;
  readonly promptRev: number;
  readonly text: "loading" | "ok" | "failed" | "none";
  /** `lost`: sent, but no answer can arrive any more. */
  readonly phase: "form" | "sending" | "lost" | "refused" | "saved";
  readonly code?: MemberCode;
  /** The lead's name and avatar were saved, the model was not. */
  readonly partly?: true;
  /** Refused as changed; the newer record is not here yet. */
  readonly waiting?: true;
  readonly tries: number;
  readonly sent?: { readonly op: string; readonly instance: string; readonly rev: number; readonly patch: MemberEditPatch };
  /** "Change model": the editor starts in the model picker. */
  readonly pickModel?: true;
  /** What the saved request changed. */
  readonly applied?: MemberEditPatch;
}
export const editing = signal<Editing | undefined>(undefined);
const RETRIES = 3;

/** The record's editable values; undefined when the member is not in it. */
function recordOf(s: MembersState | undefined, key: string): (Omit<AddFields, "text" | "model"> & { model?: string; promptRev: number; foreign: boolean }) | undefined {
  if (key === "lead") return s?.lead === undefined ? undefined : { name: s.lead.name, avatar: s.lead.avatar, role: "", description: "", promptRev: 0, foreign: false };
  const m = s?.members.find((x) => x.key === key);
  return m === undefined ? undefined : { name: m.name, avatar: m.avatar, role: m.role, description: m.description ?? "", model: m.model, promptRev: m.promptRev, foreign: m.foreign === true };
}

/** `running`: the model the lead runs now (the record holds none for the lead). False: nothing recorded to edit. */
export function openEdit(session: string, key: string, state: MembersState | undefined, running?: string, pickModel = false): boolean {
  const rec = recordOf(state, key);
  if (state === undefined || rec === undefined) return false;
  const lead = key === "lead";
  const fields: AddFields = { name: rec.name, avatar: rec.avatar, role: rec.role, description: rec.description, model: lead ? running : rec.model, text: "" };
  const none = lead || rec.foreign;
  editing.set({ session, key, lead, foreign: rec.foreign, rev: state.rev, base: fields, fields, promptRev: rec.promptRev, text: none ? "none" : "loading", phase: "form", tries: 0, ...(pickModel && !rec.foreign ? { pickModel: true as const } : {}) });
  if (!none) readText(session, key);
  return true;
}
function readText(session: string, key: string): void {
  wantMemberText(session, key, (r) => {
    const e = editing.get();
    if (e === undefined || e.session !== session || e.key !== key) return;
    if (r.text === undefined) { if (e.text === "loading") editing.set({ ...e, text: "failed" }); return; }
    const untouched = e.fields.text === e.base.text;
    editing.set({ ...e, text: "ok", base: { ...e.base, text: r.text }, ...(untouched ? { fields: { ...e.fields, text: r.text } } : {}) });
  });
}
export function retryMemberText(): void {
  const e = editing.get();
  if (e?.text !== "failed") return;
  editing.set({ ...e, text: "loading" });
  readText(e.session, e.key);
}
export function editEdit(patch: Partial<AddFields>): void {
  const e = editing.get();
  if (e !== undefined && e.phase !== "sending" && e.phase !== "saved") editing.set({ ...e, fields: { ...e.fields, ...patch } });
}
/** Only what the owner changed, and only what may be changed for this member. */
export function patchOf(e: Editing): MemberEditPatch {
  const { fields: f, base: b } = e;
  const out: { -readonly [K in keyof MemberEditPatch]: MemberEditPatch[K] } = {};
  if (f.name.trim() !== b.name) out.name = f.name.trim();
  if (f.avatar !== b.avatar) out.avatar = f.avatar as AvatarId;
  if (e.lead === false) {
    if (f.role.trim() !== b.role) out.role = f.role.trim();
    if (f.description.trim() !== b.description) out.description = f.description.trim();
  }
  if (e.text === "ok" && f.text !== b.text) out.text = f.text;
  if (!e.foreign && f.model !== undefined && f.model !== b.model) out.model = f.model;
  return out;
}
/** What the server would refuse, at the changed fields only: an old value never blocks another change. */
export function editProblems(e: Editing, state: MembersState | undefined, list: ModelList | undefined): Problems {
  const others = [...(e.lead || state?.lead === undefined ? [] : [state.lead.name]), ...(state?.members ?? []).filter((m) => m.key !== e.key).map((m) => m.name)];
  const all = problemsOf(e.fields, e.fields.model, others, list);
  const patch = patchOf(e);
  return Object.fromEntries(Object.entries(all).filter(([k]) => Object.hasOwn(patch, k)));
}
export function discardEdit(): void { editing.set(undefined); }
/** `ask` = there are changes to lose. A request on its way cannot be taken back, so the form stays. */
export function closeEdit(): "ask" | "closed" | "busy" {
  const e = editing.get();
  if (e?.phase === "sending") return "busy";
  if (e !== undefined && e.phase !== "saved" && Object.keys(patchOf(e)).length > 0) return "ask";
  discardEdit();
  return "closed";
}

/** Was a field that is being saved changed by somebody else since the form read it? */
function conflicts(e: Editing, s: MembersState, patch: MemberEditPatch): boolean {
  const rec = recordOf(s, e.key);
  if (rec === undefined) return true;
  return (Object.keys(patch) as (keyof MemberEditPatch)[]).some((k) =>
    k === "text" ? rec.promptRev !== e.promptRev : !(e.lead && k === "model") && rec[k] !== e.base[k]);
}
/** The newest record becomes the base; untouched fields follow it, typed ones stay. */
function rebase(e: Editing, s: MembersState): Editing {
  const rec = recordOf(s, e.key);
  if (rec === undefined) return e;
  const base: AddFields = { ...e.base }, fields: AddFields = { ...e.fields };
  for (const k of ["name", "avatar", "role", "description", "model"] as const) {
    if (e.lead && k !== "name" && k !== "avatar") continue;
    const now = rec[k] as never;
    if (e.fields[k] === e.base[k]) fields[k] = now;
    base[k] = now;
  }
  return { ...e, rev: s.rev, base, fields, promptRev: rec.promptRev };
}
function takeRecord(e: Editing, s: MembersState): Editing {
  const next = rebase(e, s);
  if (next.promptRev !== e.promptRev && e.text !== "none") readText(e.session, e.key); // the answer comes later, to the newer form
  return next;
}

function post(e: Editing, instance: string, rev: number, patch: MemberEditPatch): void {
  // only an unanswered, unchanged request keeps its op (the server replays the answer of an old one)
  const same = e.phase === "lost" && e.sent !== undefined && JSON.stringify(e.sent.patch) === JSON.stringify(patch);
  const sent = { op: same ? e.sent!.op : newOp(), instance, rev: same ? e.sent!.rev : rev, patch };
  const { code: _code, partly: _partly, waiting: _waiting, ...rest } = e;
  const next: Editing = { ...rest, phase: "sending", sent };
  editing.set(next);
  if (!send({ t: "member.edit", session: e.session, instance, op: sent.op, key: e.key, rev: sent.rev, patch })) editing.set({ ...next, phase: "lost" });
}
/** The editor's submit: sends the changes, or returns the first field that stops it. */
export function trySaveEdit(instance: string, state: MembersState | undefined, list: ModelList | undefined): keyof Problems | undefined {
  const e = editing.get();
  if (e === undefined || e.phase === "sending" || e.phase === "saved") return undefined;
  if (e.text === "loading") return "text";
  const patch = patchOf(e);
  if (Object.keys(patch).length === 0) { discardEdit(); return undefined; }
  const first = (Object.keys(editProblems(e, state, list)) as (keyof Problems)[])[0];
  if (first !== undefined) return first;
  // the rev also rises for pane updates and other members: the newest one, unless an edited field was changed elsewhere
  post({ ...e, tries: 0 }, instance, state === undefined || conflicts(e, state, patch) ? e.rev : state.rev, patch);
  return undefined;
}
/** Refused as changed, with the newer record here: again by itself when nobody touched the edited fields, else the owner looks first. */
function decide(e: Editing, s: MembersState): void {
  const { sent } = e;
  const clean = sent !== undefined && !conflicts(e, s, sent.patch);
  const { waiting: _waiting, ...rest } = takeRecord(e, s);
  if (clean && e.tries < RETRIES) post({ ...rest, tries: e.tries + 1 }, trees.get().get(e.session)?.instance ?? sent!.instance, s.rev, sent!.patch); // "changed" is also a restarted session
  else editing.set({ ...rest, phase: "refused", code: "changed" });
}

members.subscribe(() => {
  const e = editing.get();
  const s = e === undefined ? undefined : members.get().get(e.session);
  if (e?.waiting === true && s !== undefined) decide(e, s);
});

// ---- one-off team operations ----
export interface TeamOp {
  readonly session: string;
  readonly kind: "activate" | "restart" | "model" | "keep";
  readonly key?: string;
  readonly op: string;
  readonly phase: "sending" | "done" | "refused" | "lost";
  readonly code?: MemberCode;
  readonly activated?: readonly string[];
  readonly waiting?: readonly string[];
}
export const teamOp = signal<TeamOp | undefined>(undefined);
export const dismissOp = (): void => { teamOp.set(undefined); };
function start(op: Omit<TeamOp, "op" | "phase">, message: (id: string) => Parameters<typeof send>[0]): void {
  if (teamOp.get()?.phase === "sending") return;
  const id = newOp();
  teamOp.set({ ...op, op: id, phase: send(message(id)) ? "sending" : "lost" });
}
export const activate = (session: string, instance: string): void => start({ session, kind: "activate" }, (op) => ({ t: "member.activate", session, instance, op }));
export const restart = (session: string, instance: string, key: string): void => start({ session, kind: "restart", key }, (op) => ({ t: "member.restart", session, instance, op, key }));
/** Takes back "finish the current work, then leave" [lc94-p12]. */
export const keepMember = (session: string, key: string): void => start({ session, kind: "keep", key }, (op) => ({ t: "member.keep", session, op, key }));
export const saveModel = (session: string, instance: string, key: string, rev: number, model: string): void =>
  start({ session, kind: "model", key }, (op) => ({ t: "member.edit", session, instance, op, key, rev, patch: { model } }));

/** The session whose order the server did not take. */
export const orderFailed = signal<string | undefined>(undefined);
let ordering: string | undefined;
export function sendOrder(session: string, rev: number, sort: RecordSort, order: readonly string[]): boolean {
  orderFailed.set(undefined);
  ordering = session;
  return send({ t: "team.order", session, rev, sort, order: [...order] });
}

// ---- answers ----
const settle = (patch: { phase: "refused" | "lost"; code?: MemberCode }, kind?: TeamOp["kind"]): void => {
  const e = editing.get(), o = teamOp.get();
  if (e?.phase === "sending" && (kind === undefined || kind === "model")) {
    const { waiting: _waiting, ...rest } = e;
    editing.set({ ...rest, ...(e.waiting === true ? { phase: "refused", code: "changed" } : patch) });
  }
  if (o?.phase === "sending" && (kind === undefined || o.kind === kind)) teamOp.set({ ...o, ...patch });
};
memberOpHooks.text = (m) => {
  const id = `${m.session}\n${m.key}`;
  const r = reading.get(id);
  reading.delete(id);
  r?.done(m.ok ? { text: m.text } : { code: m.code });
};
memberOpHooks.result = (m: Extract<ServerMsg, { t: "member.result" }>) => {
  const o = teamOp.get();
  if (o?.op === m.op && o.phase !== "done") {
    teamOp.set({ ...o, phase: m.ok ? "done" : "refused", ...(m.ok ? {} : { code: m.code ?? "failed" }), ...(m.activated !== undefined ? { activated: m.activated } : {}), ...(m.waiting !== undefined ? { waiting: m.waiting } : {}) });
  }
  const e = editing.get();
  if (e?.sent?.op !== m.op || e.phase === "saved") return;
  const s = members.get().get(e.session);
  if (m.ok) { editing.set({ ...e, phase: "saved", applied: e.sent.patch }); return; }
  if (m.code === "changed") {
    if (s !== undefined && s.rev !== e.sent.rev) { decide(e, s); return; }
    editing.set({ ...e, waiting: true });
    requestMembers(e.session);
    return;
  }
  // what did get saved (a lead's name beside a failed model switch) is not pending any more
  const next = s === undefined ? e : takeRecord(e, s);
  const partly = e.lead && e.sent.patch.model !== undefined && (e.sent.patch.name !== undefined || e.sent.patch.avatar !== undefined) && Object.keys(patchOf(next)).join() === "model";
  editing.set({ ...next, phase: "refused", code: m.code ?? "failed", ...(partly ? { partly: true } : {}) });
};
memberOpHooks.error = (ref, code) => {
  if (ref === "member.text") { if (code === "limit") readAgain(); else failReads(); return; }
  if (ref === "team.order") {
    orderFailed.set(ordering);
    if (ordering !== undefined) requestMembers(ordering); // stale: read it again
    return;
  }
  settle({ phase: "refused", code: code === "limit" ? "rate" : "failed" }, ref === "member.activate" ? "activate" : ref === "member.restart" ? "restart" : ref === "member.keep" ? "keep" : ref === "member.edit" ? "model" : undefined);
};
memberOpHooks.inFlight = () => editing.get()?.phase === "sending" || teamOp.get()?.phase === "sending";
memberOpHooks.down = () => { failReads(); settle({ phase: "lost" }); };
memberOpHooks.reset = () => {
  clearTimeout(retry);
  retry = undefined;
  reading.clear();
  discardEdit();
  dismissOp();
  orderFailed.set(undefined);
};
