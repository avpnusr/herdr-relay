// New session: name + start directory, then live progress (server -> workspace -> pi) until done or failed. The server keeps working if the
// dialog is closed; the sidebar's pending row and the list show the outcome.
import { useEffect, useRef, useState } from "preact/hooks";
import { containerTeamRefused, type EffectiveModel } from "../../src/shared/launchmodels.ts";
import type { ModelRow } from "../../src/shared/models.ts";
import { TEAM_MEMBERS_MAX } from "../../src/shared/team.ts";
import { adding, addShown, openTemplate, usedFaces, type TemplateChoice } from "./memberadd.ts";
import { members, requestMembers } from "./members.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { containerChoice, containerFlag, CONTAINER_MODEL_TEXT, containerRefusalText, containersStatus, requestContainersStatus, teamContainerConfirmText } from "./containers.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { codeText, confirmPath, formProblems, phase, stepText, suggestName, teamRefusalText } from "./lifecycle.ts";
import { ModelButton, ModelPicker } from "./ModelPicker.tsx";
import { refOf, splitRef, startReason } from "./modelpicker.ts";
import { roomHref, sessionHref } from "./route.ts";
import { connection, dismissProgress, finished, launched, modelsState, progress, requestModels, requestTeamCatalog, send as sendMessage, sessions, teamCatalog, teamMeta, teamResult } from "./store.ts";
import { applyPreset, blocks, closeOnDone, confirmView, extraChoices, loadLines, modelsToSend, pickedRoles, pickerInit, planWire, problemText, resendArgs, resultModels, rowPlan, SAMPLE_TASK, setModel, setModelForAll, soloPlan, teamPlan, teamResultText, unlistedStandard, type PickerState } from "./team.ts";
import { ExtrasResult } from "./TeamExtras.tsx";
import { roleLabel } from "./room/rolelabel.ts";
import { TeamPicker } from "./TeamPicker.tsx";
import { firstSolo } from "./firstsolo.ts";
import { applySaved, modelDefault, presets } from "./teampresets.ts";
import { requestTemplates, templates } from "./templatestate.ts";
import { useSignal } from "./useSignal.ts";

export interface NewSessionDialogProps {
  existing: string[];
  dirs: string[];
  /** False when nothing was sent (offline): the dialog stays on the form. `roles` = the owner's confirmed team (absent for Solo); `models` = only the deviations from the defaults (absent when none); `container` is the literal `true` only when the box was ticked and offered; `model` is a Solo session's chosen model (absent for pi's default); `extras` = the template ids of "More specialists" (absent when none; `roles` may then be empty); `extraModel` = one model for all of them (absent for their own), or once a default is chosen [lc130] the exact ref of each. */
  onSubmit(name: string, cwd: string, roles?: string[], container?: true, models?: Record<string, string>, model?: string, extras?: string[], extraModel?: string | Record<string, string>): boolean | void;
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
  const [submitted, setSubmitted] = useState<{ name: string; cwd: string; roles?: string[]; container?: true; models?: Record<string, string>; model?: string; extras?: TemplateChoice[]; extraModel?: string | Record<string, string> } | undefined>();
  const catalog = useSignal(teamCatalog);
  const meta = useSignal(teamMeta);
  const mlist = useSignal(modelsState);
  const [soloModel, setSoloModel] = useState<string | undefined>(); // undefined = pi's default, no flag on the wire
  const [picking, setPicking] = useState<string | undefined>(); // the slot the picker view is open for: "solo", "all", "lead" or a role key
  const pickedFrom = useRef<HTMLElement | null>(null); // the button that opened it: focus goes back there
  const cstatus = useSignal(containersStatus);
  const [container, setContainer] = useState(preContainer === true);
  const result = useSignal(teamResult);
  const solos = useSignal(launched);
  const def = useSignal(modelDefault);
  const [stopping, setStopping] = useState(false); // the typed confirmation of "Stop" after a wrong model
  const [copied, setCopied] = useState("");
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
    const got = applySaved(p, catalog, { lead: meta?.lead });
    setPicker(got.state);
    setSkipped([...got.skippedRoles.map((k) => `the role ${roleLabel(k)}`), ...got.skippedModels.map((m) => `the model ${m.model} for ${roleLabel(m.key)}`)]);
    setMode("team");
  }, [catalog, stored, meta]);

  const entry = submitted !== undefined ? prog.get(submitted.name) : undefined;
  const ph = phase(submitted !== undefined, entry, submitted !== undefined && done === submitted.name, up);
  /** A Solo start whose model is not the one asked for, or not confirmed, keeps the dialog open to say so. */
  const soloRows = (name: string) => (launched.get()?.name === name && launched.get()!.models.some((m) => m.state !== "same") ? launched.get()!.models : undefined);
  useEffect(() => { // success: Solo opens the new session's tab and closes; a TEAM start stays open for its result panel
    if (ph !== "done" || submitted === undefined || !closeOnDone(submitted.roles, submitted.extras)) return;
    // [lc130-u3b] nothing else here but herdr's unused `default`: the new session's room offers the sample task
    if (sessions.get().every((x) => x.name === submitted.name || (x.default === true && x.state !== "running"))) firstSolo.set(submitted.name);
    if (soloRows(submitted.name) === undefined) { location.hash = sessionHref(submitted.name); onCancel(); }
  }, [ph, solos]);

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
  const list = mlist?.list;
  const piDefault = list?.default !== undefined ? refOf(list.default) : undefined;
  // [lc130] what will start, from the one resolver; once a default is chosen exactly these refs are sent
  const explicit = def.mode !== "unset";
  const ctx = { def, list, stale: mlist?.stale, container: wantContainer };
  const plan = teamOn && !wantContainer ? teamPlan(ctx, picker, catalog, meta?.lead, chosen) : undefined;
  const alone = teamOn ? undefined : soloPlan(ctx, wantContainer ? undefined : soloModel);
  const wire = explicit && plan !== undefined ? planWire(plan) : undefined;
  const teamModels = wire !== undefined ? (team ? wire.models : undefined) : models;
  const extraModel = chosen.length === 0 ? undefined : wire !== undefined ? wire.extraModels : picker.extraModel;
  const solo = !wantContainer && (alone?.source === "choice" || alone?.source === "relay") ? alone.ref : undefined;
  const everyone = explicit && teamOn && !wantContainer ? rowPlan(ctx, picker, catalog, meta?.lead) : undefined; // the rows' models, picked or not
  const unchosen = explicit && teamOn ? rowPlan(ctx, pickerInit(), catalog, meta?.lead) : undefined; // what "Use the default" would give
  const all = roles.length + chosen.length + (meta?.lead !== undefined && (roles.length > 0 || (explicit && chosen.length > 0)) ? 1 : 0); // what "one model for all" sets
  const refused = containerTeamRefused(def) && wantContainer && team;
  const blocked: { slot: string; who: string; e: EffectiveModel }[] = [
    ...[...(plan?.team ?? [])].filter(([, e]) => blocks(e, def)).map(([slot, e]) => ({ slot, who: slotName(slot), e })),
    ...[...(plan?.extras ?? [])].filter(([, e]) => blocks(e, def)).map(([id, e]) => ({ slot: "extra", who: chosen.find((t) => t.id === id)!.role, e })),
    ...(alone !== undefined && !wantContainer && blocks(alone, def, def.mode === "model") ? [{ slot: "solo", who: "pi", e: alone }] : []),
  ];
  function slotName(slot: string): string { return slot === "solo" ? "pi" : slot === "lead" ? "the lead" : slot === "all" ? (all === 1 ? "the specialist" : `all ${all} agents`) : slot === "extra" ? "the specialists" : roleLabel(slot); }
  const every = chosen.length > 1 ? " for all specialists" : ""; // they share one slot: a choice there replaces each one's own [lc130-u2d]
  const slotDefault = (slot: string): string | undefined => {
    if (slot === "solo") return def.mode === "model" ? def.ref : piDefault;
    if (explicit) return unchosen?.get(slot)?.ref;
    return slot === "lead" ? meta?.lead : catalog?.find((r) => r.key === slot)?.model;
  };
  const slotValue = (slot: string): string | undefined => {
    if (slot === "solo") return soloModel ?? slotDefault(slot);
    if (slot === "extra") return picker.extraModel;
    if (explicit) return everyone?.get(slot)?.ref;
    return Object.hasOwn(picker.models, slot) ? picker.models[slot] : slotDefault(slot);
  };
  /** Someone who chose a default is a new install: their first team starts at Pair. */
  const toTeam = () => { setMode("team"); if (explicit && picker.selected.length === 0 && extras.length === 0 && Array.isArray(catalog)) setPicker(applyPreset("pair", catalog)); };
  const openPicker = (slot: string, from: EventTarget | null) => { pickedFrom.current = from as HTMLElement | null; setPicking(slot); };
  const closePicker = () => setPicking(undefined);
  const pick = (m: ModelRow) => {
    const ref = refOf(m);
    if (picking === "solo") setSoloModel(ref); // sent even when it equals the reported default: only "Use the default" sends none
    else if (picking === "extra") setPicker({ ...picker, extraModel: ref });
    else {
      const defaults = { roles: catalog ?? [], lead: meta?.lead, explicit };
      setPicker(picking === "all" ? setModelForAll(picker, ref, defaults, chosen.length > 0) : setModel(picker, picking!, ref, defaults));
    }
    closePicker();
  };
  const clear = (slot: string) => {
    if (slot === "solo") setSoloModel(undefined);
    else if (slot === "all") setPicker({ selected: picker.selected, models: {} });
    else if (slot === "extra") { const { extraModel: _old, ...rest } = picker; setPicker(rest); }
    else setPicker({ ...picker, models: Object.fromEntries(Object.entries(picker.models).filter(([key]) => key !== slot)) });
  };
  const useDefault = () => { clear(picking!); closePicker(); };
  const send = (n: string, d: string, r?: string[], c?: true, m?: Record<string, string>, one?: string, x?: TemplateChoice[], xm?: string | Record<string, string>) => {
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
    if (problems.name !== undefined || problems.dir !== undefined || blocked.length > 0 || refused || over > 0) return;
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
  const view = confirming && team ? confirmView(roles, teamModels, catalog ?? [], meta?.lead, chosen, explicit ? undefined : picker.extraModel, explicit ? plan : undefined) : undefined;
  const load = view !== undefined ? loadLines(view.agents, plan !== undefined ? [...plan.team.values(), ...plan.extras.values()].flatMap((e) => e.ref ?? []) : []) : [];
  // [lc130-u2c] under `unset` nothing blocks a standard model pi does not list: the owner is told before Start
  const unlisted = view !== undefined && plan !== undefined ? unlistedStandard(ctx, plan, chosen) : [];
  const warn = unlisted !== undefined && unlisted.length > 0;
  const agentName = (key: string): string => { const t = chosen.find((c) => c.id === key); return t !== undefined ? `${t.role} (${t.name})` : key === "lead" ? "Lead" : roleLabel(key); };
  const oneModel = () => { // the button is gone with this screen: after the picker the focus goes to the form's submit button
    setConfirming(false);
    openPicker("all", null);
    pickedFrom.current = { focus: () => document.querySelector<HTMLElement>('[data-testid="new-session-submit"]')?.focus() } as HTMLElement;
  };
  const soloCheck = ph === "done" && submitted !== undefined && closeOnDone(submitted.roles, submitted.extras) ? soloRows(submitted.name) : undefined;
  const teamDone = ph === "done" && submitted !== undefined && (!closeOnDone(submitted.roles, submitted.extras) || soloCheck !== undefined);
  const outcome = submitted !== undefined && result?.name === submitted.name ? result.result : undefined;
  const checks = teamDone ? resultModels(outcome?.models ?? soloCheck ?? [], [...(offered?.builtins ?? []), ...(offered?.personal ?? [])], submitted?.roles) : [];
  const wrong = checks.some((c) => c.state === "different");
  const copy = async () => { // no clipboard on plain http: the access throws, and the text is selectable
    try { await navigator.clipboard.writeText(SAMPLE_TASK); setCopied("Copied"); } catch { setCopied("Copy failed: select the text and copy it"); }
  };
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
    const one = submitted!.extraModel; // [lc94-p23] the model the start used, not the template's own
    const xm = typeof one === "object" ? one[id] : one;
    if (t !== undefined) openTemplate(submitted!.name, t, usedFaces(teams.get(submitted!.name)), xm);
  };

  return (
    <>
    <div class="backdrop" onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") { if (picking !== undefined) closePicker(); else close(); } }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-title" aria-describedby={ph === "form" ? "new-hint" : "new-status"} data-testid="new-session-dialog">
        <h2 id="new-title">{ph === "form" && picking !== undefined ? `Model for ${slotName(picking)}` : "New session"}</h2>
        {ph === "form" && view !== undefined ? (
          <div class="dialog-body" data-testid="team-confirm">
            <p role="alert">{view.text}</p>
            {team && wantContainer && confirming && <p data-testid="team-container-confirm">{teamContainerConfirmText(view.agents)}</p>}
            <ul class="team-lines" data-testid="team-confirm-lines">{view.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            <ul class="team-load hint" data-testid="team-load">{load.map((l) => <li key={l}>{l}</li>)}</ul>
            {warn && <p role="alert" data-testid="team-unlisted">Pi does not list these standard models now: {unlisted.map((u) => `${agentName(u.key)} (${u.ref})`).join(", ")}. These agents may not start or may not answer. Pi will not use another provider for them.</p>}
            {unlisted === undefined && <p class="hint" data-testid="team-unchecked">Pi's model list could not be read: the standard models were not checked.</p>}
            {warn && <div class="dialog-actions"><button type="button" class="primary" data-testid="team-one-model" onClick={oneModel}>Choose one model for all</button></div>}
            <div class="dialog-actions">
              <button type="button" data-testid="team-confirm-back" onClick={() => setConfirming(false)}>Back</button>
              <button type="button" class={warn ? undefined : "primary"} data-testid="team-confirm-start" disabled={!up} onClick={() => send(name, dir, roles, wantContainer ? true : undefined, teamModels, undefined, chosen, extraModel)}>{warn ? "Start anyway" : `Start ${view.agents} agents`}</button>
            </div>
          </div>
        ) : ph === "form" ? (
          <>
            {picking !== undefined && (
              <div class="dialog-body">
                <ModelPicker list={list} state={mlist} current={splitRef(picking === "all" ? undefined : slotValue(picking))} default={splitRef(picking === "all" || picking === "extra" ? undefined : slotDefault(picking))} blocked={startReason} onPick={pick} onClose={closePicker} />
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
                  <label class="team-choice"><input type="radio" name="team-mode" data-testid="team-mode-team" checked={mode === "team"} onChange={toTeam} /> Team</label>
                </fieldset>
              )}
              {notice !== undefined && <p class="hint" role="status">{notice}</p>}
              {teamOn && skipped.length > 0 && <p class="hint" role="status">Not taken from the preset "{preset}": {skipped.join(", ")}.</p>}
              {teamOn && <TeamPicker catalog={catalog} state={picker} onChange={setPicker} list={list} lead={meta?.lead} effective={everyone} onModel={wantContainer ? undefined : openPicker} specialists={specialists} extras={chosen.map((t) => t.id)} onExtras={setExtras} />}
              {teamOn && wantContainer && <p class="hint">More specialists cannot join a team in a container.</p>}
              {!teamOn && !wantContainer && (
                <div class="mp-field">
                  <span class="mp-field-label" aria-hidden="true">Model</span>
                  <ModelButton testid="solo-model" label="pi" value={soloModel ?? (def.mode === "model" ? def.ref : undefined)} usually={piDefault} isDefault={soloModel === undefined} list={list} onClick={(e) => openPicker("solo", e.currentTarget)} />
                </div>
              )}
              {!teamOn && !wantContainer && explicit && soloModel === undefined && (
                <p class="hint" data-testid="solo-source">{def.mode === "model" ? "Relay default." : `Pi's default on this computer. Pi decides at start${alone?.ref !== undefined ? `; expected ${alone.ref}` : ""}.`}</p>
              )}
              {!teamOn && wantContainer && explicit && <p class="hint">Pi's default inside the container is used.</p>}
              {!teamOn && wantContainer && <p class="hint" data-testid="solo-container-logins">Only the Ollama Cloud key and the Claude Code token go into a container. Another model you chose, such as your default, will not work there.</p>}
              {wantContainer && <p class="hint" data-testid="container-allow">A container reaches only the hosts on its allow list (<code>containers.allow</code>). If the model does not answer, look at that list.</p>}
              {wantContainer && <p class="hint" data-testid="team-container-models-hint">{CONTAINER_MODEL_TEXT}</p>}
              {choice.show && (
                <label class="container-choice" data-testid="new-container-row">
                  <input type="checkbox" data-testid="new-container" checked={wantContainer} aria-describedby={choice.text !== undefined ? "container-hint" : undefined} onChange={(e) => setContainer((e.target as HTMLInputElement).checked)} /> Run in a container
                </label>
              )}
              {choice.text !== undefined && <p class="hint container-hint" id="container-hint" data-testid="container-hint">{choice.text}</p>}
              <p id="new-hint" class="hint">{team ? "Opens one workspace in this directory, starts pi in it and then the team you picked." : "Opens one workspace in this directory and starts pi in it."}</p>
              {blocked.map(({ slot, who, e }) => (
                <div key={who} class="team-blocked" data-testid="model-blocked">
                  <p class="error" role="alert">Choose another model for {who}: {problemText(e, list !== undefined)}</p>
                  {list !== undefined && !wantContainer && <button type="button" data-testid={`model-choose-${slot}`} onClick={(ev) => openPicker(slot, ev.currentTarget)}>Choose another{slot === "extra" ? every : ""}</button>}
                  {(e.source === "choice" || e.source === "preset") && <button type="button" data-testid={`model-reset-${slot}`} onClick={() => clear(slot)}>Use the default{slot === "extra" ? every : ""}</button>}
                </div>
              ))}
              {refused && <p class="error" role="alert" data-testid="team-container-refused">A team in a container cannot use your default model yet. Run it on this machine, or choose "Keep the current model mix" in Settings, Providers &amp; models.</p>}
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
                {(outcome !== undefined ? teamResultText(outcome, retried.current).lines : [soloCheck !== undefined ? "The session started." : "The team start finished."]).map((l) => <p key={l}>{l}</p>)}
                {checks.length > 0 && <ul class="team-lines" data-testid="team-models">{checks.map((c) => <li key={c.key} data-state={c.state} class={c.state === "different" ? "error" : undefined}>{c.text}</li>)}</ul>}
                {wrong && (
                  <div class="team-wrong">
                    <p class="hint">To set the model, open the Team room, tap the agent and choose its model. To start over, stop the session.</p>
                    <div class="dialog-actions">
                      <button type="button" data-testid="team-set-model" onClick={() => { location.hash = roomHref(submitted!.name); close(); }}>Set the model</button>
                      <button type="button" class="danger" data-testid="team-stop" onClick={() => setStopping(true)}>Stop</button>
                    </div>
                  </div>
                )}
                {(outcome?.started ?? 0) > 0 && (
                  <div class="team-sample" data-testid="team-sample">
                    <p>A first task to try. Copy it, check it, and send it to the lead yourself:</p>
                    <p class="team-sample-text">{SAMPLE_TASK}</p>
                    <button type="button" data-testid="team-sample-copy" onClick={copy}>Copy the task</button> <span role="status">{copied}</span>
                    <p class="hint">The report appears under Deliverables. To ask for a revision, open it there and use Request changes.</p>
                  </div>
                )}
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
    {stopping && submitted !== undefined && (
      <ConfirmDialog
        title="Stop session?" body={`Stopping ends every agent in ${submitted.name}. Type the session name to confirm.`} confirmLabel="Stop session" name={submitted.name} danger
        onConfirm={(typedName) => { if (sendMessage({ t: "session.stop", name: submitted.name, typedName })) { setStopping(false); close(); } }}
        onCancel={() => setStopping(false)}
      />
    )}
    </>
  );
}
