// The drawer of a phone or a low window is as high as what is visible [lc74 T9b, lc91-i]: iOS does not shrink the layout for its keyboard (it ignores `interactive-widget`), so the composer would sit under it.
// --vvh and --vvt come from visualViewport; the CSS falls back to 100dvh and 0. `data-short` is for the same reason an attribute: a max-height media query does not see that keyboard.
import { useLayoutEffect } from "preact/hooks";

export interface ViewportLike {
  readonly height: number; readonly offsetTop: number; readonly scale: number;
  addEventListener(type: "resize" | "scroll", fn: () => void): void;
  removeEventListener(type: "resize" | "scroll", fn: () => void): void;
}
interface Styled { style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown }; toggleAttribute(name: string, on: boolean): unknown }

/** Keeps the two properties and `data-short` of `el` in step with `vv`; returns the release. */
export function bindVisualHeight(el: Styled, vv: ViewportLike): () => void {
  const unsize = (): void => { el.style.removeProperty("--vvh"); el.style.removeProperty("--vvt"); };
  const clear = (): void => { unsize(); el.toggleAttribute("data-short", false); };
  const set = (): void => {
    el.toggleAttribute("data-short", vv.height * vv.scale <= 600); // the unzoomed height: a pinch zoom keeps the layout it found
    if (vv.scale > 1.01) return unsize(); // pinch zoom: the drawer must not shrink with the zoom
    el.style.setProperty("--vvh", `${vv.height}px`);
    el.style.setProperty("--vvt", `${vv.offsetTop}px`);
  };
  set();
  vv.addEventListener("resize", set);
  vv.addEventListener("scroll", set);
  return () => { vv.removeEventListener("resize", set); vv.removeEventListener("scroll", set); clear(); };
}

export function useVisualHeight(ref: { readonly current: HTMLElement | null }): void {
  useLayoutEffect(() => {
    if (ref.current === null || window.visualViewport == null) return;
    return bindVisualHeight(ref.current, window.visualViewport);
  }, []);
}
