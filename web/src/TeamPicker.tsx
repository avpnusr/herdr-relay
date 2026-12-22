// The Team section of the New session dialog [lc51]: three preset buttons, one checkbox row per catalogue role with its own model menu, and the lead's model. A preset is a start, the owner
// then changes roles and models freely ("Custom"). Everything the catalogue says (key, lane, model ids) is rendered as TEXT NODES only; no markup, no style attribute. State lives in the dialog.
import type { TeamRole } from "../../src/shared/team.ts";
import { applyPreset, modelOptions, pickedRoles, PRESETS, presetOf, setModel, skippedByPreset, toggleRole, type Preset, type PickerState } from "./team.ts";
import { Avatar } from "./room/Avatar.tsx";
import { personaFor } from "./room/personas.ts";
import { roleLabel } from "./room/rolelabel.ts";
import type { Card } from "./room/roomview.ts";

const PRESET_LIST: readonly [Preset, string][] = [["small", "Small"], ["medium", "Medium"], ["full", "Full"]];

function avatarCard(role: string): Card {
  const persona = personaFor(role);
  return { paneId: "", session: "", persona, role: roleLabel(role), label: persona.name, state: "idle", cs: { variant: "idle", line: "available", bucket: "idle" } };
}

export interface TeamPickerProps {
  catalog: readonly TeamRole[];
  state: PickerState;
  onChange(next: PickerState): void;
  /** The allowed model ids; undefined or empty = an old server: no menus at all. */
  models?: readonly string[];
  /** The lead's default model; undefined = no lead menu. */
  lead?: string;
}

export function TeamPicker({ catalog, state, onChange, models, lead }: TeamPickerProps) {
  const list = models ?? [];
  const menus = models !== undefined && models.length > 0;
  const preset = presetOf(state, catalog);
  const picked = pickedRoles(state, catalog);
  const defs = { roles: catalog, lead };
  const options = (def: string | undefined) => modelOptions(def, list); // the default first, always an option, even off the list
  const chosen = (key: string, def: string | undefined): string | undefined => (Object.hasOwn(state.models, key) ? state.models[key] : def);
  const skipped = preset !== undefined ? skippedByPreset(preset, catalog).map(roleLabel) : [];
  const status = picked.length === 0 ? "Solo: no team picked." : preset === undefined ? `Custom: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.` : `${PRESET_LIST.find(([id]) => id === preset)![1]}: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.`;
  return (
    <div class="team-picker" data-testid="team-picker">
      <div class="team-presets" role="group" aria-label="Team size">
        {PRESET_LIST.map(([id, text]) => (
          <button
            key={id} type="button" class="team-preset" data-testid={`team-preset-${id}`} aria-pressed={preset === id ? "true" : "false"}
            onClick={() => onChange(applyPreset(id, catalog))}
          ><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard(PRESETS[id][0] ?? "lead")} size={24} /></span>{text}</button>
        ))}
      </div>
      <p class="team-status" data-testid="team-status" role="status">
        {status}{skipped.length > 0 && ` Not offered by this server: ${skipped.join(", ")}.`}
      </p>
      <div class="team-compose" data-testid="team-compose" role="group" aria-label="Team composition">
        <span class="team-compose-item"><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={24} /></span><span>Lead</span></span>
        {picked.map((key) => (
          <span key={key} class="team-compose-item">
            <span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard(key)} size={24} /></span>
            <span>{roleLabel(key)}</span>
          </span>
        ))}
      </div>
      <div class="team-roles" role="group" aria-label="Roles">
        {menus && lead !== undefined && (
          <div class="team-row team-row-lead">
            <span class="team-row-pick"><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={28} /></span><span class="team-row-name">Lead</span> <span class="team-row-lane">plans and coordinates the team</span></span>
            <select
              class="team-model" data-testid="team-model-lead" aria-label="Model for the lead" value={chosen("lead", lead)}
              onChange={(e) => onChange(setModel(state, "lead", (e.target as HTMLSelectElement).value, defs))}
            >
              {options(lead).map((m) => <option key={m} value={m}>{m}{m === lead ? " (default)" : ""}</option>)}
            </select>
          </div>
        )}
        {catalog.map((r) => {
          const on = state.selected.includes(r.key) && r.available;
          const def: string | undefined = r.model;
          return (
            <div key={r.key} class={`team-row${r.available ? "" : " unavailable"}`}>
              <label class="team-row-pick">
                <input type="checkbox" data-testid={`team-role-${r.key}`} checked={on} disabled={!r.available} onChange={() => onChange(toggleRole(state, r.key, catalog))} />
                <span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard(r.key)} size={28} /></span>
                <span class="team-row-text">
                  <span class="team-row-name">{roleLabel(r.key)}</span>
                  {roleLabel(r.key) !== r.key && <span class="team-row-key">{r.key}</span>}
                  <span class="team-row-lane">{r.lane}</span>
                  {!r.available && <span class="team-row-note">not available on this server</span>}
                </span>
              </label>
              {menus && (
                <select
                  class="team-model" data-testid={`team-model-${r.key}`} aria-label={`Model for ${roleLabel(r.key)}`} disabled={!on} value={chosen(r.key, def)}
                  onChange={(e) => onChange(setModel(state, r.key, (e.target as HTMLSelectElement).value, defs))}
                >
                  {options(def).map((m) => <option key={m} value={m}>{m}{m === def ? " (default)" : ""}</option>)}
                </select>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
