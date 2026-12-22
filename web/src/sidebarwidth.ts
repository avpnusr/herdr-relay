// Sidebar width math. The CSS clamp (--sidebar-w in chrome.css) is what really bounds the column; these helpers keep the handle, the
// ARIA values and the stored number in the same bounds. The only thing stored client-side: one number under WIDTH_KEY.
import { PHONE_MAX } from "./breakpoint.ts";
export const WIDTH_KEY = "hw.sidebar";
export const MIN_WIDTH = 180;
export const MAX_WIDTH = 520;
export const KEY_STEP = 16;
// PHONE_MAX: the drawer breakpoint (breakpoint.ts, chrome.css)

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

export const showHandle = (viewport: number): boolean => viewport > PHONE_MAX;

/** Same bounds as the CSS clamp(180px, x, min(520px, 50vw)); the minimum wins on a tiny window. */
export const maxWidth = (viewport: number): number => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, viewport / 2));
export const clampWidth = (n: number, viewport: number): number => Math.max(MIN_WIDTH, Math.min(n, maxWidth(viewport)));

/** A stored number, clamped; anything else (missing, blank, NaN, Infinity, storage blocked) means "use the default". */
export function readWidth(store: Reader): number | undefined {
  let raw: string | null;
  try { raw = store.getItem(WIDTH_KEY); } catch { return undefined; }
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(MIN_WIDTH, Math.min(n, MAX_WIDTH)) : undefined; // 50vw is left to the CSS clamp so a wider window gives the width back
}

/** Persists a finite number, clamped and rounded; returns what was stored. Garbage stores nothing. */
export function commitWidth(store: Writer, n: number, viewport: number): number | undefined {
  try {
    if (!Number.isFinite(n)) return undefined;
    const w = Math.round(clampWidth(n, viewport));
    store.setItem(WIDTH_KEY, String(w));
    return w;
  } catch { return undefined; } // storage blocked or full: the width still applies for this page
}

/** Reset: no stored value, the CSS fallback (16.75rem) applies again. */
export const clearWidth = (store: Writer): void => { try { store.removeItem(WIDTH_KEY); } catch { /* blocked storage: nothing to clear */ } };

/** The width a key press asks for, or undefined when the key is not ours. */
export function widthForKey(key: string, width: number, viewport: number): number | undefined {
  switch (key) {
    case "ArrowLeft": return clampWidth(width - KEY_STEP, viewport);
    case "ArrowRight": return clampWidth(width + KEY_STEP, viewport);
    case "Home": return MIN_WIDTH;
    case "End": return maxWidth(viewport);
    default: return undefined;
  }
}

/** `localStorage` itself throws when storage is blocked; a stub keeps the width working for this page. */
export const browserStore = (): Reader & Writer => {
  try { return localStorage; } catch { return { getItem: () => null, setItem: () => {}, removeItem: () => {} }; }
};
