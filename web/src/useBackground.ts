// Applies the terminal background of the selected session to `.main` (terminal backgrounds spec rev 2): `data-bg`, `data-bgp`, `data-dim` and the inline custom property `--bg-image`
// (set through the CSSOM: a style attribute would break the CSP). The view comes from bgView, which already validated everything; applyBgView re-checks the values that end up in
// an attribute or in a CSS custom property, so even a hand-made view cannot inject anything.
import { BG_DIMS, BG_PRESET_IDS } from "../../src/shared/background.ts";
import { backgrounds, bgOff, bgView, type BgView } from "./background.ts";
import { useLayoutEffect } from "preact/hooks";
import { useSignal } from "./useSignal.ts";

export interface BgTarget { setAttribute(n: string, v: string): void; removeAttribute(n: string): void; style: { setProperty(n: string, v: string): void; removeProperty(n: string): void } }

const URL_RE = /^\/api\/bg\?v=[0-9a-f]{16}$/;
const ATTRS = ["data-bg", "data-bgp", "data-dim"] as const;

const clear = (el: BgTarget): void => { for (const a of ATTRS) el.removeAttribute(a); el.style.removeProperty("--bg-image"); };

/** Sets or removes data-bg, data-bgp, data-dim and --bg-image so that `el` shows exactly `view`; a view without `bg` removes all four. Idempotent. */
export function applyBgView(el: BgTarget, view: BgView): void {
  const ok = (view.bg === "preset" && (BG_PRESET_IDS as readonly unknown[]).includes(view.preset))
    || (view.bg === "image" && typeof view.url === "string" && URL_RE.test(view.url));
  if (!ok || !(BG_DIMS as readonly unknown[]).includes(view.dim)) { clear(el); return; }
  el.setAttribute("data-bg", view.bg!);
  el.setAttribute("data-dim", view.dim!);
  if (view.bg === "preset") { el.setAttribute("data-bgp", String(view.preset)); el.style.removeProperty("--bg-image"); }
  else { el.removeAttribute("data-bgp"); el.style.setProperty("--bg-image", `url("${view.url}")`); }
}

/**
 * `mounted` is true while `.main` exists: its parent returns early ("This tab no longer exists") until the tree arrives, so on a reload the element mounts LATER and an effect keyed only on the
 * view would never run again. A layout effect: no opaque first paint on a tab switch. The cleanup removes everything, so a change never leaves a stale --bg-image.
 */
export function useBackground(ref: { current: BgTarget | null }, session: string, mounted: boolean): void {
  const view = bgView(useSignal(backgrounds), session, useSignal(bgOff));
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    applyBgView(el, view);
    return () => clear(el);
  }, [mounted, view.bg, view.preset, view.dim, view.url]);
}
