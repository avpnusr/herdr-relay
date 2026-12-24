// [lc94-p11a] "Add team member" (and "Duplicate" [p10b]), with the specialists and "Manage templates" [p11b]; "Edit team member" is MemberEditor.tsx [p10b].
// The forms and the running requests live in memberadd.ts and memberedit.ts; this only draws them. Names and roles are text nodes; nothing is sent to an agent.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ModelRow } from "../../src/shared/models.ts";
import type { MemberStep } from "../../src/shared/protocol.ts";
import { appendDraft, draftOf, setDraft } from "./composer.ts";
import { adding, addShown, answerReplace, assignText, checkAdd, chooseTemplate, closeAdd, customized, discardAdd, editFields, freeName, leadPaneFor, loadingText, refusalText, restoreText, retryCopy, retryText, saveAgain, setSave, trySubmit, UNCONFIRMED_TEXT, usedFaces, type Problems } from "./memberadd.ts";
import { closeEdit, editEdit, editing, readCopyText } from "./memberedit.ts";
import { MemberEditor } from "./MemberEditor.tsx";
import { members, personaIn, requestMembers } from "./members.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { refOf, splitRef, startReason } from "./modelpicker.ts";
import { goToAgent } from "./room/openagent.ts";
import { avatarUrl } from "./room/personas.ts";
import { SpecialistPicker } from "./SpecialistPicker.tsx";
import { checkDraft, editDraftFields, manager, openManager, templateBack } from "./templatedraft.ts";
import { TemplateManager } from "./TemplateManager.tsx";
import { requestTemplates, TEMPLATE_CODE_TEXT, templates, templatesUnsupported } from "./templatestate.ts";
import { lockBehind } from "./room/useModalLock.ts";
import { connection, followTree, modelsState, requestModels, trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { WorkerFields } from "./WorkerFields.tsx";
import "./room/room-memberdialog.css";

const STEP_TEXT: Record<Exclude<MemberStep, "start">, string> = { check: "Checking the team…", confirm: "Waiting for the new agent to answer…" };
const LOST = "No answer came back, so the result is unknown. Try again asks for the result of the same request; it does not start a second member.";
const LOST_CHANGED = "The first request may still have worked. Check My team before you add another one.";

export function MemberDialog() {
  const a = useSignal(adding);
  const addOpen = useSignal(addShown);
  const e = useSignal(editing);
  const teams = useSignal(members);
  const mlist = useSignal(modelsState);
  const all = useSignal(trees);
  const up = useSignal(connection) === "up";
  const tm = useSignal(manager);
  const offered = useSignal(templates);
  const noTemplates = useSignal(templatesUnsupported);
  const managing = tm.open;
  const edit = managing ? undefined : e;
  const [picking, setPicking] = useState<"member" | "template" | undefined>(() => (editing.get()?.pickModel === true ? "member" : undefined)); // whose model is being chosen
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const root = useRef<HTMLDivElement>(null);
  const picked = useRef<"member" | "template" | undefined>(undefined);
  const managed = useRef(false);
  const byPointer = useRef(false); // the last thing done in the specialist list

  useLayoutEffect(() => {
    const release = root.current === null ? undefined : lockBehind(root.current);
    // on a touch screen the keyboard would cover the specialists
    root.current?.querySelector<HTMLElement>(matchMedia("(pointer: coarse)").matches ? '[role="dialog"]' : "#member-name")?.focus();
    requestModels();
    return () => {
      release?.();
      (opener?.isConnected ? opener : document.querySelector<HTMLElement>('[data-testid="drawer-toggle"]'))?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => { // back from the picker: the button that opened it, before the next key
    if (picking !== undefined) picked.current = picking;
    else if (picked.current !== undefined) { root.current?.querySelector<HTMLElement>(`[data-testid="${picked.current}-model"]`)?.focus(); picked.current = undefined; }
  }, [picking]);
  useLayoutEffect(() => { // back from the templates: the button that opened them
    if (managing) managed.current = true;
    else if (managed.current) root.current?.querySelector<HTMLElement>('[data-testid="template-manage"]')?.focus();
  }, [managing]);
  useLayoutEffect(() => { if (up) requestTemplates(); }, [up]);
  useLayoutEffect(() => { // picked far down the list: the title and the filled form come into view. Arrow keys also pick, so the keyboard keeps its tile.
    if (byPointer.current) root.current!.querySelector<HTMLElement>('[role="dialog"]')!.scrollTop = 0;
  }, [a?.pick?.id]);
  const form = !managing && edit === undefined && addOpen && tm.only !== true ? a : undefined; // "Add team member" is on screen
  const phase = edit?.phase ?? a?.phase;
  const own = edit?.session ?? a?.session; // not always the session on screen: an unfinished form of another one is kept
  useLayoutEffect(() => (own === undefined ? undefined : followTree(own)), [own]);
  useLayoutEffect(() => { if (up && own !== undefined) requestMembers(own); }, [up, own]);
  useLayoutEffect(() => { // a control that was disabled or removed drops the focus to the body, where Escape no longer reaches the dialog
    const box = root.current;
    if (box === null || picking !== undefined || managing) return;
    const find = (s: string) => box.querySelector<HTMLElement>(s);
    if (confirming) find('[data-testid="member-keep"]')?.focus();
    else if (phase === "saved") find('[data-testid="member-done"]')?.focus();
    else if (phase === "joined") (find('[data-testid="member-ask-lead"]:enabled') ?? find('[data-testid="member-done"]'))?.focus();
    else if (phase === "sending" || !box.contains(document.activeElement)) find('[role="dialog"]')?.focus();
  }, [phase, confirming]);
  const list = mlist?.list;
  // the templates alone, when they were opened from the team menu
  const draft = tm.draft;
  const current = picking === "template" && draft !== undefined ? checkDraft(draft, list).model : picking === "member" && edit !== undefined ? edit.fields.model : a === undefined ? undefined : checkAdd(a, teams.get(a.session), list).model;
  const change = picking === "template" ? editDraftFields : edit !== undefined ? editEdit : editFields;
  const pick = (m: ModelRow) => { change({ model: refOf(m) }); setPicking(undefined); };
  const title = picking === "template" ? "Model for the template"
    : picking === "member" ? (edit !== undefined ? `Model for ${edit.base.name}` : "Model for the new member")
      : managing ? (draft === undefined ? "Manage templates" : draft.id === undefined ? "New template" : "Edit template")
        : edit !== undefined ? (edit.lead ? "Edit the lead" : "Edit team member")
          : a?.copy !== undefined ? "Duplicate team member" : "Add team member";
  const escape = () => {
    if (picking !== undefined) setPicking(undefined);
    else if (managing) templateBack();
    else if (form?.ask === true) answerReplace(false);
    else if (confirming) setConfirming(false);
    else if ((edit !== undefined ? closeEdit() : closeAdd()) === "ask") setConfirming(true);
  };
  const shell = (body: ComponentChildren) => (
    <div class="backdrop r-md-back" ref={root} onKeyDown={(ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      escape();
    }}>
      <div class="dialog r-md" role="dialog" aria-modal="true" aria-labelledby="member-title" tabIndex={-1} data-testid="member-dialog">
        <h2 id="member-title">{title}</h2>
        {picking !== undefined && (
          <>
            <ModelPicker list={list} state={mlist} current={splitRef(current)} default={list?.default} blocked={startReason} onPick={pick} onClose={() => setPicking(undefined)} />
            <div class="dialog-actions">
              <button type="button" data-testid="member-model-cancel" onClick={() => setPicking(undefined)}>Cancel</button>
              {!(picking === "member" && edit !== undefined) && <button type="button" data-testid="member-model-default" onClick={() => { change({ model: undefined }); setPicking(undefined); }}>Use the default</button>}
            </div>
          </>
        )}
        {managing && <TemplateManager hidden={picking !== undefined} up={up} onPickModel={() => setPicking("template")} />}
        {edit !== undefined && <MemberEditor hidden={picking !== undefined} up={up} list={list} used={usedFaces(teams.get(edit.session)).filter((u) => u.name !== teams.get(edit.session)?.members.find((m) => m.key === edit.key)?.name)} confirming={confirming} onConfirm={setConfirming} onPickModel={() => setPicking("member")} />}
        {body}
      </div>
    </div>
  );
  if (a === undefined || edit !== undefined || !addOpen || tm.only === true) return shell(null);

  const { session, fields: f, copy } = a;
  const state = teams.get(session);
  const tree = all.get(session);
  const { model, sent, used, names, problems, taken } = checkAdd(a, state, list);
  const busy = phase === "sending";
  const shown = (key: keyof Problems): string | undefined => (tried || (key === "name" && taken) ? problems[key] : undefined);
  const loading = loadingText(a);
  const listed = a.pick !== undefined && [...(offered?.builtins ?? []), ...(offered?.personal ?? [])].some((t) => t.id === a.pick!.id);
  const original = copy === undefined ? undefined : state?.members.find((m) => m.key === copy.key)?.name ?? copy.key;
  const close = () => { if (closeAdd() === "ask") setConfirming(true); };
  const submit = (e: Event) => {
    e.preventDefault();
    setTried(true);
    if (tree === undefined) return;
    const first = trySubmit(tree.instance, state, list);
    if (first !== undefined) root.current?.querySelector<HTMLElement>(first === "model" ? '[data-testid="member-model"]' : first === "template" ? '[data-testid="template-picker"] input[type="radio"]' : `#member-${first}`)?.focus();
  };
  const savedText = a.saved === undefined ? undefined
    : a.saved.state === "sending" ? "Saving the template…" : a.saved.state === "ok" ? "Saved to My templates."
      : a.saved.state === "lost" ? "No answer came back, so the template may not be saved." : `The template was not saved. ${TEMPLATE_CODE_TEXT[a.saved.code ?? "failed"]}`;

  const who = f.name.trim();
  const sentName = a.sent === undefined ? who : (JSON.parse(a.sent.form) as { name: string }).name; // the refusal is about what was sent, not what is typed now
  const lead = leadPaneFor(tree, session, state);
  const leadName = personaIn(session, "lead").name;
  const askLead = () => {
    if (lead === undefined) return;
    const have = draftOf(session, lead).text;
    const line = assignText(who, f.role.trim());
    if (!have.includes(line)) setDraft(session, lead, appendDraft(have, line)); // a draft only: nothing is sent
    discardAdd();
    goToAgent(session, lead, false);
  };

  return shell(
      <>
        {picking === undefined && a.kept === true && <p class="r-md-problem" role="alert" data-testid="member-kept">Finish or discard this new member first, then try again.</p>}
        {picking !== undefined ? null : phase === "joined" ? (
          <>
            <div class="r-md-who">
              <img class="r-md-face" src={avatarUrl({ file: f.avatar })} alt="" width={112} height={112} />
              <p role="status" data-testid="member-joined">{a.confirmed === false ? UNCONFIRMED_TEXT : <><bdi>{who}</bdi> joined your team as <bdi>{f.role.trim()}</bdi>.</>}</p>
            </div>
            {savedText !== undefined && <p role="status" data-testid="member-saved">{savedText}</p>}
            {(a.saved?.state === "failed" || a.saved?.state === "lost") && <button type="button" class="r-md-suggest" data-testid="member-save-again" disabled={!up} onClick={saveAgain}>Save the template again</button>}
            {lead === undefined && <p class="hint">The lead's pane is not clear, so write to the lead yourself.</p>}
            <div class="dialog-actions r-md-foot">
              <button type="button" data-testid="member-done" onClick={close}>Close</button>
              <button type="button" class="primary" data-testid="member-ask-lead" disabled={lead === undefined} onClick={askLead}>Ask {leadName} to assign a task</button>
            </div>
          </>
        ) : (
          <form noValidate onSubmit={submit}>
            <p class="hint">Joins the team of <bdi>{session}</bdi>.{original !== undefined && <> Copies the role and instructions of <bdi>{original}</bdi>; no history or tasks.</>}</p>
            <div class={copy === undefined ? "r-md-cols" : undefined}>
              {copy === undefined && (
                <fieldset class="r-md-fields" disabled={busy} onPointerDown={() => { byPointer.current = true; }} onKeyDown={() => { byPointer.current = false; }}>
                  <SpecialistPicker chosen={a.pick?.id} onChoose={(t) => chooseTemplate(t, used)} onManage={openManager} />
                  {problems.template !== undefined && <p class="r-md-problem" role="alert" data-testid="member-template-gone">{problems.template}</p>}
                </fieldset>
              )}
              <fieldset class="r-md-fields" disabled={busy}>
                <WorkerFields prefix="member" fields={f} model={model} list={list} used={used} disabled={busy} shown={shown} onEdit={editFields} onPickModel={() => setPicking("member")}
                  nameExtra={taken && <button type="button" class="r-md-suggest" data-testid="member-name-suggest" onClick={() => editFields({ name: freeName(who, names) })}>Use {freeName(who, names)}</button>}
                  textTag={listed && customized(a) && <span class="ui-chip ui-tone-accent" data-testid="member-customized">Customized</span>}
                  textExtra={<>
                    {loading && <p class="hint" role="status">Loading the instructions…</p>}
                    {a.pick?.failed !== undefined && (
                      <div class="r-md-under">
                        <p class="r-md-problem" role="alert">The instructions could not be read. {TEMPLATE_CODE_TEXT[a.pick.failed]}</p>
                        <button type="button" data-testid="member-text-retry" disabled={!up} onClick={retryText}>Try again</button>
                      </div>
                    )}
                    {listed && customized(a) && <button type="button" class="r-md-suggest" data-testid="member-restore" onClick={restoreText}>Restore template instructions</button>}
                    {copy?.failed !== undefined && (
                      <div class="r-md-under">
                        <p class="r-md-problem" role="alert">The instructions of <bdi>{original}</bdi> could not be read.</p>
                        <button type="button" data-testid="member-text-retry" disabled={!up} onClick={() => { retryCopy(); readCopyText(); }}>Try again</button>
                      </div>
                    )}
                  </>} />
              </fieldset>
            </div>
            <div class="r-md-foot">
              {busy && <p role="status" data-testid="member-progress">{a.step === "start" ? <><bdi>{sentName}</bdi> is joining your team…</> : a.step !== undefined ? STEP_TEXT[a.step] : "Sending…"} You can close this window; it goes on.</p>}
              {phase === "refused" && <p class="r-md-problem" role="alert" data-testid="member-refused">{refusalText(a.code ?? "failed", sentName, state)}</p>}
              {phase === "lost" && <p class="r-md-problem" role="alert" data-testid="member-lost">{sent ? LOST : LOST_CHANGED}</p>}
              {!up && !busy && <p role="status">Not connected.</p>}
              {a.ask === true && (
                <div class="dialog-actions" role="group" aria-label="Replace your changed instructions?">
                  <span role="status">Replace your changed instructions?</span>
                  <button type="button" data-testid="member-ask-keep" onClick={() => answerReplace(false)}>Keep</button>
                  <button type="button" data-testid="member-ask-replace" onClick={() => answerReplace(true)}>Replace</button>
                </div>
              )}
              {!noTemplates && (
                <label class="r-md-save">
                  <input type="checkbox" data-testid="member-save" checked={a.save === true} disabled={busy} onChange={(e) => setSave(e.currentTarget.checked)} />
                  Save as reusable template
                </label>
              )}
              {confirming ? (
                <div class="dialog-actions" role="group" aria-label="Discard this new member?">
                  <span>Discard this new member?</span>
                  <button type="button" data-testid="member-keep" onClick={() => setConfirming(false)}>Keep editing</button>
                  <button type="button" class="danger" data-testid="member-discard" onClick={discardAdd}>Discard</button>
                </div>
              ) : (
                <div class="dialog-actions">
                  <button type="button" data-testid="member-cancel" onClick={close}>{busy ? "Close" : "Cancel"}</button>
                  <button type="submit" class="primary" data-testid="member-submit" disabled={busy || !up || tree === undefined || loading}>{busy ? "Adding…" : phase === "form" ? "Add to team" : "Try again"}</button>
                </div>
              )}
            </div>
          </form>
        )}
      </>,
  );
}
