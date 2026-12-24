// [lc94-p11b] "Choose a specialist": built-in specialists, the owner's templates and Custom worker as one radio group. Names, roles and descriptions are text nodes.
import { useState } from "preact/hooks";
import type { TemplateChoice } from "./memberadd.ts";
import { Icon } from "./room/Icon.tsx";
import { avatarUrl } from "./room/personas.ts";
import { BUILTINS_WHY_TEXT, PERSONAL_WHY_TEXT, templates, templatesUnsupported } from "./templatestate.ts";
import { useSignal } from "./useSignal.ts";
import "./room/room-templates.css";

const SEARCH_FROM = 12;

export function SpecialistPicker({ chosen, onChoose, onManage }: { chosen: string | undefined; onChoose(t: TemplateChoice | undefined): void; onManage(): void }) {
  const state = useSignal(templates);
  const unsupported = useSignal(templatesUnsupported);
  const [query, setQuery] = useState("");
  const builtins = state?.builtins ?? [];
  const personal = state?.personal ?? [];
  const search = builtins.length + personal.length >= SEARCH_FROM;
  const q = search ? query.trim().toLowerCase() : "";
  const match = (t: TemplateChoice) => q === "" || [t.role, t.name, t.description ?? ""].some((v) => v.toLowerCase().includes(q));
  const tile = (t: TemplateChoice) => (
    <label class="r-tp-one" key={t.id}>
      <input type="radio" class="sr-only" name="member-template" value={t.id} checked={t.id === chosen} onChange={() => onChoose(t)} />
      <img src={avatarUrl({ file: t.avatar })} alt="" width={40} height={40} draggable={false} />
      <span class="r-tp-text">
        <b dir="auto">{t.role}</b>
        <span class="r-tp-name" dir="auto">{t.name}</span>
        {t.description !== undefined && <span class="r-tp-desc" dir="auto">{t.description}</span>}
        {t.access === "read" && <span class="r-tp-tag">Read only</span>}
      </span>
    </label>
  );
  const group = (title: string, list: readonly TemplateChoice[]) => list.length > 0 && (
    <div class="r-tp-group" role="group" aria-label={title}>
      <span class="r-tp-head" aria-hidden="true">{title}</span>
      <div class="r-tp-tiles">{list.map(tile)}</div>
    </div>
  );
  return (
    <fieldset class="r-tp" data-testid="template-picker" onKeyDown={(e: KeyboardEvent) => {
      const from = e.target as HTMLInputElement;
      if (e.key === "Enter" && from.tagName === "INPUT") e.preventDefault(); // on a tile or the search it would add the member
      else if (e.key === "Escape" && from.type === "search" && query !== "") { e.preventDefault(); e.stopPropagation(); setQuery(""); } // clears the search, not the dialog
    }}>
      <legend>Choose a specialist</legend>
      {search && <input type="search" data-testid="template-search" aria-label="Search specialists" placeholder="Search" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />}
      <div class="r-tp-row">
        {group("Built-in specialists", builtins.filter(match))}
        {group("My templates", personal.filter(match))}
        <div class="r-tp-group" role="group" aria-label="Custom worker">
          <span class="r-tp-head" aria-hidden="true">Your own</span>
          <div class="r-tp-tiles">
            <label class="r-tp-one">
              <input type="radio" class="sr-only" name="member-template" value="" checked={chosen === undefined} onChange={() => onChoose(undefined)} />
              <span class="r-tp-new"><Icon name="plus" /></span>
              <span class="r-tp-text"><b>Custom worker</b><span class="r-tp-desc">Start from scratch</span></span>
            </label>
          </div>
        </div>
      </div>
      {unsupported ? <p class="hint">This server is too old for templates.</p>
        : state === undefined && <p class="hint" role="status">Loading templates…</p>}
      {state?.builtinsWhy !== undefined && <p class="hint">{BUILTINS_WHY_TEXT[state.builtinsWhy]}</p>}
      {state?.personalWhy !== undefined && <p class="hint">{PERSONAL_WHY_TEXT[state.personalWhy]}</p>}
      <button type="button" class="link r-tp-manage" data-testid="template-manage" onClick={onManage}>Manage templates</button>
    </fieldset>
  );
}
