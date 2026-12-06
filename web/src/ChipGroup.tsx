// A radio group of chips (the delay chips' markup and style), shared by the Settings controls: arrow keys move AND select (or only move the focus with selectOnArrow={false}, so that
// Enter / Space / click choose: for a choice that has a side effect, e.g. opening a file picker), Home/End jump. With no current chip the first one is the tab stop.
import { useRef } from "preact/hooks";

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

export function ChipGroup<T extends string>({ ids, labels, current, onChoose, label, testPrefix, disabled, selectOnArrow = true }: {
  ids: readonly T[]; labels: Record<T, string>; current: T | undefined; onChoose(id: T): void; label: string; testPrefix: string; disabled?: boolean; selectOnArrow?: boolean;
}) {
  const chips = useRef(new Map<T, HTMLButtonElement>());
  const choose = (id: T) => { onChoose(id); chips.current.get(id)?.focus(); };
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = ids.length;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : STEP[e.key] !== undefined ? (i + STEP[e.key] + n) % n : undefined;
    if (next === undefined) return;
    e.preventDefault();
    if (selectOnArrow) choose(ids[next]); else chips.current.get(ids[next])?.focus();
  };
  const tabbable = current !== undefined && ids.includes(current) ? current : ids[0];
  return (
    <div role="radiogroup" aria-label={label} class="delay-group">
      {ids.map((id, i) => (
        <button
          key={id} type="button" role="radio" class="delay-chip" data-testid={`${testPrefix}-${id}`} disabled={disabled}
          ref={(el) => { if (el) chips.current.set(id, el); else chips.current.delete(id); }}
          aria-checked={current === id ? "true" : "false"} tabIndex={tabbable === id ? 0 : -1}
          onClick={() => choose(id)} onKeyDown={(e) => onKey(e, i)}
        >{labels[id]}</button>
      ))}
    </div>
  );
}
