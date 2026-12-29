// [lc94-p11a] "Add team member" behind MemberDialog.tsx: the form, the one running member.add and what it answered. Memory only.
// It outlives the dialog, so closing while the server works loses nothing.
import { checkRoleText, isValidDescription, isValidMemberName, isValidRoleLabel, ROLE_TEXT_MAX, type AvatarId, type MemberAccess, type RoleTextWhy } from "../../src/shared/members.ts";
import type { MemberCode, MembersState, MemberView } from "../../src/shared/membersview.ts";
import type { ModelList } from "../../src/shared/models.ts";
import type { MemberAddForm, MemberStep, SessionTree } from "../../src/shared/protocol.ts";
import type { LinkThinking } from "../../src/shared/modellink.ts";
import type { TemplateCode } from "../../src/shared/templates.ts";
import { leadPaneOf } from "../../src/shared/teamnames.ts";
import { firstUnusedAvatar, usedByText, type UsedFace } from "./avatarpicker.ts";
import { findModel, refOf, splitRef } from "./modelpicker.ts";
import { memberAddHooks, send, signal } from "./store.ts";
import { personaIn } from "./members.ts";
import { modelDefault } from "./teampresets.ts";
import { onTemplates, saveTemplate, templates, wantText, type TemplateEvent } from "./templatestate.ts";

export interface AddFields { name: string; avatar: AvatarId; role: string; description: string; model?: string; text: string }
/** A template as a list entry gives it: built-in or personal (personal ones have a `rev`). */
export interface TemplateChoice {
  readonly id: string; readonly name: string; readonly avatar: AvatarId; readonly role: string; readonly description?: string;
  readonly model?: string; readonly thinking?: LinkThinking; readonly access: MemberAccess; readonly rev?: number;
}
/** The chosen template. `text` undefined = on its way (or `failed`). */
export interface ChosenTemplate { readonly id: string; readonly access: MemberAccess; readonly thinking: LinkThinking; readonly rev?: number; readonly text?: string; readonly failed?: TemplateCode }
export interface Adding {
  readonly session: string;
  readonly firstAvatar: AvatarId;
  readonly fields: Readonly<AddFields>;
  /** What the last choice filled in: a field that differs was typed by the owner. */
  readonly base: Readonly<AddFields>;
  readonly pick?: ChosenTemplate;
  /** A duplicate [lc94-p10b]: the member it copies; its instructions are `loading` until they are here. */
  readonly copy?: { readonly key: string; readonly access: MemberAccess; readonly thinking: LinkThinking; readonly loading?: true; readonly failed?: MemberCode };
  /** A duplicate, or "Try again" for a specialist, was asked for while this unfinished form existed. */
  readonly kept?: true;
  /** "Replace your changed instructions?" is open. */
  readonly ask?: boolean;
  /** "Save as reusable template", and how that save went. */
  readonly save?: boolean;
  readonly saved?: { readonly op: string; readonly state: "sending" | "ok" | "failed" | "lost"; readonly code?: TemplateCode | "limit" };
  /** `lost`: sent, but no answer can arrive any more. */
  readonly phase: "form" | "sending" | "lost" | "refused" | "joined";
  readonly step?: MemberStep;
  readonly code?: MemberCode;
  readonly confirmed?: boolean;
  readonly sent?: { readonly op: string; readonly form: string; readonly model: string };
}
export const adding = signal<Adding | undefined>(undefined);
export const addShown = signal(false);

// [lc94-p20w] what still runs or waits in a pane: the refusal names the member (refusalText)
const PANE_TEXT = {
  pane_busy: (whose: string): string => `A program is still running in ${whose} terminal. End it, then remove again.`,
  pane_text: (whose: string): string => `There is unsent text in ${whose} terminal. Send or clear it, then remove again.`,
};
export const CODE_TEXT: Record<MemberCode, string> = {
  off: "Adding members is switched off: this server has no team setup folder (teamSetupDir).",
  container: "Container sessions, and project folders shared with one, cannot be changed here.",
  no_lead: "No pi agent runs in this session to lead a team. Start pi in it first.",
  many_leads: "This session has several pi agents and no team record, so Relay cannot tell which one leads. Teams started with the small script (herdr-team-small.sh) get no record and cannot be changed here.",
  busy: "Another team change is running. Try again in a moment.",
  rate: "Too many team changes within an hour. Wait a while, then try again.",
  cap: "The limit of running agents is reached. Stop an agent, then try again.",
  full: "This team is full: 24 members and the lead.",
  model: "That model is not in pi's list now. Choose another one.",
  name: "That name is already in use or not accepted. Choose another name.",
  text: "The role instructions or the description were not accepted.",
  changed: "The session changed in the meantime. Try again.",
  working: "An agent is working. Try again when it is done.",
  open_work: "There is still open work assigned. Finish or move it first.",
  lead: "The lead cannot be changed this way.",
  gone: "The session is not running, or herdr is not connected.",
  start_failed: "The new agent could not be started.",
  not_confirmed: "The new agent did not appear within 20 seconds.",
  failed: "A check on the server failed, so the team was not changed.",
  pane_busy: PANE_TEXT.pane_busy("the agent's"),
  pane_text: PANE_TEXT.pane_text("the agent's"),
};
/** After these two the server may have failed to remove the agent again: what was added is read from the team, never assumed. */
export function refusalText(code: MemberCode, name: string, state: MembersState | undefined): string {
  if (code === "pane_busy" || code === "pane_text") return PANE_TEXT[code](`${name}'s`);
  if ((code !== "start_failed" && code !== "not_confirmed") || state === undefined) return CODE_TEXT[code];
  return `${CODE_TEXT[code]} ${takenName(name, state.members.map((m) => m.name)) ? `${name} is still listed as joining.` : "Nothing was added."}`;
}
export const UNCONFIRMED_TEXT = "Joined. Role instructions were given at start, but could not be confirmed.";

/** Faces and names taken: the lead (the fixed face while there is no record) and the members. */
export function usedFaces(state: MembersState | undefined): UsedFace[] {
  const fixed = personaIn(undefined, "lead");
  const lead = state?.lead ?? { name: fixed.name, avatar: fixed.file as AvatarId };
  return [{ name: lead.name, avatar: lead.avatar }, ...(state?.members ?? []).map((m) => ({ name: m.name, avatar: m.avatar }))];
}

/** Shows the running or unfinished add; else a fresh form. */
export function openAdd(session: string, used: readonly UsedFace[]): void {
  const a = adding.get();
  if (a === undefined || (a.session !== session && (a.phase === "joined" || !isDirty(a)))) {
    const avatar = firstUnusedAvatar(used);
    const fields = { name: "", avatar, role: "", description: "", text: "" };
    adding.set({ session, firstAvatar: avatar, fields, base: fields, phase: "form" });
  } else if (a.kept === true) {
    const { kept: _kept, ...rest } = a;
    adding.set(rest);
  }
  addShown.set(true);
}
/** "Duplicate team member": Add, prefilled with the configuration only. False: an unfinished form is shown instead, never thrown away. */
export function openCopy(session: string, m: MemberView, used: readonly UsedFace[]): boolean {
  const a = adding.get();
  if (a !== undefined && a.phase !== "joined" && (a.phase === "sending" || isDirty(a))) {
    adding.set({ ...a, kept: true });
    addShown.set(true);
    return false;
  }
  const avatar = firstUnusedAvatar(used);
  const fields: AddFields = { name: freeName(m.name, used.map((u) => u.name)), avatar, role: m.role, description: m.description ?? "", model: m.model, text: "" };
  adding.set({ session, firstAvatar: avatar, fields, base: fields, phase: "form", copy: { key: m.key, access: m.access, thinking: m.thinking, loading: true } });
  addShown.set(true);
  return true;
}
/** "Try again" for a specialist that did not join [lc94-p13w]: Add with its template chosen, and the model the start used when it had one. An unfinished form is shown instead, never overwritten. */
export function openTemplate(session: string, choice: TemplateChoice, used: readonly UsedFace[], model?: string): void {
  const a = adding.get();
  if (a !== undefined && a.phase !== "joined" && (a.phase === "sending" || isDirty(a))) {
    adding.set({ ...a, kept: true });
    addShown.set(true);
    return;
  }
  discardAdd();
  openAdd(session, used);
  chooseTemplate(choice, used);
  const fresh = adding.get();
  if (model !== undefined && fresh !== undefined) adding.set({ ...fresh, fields: { ...fresh.fields, model }, base: { ...fresh.base, model } }); // preselected, not a change to lose
}
/** The copied member's instructions arrived, or could not be read. */
export function takeCopyText(session: string, key: string, r: { text?: string; code?: MemberCode }): void {
  const a = adding.get();
  if (a?.copy?.key !== key || a.session !== session) return;
  const { loading: _loading, failed: _failed, ...copy } = a.copy;
  if (r.text === undefined) { adding.set({ ...a, copy: { ...copy, failed: r.code ?? "failed" } }); return; }
  const untouched = a.fields.text === a.base.text && a.phase !== "sending" && a.phase !== "joined";
  adding.set({ ...a, copy, base: { ...a.base, text: r.text }, ...(untouched ? { fields: { ...a.fields, text: r.text } } : {}) });
}
export function retryCopy(): void {
  const a = open();
  if (a?.copy === undefined) return;
  const { failed: _failed, ...copy } = a.copy;
  adding.set({ ...a, copy: { ...copy, loading: true } });
}
export function discardAdd(): void {
  addShown.set(false);
  adding.set(undefined);
}
const FIELDS = ["name", "avatar", "role", "description", "model", "text"] as const;
export const isDirty = (a: Adding): boolean => FIELDS.some((k) => a.fields[k] !== a.base[k]);
/** `ask` = there are changes to lose: the dialog asks before discardAdd(). A running add goes on unseen. */
export function closeAdd(): "ask" | "closed" {
  const a = adding.get();
  if (a?.phase === "sending") addShown.set(false);
  else if (a !== undefined && a.phase !== "joined" && isDirty(a)) return "ask";
  else discardAdd();
  return "closed";
}

/** The form may change: not while it is being added, and not once it was. */
const open = (): Adding | undefined => {
  const a = adding.get();
  return a === undefined || a.phase === "sending" || a.phase === "joined" ? undefined : a;
};
export function editFields(patch: Partial<AddFields>): void {
  const a = open();
  if (a !== undefined) adding.set({ ...a, fields: { ...a.fields, ...patch } });
}
export function setSave(save: boolean): void {
  const a = open();
  if (a !== undefined) adding.set({ ...a, save });
}

/** A built-in or personal template, or none (Custom worker): every field the owner has not typed in is filled from it. */
export function chooseTemplate(choice: TemplateChoice | undefined, used: readonly UsedFace[]): void {
  const a = open();
  if (a === undefined) return;
  const taken = used.map((u) => u.name);
  const next: AddFields = choice === undefined
    ? { name: "", avatar: a.firstAvatar, role: "", description: "", model: undefined, text: "" }
    : {
      name: takenName(choice.name, taken) ? freeName(choice.name, taken) : choice.name,
      avatar: usedByText(used, choice.avatar) === undefined ? choice.avatar : firstUnusedAvatar(used),
      // [lc130] a built-in's model is the role table's: once a default is chosen only a personal template (it has a rev) brings its own
      role: choice.role, description: choice.description ?? "", model: choice.rev !== undefined || modelDefault.get().mode === "unset" ? choice.model : undefined, text: "",
    };
  const fields: AddFields = { ...a.fields };
  for (const k of FIELDS) if (k !== "text" && a.fields[k] === a.base[k]) Object.assign(fields, { [k]: next[k] });
  // untouched instructions go at once; typed ones stay, and are asked about when the new text is here
  if (a.fields.text === a.base.text) fields.text = "";
  const { pick: _pick, ask: _ask, copy: _copy, ...rest } = a;
  adding.set({
    ...rest, fields, base: next,
    ...(choice === undefined ? {} : { pick: { id: choice.id, access: choice.access, thinking: choice.thinking ?? "medium", ...(choice.rev !== undefined ? { rev: choice.rev } : {}) } }),
  });
  if (choice !== undefined) wantText(choice.id);
}
export function retryText(): void {
  const a = open();
  if (a?.pick === undefined) return;
  const { failed: _failed, ...pick } = a.pick;
  adding.set({ ...a, pick });
  wantText(pick.id);
}
export const customized = (a: Adding): boolean => a.pick?.text !== undefined && a.fields.text !== a.pick.text;
export function restoreText(): void {
  const a = open();
  if (a !== undefined && customized(a)) adding.set({ ...a, ask: true });
}
export function answerReplace(replace: boolean): void {
  const a = open();
  if (a?.ask !== true) return;
  const { ask: _ask, ...rest } = a;
  adding.set(replace && a.pick?.text !== undefined ? { ...rest, fields: { ...a.fields, text: a.pick.text } } : rest);
}
/** The text of the chosen template arrived (again, when the template was changed meanwhile). */
function takeText(id: string, text: string | undefined, code: TemplateCode | undefined): void {
  const a = adding.get();
  if (a?.pick?.id !== id) return;
  if (text === undefined) {
    if (a.pick.text === undefined) adding.set({ ...a, pick: { ...a.pick, failed: code ?? "failed" } });
    return;
  }
  const { failed: _failed, ...pick } = a.pick;
  // a sent form stays as sent: rewriting it would turn a retry into another request
  const locked = a.phase === "sending" || a.phase === "lost" || a.phase === "joined";
  const untouched = !locked && (a.fields.text === a.base.text || a.fields.text === "");
  const ask = !locked && !untouched && pick.text === undefined && a.fields.text !== text;
  adding.set({ ...a, pick: { ...pick, text }, base: { ...a.base, text }, ...(untouched ? { fields: { ...a.fields, text } } : {}), ...(ask ? { ask: true } : {}) });
}

export const formOf = (f: Readonly<AddFields>, model: string, pick?: ChosenTemplate): MemberAddForm => ({
  name: f.name.trim(), avatar: f.avatar, role: f.role.trim(),
  ...(f.description.trim() !== "" ? { description: f.description.trim() } : {}),
  model, text: f.text,
  ...(pick !== undefined ? { template: pick.id, access: pick.access, thinking: pick.thinking } : {}),
});

/** A duplicate names its original: the server takes access and thinking from it. */
const formFor = (a: Adding, model: string): MemberAddForm => ({
  ...formOf(a.fields, model, a.pick),
  ...(a.copy !== undefined ? { copyOf: a.copy.key, access: a.copy.access, thinking: a.copy.thinking } : {}),
});

export const newOp = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

/** A new op for every attempt the server answered (it replays that answer for the old one); only an unanswered, unchanged form keeps its op, so it cannot add twice. */
export function submitAdd(instance: string, form: MemberAddForm): void {
  const a = adding.get();
  if (a === undefined || a.phase === "sending" || a.phase === "joined") return;
  const key = JSON.stringify(form);
  const op = a.phase === "lost" && a.sent?.form === key ? a.sent.op : newOp();
  const { step: _step, code: _code, confirmed: _confirmed, ask: _ask, ...rest } = a;
  // the model is pinned in `sent`: a default that changes or a list that is gone must not turn a retry into another request
  const next: Adding = { ...rest, phase: "sending", sent: { op, form: key, model: form.model } };
  adding.set(next);
  if (!send({ t: "member.add", session: a.session, instance, op, form })) adding.set({ ...next, phase: "lost" });
}

const ours = (op: string): Adding | undefined => {
  const a = adding.get();
  return a !== undefined && a.sent?.op === op && a.phase !== "joined" ? a : undefined;
};
memberAddHooks.progress = (m) => {
  const a = ours(m.op);
  if (a !== undefined) adding.set({ ...a, step: m.step });
};
memberAddHooks.result = (m) => {
  const a = ours(m.op);
  if (a === undefined) return;
  const { step: _step, ...rest } = a;
  adding.set(m.ok ? { ...rest, phase: "joined", confirmed: m.confirmed !== false } : { ...rest, phase: "refused", code: m.code ?? "failed" });
  if (m.ok && a.save === true) saveAgain();
};
/** The template of the member that was just added. A new op for every attempt the server answered; an unanswered one keeps it, so it cannot save twice. */
export function saveAgain(): void {
  const a = adding.get();
  if (a?.phase !== "joined" || a.sent === undefined || a.saved?.state === "sending" || a.saved?.state === "ok") return;
  const form = JSON.parse(a.sent.form) as MemberAddForm;
  const op = a.saved?.state === "lost" ? a.saved.op : newOp();
  const went = saveTemplate(op, {
    name: form.name, avatar: form.avatar, role: form.role, ...(form.description !== undefined ? { description: form.description } : {}),
    text: form.text, model: form.model, thinking: form.thinking ?? "medium", access: form.access ?? "write",
  });
  adding.set({ ...a, saved: { op, state: went ? "sending" : "lost" } });
}
const settle = (patch: Pick<Adding, "phase" | "code">): void => {
  const a = adding.get();
  if (a?.phase === "sending") adding.set({ ...a, ...patch });
};
// a progress means the server took the message: a later bare error is somebody else's
memberAddHooks.inFlight = () => { const a = adding.get(); return a?.phase === "sending" && a.step === undefined; };
memberAddHooks.error = (code) => settle(code === "limit" ? { phase: "lost" } : { phase: "refused", code: "failed" });
memberAddHooks.down = () => settle({ phase: "lost" });
memberAddHooks.reset = discardAdd;

onTemplates((e: TemplateEvent) => {
  const a = adding.get();
  if (a === undefined) return;
  if (e.kind === "text") takeText(e.id, e.text, e.code);
  else if (e.kind === "state") { // a personal template changed (the manager, another browser): read it again
    const now = e.state.personal.find((t) => t.id === a.pick?.id);
    if (a.pick !== undefined && now !== undefined && now.rev !== a.pick.rev) {
      adding.set({ ...a, pick: { ...a.pick, rev: now.rev } });
      wantText(now.id);
    }
  } else if (a.saved?.state === "sending") {
    const saved = e.kind === "result" && e.op === a.saved.op ? { op: a.saved.op, state: e.ok ? "ok" as const : "failed" as const, ...(e.code !== undefined ? { code: e.code } : {}) }
      : e.kind === "failed" && e.of !== "delete" ? { op: a.saved.op, ...(e.why === "lost" ? { state: "lost" as const } : { state: "failed" as const, code: e.why === "limit" ? "limit" as const : "bad" as const }) }
        : undefined;
    if (saved !== undefined) adding.set({ ...a, saved });
  }
});

const CHARS = "letters, digits, spaces and . , : ; ' ( ) / + _ & ! ? % # @ -";
const TEXT_WHY: Record<Exclude<RoleTextWhy, "type" | "empty" | "long">, string> = {
  line_ends: "a Windows line ending", control: "a control character", invisible: "a hidden or direction-changing character",
  surrogate: "a broken character", tag: "a closing </addendum> or </team_roster> tag",
};
export type Problems = Partial<Record<"template" | "name" | "role" | "description" | "model" | "text", string>>;
export const TEMPLATE_GONE = "This template no longer exists. Choose another one or Custom worker.";

/** "Pixel 2", "Pixel 3", ...: the first one nobody has. */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  for (let i = 2; ; i++) {
    const next = `${name.trim().slice(0, 37).trim()} ${i}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}
export const takenName = (name: string, taken: readonly string[]): boolean => taken.some((n) => n.toLowerCase() === name.trim().toLowerCase());

/** What the server would refuse, per field, so it is said at the field. */
export function problemsOf(f: Readonly<AddFields>, model: string | undefined, taken: readonly string[], list: ModelList | undefined): Problems {
  const out: Problems = {};
  const name = f.name.trim();
  if (name === "") out.name = "Enter a name.";
  else if (!isValidMemberName(name)) out.name = `Use up to 40 ${CHARS}, with at least one letter or digit.`;
  else if (takenName(name, taken)) out.name = `${name} is already on the team.`;
  if (f.role.trim() === "") out.role = "Enter a role.";
  else if (!isValidRoleLabel(f.role.trim())) out.role = `Use up to 40 ${CHARS}, with at least one letter or digit.`;
  if (f.description.trim() !== "" && !isValidDescription(f.description.trim())) out.description = `Use up to 200 ${CHARS}, without double spaces.`;
  if (model === undefined) out.model = "Choose a model.";
  else if (list !== undefined && findModel(list, splitRef(model)) === undefined) out.model = "This model is not in pi's list. Choose another one.";
  const check = checkRoleText(f.text);
  if (!check.ok) {
    if (check.why === "empty" || check.why === "type") out.text = "Write the role instructions.";
    else if (check.why === "long") out.text = `Role instructions can be at most ${ROLE_TEXT_MAX.toLocaleString("en-US")} characters.`;
    else out.text = `Line ${check.line} has ${TEXT_WHY[check.why]}.`;
  }
  return out;
}

/** The default of a member added later: the Relay default model when one is chosen [lc130], else pi's. */
const defaultRef = (list: ModelList | undefined): string | undefined => {
  const d = modelDefault.get();
  return d.mode === "model" ? d.ref : list?.default !== undefined ? refOf(list.default) : undefined;
};
/** An unanswered or running request keeps the model it was sent with, as long as the owner chose none. */
const modelOf = (a: Adding, list: ModelList | undefined): string | undefined =>
  a.fields.model ?? (a.phase === "sending" || a.phase === "lost" ? a.sent?.model : undefined) ?? defaultRef(list);
/** This form is the request already on its way, or possibly done: the team then lists the new name itself, so nothing about it is checked again. */
const isSent = (a: Adding, model: string | undefined): boolean =>
  (a.phase === "sending" || a.phase === "lost") && model !== undefined && a.sent?.form === JSON.stringify(formFor(a, model));

export const loadingText = (a: Adding): boolean => (a.pick !== undefined && a.pick.text === undefined && a.pick.failed === undefined) || a.copy?.loading === true;
/** What the dialog shows and what its submit goes by. */
export function checkAdd(a: Adding, state: MembersState | undefined, list: ModelList | undefined) {
  const model = modelOf(a, list);
  const sent = isSent(a, model);
  const used = usedFaces(state);
  const names = used.map((u) => u.name);
  const offered = templates.get();
  const gone = a.pick !== undefined && offered !== undefined && ![...offered.builtins, ...offered.personal].some((t) => t.id === a.pick!.id);
  const problems: Problems = sent ? {} : { ...(gone ? { template: TEMPLATE_GONE } : {}), ...problemsOf(a.fields, model, names, list) };
  return { model, sent, used, names, problems, taken: !sent && takenName(a.fields.name, names) };
}
/** The dialog's submit: sends the request, or returns the first field that stops it. */
export function trySubmit(instance: string, state: MembersState | undefined, list: ModelList | undefined): keyof Problems | undefined {
  const a = adding.get();
  if (a === undefined) return undefined;
  const { model, problems } = checkAdd(a, state, list);
  if (problems.template !== undefined) return "template";
  if (loadingText(a)) return "text"; // the instructions are on their way
  const first = (Object.keys(problems) as (keyof Problems)[])[0];
  if (first !== undefined || model === undefined) return first ?? "model";
  submitAdd(instance, formFor(a, model));
  return undefined;
}

/** Where the draft goes: `<session>.lead`, else the one pi pane that is no member. Never a guess. */
export function leadPaneFor(tree: SessionTree | undefined, session: string, state: MembersState | undefined): string | undefined {
  const named = leadPaneOf(tree, session);
  if (named !== undefined || tree === undefined) return named;
  const keys = new Set((state?.members ?? []).map((m) => m.key));
  const rest = Object.values(tree.panes).filter((p) => p.agent === "pi" && !keys.has(p.agentName ?? ""));
  return rest.length === 1 ? rest[0]!.paneId : undefined;
}
export const assignText = (name: string, role: string): string => `Give ${name} (${role}) a first task.`;
