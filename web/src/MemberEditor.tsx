// [lc94-p10b] "Edit team member", a view inside the member dialog. The form lives in memberedit.ts; this only draws it.
import { useState } from "preact/hooks";
import type { ModelList } from "../../src/shared/models.ts";
import type { UsedFace } from "./avatarpicker.ts";
import { CODE_TEXT } from "./memberadd.ts";
import { closeEdit, discardEdit, editEdit, editing, editProblems, patchOf, retryMemberText, trySaveEdit } from "./memberedit.ts";
import { members } from "./members.ts";
import { savedText } from "./sidebarteam.ts";
import { trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { WorkerFields } from "./WorkerFields.tsx";

const CHANGED = "This member was changed somewhere else. Your changes are kept; check them and save again.";
const LOST = "No answer came back, so the result is unknown. Saving again asks for the result of the same request.";

export interface MemberEditorProps {
  hidden: boolean;
  up: boolean;
  list: ModelList | undefined;
  used: readonly UsedFace[];
  /** "Discard these changes?" is open. */
  confirming: boolean;
  onConfirm(confirming: boolean): void;
  onPickModel(): void;
}

export function MemberEditor({ hidden, up, list, used, confirming, onConfirm, onPickModel }: MemberEditorProps) {
  const e = useSignal(editing);
  const teams = useSignal(members);
  const all = useSignal(trees);
  const [tried, setTried] = useState(false);
  if (e === undefined) return null;
  const state = teams.get(e.session);
  const tree = all.get(e.session);
  const patch = patchOf(e);
  const name = (e.lead ? state?.lead : state?.members.find((m) => m.key === e.key))?.name ?? e.base.name;
  const problems = editProblems(e, state, list);
  const busy = e.phase === "sending";
  const close = () => { if (closeEdit() === "ask") onConfirm(true); };
  const submit = (ev: Event) => {
    ev.preventDefault();
    setTried(true);
    if (tree === undefined) return;
    const first = trySaveEdit(tree.instance, state, list);
    if (first !== undefined) (ev.currentTarget as HTMLElement).querySelector<HTMLElement>(first === "model" ? '[data-testid="member-model"]' : `#member-${first}`)?.focus();
  };

  if (e.phase === "saved") {
    return (
      <div hidden={hidden}>
        <p role="status" data-testid="member-edit-saved">{savedText(e.applied ?? {}, name, e.lead)}</p>
        <div class="dialog-actions r-md-foot"><button type="button" data-testid="member-done" onClick={close}>Close</button></div>
      </div>
    );
  }
  return (
    <form noValidate onSubmit={submit} hidden={hidden}>
      {e.lead && <p class="hint">The lead's instructions are the team's lead.md and are not edited here. A model change is for this session only.</p>}
      {e.foreign && <p class="hint">Instructions and model are not managed by the team script.</p>}
      <fieldset class="r-md-fields" disabled={busy}>
        <WorkerFields prefix="member" fields={e.fields} model={e.fields.model} list={list} used={used} disabled={busy} shown={(k) => (tried || (k === "name" && patch.name !== undefined) ? problems[k] : undefined)}
          onEdit={editEdit} onPickModel={onPickModel}
          hide={e.lead ? ["role", "description", "text"] : e.foreign ? ["model", "text"] : []}
          textOff={e.text !== "ok"}
          textExtra={<>
            {e.text === "loading" && <p class="hint" role="status">Loading the instructions…</p>}
            {e.text === "failed" && (
              <div class="r-md-under">
                <p class="r-md-problem" role="alert">The instructions could not be read.</p>
                <button type="button" data-testid="member-text-retry" disabled={!up} onClick={retryMemberText}>Try again</button>
              </div>
            )}
          </>} />
      </fieldset>
      <div class="r-md-foot">
        {patch.text !== undefined && <p class="hint" data-testid="member-edit-when">Applies with <bdi>{name}</bdi>'s next task.</p>}
        {patch.model !== undefined && !e.lead && <p class="hint">A running agent changes the model after its current task.</p>}
        {busy && <p role="status">Saving…</p>}
        {e.phase === "refused" && <p class="r-md-problem" role="alert" data-testid="member-edit-refused">{e.code === "changed" ? CHANGED : e.partly === true ? "Name and avatar were saved. The model could not be changed." : CODE_TEXT[e.code ?? "failed"]}</p>}
        {e.phase === "lost" && <p class="r-md-problem" role="alert" data-testid="member-edit-lost">{LOST}</p>}
        {!up && !busy && <p role="status">Not connected.</p>}
        {confirming ? (
          <div class="dialog-actions" role="group" aria-label="Discard these changes?">
            <span>Discard these changes?</span>
            <button type="button" data-testid="member-keep" onClick={() => onConfirm(false)}>Keep editing</button>
            <button type="button" class="danger" data-testid="member-discard" onClick={discardEdit}>Discard</button>
          </div>
        ) : (
          <div class="dialog-actions">
            <button type="button" data-testid="member-cancel" disabled={busy} onClick={close}>Cancel</button>
            <button type="submit" class="primary" data-testid="member-submit" disabled={busy || !up || tree === undefined || e.text === "loading"}>{busy ? "Saving…" : "Save changes"}</button>
          </div>
        )}
      </div>
    </form>
  );
}
