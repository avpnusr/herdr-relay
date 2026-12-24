// [lc94-p11b] "Manage templates", a view inside the member dialog: the owner's templates and the built-in ones. The draft lives in templatedraft.ts.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Problems } from "./memberadd.ts";
import { avatarUrl } from "./room/personas.ts";
import { modelsState } from "./store.ts";
import { askDelete, cancelDraft, checkDraft, confirmDelete, discardDraft, duplicateDraft, editDraft, editDraftFields, keepDraft, manager, newDraft, templateBack, trySaveDraft } from "./templatedraft.ts";
import { BUILTINS_WHY_TEXT, PERSONAL_WHY_TEXT, TEMPLATE_CODE_TEXT, templates, templatesUnsupported } from "./templatestate.ts";
import { useSignal } from "./useSignal.ts";
import { WorkerFields } from "./WorkerFields.tsx";

const LOST = "No answer came back, so the result is unknown. Saving again the same text does not save it twice.";

export function TemplateManager({ hidden, up, onPickModel }: { hidden: boolean; up: boolean; onPickModel(): void }) {
  const m = useSignal(manager);
  const state = useSignal(templates);
  const unsupported = useSignal(templatesUnsupported);
  const list = useSignal(modelsState)?.list;
  const [tried, setTried] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const d = m.draft;
  const editing = d !== undefined;
  const find = (s: string) => root.current?.querySelector<HTMLElement>(s);
  useLayoutEffect(() => { // each view starts at its first control
    setTried(false);
    const box = root.current?.closest<HTMLElement>('[role="dialog"]'); // one scroller: the view before may have left it far down
    if (box) box.scrollTop = 0;
    find(editing ? "#template-name" : '[data-testid="template-new"]:enabled, [data-testid="template-back"]')?.focus();
  }, [editing]);
  useLayoutEffect(() => { // a question takes the focus; a removed or disabled control must not leave it on the body, where Escape is lost
    if (hidden) return;
    if (m.confirm !== undefined) find(m.confirm.kind === "discard" ? '[data-testid="template-keep"]' : '[data-testid="template-keep-delete"]')?.focus();
    else if (!root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true }); // the view is taller than the dialog
  }, [m.confirm, m.deleting, d?.state, state, hidden]);

  const row = (t: { id: string; name: string; role: string; avatar: string }, own: boolean, buttons: ComponentChildren) => (
    <li key={t.id}>
      <img src={avatarUrl({ file: t.avatar })} alt="" width={40} height={40} />
      <span class="r-tp-text"><b dir="auto">{own ? t.name : t.role}</b><span dir="auto">{own ? t.role : t.name}</span></span>
      <span class="r-tp-acts">{buttons}</span>
    </li>
  );
  if (d === undefined) {
    const off = unsupported || !up || state === undefined || state.personalWhy !== undefined;
    return (
      <div ref={root} tabIndex={-1} class="r-tm" hidden={hidden} data-testid="template-manager">
        <p class="hint">A template is a starting point. Changing one never changes a member who is already on a team.</p>
        <button type="button" class="r-tm-new" data-testid="template-new" disabled={off} onClick={newDraft}>New template</button>
        <h3>My templates</h3>
        {state?.personalWhy !== undefined && <p class="hint">{PERSONAL_WHY_TEXT[state.personalWhy]}</p>}
        {unsupported ? <p class="hint">This server is too old for templates.</p> : state === undefined ? <p class="hint" role="status">Loading templates…</p>
          : state.personal.length === 0 && state.personalWhy === undefined && <p class="hint">None yet.</p>}
        <ul class="r-tm-list">
          {state?.personal.map((t) => row(t, true, <>
            <button type="button" data-testid={`template-edit-${t.id}`} aria-label={`Edit ${t.name}`} disabled={!up} onClick={() => editDraft(t)}>Edit</button>
            <button type="button" data-testid={`template-copy-${t.id}`} aria-label={`Duplicate ${t.name}`} disabled={!up} onClick={() => duplicateDraft(t)}>Duplicate</button>
            <button type="button" data-testid={`template-delete-${t.id}`} aria-label={`Delete ${t.name}`} disabled={!up || m.deleting !== undefined} onClick={() => askDelete(t)}>Delete</button>
          </>))}
        </ul>
        <h3>Built-in specialists</h3>
        {state?.builtinsWhy !== undefined && <p class="hint">{BUILTINS_WHY_TEXT[state.builtinsWhy]}</p>}
        <ul class="r-tm-list">
          {state?.builtins.map((t) => row(t, false, <button type="button" data-testid={`template-copy-${t.id}`} aria-label={`Duplicate ${t.role}`} disabled={!up} onClick={() => duplicateDraft(t)}>Duplicate</button>))}
        </ul>
        <div class="r-md-foot">
          {m.listError !== undefined && <p class="r-md-problem" role="alert" data-testid="template-error">{TEMPLATE_CODE_TEXT[m.listError]}</p>}
          {m.confirm?.kind === "delete" ? (
            <div class="dialog-actions" role="group" aria-label={`Delete the template ${m.confirm.name}?`}>
              <span>Delete the template <bdi>{m.confirm.name}</bdi>? Members made from it stay.</span>
              <button type="button" data-testid="template-keep-delete" onClick={keepDraft}>Keep</button>
              <button type="button" class="danger" data-testid="template-delete-yes" disabled={!up} onClick={confirmDelete}>Delete</button>
            </div>
          ) : (
            <div class="dialog-actions"><button type="button" data-testid="template-back" onClick={templateBack}>Back</button></div>
          )}
        </div>
      </div>
    );
  }

  const { model, problems } = checkDraft(d, list);
  const saving = d.state === "saving";
  const loading = d.loading !== undefined;
  const submit = (e: Event) => {
    e.preventDefault();
    setTried(true);
    const first: keyof Problems | undefined = trySaveDraft(list);
    if (first !== undefined) find(first === "model" ? '[data-testid="template-model"]' : `#template-${first}`)?.focus();
  };
  return (
    <div ref={root} tabIndex={-1} class="r-tm" hidden={hidden} data-testid="template-editor">
      <form noValidate onSubmit={submit}>
        <fieldset class="r-md-fields" disabled={saving || loading}>
          {d.access === "read" && <p class="hint">A member from this template can only read.</p>}
          <WorkerFields prefix="template" fields={d.fields} model={model} list={list} used={[]} disabled={saving || loading} shown={(k) => (tried ? problems[k] : undefined)} onEdit={editDraftFields} onPickModel={onPickModel} />
        </fieldset>
        <div class="r-md-foot">
          {loading && <p role="status">Loading the instructions…</p>}
          {saving && <p role="status">Saving…</p>}
          {d.code !== undefined && <p class="r-md-problem" role="alert" data-testid="template-error">{TEMPLATE_CODE_TEXT[d.code]}</p>}
          {d.state === "lost" && <p class="r-md-problem" role="alert" data-testid="template-error">{LOST}</p>}
          {!up && <p role="status">Not connected.</p>}
          {m.confirm?.kind === "discard" ? (
            <div class="dialog-actions" role="group" aria-label="Discard these changes?">
              <span>Discard these changes?</span>
              <button type="button" data-testid="template-keep" onClick={keepDraft}>Keep editing</button>
              <button type="button" class="danger" data-testid="template-discard" onClick={discardDraft}>Discard</button>
            </div>
          ) : (
            <div class="dialog-actions">
              <button type="button" data-testid="template-cancel" disabled={saving} onClick={cancelDraft}>Cancel</button>
              <button type="submit" class="primary" data-testid="template-save" disabled={saving || loading || !up}>Save template</button>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
