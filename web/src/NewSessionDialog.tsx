// New session: name + start directory, then live progress (server -> workspace -> pi) until done or failed. The server keeps working if the
// dialog is closed; the sidebar's pending row and the list show the outcome.
import { useEffect, useRef, useState } from "preact/hooks";
import { startable, type ModelRow } from "../../src/shared/models.ts";
import { TEAM_MEMBERS_MAX } from "../../src/shared/team.ts";
import { adding, addShown, openTemplate, usedFaces, type TemplateChoice } from "./memberadd.ts";
import { members, requestMembers } from "./members.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { containerChoice, containerFlag, CONTAINER_MODEL_TEXT, containerRefusalText, containersStatus, requestContainersStatus, teamContainerConfirmText } from "./containers.ts";
import { codeText, confirmPath, formProblems, phase, stepText, suggestName, teamRefusalText } from "./lifecycle.ts";
import { ModelButton, ModelPicker } from "./ModelPicker.tsx";
import { refOf, splitRef, startReason } from "./modelpicker.ts";
import { roomHref, sessionHref } from "./route.ts";
import { connection, dismissProgress, finished, modelsState, progress, requestModels, requestTeamCatalog, teamCatalog, teamMeta, teamResult } from "./store.ts";
import { closeOnDone, confirmView, extraChoices, modelsToSend, pickedRoles, pickerInit, resendArgs, setModel, setModelForAll, teamResultText, type PickerState } from "./team.ts";
import { ExtrasResult } from "./TeamExtras.tsx";
import { roleLabel } from "./room/rolelabel.ts";
import { TeamPicker } from "./TeamPicker.tsx";
import { applySaved, presets } from "./teampresets.ts";
import { requestTemplates, templates } from "./templatestate.ts";
import { useSignal } from "./useSignal.ts";

export interface NewSessionDialogProps {
  existing: string[];
  dirs: string[];
  /** False when nothing was sent (offline): the dialog stays on the form. `roles` = the owner's confirmed team (absent for Solo); `models` = only the deviations from the defaults (absent when none); `container` is the literal `true` only when the box was ticked and offered; `model` is a Solo session's chosen model (absent for pi's default); `extras` = the template ids of "More specialists" (absent when none; `roles` may then be empty); `extraModel` = one model for all of them (absent for their own). */
  onSubmit(name: string, cwd: string, roles?: string[], container?: true, models?: Record<string, string>, model?: string, extras?: string[], extraModel?: string): boolean | void;
  onCancel(): void;
  /** Filled in by the setup wizard: the start directory, a saved team preset to start from, "Run in a container" ticked, and the Team room as where "Open" goes. */
  dir?: string;
  preset?: string;
  container?: boolean;
  room?: boolean;
  /** Something the owner should know before starting (the wizard: the preset differs, or was not saved). */
  notice?: string;
}

const STEPS = ["server", "workspace", "agent"] as const;
const TEAM_STEPS = ["server", "workspace", "agent", "team"] as const;

export function NewSessionDialog({ existing, dirs, onSubmit, onCancel, dir: preDir, preset, container: preContainer, room, notice }: NewSessionDialogProps) {
  const initialDir = preDir || (dirs[0] ?? "");
  const [dir, setDir] = useState(initialDir);
  const [name, setName] = useState(() => (initialDir === "" ? "" : suggestName(initialDir, existing)));
  const [nameEdited, setNameEdited] = useState(false);
  const [submitted, setSubmitted] = useState<{ name: string; cwd: string; roles?: string[]; container?: true; models?: Record<string, string>; model?: string; extras?: TemplateChoice[]; extraModel?: string } | undefined>();
  const catalog = useSignal(teamCatalog);
  const meta = useSignal(teamMeta);
  const mlist = useSignal(modelsState);
  const [soloModel, setSoloModel] = useState<string | undefined>(); // undefined = pi's default, no flag on the wire
  const [picking, setPicking] = useState<string | undefined>(); // the slot the picker view is open for: "solo", "all", "lead" or a role key
  const pickedFrom = useRef<HTMLElement | null>(null); // the button that opened it: focus goes back there
  const cstatus = useSignal(containersStatus);
  const [container, setContainer] = useState(preContainer === true);
  const result = useSignal(teamResult);
  const [mode, setMode] = useState<"solo" | "team">("solo");
  const [picker, setPicker] = useState<PickerState>(pickerInit); // memory only; gone with the dialog
  const [confirming, setConfirming] = useState(false);
  const [shown, setShown] = useState(false); // problems are shown after the first submit attempt
  const [unsent, setUnsent] = useState(false);
  const prog = useSignal(progress);
  const done = useSignal(finished);
  const up = useSignal(connection) === "up";
  const first = useRef<HTMLInputElement>(null);
  const [extras, setExtras] = useState<string[]>([]); // [lc94-p13w] "More specialists": template ids in the order chosen
  const offered = useSignal(templates);
  const add = useSignal(adding);
  const addOpen = useSignal(addShown);
  const teams = useSignal(members);
  const retried = useRef<string[]>([]); // specialists added with "Try again" while this dialog is open

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    first.current?.focus();
    requestTeamCatalog(); // the Team choice appears only when the server's script answered with a catalogue
    requestContainersStatus(); // the container choice appears only when the pre-flight passes
    requestModels();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => { if (up) requestTemplates(); }, [up]);

  // the preset asked for fills the picker once, as soon as the catalogue and the saved presets are there
  const stored = useSignal(presets);
  const applied = useRef(false);
  const [skipped, setSkipped] = useState<string[]>([]); // what the preset names and this server cannot take
  useEffect(() => {
    const p = stored?.find((x) => x.name === preset);
    if (applied.current || p === undefined || !Array.isArray(catalog)) return;
    applied.current = true;
    const models = mlist?.list;
    const got = applySaved(p, catalog, { models: models?.models.filter((m) => startReason(models, m) === undefined).map(refOf), lead: meta?.lead });
    setPicker(got.state);
    setSkipped([...got.skippedRoles.map((k) => `the role ${roleLabel(k)}`), ...got.skippedModels.map((m) => `the model ${m.model} for ${roleLabel(m.key)}`)]);
    setMode("team");
  }, [catalog, stored, meta]);

  const entry = submitted !== undefined ? prog.get(submitted.name) : undefined;
  const ph = phase(submitted !== undefined, entry, submitted !== undefined && done === submitted.name, up);
  useEffect(() => { // success: Solo opens the new session's tab and closes; a TEAM start stays open for its result panel
    if (ph === "done" && submitted !== undefined && closeOnDone(submitted.roles, submitted.extras)) { location.hash = sessionHref(submitted.name); onCancel(); }
  }, [ph]);

  useEffect(() => {
    if (picking !== undefined) return;
    pickedFrom.current?.focus?.();
    pickedFrom.current = null;
  }, [picking]);

  const teamOn = mode === "team" && Array.isArray(catalog);
  const roles = teamOn ? pickedRoles(picker, catalog) : []; // zero picked roles = Solo
  const choice = containerChoice(cstatus);
  const wantContainer = containerFlag(container, cstatus) === true; // the same rule Shell applies
  // a container session cannot get members added: the specialists are not offered and not sent
  const specialists = teamOn && !wantContainer ? extraChoices(offered, catalog) : undefined;
  const chosen = extras.flatMap((id) => specialists?.find((t) => t.id === id) ?? []); // a template that is gone drops out
  const team = roles.length + chosen.length > 0;
  const over = roles.length + chosen.length - TEAM_MEMBERS_MAX;
  const problems = formProblems(name, dir, existing, team);
  const models = roles.length > 0 && !wantContainer ? modelsToSend(picker, catalog ?? []) : undefined; // a container cannot change models: nothing on the wire, a choice stays in the picker
  const solo = !teamOn && !wantContainer ? soloModel : undefined;
  const extraModel = chosen.length > 0 ? picker.extraModel : undefined;
  const all = roles.length + chosen.length + (meta?.lead !== undefined && roles.length > 0 ? 1 : 0); // what "one model for all" sets
  const list = mlist?.list;
  const piDefault = list?.default !== undefined ? refOf(list.default) : undefined;
  const slotName = (slot: string): string => (slot === "solo" ? "pi" : slot === "lead" ? "the lead" : slot === "all" ? (all === 1 ? "the specialist" : `all ${all} agents`) : slot === "extra" ? "the specialists" : roleLabel(slot));
  const slotDefault = (slot: string): string | undefined => (slot === "solo" ? piDefault : slot === "lead" ? meta?.lead : catalog?.find((r) => r.key === slot)?.model);
  const slotValue = (slot: string): string | undefined => (slot === "solo" ? (soloModel ?? piDefault) : Object.hasOwn(picker.models, slot) ? picker.models[slot] : slotDefault(slot));
  const chosenModels: [string, string][] = solo !== undefined ? [["solo", solo]] : [...Object.entries(models ?? {}), ...(extraModel !== undefined ? [["extra", extraModel] as [string, string]] : [])];
  const unusable = list === undefined ? [] : chosenModels.filter(([, ref]) => !startable(list, ref)); // no list = nothing to check against, the server decides
  const openPicker = (slot: string, from: EventTarget | null) => { pickedFrom.current = from as HTMLElement | null; setPicking(slot); };
  const closePicker = () => setPicking(undefined);
  const pick = (m: ModelRow) => {
    const ref = refOf(m);
    if (picking === "solo") setSoloModel(ref); // sent even when it equals the reported default: only "Use the default" sends none
    else {
      const defaults = { roles: catalog ?? [], lead: meta?.lead };
      setPicker(picking === "all" ? setModelForAll(picker, ref, defaults, chosen.length > 0) : setModel(picker, picking!, ref, defaults));
    }
    closePicker();
  };
  const useDefault = () => {
    if (picking === "solo") setSoloModel(undefined);
    else if (picking === "all") setPicker({ selected: picker.selected, models: {} });
    else setPicker({ ...picker, models: Object.fromEntries(Object.entries(picker.models).filter(([key]) => key !== picking)) });
    closePicker();
  };
  const send = (n: string, d: string, r?: string[], c?: true, m?: Record<string, string>, one?: string, x?: TemplateChoice[], xm?: string) => {
    const refused = x !== undefined && x.length > 0 ? (xm !== undefined ? onSubmit(n, d, r ?? [], c, m, undefined, x.map((t) => t.id), xm) : onSubmit(n, d, r ?? [], c, m, undefined, x.map((t) => t.id))) === false
      : (one !== undefined ? onSubmit(n, d, undefined, undefined, undefined, one) : m !== undefined ? onSubmit(n, d, r, c === true ? true : undefined, m) : c === true ? onSubmit(n, d, r, true) : onSubmit(n, d, r)) === false; // without the tick the call is today's, byte for byte
    if (refused) { setUnsent(true); setSubmitted(undefined); setConfirming(false); return; }
    setUnsent(false);
    setConfirming(false);
    retried.current = [];
    setSubmitted({ name: n, cwd: d, ...(r !== undefined && r.length > 0 ? { roles: r } : {}), ...(c === true ? { container: true as const } : {}), ...(m !== undefined ? { models: m } : {}), ...(one !== undefined ? { model: one } : {}), ...(x !== undefined && x.length > 0 ? { extras: x } : {}), ...(xm !== undefined ? { extraModel: xm } : {}) });
  };
  const submit = (ev: Event) => {
    ev.preventDefault();
    if (!up) return;
    setShown(true);
    if (problems.name !== undefined || problems.dir !== undefined || unusable.length > 0 || over > 0) return;
    if (team) setConfirming(true); // nothing is started before the owner confirms the count
    else send(name, dir, undefined, wantContainer ? true : undefined, undefined, solo);
  };
  const close = () => { if (submitted !== undefined && (entry?.step === "failed" || ph === "done")) dismissProgress(submitted.name); onCancel(); };
  const applyResolved = (to: string) => { // the same request on the resolved path, roles kept; a problem there sends the owner back to the form
    const r = resendArgs(submitted!, to);
    dismissProgress(submitted!.name);
    setDir(to);
    if (!r.ok) { setSubmitted(undefined); setShown(true); return; }
    send(r.name, r.cwd, r.roles, submitted!.container, r.models, submitted!.model, submitted!.extras, submitted!.extraModel);
  };
  const back = () => { if (submitted !== undefined) dismissProgress(submitted.name); setSubmitted(undefined); };
  const resolved = submitted !== undefined ? confirmPath(entry, submitted.cwd) : undefined;
  const onDir = (v: string) => { setDir(v); if (!nameEdited) setName(v === "" ? "" : suggestName(v, existing)); };
  const steps: readonly string[] = submitted?.roles !== undefined ? TEAM_STEPS : STEPS;
  const current = entry === undefined || entry.step === "failed" ? -1 : entry.step === "extra" ? steps.length : steps.indexOf(entry.step); // specialists come after every step
  const view = confirming && team ? confirmView(roles, models, catalog ?? [], meta?.lead, chosen, extraModel) : undefined;
  const teamDone = ph === "done" && submitted !== undefined && !closeOnDone(submitted.roles, submitted.extras);
  const outcome = submitted !== undefined && result?.name === submitted.name ? result.result : undefined;
  if (add?.phase === "joined" && add.session === submitted?.name && add.pick !== undefined && !retried.current.includes(add.pick.id)) retried.current = [...retried.current, add.pick.id];
  const failed = outcome?.extras?.some((e) => !e.ok) === true;
  useEffect(() => { if (failed && up) requestMembers(submitted!.name); }, [failed, up]); // "Try again" picks a free name and face
  useEffect(() => { // back from "Try again": its button is gone once the specialist joined, the keyboard stays in this dialog
    if (!addOpen && teamDone && document.activeElement?.closest('[data-testid="new-session-dialog"]') == null) document.querySelector<HTMLElement>('[data-testid="team-close"]')?.focus({ preventScroll: true });
  }, [addOpen]);
  const extraState = (id: string): string => {
    const done = outcome?.extras?.find((e) => e.id === id);
    if (done !== undefined) return done.ok ? "done" : "failed";
    const at = entry?.extras?.get(id);
    return at === "start" ? "active" : at ?? "todo";
  };
  const retry = (id: string) => {
    const t = [...(offered?.builtins ?? []), ...(offered?.personal ?? [])].find((c) => c.id === id);
    const xm = submitted!.extraModel; // [lc94-p23] the model chosen for all, not the template's own
    if (t !== undefined) openTemplate(submitted!.name, xm !== undefined ? { ...t, model: xm } : t, usedFaces(teams.get(submitted!.name)));
  };

  return (
    <div class="backdrop" onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") { if (picking !== undefined) closePicker(); else close(); } }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-title" aria-describedby={ph === "form" ? "new-hint" : "new-status"} data-testid="new-session-dialog">
        <h2 id="new-title">{ph === "form" && picking !== undefined ? `Model for ${slotName(picking)}` : "New session"}</h2>
        {ph === "form" && view !== undefined ? (
          <div class="dialog-body" data-testid="team-confirm">
            <p role="alert">{view.text}</p>
            {team && wantContainer && confirming && <p data-testid="team-container-confirm">{teamContainerConfirmText(view.agents)}</p>}
            <ul class="team-lines" data-testid="team-confirm-lines">{view.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            <div class="dialog-actions">
              <button type="button" data-testid="team-confirm-back" onClick={() => setConfirming(false)}>Back</button>
              <button type="button" class="primary" data-testid="team-confirm-start" disabled={!up} onClick={() => send(name, dir, roles, wantContainer ? true : undefined, models, undefined, chosen, extraModel)}>Start {view.agents} agents</button>
            </div>
          </div>
        ) : ph === "form" ? (
          <>
            {picking !== undefined && (
              <div class="dialog-body">
                <ModelPicker list={list} state={mlist} current={splitRef(picking === "all" ? undefined : slotValue(picking))} default={splitRef(picking === "all" ? undefined : slotDefault(picking))} blocked={startReason} onPick={pick} onClose={closePicker} />
                <div class="dialog-actions">
                  <button type="button" data-testid="model-picker-close" onClick={closePicker}>Cancel</button>
                  <button type="button" data-testid="model-use-default" onClick={useDefault}>Use the default</button>
                </div>
              </div>
            )}
            <form onSubmit={submit} noValidate hidden={picking !== undefined}>
              <label for="new-dir">Start directory</label>
              <input
                id="new-dir" ref={first} value={dir} list="new-dirs" autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="/home/you/project"
                aria-invalid={shown && problems.dir !== undefined} aria-describedby={shown && problems.dir !== undefined ? "new-dir-err" : undefined}
                onInput={(e) => onDir((e.target as HTMLInputElement).value)}
              />
              <datalist id="new-dirs">{dirs.map((d) => <option key={d} value={d} />)}</datalist>
              {shown && problems.dir !== undefined && <p id="new-dir-err" class="error" role="alert">{problems.dir}</p>}
              <label for="new-name">Session name</label>
              <input
                id="new-name" value={name} autocomplete="off" autocapitalize="off" spellcheck={false}
                aria-invalid={shown && problems.name !== undefined} aria-describedby={shown && problems.name !== undefined ? "new-name-err" : undefined}
                onInput={(e) => { setNameEdited(true); setName((e.target as HTMLInputElement).value); }}
              />
              {shown && problems.name !== undefined && <p id="new-name-err" class="error" role="alert">{problems.name}</p>}
              {Array.isArray(catalog) && (
                <fieldset class="team-group team-mode">
                  <legend>Team</legend>
                  <label class="team-choice"><input type="radio" name="team-mode" data-testid="team-mode-solo" checked={mode === "solo"} onChange={() => setMode("solo")} /> Solo</label>
                  <label class="team-choice"><input type="radio" name="team-mode" data-testid="team-mode-team" checked={mode === "team"} onChange={() => setMode("team")} /> Team</label>
                </fieldset>
              )}
              {notice !== undefined && <p class="hint" role="status">{notice}</p>}
              {teamOn && skipped.length > 0 && <p class="hint" role="status">Not taken from the preset "{preset}": {skipped.join(", ")}.</p>}
              {teamOn && <TeamPicker catalog={catalog} state={picker} onChange={setPicker} list={list} lead={meta?.lead} onModel={wantContainer ? undefined : openPicker} specialists={specialists} extras={chosen.map((t) => t.id)} onExtras={setExtras} />}
              {teamOn && wantContainer && <p class="hint">More specialists cannot join a team in a container.</p>}
              {!teamOn && !wantContainer && (
                <div class="mp-field">
                  <span class="mp-field-label" aria-hidden="true">Model</span>
                  <ModelButton testid="solo-model" label="pi" value={soloModel} usually={piDefault} isDefault={soloModel === undefined} list={list} onClick={(e) => openPicker("solo", e.currentTarget)} />
                </div>
              )}
              {wantContainer && <p class="hint" data-testid="team-container-models-hint">{CONTAINER_MODEL_TEXT}</p>}
              {choice.show && (
                <label class="container-choice" data-testid="new-container-row">
                  <input type="checkbox" data-testid="new-container" checked={wantContainer} aria-describedby={choice.text !== undefined ? "container-hint" : undefined} onChange={(e) => setContainer((e.target as HTMLInputElement).checked)} /> Run in a container
                </label>
              )}
              {choice.text !== undefined && <p class="hint container-hint" id="container-hint" data-testid="container-hint">{choice.text}</p>}
              <p id="new-hint" class="hint">{team ? "Opens one workspace in this directory, starts pi in it and then the team you picked." : "Opens one workspace in this directory and starts pi in it."}</p>
              {unusable.map(([slot, ref]) => <p key={slot} class="error" role="alert">Choose another model for {slotName(slot)}: {ref} cannot be used here.</p>)}
              {over > 0 && <p class="error" role="alert" data-testid="team-over">At most {TEAM_MEMBERS_MAX} workers in a team. Remove {over}.</p>}
              {(!up || unsent) && <p class="error" role="alert">Not connected: the request was not sent.</p>}
              <div class="dialog-actions">
                <button type="button" onClick={close}>Cancel</button>
                <button type="submit" class="primary" data-testid="new-session-submit" disabled={!up || (teamOn && !team)}>{team ? "Review team" : "Create session"}</button>
              </div>
            </form>
          </>
        ) : (
          <div id="new-status" class="dialog-body">
            <ol class="steps" aria-live="polite" data-testid="new-session-steps">
              {steps.map((s, i) => (
                <li key={s} data-state={ph === "done" ? "done" : ph === "failed" ? (i < Math.max(current, 0) ? "done" : "todo") : i < current ? "done" : i === current ? "active" : "todo"}>
                  {stepText(s as (typeof TEAM_STEPS)[number])}{s === "workspace" && entry?.path !== undefined && ph !== "failed" ? <> <code class="mono">{sanitizeLabel(entry.path, 1024)}</code></> : null}
                </li>
              ))}
              {submitted?.extras?.map((t) => (
                <li key={t.id} data-testid={`team-extra-step-${t.id}`} data-state={extraState(t.id)}>
                  adding <bdi>{t.role} ({t.name})</bdi>{extraState(t.id) === "failed" && ": not added"}
                </li>
              ))}
            </ol>
            {ph === "failed" && (
              resolved !== undefined ? (
                <>
                  <p role="alert">This directory resolves to <code class="mono">{sanitizeLabel(resolved, 1024)}</code>. Use that path?</p>
                  <div class="dialog-actions">
                    <button type="button" onClick={() => applyResolved(resolved)}>Use this path</button>
                    <button type="button" onClick={back}>Back</button>
                  </div>
                </>
              ) : (
                <>
                  <p class="error" role="alert">{(entry?.container === true ? (containerRefusalText(entry.why) ?? (entry.why === "model" ? CONTAINER_MODEL_TEXT : teamRefusalText(entry.why))) : teamRefusalText(entry?.why)) ?? codeText(entry?.code)}</p>
                  <div class="dialog-actions"><button type="button" onClick={back}>Back</button><button type="button" onClick={close}>Close</button></div>
                </>
              )
            )}
            {ph === "lost" && (
              <>
                <p class="error" role="alert">Connection lost. The session may still appear in the list.</p>
                <div class="dialog-actions"><button type="button" onClick={back}>Back</button><button type="button" onClick={close}>Close</button></div>
              </>
            )}
            {ph === "running" && <div class="dialog-actions"><button type="button" onClick={close}>Close (keeps running)</button></div>}
            {teamDone && (
              <div class="dialog-body" data-testid="team-result" role="status">
                {(outcome !== undefined ? teamResultText(outcome, retried.current).lines : ["The team start finished."]).map((l) => <p key={l}>{l}</p>)}
                {outcome?.extras !== undefined && <ExtrasResult results={outcome.extras} choices={submitted!.extras ?? []} offered={[...(offered?.builtins ?? []), ...(offered?.personal ?? [])].map((t) => t.id)} added={retried.current} onRetry={retry} />}
                <div class="dialog-actions">
                  <button type="button" data-testid="team-close" onClick={close}>Close</button>
                  <button type="button" class="primary" data-testid="team-open" onClick={() => { location.hash = (room ? roomHref : sessionHref)(submitted!.name); close(); }}>{room ? "Open the Team room" : "Open session"}</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
