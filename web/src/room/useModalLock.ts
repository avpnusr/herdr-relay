// The scroll lock of a modal [lc74]: everything beside it, level by level up to the shell, is inert (no wheel, no focus, no clicks); the scrim stays. No scroll position is touched.
import { useLayoutEffect } from "preact/hooks";

/** Marks what is behind `root`; the returned release removes only what was set here. */
export function lockBehind(root: HTMLElement): () => void {
  const set: Element[] = [];
  for (let el: HTMLElement = root; el.parentElement !== null && !el.classList.contains("shell"); el = el.parentElement) {
    for (const s of el.parentElement.children) {
      if (s === el || s.hasAttribute("inert") || s.classList.contains("r-scrim")) continue;
      s.setAttribute("inert", "");
      set.push(s);
    }
  }
  return () => { for (const s of set) s.removeAttribute("inert"); };
}

/** Locks while the modal is mounted; then the focus goes back to the opener (test id `back`), in that order: an inert element cannot take it. */
export function useModalLock(root: { readonly current: HTMLElement | null }, back: string): void {
  useLayoutEffect(() => {
    const release = root.current === null ? undefined : lockBehind(root.current);
    return () => {
      release?.();
      document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(back)}"]`)?.focus({ preventScroll: true }); // nothing when it is gone
    };
  }, []);
}
