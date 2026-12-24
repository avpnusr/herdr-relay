// [lc94-p11b] "Manage templates": the one template being written and the delete that asks first. Kept here, so closing a view loses nothing.
import type { AvatarId, MemberAccess } from "../../src/shared/members.ts";
import { AVATAR_IDS } from "../../src/shared/members.ts";
import type { LinkThinking } from "../../src/shared/modellink.ts";
import type { ModelList } from "../../src/shared/models.ts";
import type { TemplateCode, TemplateFields } from "../../src/shared/templates.ts";
import type { MemberView } from "../../src/shared/membersview.ts";
import { wantMemberText } from "./memberedit.ts";
import { formOf, freeName, newOp, problemsOf, takenName, type AddFields, type Problems, type TemplateChoice } from "./memberadd.ts";
import { refOf } from "./modelpicker.ts";
import { signal } from "./store.ts";
import { deleteTemplate, onTemplates, saveTemplate, templates, wantText } from "./templatestate.ts";

export interface Draft {
  /** Both set = an existing template; neither = a new one. */
  readonly id?: string;
  readonly rev?: number;
  readonly fields: Readonly<AddFields>;
  readonly base: Readonly<AddFields>;
  readonly access: MemberAccess;
  readonly thinking: LinkThinking;
  /** The id whose text is awaited. */
  readonly loading?: string;
  /** `lost`: sent, but no answer can arrive any more. */
  readonly state: "form" | "saving" | "lost";
  readonly code?: TemplateCode | "limit";
  readonly sent?: { readonly op: string; readonly body: string };
}
export interface Manager {
  readonly open: boolean;
  /** Opened without the "Add team member" form behind it: "Back" closes the dialog [lc94-p10b]. */
  readonly only?: true;
  readonly draft?: Draft;
  readonly confirm?: { readonly kind: "discard" } | { readonly kind: "delete"; readonly id: string; readonly rev: number; readonly name: string };
  readonly deleting?: string;
  readonly listError?: TemplateCode | "limit" | "lost";
}
export const manager = signal<Manager>({ open: false });
const set = (patch: Partial<Manager>): void => manager.set({ ...manager.get(), ...patch });
const setDraft = (patch: Partial<Draft>): void => {
  const d = manager.get().draft;
  if (d !== undefined) set({ draft: { ...d, ...patch } });
};

export const openManager = (): void => { set({ open: true, only: undefined }); };
/** From the team menu: reachable where no member can be added. */
export const openTemplates = (): void => { set({ open: true, only: true }); };
/** "Save as template" of a member: a new template draft with its configuration; nothing is saved until Save. */
export function draftFromMember(session: string, m: MemberView): void {
  const names = (templates.get()?.personal ?? []).map((p) => p.name);
  const fields: AddFields = { name: takenName(m.name, names) ? freeName(m.name, names) : m.name, avatar: m.avatar, role: m.role, description: m.description ?? "", model: m.model, text: "" };
  const loading = `member:${m.key}`; // never a template id
  set({ open: true, only: true, confirm: undefined, listError: undefined, draft: { fields, base: fields, access: m.access, thinking: m.thinking, loading, state: "form" } });
  wantMemberText(session, m.key, (r) => {
    const d = manager.get().draft;
    if (d?.loading !== loading) return;
    if (r.text === undefined) set({ draft: undefined, listError: "failed" });
    else setDraft({ loading: undefined, fields: { ...d.fields, text: r.text }, base: { ...d.base, text: r.text } });
  });
}
export const newDraft = (): void => {
  const fields = { name: "", avatar: AVATAR_IDS[0] as AvatarId, role: "", description: "", text: "" };
  set({ draft: { fields, base: fields, access: "write", thinking: "medium", state: "form" }, listError: undefined });
};
function open(from: TemplateChoice, name: string, at: { id?: string; rev?: number }): void {
  const fields: AddFields = { name, avatar: from.avatar, role: from.role, description: from.description ?? "", model: from.model, text: "" };
  set({ draft: { ...at, fields, base: fields, access: from.access, thinking: from.thinking ?? "medium", loading: from.id, state: "form" }, listError: undefined });
  wantText(from.id);
}
export const editDraft = (t: TemplateChoice): void => open(t, t.name, { id: t.id, rev: t.rev });
export function duplicateDraft(t: TemplateChoice): void {
  const names = (templates.get()?.personal ?? []).map((p) => p.name);
  open(t, takenName(t.name, names) ? freeName(t.name, names) : t.name, {});
}
export function editDraftFields(patch: Partial<AddFields>): void {
  const d = manager.get().draft;
  if (d !== undefined && d.state !== "saving") setDraft({ fields: { ...d.fields, ...patch } });
}
export const discardDraft = (): void => { set({ draft: undefined, confirm: undefined }); };
export const keepDraft = (): void => { set({ confirm: undefined }); };
const dirty = (d: Draft): boolean => (["name", "avatar", "role", "description", "model", "text"] as const).some((k) => d.fields[k] !== d.base[k]);
export function cancelDraft(): void {
  const d = manager.get().draft;
  if (d?.state === "saving") return; // the draft stays until the answer [lc94-r9]
  if (d !== undefined && dirty(d)) set({ confirm: { kind: "discard" } });
  else discardDraft();
}
/** Escape and "Back": one level at a time. */
export function templateBack(): void {
  const m = manager.get();
  if (m.confirm !== undefined) keepDraft();
  else if (m.draft !== undefined) cancelDraft();
  else set({ open: false, only: undefined, listError: undefined });
}

export function checkDraft(d: Draft, list: ModelList | undefined): { model: string | undefined; problems: Problems } {
  const model = d.fields.model ?? (list?.default !== undefined ? refOf(list.default) : undefined);
  return { model, problems: problemsOf(d.fields, model, [], list) };
}
/** Save: sends it, or returns the first field that stops it. */
export function trySaveDraft(list: ModelList | undefined): keyof Problems | undefined {
  const d = manager.get().draft;
  if (d === undefined || d.state === "saving" || d.loading !== undefined) return undefined;
  const { model, problems } = checkDraft(d, list);
  const first = (Object.keys(problems) as (keyof Problems)[])[0];
  if (first !== undefined || model === undefined) return first ?? "model";
  const body: TemplateFields = { ...formOf(d.fields, model), thinking: d.thinking, access: d.access };
  const at = d.id !== undefined && d.rev !== undefined ? { id: d.id, rev: d.rev } : undefined;
  const key = JSON.stringify([at, body]);
  // a new op for every attempt the server answered; only an unanswered, unchanged one keeps it
  const op = d.state === "lost" && d.sent?.body === key ? d.sent.op : newOp();
  const went = saveTemplate(op, body, at);
  setDraft({ state: went ? "saving" : "lost", code: undefined, sent: { op, body: key } });
  return undefined;
}

export const askDelete = (t: { id: string; rev: number; name: string }): void => { set({ confirm: { kind: "delete", id: t.id, rev: t.rev, name: t.name }, listError: undefined }); };
export function confirmDelete(): void {
  const c = manager.get().confirm;
  if (c?.kind !== "delete") return;
  set(deleteTemplate(c.id, c.rev) ? { confirm: undefined, deleting: c.id } : { confirm: undefined, listError: "lost" });
}

onTemplates((e) => {
  const m = manager.get();
  const d = m.draft;
  if (e.kind === "reset") manager.set({ open: false });
  else if (e.kind === "text") {
    if (d?.loading !== e.id) return;
    if (e.text === undefined) set({ draft: undefined, listError: e.code ?? "failed" });
    else setDraft({ loading: undefined, fields: { ...d.fields, text: e.text }, base: { ...d.base, text: e.text } });
  } else if (e.kind === "result") {
    if (e.op !== undefined && d?.state === "saving" && d.sent?.op === e.op) {
      if (e.ok) discardDraft();
      else setDraft({ state: "form", code: e.code ?? "failed" });
    } else if (e.op === undefined && e.id !== undefined && e.id === m.deleting) set({ deleting: undefined, listError: e.ok ? undefined : e.code ?? "failed" });
  } else if (e.kind === "failed") {
    if (d?.state === "saving" && e.of !== "delete") setDraft(e.why === "lost" ? { state: "lost" } : { state: "form", code: e.why === "limit" ? "limit" : "bad" });
    if (m.deleting !== undefined && e.of !== "save") set({ deleting: undefined, listError: e.why === "lost" ? "lost" : e.why === "limit" ? "limit" : "bad" });
  }
});
