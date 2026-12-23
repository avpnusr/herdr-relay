// [lc85 E2] The saved presets of the Team picker: use, save, rename, duplicate, delete. It sits inside the New session <form>, so every button is type="button" and Enter or
// Escape in a name field stay here. Preset names are the owner's text: text nodes only.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TeamRole } from "../../src/shared/team.ts";
import type { TeamPreset } from "../../src/shared/teampresets.ts";
import { Avatar } from "./room/Avatar.tsx";
import { personaFor } from "./room/personas.ts";
import { roleLabel } from "./room/rolelabel.ts";
import type { Card } from "./room/roomview.ts";
import { duplicated, presetFrom, presetNameProblem, presets, presetStatus, removed, renamed, saved, savePresets } from "./teampresets.ts";
import type { PickerState } from "./team.ts";
import { useSignal } from "./useSignal.ts";

export function avatarCard(role: string): Card {
  const persona = personaFor(role);
  return { paneId: "", session: "", persona, role: roleLabel(role), label: persona.name, state: "idle", cs: { variant: "idle", line: "available", bucket: "idle" } };
}

type Manage = { name: string; mode: "menu" | "rename" | "delete"; draft: string } | undefined;

/** Back to the button that opened the actions: the pressed one is about to go, and Escape must keep reaching the dialog. */
function back(e: Event): void {
  (e.currentTarget as HTMLElement).closest(".preset-item, .preset-new")?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
}

function NameField({ value, onInput, onEnter, onEscape, label }: { value: string; onInput(v: string): void; onEnter(e: Event): void; onEscape(e: Event): void; label: string }) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { field.current?.focus(); }, []); // not useEffect: the next key press must already land here
  return (
    <input
      ref={field} class="preset-input" data-testid="preset-name" aria-label={label} value={value} maxLength={40} autocomplete="off"
      onInput={(e) => onInput((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); onEnter(e); } // never the dialog's submit
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onEscape(e); } // never the dialog's close
      }}
    />
  );
}

export function SavedPresets({ catalog, state, menus, onUse }: { catalog: readonly TeamRole[]; state: PickerState; menus: boolean; onUse(p: TeamPreset): void }) {
  const list = useSignal(presets);
  const status = useSignal(presetStatus);
  const [manage, setManage] = useState<Manage>();
  const [draft, setDraft] = useState<string | undefined>(); // the "Save as preset" name; undefined = closed
  const mine = presetFrom(draft ?? "", state, catalog, menus, list?.find((p) => p.name === draft?.trim()));
  const saveProblem = draft !== undefined && list !== undefined && draft.trim() !== "" ? presetNameProblem(draft, list) : undefined;
  const replaces = draft !== undefined && (list?.some((p) => p.name === draft.trim()) ?? false);
  const closeSave = (e: Event) => { back(e); setDraft(undefined); };
  const closeManage = (e: Event) => { back(e); setManage(undefined); };
  const save = (e: Event) => {
    if (draft === undefined || list === undefined || mine.roles.length === 0 || presetNameProblem(draft, list) !== undefined) return;
    savePresets(saved(list, mine));
    closeSave(e);
  };
  const rename = (e: Event) => {
    if (manage === undefined || list === undefined || presetNameProblem(manage.draft, list, manage.name) !== undefined) return;
    savePresets(renamed(list, manage.name, manage.draft));
    closeManage(e);
  };
  return (
    <div class="preset-saved" role="group" aria-label="Saved presets" data-testid="preset-saved">
      <p class="preset-title">Saved presets</p>
      {list === undefined ? <p class="preset-note">Saved presets are not loaded yet.</p> : list.length === 0 ? <p class="preset-note">None saved yet.</p> : (
        <ul class="preset-list">
          {list.map((p, i) => (
            <li key={i} class="preset-item" data-testid="preset-item">
              <div class="preset-line">
                <button type="button" class="preset-use" data-testid="preset-use" onClick={() => onUse(p)}>
                  <span class="preset-name" dir="auto" id={`preset-name-${i}`}>{p.name}</span>
                  <span class="preset-faces" aria-hidden="true">{p.roles.map((r) => <Avatar key={r} card={avatarCard(r)} size={20} />)}</span>
                  <span class="preset-note">{p.roles.map(roleLabel).join(", ")}</span>
                </button>
                <button
                  type="button" class="preset-btn" data-testid="preset-manage" aria-expanded={manage?.name === p.name ? "true" : "false"} aria-describedby={`preset-name-${i}`}
                  onClick={() => setManage(manage?.name === p.name ? undefined : { name: p.name, mode: "menu", draft: p.name })}
                >Manage</button>
              </div>
              {manage?.name === p.name && (manage.mode === "rename" ? (
                <div class="preset-actions">
                  <NameField label="New preset name" value={manage.draft} onInput={(v) => setManage({ ...manage, draft: v })} onEnter={rename} onEscape={closeManage} />
                  <button type="button" class="preset-btn" data-testid="preset-rename-save" disabled={presetNameProblem(manage.draft, list, manage.name) !== undefined || manage.draft.trim() === manage.name} onClick={rename}>Save name</button>
                  <button type="button" class="preset-btn" onClick={closeManage}>Cancel</button>
                  {presetNameProblem(manage.draft, list, manage.name) !== undefined && <p class="error" role="alert">{presetNameProblem(manage.draft, list, manage.name)}</p>}
                </div>
              ) : manage.mode === "delete" ? (
                <div class="preset-actions" role="group" aria-label="Delete this preset?">
                  <span>Delete this preset?</span>
                  <button type="button" class="preset-btn" onClick={closeManage}>Keep</button>
                  <button type="button" class="preset-btn danger" data-testid="preset-delete-confirm" onClick={(e) => { savePresets(removed(list, p.name)); closeManage(e); }}>Delete</button>
                </div>
              ) : (
                <div class="preset-actions">
                  <button type="button" class="preset-btn" data-testid="preset-rename" onClick={(e) => { back(e); setManage({ ...manage, mode: "rename" }); }}>Rename</button>
                  <button type="button" class="preset-btn" data-testid="preset-duplicate" disabled={presetNameProblem(duplicated(list, p.name)[i + 1]!.name, list) !== undefined} onClick={(e) => { savePresets(duplicated(list, p.name)); closeManage(e); }}>Duplicate</button>
                  <button type="button" class="preset-btn" data-testid="preset-delete" onClick={(e) => { back(e); setManage({ ...manage, mode: "delete" }); }}>Delete</button>
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
      <div class="preset-new">
        <button type="button" class="preset-btn" data-testid="preset-save-open" aria-expanded={draft !== undefined ? "true" : "false"} disabled={list === undefined || mine.roles.length === 0} onClick={() => setDraft(draft === undefined ? "" : undefined)}>Save as preset</button>
        {draft !== undefined && (
          <div class="preset-actions">
            <NameField label="Preset name" value={draft} onInput={setDraft} onEnter={save} onEscape={closeSave} />
            <button type="button" class="preset-btn" data-testid="preset-save" disabled={list === undefined || mine.roles.length === 0 || presetNameProblem(draft, list) !== undefined} onClick={save}>{replaces ? "Replace preset" : "Save preset"}</button>
            <button type="button" class="preset-btn" onClick={closeSave}>Cancel</button>
            {saveProblem !== undefined && <p class="error" role="alert">{saveProblem}</p>}
            <p class="preset-note">Saving does not start or change a team. Roles on the default model follow the server's default.{menus ? "" : mine.models !== undefined ? " Models are not shown here: the preset keeps the ones it has." : " Models are not saved here."}</p>
          </div>
        )}
      </div>
      <p class="preset-note" role="status" data-testid="preset-status">{status.kind === "saving" ? "Saving…" : status.text ?? ""}</p>
    </div>
  );
}
