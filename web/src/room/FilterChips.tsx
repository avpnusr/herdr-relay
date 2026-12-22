// The filter chips of the team [lc67 D7]: one toggle button per visible filter with its REAL count ("Working 1"). The selection is page state (Roster), not persisted. Text nodes only.
import { FILTER_LABEL } from "./layoutview.ts";
import { visibleFilters, type FilterKey } from "./roomlayout.ts";

export function FilterChips({ counts, selected, onSelect }: { counts: Record<FilterKey, number>; selected: FilterKey; onSelect: (k: FilterKey) => void }) {
  return (
    <div class="r-filters" role="group" aria-label="Filter the team">
      {visibleFilters(counts).map((k) => (
        <button key={k} type="button" class="r-fchip" data-testid={`room-filter-${k}`} aria-pressed={selected === k} onClick={() => onSelect(k)}>{FILTER_LABEL[k]} <b>{counts[k]}</b></button>
      ))}
    </div>
  );
}
