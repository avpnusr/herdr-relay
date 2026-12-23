// The Team section of the New session dialog [lc51]: three preset buttons, one checkbox row per catalogue role with its own model button, and the lead's model. A preset is a start, the owner
// then changes roles and models freely ("Custom"). Everything the catalogue says (key, lane, model ids) is rendered as TEXT NODES only; no markup, no style attribute. State lives in the dialog.
import { useState } from "preact/hooks";
import type { ModelList } from "../../src/shared/models.ts";
import type { TeamRole } from "../../src/shared/team.ts";
import { ModelButton } from "./ModelPicker.tsx";
import { refOf, startReason } from "./modelpicker.ts";
import { applyPreset, pickedRoles, PRESET_CARDS, presetMembers, presetOf, skippedByPreset, toggleRole, type PickerState } from "./team.ts";
import { Avatar } from "./room/Avatar.tsx";
import { roleLabel } from "./room/rolelabel.ts";
import { avatarCard, SavedPresets } from "./SavedPresets.tsx";
import { applySaved, type Applied } from "./teampresets.ts";
import "./presets.css";

export interface TeamPickerProps {
  catalog: readonly TeamRole[];
  state: PickerState;
  onChange(next: PickerState): void;
  /** pi's model list; undefined = not read (loading, failed). A saved preset is checked against it. */
  list?: ModelList;
  /** The lead's default model; undefined = no lead row. */
  lead?: string;
  /** Opens the host's picker for "lead", a role key or "all"; undefined = models cannot be chosen here (a container team). */
  onModel?(slot: string, from: EventTarget | null): void;
}

export function TeamPicker({ catalog, state, onChange, list, lead, onModel }: TeamPickerProps) {
  const menus = onModel !== undefined;
  const preset = presetOf(state, catalog);
  const [used, setUsed] = useState<(Applied & { name: string }) | undefined>(); // the saved preset applied last
  const picked = pickedRoles(state, catalog);
  const offered = { models: list?.models.filter((m) => startReason(list, m) === undefined).map(refOf), lead };
  const chosen = (key: string, def: string | undefined): string | undefined => (Object.hasOwn(state.models, key) ? state.models[key] : def);
  const skipped = preset !== undefined ? skippedByPreset(preset, catalog).map(roleLabel) : [];
  const lost = used?.skippedModels.filter((m) => picked.includes(m.key) || m.key === "lead").filter((m) => !Object.hasOwn(state.models, m.key)) ?? []; // once the owner picks another model it is no news
  const status = picked.length === 0 ? "Choose a team size to continue." : used?.state === state ? `Saved preset: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.` : preset === undefined ? `Custom: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.` : `${PRESET_CARDS.find((c) => c.id === preset)!.name}: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.`;
  return (
    <div class="team-picker" data-testid="team-picker">
      <div class="team-presets" role="group" aria-label="Team size">
        {PRESET_CARDS.map((c) => {
          const members = presetMembers(c.id, catalog);
          return (
            <button
              key={c.id} type="button" class="team-preset" data-testid={`team-preset-${c.id}`} aria-pressed={preset === c.id ? "true" : "false"}
              onClick={() => { setUsed(undefined); onChange(applyPreset(c.id, catalog)); }}
            >
              <span class="team-preset-mark" aria-hidden="true">✓</span>
              <span class="team-preset-av" aria-hidden="true"><Avatar card={avatarCard(c.face)} size={48} /></span>
              <span class="team-preset-name">{c.name}</span>
              <span class="team-preset-count">{members} {members === 1 ? "member" : "members"}</span>
              <span class="team-preset-use">{c.use}</span>
            </button>
          );
        })}
      </div>
      <p class="team-status" data-testid="team-status" role="status">
        {status}{skipped.length > 0 && ` Not offered by this server: ${skipped.join(", ")}.`}
      </p>
      {used !== undefined && (used.skippedRoles.length > 0 || lost.length > 0) && (
        <div data-testid="preset-skipped" role="status">
          {used.skippedRoles.length > 0 && <p class="preset-skipped">Skipped from <bdi>{used.name}</bdi>, not offered by this server: {used.skippedRoles.map(roleLabel).join(", ")}.</p>}
          {lost.map((m) => <p key={m.key} class="preset-skipped">{roleLabel(m.key)}: model {m.model} is not offered, the default is used.</p>)}
        </div>
      )}
      <SavedPresets catalog={catalog} state={state} menus={menus} onUse={(p) => { const a = applySaved(p, catalog, offered); setUsed({ ...a, name: p.name }); onChange(a.state); }} />
      <div class="team-compose" data-testid="team-compose" role="group" aria-label="Team composition">
        <span class="team-compose-item"><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={24} /></span><span>Lead</span></span>
        {picked.map((key) => (
          <span key={key} class="team-compose-item">
            <span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard(key)} size={24} /></span>
            <span>{roleLabel(key)}</span>
          </span>
        ))}
      </div>
      {menus && picked.length > 0 && (
        <button type="button" class="mp-all" data-testid="team-model-all" onClick={(e) => onModel("all", e.currentTarget)}>Use one model for all {picked.length + (lead !== undefined ? 1 : 0)}…</button>
      )}
      <div class="team-roles" role="group" aria-label="Roles">
        {menus && lead !== undefined && (
          <div class="team-row team-row-lead">
            <span class="team-row-pick"><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={28} /></span><span class="team-row-name">Lead</span> <span class="team-row-lane">plans and coordinates the team</span></span>
            <ModelButton testid="team-model-lead" label="the lead" value={chosen("lead", lead)} isDefault={chosen("lead", lead) === lead} list={list} onClick={(e) => onModel("lead", e.currentTarget)} />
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
                <ModelButton testid={`team-model-${r.key}`} label={roleLabel(r.key)} disabled={!on} value={chosen(r.key, def)} isDefault={chosen(r.key, def) === def} list={list} onClick={(e) => onModel(r.key, e.currentTarget)} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
