// [lc94-p13w] Specialists for a new team: the "More specialists" group of the team picker and, after the start, what did not join.
// Template names, roles and descriptions are text nodes. Only ids go to the server.
import { TEAM_MEMBERS_MAX, type TeamExtraResult } from "../../src/shared/team.ts";
import { CODE_TEXT, UNCONFIRMED_TEXT, type TemplateChoice } from "./memberadd.ts";
import { avatarUrl } from "./room/personas.ts";
import { BUILTINS_WHY_TEXT, PERSONAL_WHY_TEXT, templates, templatesUnsupported } from "./templatestate.ts";
import { useSignal } from "./useSignal.ts";

/** `room` = how many specialists still fit beside the table roles; `model` = one model for all of them (absent: each keeps its own). */
export function MoreSpecialists({ list, chosen, room, model, onChange }: { list: readonly TemplateChoice[]; chosen: readonly string[]; room: number; model?: string; onChange(ids: string[]): void }) {
  const state = useSignal(templates);
  const unsupported = useSignal(templatesUnsupported);
  if (unsupported) return null;
  const full = chosen.length >= room;
  const row = (t: TemplateChoice) => {
    const on = chosen.includes(t.id);
    const unusable = t.model === undefined; // the server would refuse to add it
    return (
      <div key={t.id} class={`team-row${unusable ? " unavailable" : ""}`}>
        <label class="team-row-pick">
          <input type="checkbox" data-testid={`team-extra-${t.id}`} checked={on} disabled={!on && (full || unusable)} onChange={() => onChange(on ? chosen.filter((id) => id !== t.id) : [...chosen, t.id])} />
          <span class="team-row-av" aria-hidden="true"><img src={avatarUrl({ file: t.avatar })} alt="" width={28} height={28} draggable={false} /></span>
          <span class="team-row-text">
            <span class="team-row-name" dir="auto">{t.role}</span>
            <span class="team-row-key" dir="auto">{t.name}</span>
            {t.description !== undefined && <span class="team-row-lane" dir="auto">{t.description}</span>}
            {t.access === "read" && <span class="team-row-note">read only</span>}
            {unusable && <span class="team-row-note">not available on this server</span>}
            {on && <span class="team-row-note">model: {model ?? t.model}</span>}
          </span>
        </label>
      </div>
    );
  };
  const group = (title: string, of: (t: TemplateChoice) => boolean) => {
    const rows = list.filter(of);
    return rows.length > 0 && (
      <div class="team-roles" role="group" aria-label={title}>
        <span class="team-extras-head" aria-hidden="true">{title}</span>
        {rows.map(row)}
      </div>
    );
  };
  return (
    <div class="team-extras" role="group" aria-label="More specialists" data-testid="team-extras">
      <span class="team-extras-title" aria-hidden="true">More specialists</span>
      {group("Built-in specialists", (t) => t.rev === undefined)}
      {group("My templates", (t) => t.rev !== undefined /* only personal templates have a rev */)}
      {state === undefined && <p class="hint" role="status">Loading specialists…</p>}
      {state?.builtinsWhy !== undefined && <p class="hint">{BUILTINS_WHY_TEXT[state.builtinsWhy]}</p>}
      {state?.personalWhy !== undefined && <p class="hint">{PERSONAL_WHY_TEXT[state.personalWhy]}</p>}
      {state !== undefined && list.length === 0 && <p class="hint">No other specialists on this server.</p>}
      {full && list.length > chosen.length && <p class="hint" role="status">A team has at most {TEAM_MEMBERS_MAX} workers.</p>}
    </div>
  );
}

export interface ExtrasResultProps {
  results: readonly TeamExtraResult[];
  /** The chosen templates as they were at the start, for the names. */
  choices: readonly TemplateChoice[];
  /** Template ids the server still offers. */
  offered: readonly string[];
  /** Specialists added with "Try again" since. */
  added: readonly string[];
  onRetry(id: string): void;
}

/** Only what needs a word: who did not join (and why), and who joined without a confirmation. */
export function ExtrasResult({ results, choices, offered, added, onRetry }: ExtrasResultProps) {
  const open = results.filter((r) => !r.ok || r.confirmed === false);
  if (open.length === 0) return null;
  return (
    <ul class="team-extras-result" data-testid="team-extras-result">
      {open.map((r) => {
        const t = choices.find((c) => c.id === r.id);
        const who = <bdi>{t === undefined ? r.id : `${t.role} (${t.name})`}</bdi>;
        return (
          <li key={r.id}>
            {r.ok ? <span>{who}: {UNCONFIRMED_TEXT}</span>
              : added.includes(r.id) ? <span>{who} was added.</span>
                : (
                  <>
                    <span>{who} was not added. {CODE_TEXT[r.code ?? "failed"]}</span>
                    {offered.includes(r.id)
                      ? <button type="button" data-testid={`team-extra-retry-${r.id}`} aria-label={`Try again: ${t?.role ?? r.id}`} onClick={() => onRetry(r.id)}>Try again</button>
                      : <span class="hint">Its template no longer exists.</span>}
                  </>
                )}
          </li>
        );
      })}
    </ul>
  );
}
