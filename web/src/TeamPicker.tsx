// The Team section of the New session dialog (start-team spec): three questions, a suggestion with a reason per role, and one chip per catalogue role. The suggestion is a proposal: every
// available role stays tappable. Everything the catalogue says (key, model, lane) is rendered as TEXT NODES only; no markup, no style attribute. State lives in the dialog (memory only).
import { useState } from "preact/hooks";
import type { TeamRole } from "../../src/shared/team.ts";
import type { Job, Length, Touch } from "../../src/shared/teamsuggest.ts";
import { labelLines, modelLabel, pickedRoles, resetToSuggestion, rolesSummary, setAnswers, toggleRole, type PickerState } from "./team.ts";

const JOBS: [Job, string][] = [["new", "New project"], ["feature", "Add a feature"], ["fix", "Fix bugs"], ["cleanup", "Clean up"], ["review", "Review or research"]];
const TOUCHES: [Touch, string][] = [["backend", "Backend"], ["ui", "UI"], ["data", "Data"], ["security", "Security-sensitive"], ["deploy", "Deploy"]];
const LENGTHS: [Length, string][] = [["hours", "Hours"], ["days", "A day or two"], ["several", "Several days"]];

export function TeamPicker({ catalog, state, onChange }: { catalog: readonly TeamRole[]; state: PickerState; onChange(next: PickerState): void }) {
  const lines = labelLines(state, catalog);
  const [manual, setManual] = useState<boolean | undefined>(); // the owner's own open/close wins over the default (open once a role was touched): a re-render never snaps the fold shut
  const open = manual ?? state.touched;
  const reasons = new Map((state.suggestion?.picks ?? []).map((p) => [p.key, p.reason]));
  const toggleTouch = (t: Touch) => {
    const has = state.answers.touches.includes(t);
    onChange(setAnswers(state, { touches: has ? state.answers.touches.filter((x) => x !== t) : [...state.answers.touches, t] }, catalog));
  };
  return (
    <div class="team-picker" data-testid="team-picker">
      <fieldset class="team-group">
        <legend>What is the job?</legend>
        {JOBS.map(([id, text]) => (
          <label key={id} class="team-choice">
            <input type="radio" name="team-job" data-testid={`team-job-${id}`} checked={state.answers.job === id} onChange={() => onChange(setAnswers(state, { job: id }, catalog))} /> {text}
          </label>
        ))}
      </fieldset>
      <fieldset class="team-group">
        <legend>What does it touch?</legend>
        {TOUCHES.map(([id, text]) => (
          <label key={id} class="team-choice">
            <input type="checkbox" data-testid={`team-touch-${id}`} checked={state.answers.touches.includes(id)} onChange={() => toggleTouch(id)} /> {text}
          </label>
        ))}
      </fieldset>
      <fieldset class="team-group">
        <legend>How long?</legend>
        {LENGTHS.map(([id, text]) => (
          <label key={id} class="team-choice">
            <input type="radio" name="team-length" data-testid={`team-length-${id}`} checked={state.answers.length === id} onChange={() => onChange(setAnswers(state, { length: id }, catalog))} /> {text}
          </label>
        ))}
      </fieldset>
      <p class="team-label" data-testid="team-label" role="status">
        {lines.length === 0 ? "Answer the job and the length for a suggestion." : lines.map((l) => <span key={l} class="team-label-line">{l}</span>)}
      </p>
      <details class="team-roles-fold" data-testid="team-roles-fold" open={open} onToggle={(e) => setManual((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>{rolesSummary(pickedRoles(state, catalog))}</summary>
      <div class="team-roles" role="group" aria-label="Roles">
        {catalog.map((r) => {
          const on = state.selected.includes(r.key) && r.available;
          const why = on ? reasons.get(r.key) : undefined;
          return (
            <button
              key={r.key} type="button" class={`team-chip${r.available ? "" : " unavailable"}`} data-testid={`team-role-${r.key}`}
              aria-pressed={on ? "true" : "false"} disabled={!r.available} aria-disabled={r.available ? "false" : "true"}
              onClick={() => onChange(toggleRole(state, r.key, catalog))}
            >
              <span class="team-chip-head"><span class="team-chip-key">{r.key}</span> <span class="team-chip-model">{modelLabel(r.model)}</span></span>
              <span class="team-chip-lane">{r.lane}</span>
              {why !== undefined && <span class="team-chip-reason">{why}</span>}
              {!r.available && <span class="team-chip-reason">not available on this server</span>}
            </button>
          );
        })}
      </div>
      </details>
      <button type="button" class="team-reset" data-testid="team-reset" disabled={!state.touched} onClick={() => onChange(resetToSuggestion(state, catalog))}>Reset to suggestion</button>
    </div>
  );
}
