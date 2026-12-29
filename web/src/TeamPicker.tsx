// The Team section of the New session dialog [lc51]: three preset buttons, one checkbox row per catalogue role with its own model button, and the lead's model. A preset is a start, the owner
// then changes roles and models freely ("Custom"). Everything the catalogue says (key, lane, model ids) is rendered as TEXT NODES only; no markup, no style attribute. State lives in the dialog.
import { useState } from "preact/hooks";
import type { ModelList } from "../../src/shared/models.ts";
import { TEAM_MEMBERS_MAX, type TeamRole } from "../../src/shared/team.ts";
import type { TemplateChoice } from "./memberadd.ts";
import { avatarUrl } from "./room/personas.ts";
import { MoreSpecialists } from "./TeamExtras.tsx";
import { ModelButton } from "./ModelPicker.tsx";
import type { EffectiveModel } from "../../src/shared/launchmodels.ts";
import { applyPreset, isMix, pickedRoles, PRESET_CARDS, presetMembers, presetOf, problemText, skippedByPreset, sourceText, toggleMix, toggleRole, type PickerState } from "./team.ts";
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
  /** Said under a row (role key or "lead"): why it does not have its standard model. */
  note?(slot: string): string | undefined;
  /** [lc130] Once a default is chosen: what each slot would start with, for the lead and every role that could be picked. Absent = the role table, as before. */
  effective?: ReadonlyMap<string, EffectiveModel> | undefined;
  /** [lc94-p13w] "More specialists"; undefined = not offered here (a container team). `extras` = the chosen ids, in the order chosen. */
  specialists?: readonly TemplateChoice[];
  extras?: readonly string[];
  onExtras?(ids: string[]): void;
}

export function TeamPicker({ catalog, state, onChange, list, lead, onModel, note, effective, specialists, extras = [], onExtras }: TeamPickerProps) {
  const menus = onModel !== undefined;
  const [used, setUsed] = useState<(Applied & { name: string }) | undefined>(); // the saved preset applied last
  const picked = pickedRoles(state, catalog);
  const mix = effective !== undefined && isMix(effective, picked, catalog, lead);
  const preset = presetOf(mix ? { ...state, models: {} } : state, catalog);
  const own = (key: string): boolean => Object.hasOwn(state.models, key);
  const chosen = (key: string, def: string | undefined): string | undefined => (effective !== undefined ? effective.get(key)?.ref : own(key) ? state.models[key] : def);
  const usual = (key: string, def: string | undefined): boolean => (effective !== undefined ? !own(key) : chosen(key, def) === def);
  /** Under a row: where its model comes from, or why it cannot start. */
  const said = (key: string): string | undefined => {
    const told = note?.(key);
    const e = effective?.get(key);
    if (told !== undefined) return told;
    if (e !== undefined) return e.problem !== undefined && e.problem !== "not_checked" ? problemText(e, list !== undefined) : sourceText(e, mix);
    return own(key) && state.saved?.[key] === state.models[key] ? "from the saved preset" : undefined;
  };
  const skipped = preset !== undefined ? skippedByPreset(preset, catalog).map(roleLabel) : [];
  const lost = used?.skippedModels.filter((m) => !own(m.key)) ?? []; // a lead model on a server that names no lead
  const chosenExtras = extras.flatMap((id) => specialists?.find((t) => t.id === id) ?? []);
  const only = picked.length === 0 && chosenExtras.length > 0; // specialists only
  const plain = only && effective === undefined; // the lead is then a plain pi: no model to choose
  const all = picked.length + chosenExtras.length + (lead !== undefined && (picked.length > 0 || (effective !== undefined && chosenExtras.length > 0)) ? 1 : 0); // what "one model for all" sets
  const size = only ? `Specialists only: ${chosenExtras.length}.` : picked.length === 0 ? "Choose a team size to continue." : used?.state === state ? `Saved preset: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.` : preset === undefined ? `Custom: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.` : `${PRESET_CARDS.find((c) => c.id === preset)!.name}: ${picked.length} ${picked.length === 1 ? "worker" : "workers"}.`;
  const status = only || picked.length === 0 || chosenExtras.length === 0 ? size : `${size} Plus ${chosenExtras.length} more ${chosenExtras.length === 1 ? "specialist" : "specialists"}.`;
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
        {menus && effective !== undefined && (
          <button type="button" class="team-preset" data-testid="team-preset-mix" aria-pressed={mix ? "true" : "false"} disabled={picked.length === 0} onClick={() => onChange(toggleMix(state, catalog, lead))}>
            <span class="team-preset-mark" aria-hidden="true">✓</span>
            <span class="team-preset-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={48} /></span>
            <span class="team-preset-name">Built-in mix</span>
            <span class="team-preset-use">{picked.length === 0 ? "Choose a team size first." : "Each role gets its own standard model."}</span>
          </button>
        )}
      </div>
      <p class="team-status" data-testid="team-status" role="status">
        {status}{skipped.length > 0 && ` Not offered by this server: ${skipped.join(", ")}.`}
      </p>
      {used !== undefined && (used.skippedRoles.length > 0 || lost.length > 0) && (
        <div data-testid="preset-skipped" role="status">
          {used.skippedRoles.length > 0 && <p class="preset-skipped">Skipped from <bdi>{used.name}</bdi>, not offered by this server: {used.skippedRoles.map(roleLabel).join(", ")}.</p>}
          {lost.map((m) => <p key={m.key} class="preset-skipped">{roleLabel(m.key)}: model {m.model} is not used here.</p>)}
        </div>
      )}
      <SavedPresets catalog={catalog} state={state} menus={menus} onUse={(p) => { const a = applySaved(p, catalog, { lead }); setUsed({ ...a, name: p.name }); onChange(a.state); }} />
      <div class="team-compose" data-testid="team-compose" role="group" aria-label="Team composition">
        <span class="team-compose-item"><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={24} /></span><span>Lead</span></span>
        {picked.map((key) => (
          <span key={key} class="team-compose-item">
            <span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard(key)} size={24} /></span>
            <span>{roleLabel(key)}</span>
          </span>
        ))}
        {chosenExtras.map((t) => (
          <span key={t.id} class="team-compose-item">
            <span class="team-row-av" aria-hidden="true"><img src={avatarUrl({ file: t.avatar })} alt="" width={24} height={24} /></span>
            <span dir="auto">{t.role}</span>
          </span>
        ))}
      </div>
      {menus && all > 0 && (
        <button type="button" class="mp-all" data-testid="team-model-all" onClick={(e) => onModel("all", e.currentTarget)}>{all === 1 ? "Choose the specialist's model…" : `Use one model for all ${all}…`}</button>
      )}
      <div class="team-roles" role="group" aria-label="Roles">
        {menus && lead !== undefined && (
          <div class="team-row team-row-lead">
            <span class="team-row-pick"><span class="team-row-av" aria-hidden="true"><Avatar card={avatarCard("lead")} size={28} /></span><span class="team-row-name">Lead</span> <span class="team-row-lane">{plain ? "starts with pi's default model" : "plans and coordinates the team"}</span>{!plain && said("lead") !== undefined && <span class="team-row-note">{said("lead")}</span>}</span>
            <ModelButton testid="team-model-lead" label="the lead" disabled={plain} value={plain ? undefined : chosen("lead", lead)} isDefault={plain || usual("lead", lead)} list={list} onClick={(e) => onModel("lead", e.currentTarget)} />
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
                  {on && said(r.key) !== undefined && <span class="team-row-note">{said(r.key)}</span>}
                </span>
              </label>
              {menus && (
                <ModelButton testid={`team-model-${r.key}`} label={roleLabel(r.key)} disabled={!on} value={chosen(r.key, def)} isDefault={usual(r.key, def)} list={list} onClick={(e) => onModel(r.key, e.currentTarget)} />
              )}
            </div>
          );
        })}
      </div>
      {specialists !== undefined && <MoreSpecialists list={specialists} chosen={chosenExtras.map((t) => t.id)} room={TEAM_MEMBERS_MAX - picked.length} model={state.extraModel} onChange={(ids) => onExtras?.(ids)} />}
    </div>
  );
}
