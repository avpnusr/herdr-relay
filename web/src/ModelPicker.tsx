// [lc90-t8] The one model picker (provider, then model) and the button that shows a chosen model. Nothing here knows the dialog that hosts it. Names and ids are text nodes only; a
// logo comes from the provider id alone. The picker has no scroll area of its own: the host scrolls.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ModelList, ModelRow } from "../../src/shared/models.ts";
import { buttonNote, CUT, droppedNote, facts, findModel, modelRows, moveTo, openAt, providerTiles, quotaUsedUp, refOf, sameRef, splitRef, statusOf, type ModelRef } from "./modelpicker.ts";
import { requestModels, usage, type ModelsState } from "./store.ts";
import { modelLabel } from "./team.ts";
import { ProviderMark } from "./ui/ProviderMark.tsx";
import { useSignal } from "./useSignal.ts";
import "./modelpicker.css";

export interface ModelButtonProps {
  testid: string;
  /** Whose model this is, for the screen reader. */
  label: string;
  /** "provider/id"; undefined = nothing chosen, pi decides. */
  value: string | undefined;
  isDefault: boolean;
  /** With no value: what pi starts "usually". Read from pi's global settings only, so never shown as the fact (a project may set its own). */
  usually?: string;
  list: ModelList | undefined;
  disabled?: boolean;
  /** The id of a message about this choice. */
  describedBy?: string;
  onClick(e: Event): void;
}

export function ModelButton({ testid, label, value, isDefault, usually, list, disabled, describedBy, onClick }: ModelButtonProps) {
  const ref = splitRef(value);
  const note = buttonNote(list, value, isDefault);
  const nameOf = (r: string) => findModel(list, splitRef(r))?.name ?? modelLabel(r);
  const shown = value ?? usually;
  return (
    <button type="button" class="mp-button" data-testid={testid} disabled={disabled} aria-describedby={describedBy} onClick={onClick}>
      {ref !== undefined && <ProviderMark provider={ref.p} />}
      <span class="mp-text">
        <span class="sr-only">Model for {label}: </span>
        <span class="mp-name">{value !== undefined ? nameOf(value) : usually !== undefined ? `pi's default (usually ${nameOf(usually)})` : "pi's default"}</span>
        {shown !== undefined && <span class="mp-id">{shown}</span>}
        {note !== undefined && <span class="mp-note">{note}</span>}
      </span>
      {isDefault && value !== undefined && <span class="mp-tag">default</span>}
    </button>
  );
}

export interface ModelPickerProps {
  list: ModelList | undefined;
  state: ModelsState | undefined;
  current: ModelRef | undefined;
  default: ModelRef | undefined;
  onPick(model: ModelRow): void;
  onClose(): void;
  /** Why a listed model cannot be chosen here; shown on its row. */
  blocked?(list: ModelList, model: ModelRow): string | undefined;
  /** The status line's button, for a list that is not the server's global one [lc90-t9]. */
  onRefresh?(refresh?: true): void;
}

export function ModelPicker({ list, state, current, default: def, onPick, onClose, blocked, onRefresh = requestModels }: ModelPickerProps) {
  const [at, setAt] = useState<{ provider?: string } | undefined>(); // undefined = where it opens: the current model's provider
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const reading = useSignal(usage);
  const now = Date.now();
  const opened = openAt(list, current);
  const wanted = at === undefined ? opened.provider : at.provider;
  const provider = wanted !== undefined && list?.models.some((m) => m.p === wanted) ? wanted : undefined;
  const tiles = list !== undefined && provider === undefined ? providerTiles(list, query) : [];
  const rows = list !== undefined && provider !== undefined ? modelRows(list, provider, query) : [];
  const shown = all || rows.findIndex((m) => sameRef(m, current)) >= CUT ? rows : rows.slice(0, CUT); // the current model is never cut off
  const name = provider === undefined ? undefined : (list!.providers.find((r) => r.p === provider)?.name ?? provider);
  const status = statusOf(state, now);
  const cut = droppedNote(list?.dropped);
  const tileStop = Math.max(0, tiles.findIndex((t) => t.p === current?.p)); // one Tab stop per list
  const rowStop = Math.max(0, shown.findIndex((m) => sameRef(m, current)));
  const go = (p: string | undefined) => { setAt({ provider: p }); setQuery(""); setAll(false); };

  useEffect(() => { // focus follows the step, without opening a phone keyboard when there is something to choose
    const el = root.current;
    (el?.querySelector<HTMLElement>('[role="option"][tabindex="0"]') ?? el?.querySelector<HTMLElement>("input") ?? el)?.focus();
  }, [provider, list !== undefined]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") { // one step back, never the host's Escape
      e.preventDefault();
      e.stopPropagation();
      if (provider !== undefined) go(undefined); else onClose();
      return;
    }
    const from = e.target as HTMLElement;
    const options = [...((e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="option"]'))];
    const i = options.indexOf(from);
    if (i < 0) {
      if (e.key === "ArrowDown" && from.matches("input")) { e.preventDefault(); (options.find((o) => o.tabIndex === 0) ?? options[0])?.focus(); }
      return;
    }
    const next = moveTo(e.key, i, options.length);
    if (next === undefined) return;
    e.preventDefault();
    (next < 0 ? root.current?.querySelector("input") : options[next])?.focus();
  };

  return (
    <div class="mp" data-testid="model-picker" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      {provider !== undefined ? (
        <>
          <button type="button" class="mp-back" data-testid="model-back" onClick={() => go(undefined)}>‹ All providers</button>
          <h3 class="mp-title">{name}</h3>
        </>
      ) : (
        <>
          <p class="mp-hint">Models pi has set up. Relay does not test the providers.</p>
          {opened.missing !== undefined && <p class="mp-hint">Now: {opened.missing}, not in this list.</p>}
        </>
      )}
      {list !== undefined && list.models.length > 0 && (
        <input
          type="search" class="mp-search" data-testid="model-search" value={query} autocomplete="off" autocapitalize="off" spellcheck={false}
          aria-label={provider === undefined ? "Search providers" : "Search models"} placeholder={provider === undefined ? "Search providers" : "Search name or id"}
          onInput={(e) => { setQuery((e.target as HTMLInputElement).value); setAll(false); }}
        />
      )}
      {status !== undefined && (
        <div class="mp-status" role="status">
          <span>{status.text}</span>
          {status.action !== undefined && <button type="button" data-testid="model-refresh" onClick={() => { root.current?.focus(); onRefresh(status.refresh); }}>{status.action}</button>}
        </div>
      )}
      {cut !== undefined && <p class="mp-hint">{cut}</p>}
      {tiles.length > 0 && (
        <div class="mp-tiles" role="listbox" aria-label="Providers">
          {tiles.map((t, i) => (
            <button
              key={t.p} type="button" role="option" class="mp-tile" data-testid="model-provider" data-p={t.p}
              aria-selected={t.p === current?.p ? "true" : "false"} tabIndex={i === tileStop ? 0 : -1} onClick={() => go(t.p)}
            >
              <ProviderMark provider={t.p} />
              <span class="mp-text">
                <span class="mp-name">{t.name}</span>
                <span class="mp-count">{t.n} {t.n === 1 ? "model" : "models"}</span>
                {quotaUsedUp(reading, t.p, now) && <span class="mp-note">Quota used up</span>}
              </span>
              <span class="mp-check" aria-hidden="true">✓</span>
            </button>
          ))}
        </div>
      )}
      {shown.length > 0 && (
        <div class="mp-rows" role="listbox" aria-label={`Models of ${name}`}>
          {shown.map((m, i) => {
            const why = blocked?.(list!, m);
            const known = facts(m);
            return (
              <button
                key={`${i} ${m.id}`} type="button" role="option" class="mp-row" data-testid="model-row" data-ref={refOf(m)}
                aria-selected={sameRef(m, current) ? "true" : "false"} aria-disabled={why !== undefined ? "true" : undefined} tabIndex={i === rowStop ? 0 : -1}
                onClick={() => { if (why === undefined) onPick(m); }}
              >
                <span class="mp-check" aria-hidden="true">✓</span>
                <span class="mp-text">
                  <span class="mp-name">{m.name}</span>
                  <span class="mp-id">{m.id}</span>
                  {known.length > 0 && <span class="mp-facts">{known.join(" · ")}</span>}
                  {why !== undefined && <span class="mp-note">{why}</span>}
                </span>
                {sameRef(m, def) && <span class="mp-tag">default</span>}
              </button>
            );
          })}
        </div>
      )}
      {rows.length > shown.length && <button type="button" class="mp-more" data-testid="model-show-all" onClick={() => setAll(true)}>Show all {rows.length}</button>}
      {list !== undefined && list.models.length > 0 && tiles.length === 0 && rows.length === 0 && <p class="mp-hint">Nothing matches.</p>}
    </div>
  );
}
