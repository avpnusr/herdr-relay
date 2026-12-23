// The search toolbar of the drawer conversation [lc85 D3; lc91-b]: one row between the tabs and the body, the filters below it on request, and one line that says what was searched.
// It is no part of the scroller, so it never lies over a message. The state is useConvSearch.ts. Senders are agent-written names: text nodes in native options only.
import { useLayoutEffect, useRef } from "preact/hooks";
import { THREAD_HELD_MAX } from "../threadmerge.ts";
import { Icon } from "./Icon.tsx";
import type { Jump } from "./convsearch.ts";
import type { ConvSearch } from "./useConvSearch.ts";

export interface ConvFindProps {
  search: ConvSearch;
  onStep: (dir: -1 | 1) => void;
  onOlder: () => void;
  onJump: (jump: Jump) => void;
  onClose: () => void;
}

export function ConvFind({ search, onStep, onOlder, onJump, onClose }: ConvFindProps) {
  const { query, sender, senders, rows, at, older, filters, none, loading, jumps } = search;
  const hits = search.hits.length;
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []); // a kept query is replaced by typing
  const asked = !loading && !none && (query.trim() !== "" || sender !== undefined);
  const messages = (n: number): string => `${n} ${n === 1 ? "message" : "messages"}`;
  const count = hits === 0 ? "No match" : at === 0 ? `${hits}` : `${at}/${hits}`;
  const spoken = hits === 0 ? "No match" : at === 0 ? messages(hits) : `${at} of ${messages(hits)}`;
  const scope = older === "capped" ? `Only the latest ${THREAD_HELD_MAX} messages are kept here.`
    : older !== "none" ? `Only the ${rows} loaded messages are searched.`
    : rows === 1 ? "The one message is searched." : `All ${rows} messages are searched.`;
  return (
    <div class="r-find" data-testid="conv-find" role="search" aria-label="Find in this conversation">
      <div class="r-find-row">
        <span class="r-find-glass" aria-hidden="true"><Icon name="search" /></span>
        <input ref={input} type="search" data-testid="conv-find-input" aria-label="Search the loaded messages" placeholder="Search conversation…" value={query} disabled={none}
          onInput={(e) => search.ask((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e: KeyboardEvent) => { if (e.key !== "Enter" || e.isComposing) return; e.preventDefault(); onStep(e.shiftKey ? 1 : -1); }} />
        <span class="r-find-count" role="status">{asked && <span data-testid="conv-find-count"><span aria-hidden="true">{count}</span><span class="sr-only">{spoken}</span></span>}</span>
        <button type="button" class="r-dx" data-testid="conv-find-prev" aria-label="Previous match (older)" disabled={hits === 0} onClick={() => onStep(-1)}><span class="r-find-up"><Icon name="chevron-down" /></span></button>
        <button type="button" class="r-dx" data-testid="conv-find-next" aria-label="Next match (newer)" disabled={hits === 0} onClick={() => onStep(1)}><Icon name="chevron-down" /></button>
        {/* focused on press: that closes a phone keyboard and gives the filters room */}
        <button type="button" class="r-dx r-find-filter" data-testid="conv-find-filter" aria-label={sender === undefined ? "Filters" : "Filters, 1 active"} aria-expanded={filters} aria-controls={filters ? "r-find-filters" : undefined}
          onClick={(e) => { (e.currentTarget as HTMLElement).focus(); search.setFilters(!filters); }}><Icon name="filter" />{sender !== undefined && <i aria-hidden="true" />}</button>
        <button type="button" class="r-dx" data-testid="conv-find-close" aria-label="Close search" onClick={onClose}><Icon name="close" /></button>
      </div>
      {filters && (
        <div class="r-find-row" id="r-find-filters" data-testid="conv-find-filters">
          <select data-testid="conv-find-sender" aria-label="Sender" value={sender ?? ""} disabled={none} onChange={(e) => search.pick((e.currentTarget as HTMLSelectElement).value || undefined)}>
            <option value="">Every sender</option>
            {senders.map((s) => <option key={s.id} value={s.id} dir="auto">{s.label}</option>)}
          </select>
          <select data-testid="conv-jump" aria-label="Jump to" value="" disabled={none} onChange={(e) => { const el = e.currentTarget as HTMLSelectElement; const to = jumps.find((j) => j.id === el.value); el.value = ""; if (to !== undefined) onJump(to); }}>
            <option value="" disabled>Jump to…</option>
            {jumps.map((j) => <option key={j.id} value={j.id} disabled={j.off !== undefined} dir="auto">{j.off === undefined ? j.label : `${j.label} (${j.off})`}</option>)}
          </select>
        </div>
      )}
      {!loading && (none || asked || filters) && (
        <div class="r-find-scope" data-testid="conv-find-scope">
          {none ? <p data-testid="conv-find-none">No conversation to search</p> : <p>{scope}</p>}
          {!none && older !== "none" && older !== "capped" && <button type="button" class="r-link" data-testid="conv-find-older" aria-disabled={older === "loading"} onClick={() => { if (older !== "loading") onOlder(); }}>{older === "loading" ? "Loading earlier messages…" : older === "failed" ? "Could not load, try again" : "Load earlier messages"}</button>}
        </div>
      )}
    </div>
  );
}
