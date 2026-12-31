// "Edit" and "Reassign" of one queued assignment [lc98-f1w]. Both keep their input through a refusal; the caller closes them on success.
import "./work.css";
import { useState } from "preact/hooks";
import { Button } from "../ui/Button.tsx";
import { WorkDialog } from "./dialog.tsx";
import { tooLong } from "./assignlogic.ts";
import { assignPatch, type EditForm } from "./missionlogic.ts";
import { FaceImg } from "./parts.tsx";
import type { AssignmentView, LeadChoice, MemberChoice, PartView } from "./types.ts";

const value = (e: Event): string => (e.currentTarget as HTMLInputElement).value;

/** What `work.assignment` says beyond the row. `owned`: the server wrote the brief, so it is the owner's own and may be rewritten or moved. */
export interface RowDetail { owned: boolean; text: string; expect: string; extra: string; meta?: string }
export interface RowRead { detail: RowDetail | undefined; readError: string | undefined; onRetry(): void }

function Reading({ readError, onRetry }: Pick<RowRead, "readError" | "onRetry">) {
  return readError === undefined ? <p class="w-note" role="status">Reading the assignment…</p>
    : <p class="w-note" role="status">{readError} <Button size="sm" data-testid="mission-read-retry" onClick={onRetry}>Try again</Button></p>;
}

export function EditAssignmentDialog({ row, detail, readError, onRetry, busy, error, onSubmit, onClose }: RowRead & {
  row: AssignmentView; busy: boolean; error: string | undefined; onSubmit(patch: ReturnType<typeof assignPatch>): void; onClose(): void;
}) {
  const [typed, setTyped] = useState<Partial<EditForm>>({}); // only what was changed here: the record may arrive after the dialog
  const now = { title: row.title, text: detail?.text ?? "", expect: detail?.expect ?? "", extra: detail?.extra ?? "" };
  const f: EditForm = { ...now, pri: "", ...typed };
  const patch = assignPatch(now, f);
  const changed = Object.keys(patch).length > 0;
  // [w613e382e-f2] the server counts only the changed fields, so the total is kept here
  const after = { ...now, ...patch };
  // shortcut: the dialog is not told which part of a group it edits, so the longest responsibility counts; pass the part in if that ever refuses a save it should not
  const part = Math.max(0, ...row.parts.map((p) => p.responsibility?.trim().length ?? 0));
  const long = tooLong([after.text, after.expect, after.extra, "x".repeat(part)]);
  const set = (p: Partial<EditForm>) => setTyped({ ...typed, ...p });
  return (
    <WorkDialog title="Edit assignment" testid="mission-edit-assignment" onEscape={onClose} footer={
      <>
        {error !== undefined && <p class="w-bad" role="alert" data-testid="mission-edit-error" dir="auto">{error}</p>}
        {!changed && <p class="w-note">Nothing has been changed.</p>}
        {long !== undefined && <p class="w-bad" role="alert">{long}</p>}
        <div class="w-foot">
          <Button data-testid="mission-edit-cancel" onClick={onClose}>Cancel</Button>
          <Button variant="primary" data-testid="mission-edit-save" disabled={busy || !changed || long !== undefined} onClick={() => onSubmit(patch)}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </>
    }>
      <label class="w-field">
        Title
        <input type="text" data-testid="mission-edit-title" autocomplete="off" maxLength={200} value={f.title} onInput={(e) => set({ title: value(e) })} />
      </label>
      {detail === undefined ? <Reading readError={readError} onRetry={onRetry} /> : !detail.owned ? (
        <p class="w-note" data-testid="mission-not-owned">The lead queued this one, so its description and instructions cannot be changed here.</p>
      ) : (
        <>
          <label class="w-field">
            Description
            <textarea rows={4} data-testid="mission-edit-text" value={f.text} onInput={(e) => set({ text: value(e) })} />
          </label>
          <label class="w-field">
            Expected outcome
            <textarea rows={2} data-testid="mission-edit-expect" value={f.expect} onInput={(e) => set({ expect: value(e) })} />
          </label>
          <label class="w-field">
            Additional instructions
            <textarea rows={2} data-testid="mission-edit-extra" value={f.extra} onInput={(e) => set({ extra: value(e) })} />
          </label>
        </>
      )}
      <label class="w-field">
        Priority
        <select data-testid="mission-edit-priority" value={f.pri} onChange={(e) => set({ pri: value(e) as EditForm["pri"] })}>
          <option value="">Unchanged</option>
          <option value="high">High</option>
          <option value="normal">Normal</option>
          <option value="low">Low</option>
        </select>
      </label>
    </WorkDialog>
  );
}

export function ReassignDialog({ part, members, lead, detail, readError, onRetry, busy, error, onPick, onClose }: RowRead & {
  part: PartView; members: readonly MemberChoice[] | undefined; lead: LeadChoice; busy: boolean; error: string | undefined; onPick(to: "lead" | { key: string }[]): void; onClose(): void;
}) {
  const others = (members ?? []).filter((m) => m.name !== part.member.name);
  return (
    <WorkDialog title="Reassign" testid="mission-reassign" onEscape={onClose} footer={
      <>
        {error !== undefined && <p class="w-bad" role="alert" data-testid="mission-reassign-error" dir="auto">{error}</p>}
        <div class="w-foot"><Button data-testid="mission-reassign-cancel" onClick={onClose}>Cancel</Button></div>
      </>
    }>
      {detail?.owned !== false && <p class="w-note" dir="auto">It is queued for {part.member.name}. Choose who takes it instead.</p>}
      {detail === undefined ? <Reading readError={readError} onRetry={onRetry} /> : !detail.owned ? (
        <p class="w-note" data-testid="mission-not-owned">The lead queued this one, so it cannot be moved to someone else.</p>
      ) : members === undefined ? <p class="w-note" role="status">Reading the team…</p> : (
        <ul class="w-parts">
          {part.member.name !== lead.name && (
            <li>
              <button type="button" class="w-pick w-link" data-testid="mission-reassign-lead" disabled={busy} onClick={() => onPick("lead")}>
                <FaceImg face={{ file: lead.avatar }} size="sm" />
                <span><b dir="auto">{lead.name}</b><small>Coordinates it</small></span>
              </button>
            </li>
          )}
          {others.map((m) => (
            <li key={m.key}>
              <button type="button" class="w-pick w-link" data-testid={`mission-reassign-${m.key}`} disabled={busy || m.disabled !== undefined} onClick={() => onPick([{ key: m.key }])}>
                <FaceImg face={{ file: m.avatar }} size="sm" />
                <span><b dir="auto">{m.name}</b><small dir="auto">{m.disabled ?? m.availability}</small></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </WorkDialog>
  );
}
