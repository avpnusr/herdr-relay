// The drag handle on the sidebar's right edge: pointer drag (captured, rAF-throttled so terminal refits run once per frame), keyboard
// (arrows, Home/End) and double-click to reset. The parent owns the width and the CSS variable.
import { useEffect, useRef } from "preact/hooks";
import { clampWidth, MIN_WIDTH, maxWidth, widthForKey } from "./sidebarwidth.ts";

/** `width` is the sidebar's real rendered width. `onCancel` (pointercancel) must restore the last committed width, `onReset` (double-click) the default. */
export interface ResizeHandleProps { width: number; onWidth(n: number): void; onCommit(n: number): void; onCancel(): void; onReset(): void }

export function ResizeHandle({ width, onWidth, onCommit, onCancel, onReset }: ResizeHandleProps) {
  const el = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startX: number; startW: number; next: number; raf: number } | null>(null);
  useEffect(() => () => { if (drag.current) cancelAnimationFrame(drag.current.raf); }, []);

  const flush = () => { const d = drag.current; if (d) { d.raf = 0; onWidth(d.next); } };
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    el.current?.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startW: width, next: width, raf: 0 };
    el.current?.classList.add("dragging");
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.next = clampWidth(d.startW + e.clientX - d.startX, innerWidth);
    if (!d.raf) d.raf = requestAnimationFrame(flush);
  };
  const end = (commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.raf) cancelAnimationFrame(d.raf);
    el.current?.classList.remove("dragging");
    if (commit) { onWidth(d.next); onCommit(d.next); } else onCancel(); // a cancelled drag leaves nothing behind
  };
  const key = (e: KeyboardEvent) => {
    const n = widthForKey(e.key, width, innerWidth);
    if (n === undefined) return;
    e.preventDefault();
    onWidth(n);
    onCommit(n);
  };

  return (
    <div
      ref={el} class="sidebar-handle" data-testid="sidebar-handle" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize sidebar"
      aria-valuenow={Math.round(width)} aria-valuemin={MIN_WIDTH} aria-valuemax={Math.round(maxWidth(innerWidth))}
      onPointerDown={down} onPointerMove={move} onPointerUp={() => end(true)} onPointerCancel={() => end(false)} onLostPointerCapture={() => end(true)}
      onKeyDown={key} onDblClick={onReset}
    />
  );
}
