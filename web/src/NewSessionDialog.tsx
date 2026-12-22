// New session: name + start directory, then live progress (server -> workspace -> pi) until done or failed. The server keeps working if the
// dialog is closed; the sidebar's pending row and the list show the outcome.
import { useEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { containerChoice, containerFlag, CONTAINER_MODEL_TEXT, containerRefusalText, containersStatus, requestContainersStatus, teamContainerConfirmText } from "./containers.ts";
import { codeText, confirmPath, formProblems, phase, stepText, suggestName, teamRefusalText } from "./lifecycle.ts";
import { sessionHref } from "./route.ts";
import { connection, dismissProgress, finished, progress, requestTeamCatalog, teamCatalog, teamMeta, teamResult } from "./store.ts";
import { closeOnDone, confirmView, modelsView, pickedRoles, pickerInit, resendArgs, teamResultText, type PickerState } from "./team.ts";
import { TeamPicker } from "./TeamPicker.tsx";
import { useSignal } from "./useSignal.ts";

export interface NewSessionDialogProps {
  existing: string[];
  dirs: string[];
  /** False when nothing was sent (offline): the dialog stays on the form. `roles` = the owner's confirmed team (absent for Solo); `models` = only the deviations from the defaults (absent when none); `container` is the literal `true` only when the box was ticked and offered. */
  onSubmit(name: string, cwd: string, roles?: string[], container?: true, models?: Record<string, string>): boolean | void;
  onCancel(): void;
}

const STEPS = ["server", "workspace", "agent"] as const;
const TEAM_STEPS = ["server", "workspace", "agent", "team"] as const;

export function NewSessionDialog({ existing, dirs, onSubmit, onCancel }: NewSessionDialogProps) {
  const initialDir = dirs[0] ?? "";
  const [dir, setDir] = useState(initialDir);
  const [name, setName] = useState(() => (initialDir === "" ? "" : suggestName(initialDir, existing)));
  const [nameEdited, setNameEdited] = useState(false);
  const [submitted, setSubmitted] = useState<{ name: string; cwd: string; roles?: string[]; container?: true; models?: Record<string, string> } | undefined>();
  const catalog = useSignal(teamCatalog);
  const meta = useSignal(teamMeta);
  const cstatus = useSignal(containersStatus);
  const [container, setContainer] = useState(false);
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

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    first.current?.focus();
    requestTeamCatalog(); // the Team choice appears only when the server's script answered with a catalogue
    requestContainersStatus(); // the container choice appears only when the pre-flight passes
    return () => opener?.focus?.();
  }, []);

  const entry = submitted !== undefined ? prog.get(submitted.name) : undefined;
  const ph = phase(submitted !== undefined, entry, submitted !== undefined && done === submitted.name, up);
  useEffect(() => { // success: Solo opens the new session's tab and closes; a TEAM start stays open for its result panel
    if (ph === "done" && submitted !== undefined && closeOnDone(submitted.roles)) { location.hash = sessionHref(submitted.name); onCancel(); }
  }, [ph]);

  const teamOn = mode === "team" && Array.isArray(catalog);
  const roles = teamOn ? pickedRoles(picker, catalog) : []; // zero picked roles = Solo
  const team = roles.length > 0;
  const listed = teamOn && (meta?.models.length ?? 0) > 0; // an old server (no model list): no menus, no models on the wire
  const problems = formProblems(name, dir, existing, team);
  const choice = containerChoice(cstatus);
  const wantContainer = containerFlag(container, cstatus) === true; // the same rule Shell applies
  const { menus, models, hint } = modelsView(listed, wantContainer, team, picker, catalog ?? []); // a container team: no menus, no models
  const send = (n: string, d: string, r?: string[], c?: true, m?: Record<string, string>) => {
    if ((m !== undefined ? onSubmit(n, d, r, c === true ? true : undefined, m) : c === true ? onSubmit(n, d, r, true) : onSubmit(n, d, r)) === false) { setUnsent(true); setSubmitted(undefined); setConfirming(false); return; } // without the tick the call is today's, byte for byte
    setUnsent(false);
    setConfirming(false);
    setSubmitted({ name: n, cwd: d, ...(r !== undefined && r.length > 0 ? { roles: r } : {}), ...(c === true ? { container: true as const } : {}), ...(m !== undefined ? { models: m } : {}) });
  };
  const submit = (ev: Event) => {
    ev.preventDefault();
    if (!up) return;
    setShown(true);
    if (problems.name !== undefined || problems.dir !== undefined) return;
    if (team) setConfirming(true); // nothing is started before the owner confirms the count
    else send(name, dir, undefined, wantContainer ? true : undefined);
  };
  const close = () => { if (submitted !== undefined && (entry?.step === "failed" || ph === "done")) dismissProgress(submitted.name); onCancel(); };
  const applyResolved = (to: string) => { // the same request on the resolved path, roles kept; a problem there sends the owner back to the form
    const r = resendArgs(submitted!, to);
    dismissProgress(submitted!.name);
    setDir(to);
    if (!r.ok) { setSubmitted(undefined); setShown(true); return; }
    send(r.name, r.cwd, r.roles, submitted!.container, r.models);
  };
  const back = () => { if (submitted !== undefined) dismissProgress(submitted.name); setSubmitted(undefined); };
  const resolved = submitted !== undefined ? confirmPath(entry, submitted.cwd) : undefined;
  const onDir = (v: string) => { setDir(v); if (!nameEdited) setName(v === "" ? "" : suggestName(v, existing)); };
  const steps: readonly string[] = submitted?.roles !== undefined ? TEAM_STEPS : STEPS;
  const current = entry !== undefined && entry.step !== "failed" ? steps.indexOf(entry.step) : -1;
  const view = confirming && team ? confirmView(roles, models, catalog ?? [], listed ? meta?.lead : undefined) : undefined;
  const teamDone = ph === "done" && submitted !== undefined && !closeOnDone(submitted.roles);

  return (
    <div class="backdrop" onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") close(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-title" aria-describedby={ph === "form" ? "new-hint" : "new-status"} data-testid="new-session-dialog">
        <h2 id="new-title">New session</h2>
        {ph === "form" && view !== undefined ? (
          <div class="dialog-body" data-testid="team-confirm">
            <p role="alert">{view.text}</p>
            {team && wantContainer && confirming && <p data-testid="team-container-confirm">{teamContainerConfirmText(view.agents)}</p>}
            <ul class="team-lines" data-testid="team-confirm-lines">{view.lines.map((l) => <li key={l}>{l}</li>)}</ul>
            <div class="dialog-actions">
              <button type="button" data-testid="team-confirm-back" onClick={() => setConfirming(false)}>Back</button>
              <button type="button" class="primary" data-testid="team-confirm-start" disabled={!up} onClick={() => send(name, dir, roles, wantContainer ? true : undefined, models)}>Start {view.agents} agents</button>
            </div>
          </div>
        ) : ph === "form" ? (
          <form onSubmit={submit} noValidate>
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
            {teamOn && <TeamPicker catalog={catalog} state={picker} onChange={setPicker} models={menus ? meta!.models : undefined} lead={menus ? meta!.lead : undefined} />}
            {hint && <p class="hint" data-testid="team-container-models-hint">{CONTAINER_MODEL_TEXT}</p>}
            {choice.show && (
              <label class="container-choice" data-testid="new-container-row">
                <input type="checkbox" data-testid="new-container" checked={wantContainer} aria-describedby={choice.text !== undefined ? "container-hint" : undefined} onChange={(e) => setContainer((e.target as HTMLInputElement).checked)} /> Run in a container
              </label>
            )}
            {choice.text !== undefined && <p class="hint container-hint" id="container-hint" data-testid="container-hint">{choice.text}</p>}
            <p id="new-hint" class="hint">{team ? "Opens one workspace in this directory, starts pi in it and then the team you picked." : "Opens one workspace in this directory and starts pi in it."}</p>
            {(!up || unsent) && <p class="error" role="alert">Not connected: the request was not sent.</p>}
            <div class="dialog-actions">
              <button type="button" onClick={close}>Cancel</button>
              <button type="submit" class="primary" data-testid="new-session-submit" disabled={!up}>{team ? "Review team" : "Create session"}</button>
            </div>
          </form>
        ) : (
          <div id="new-status" class="dialog-body">
            <ol class="steps" aria-live="polite" data-testid="new-session-steps">
              {steps.map((s, i) => (
                <li key={s} data-state={ph === "done" ? "done" : ph === "failed" ? (i < Math.max(current, 0) ? "done" : "todo") : i < current ? "done" : i === current ? "active" : "todo"}>
                  {stepText(s as (typeof TEAM_STEPS)[number])}{s === "workspace" && entry?.path !== undefined && ph !== "failed" ? <> <code class="mono">{sanitizeLabel(entry.path, 1024)}</code></> : null}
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
              <div data-testid="team-result" role="status">
                {(result !== undefined && result.name === submitted!.name ? teamResultText(result.result).lines : ["The team start finished."]).map((l) => <p key={l}>{l}</p>)}
                <div class="dialog-actions">
                  <button type="button" data-testid="team-close" onClick={close}>Close</button>
                  <button type="button" class="primary" data-testid="team-open" onClick={() => { location.hash = sessionHref(submitted!.name); close(); }}>Open session</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
