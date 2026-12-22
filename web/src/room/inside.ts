// Is the pointer or the focus inside an element [lc67 E5, FX4 S1]: the pure half of useInside (no preact), so it can be tested with a fake element.
export interface InsideTarget {
  addEventListener(type: string, fn: (e: Event) => void): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
  contains(other: unknown): boolean;
}

/** A pointer or focus that rests this long holds nothing any more: a wall screen must not wait for a mouse [lc77]. */
export const REST_MS = 5_000;
const MOVES = ["pointermove", "pointerdown", "keydown", "wheel"];

/** Calls `onChange(inside)` on every pointer/focus/key event, and with false after REST_MS without one; the returned unbind removes the listeners and says "outside": an element that goes away sends no pointerleave. */
export function bindInside(el: InsideTarget, onChange: (inside: boolean) => void): () => void {
  let hover = false;
  let focus = false;
  let rest: ReturnType<typeof setTimeout> | undefined;
  const set = (): void => {
    clearTimeout(rest);
    const inside = hover || focus;
    onChange(inside);
    if (inside) rest = setTimeout(() => onChange(false), REST_MS);
  };
  const enter = (): void => { hover = true; set(); };
  const leave = (): void => { hover = false; set(); };
  const fin = (): void => { focus = true; set(); };
  const fout = (e: Event): void => {
    const to = (e as { relatedTarget?: unknown }).relatedTarget;
    if (to !== null && to !== undefined && el.contains(to)) return; // focus moved between two children
    focus = false;
    set();
  };
  el.addEventListener("pointerenter", enter);
  el.addEventListener("pointerleave", leave);
  el.addEventListener("focusin", fin);
  el.addEventListener("focusout", fout);
  for (const t of MOVES) el.addEventListener(t, set);
  return () => {
    el.removeEventListener("pointerenter", enter);
    el.removeEventListener("pointerleave", leave);
    el.removeEventListener("focusin", fin);
    el.removeEventListener("focusout", fout);
    for (const t of MOVES) el.removeEventListener(t, set);
    clearTimeout(rest);
    onChange(false);
  };
}
