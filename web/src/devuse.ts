// When is THIS device "in use" [lc120]: a real action within the last 5 s. The device in use sets the size of a pane, an idle one gives way.
// Mouse movement does not count (a nudged desk would steal the size from the phone). Its own module: PaneTerminal keeps no wheel or touch listener.
// A press tells nobody until it is released: the size it brings would move what is being pressed, and the click would land elsewhere.
export const IN_USE_MS = 5000;
/** The window's focus waits this long for the press that may have brought it. */
export const FOCUS_CALL_MS = 200;
const ACTIONS = ["pointerdown", "pointerup", "pointercancel", "keydown", "wheel", "focus"] as const;

export function watchUse(win: EventTarget, doc: EventTarget & { hidden: boolean }, now: () => number) {
  let at = now(); // the page was just opened
  const subs = new Set<() => void>();
  let down: number | undefined; // since when a pointer is down; a release that never arrives is forgotten after IN_USE_MS
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tell = () => { if (!doc.hidden) for (const cb of subs) cb(); };
  const used = (ev: Event) => {
    if (ev.type === "focus" && ev.target !== win) return; // the capture also sees every element's focus, also a programmatic one
    if (ev.type === "pointerup" || ev.type === "pointercancel") down = undefined;
    if (doc.hidden) return;
    at = now();
    if (ev.type === "pointerdown") down = at;
    else if (ev.type === "focus") {
      clearTimeout(timer);
      timer = setTimeout(() => { if (down === undefined || now() - down > IN_USE_MS) tell(); }, FOCUS_CALL_MS);
    } else tell();
  };
  const opts = { capture: true, passive: true };
  for (const type of ACTIONS) win.addEventListener(type, used, opts);
  doc.addEventListener("visibilitychange", used, opts);
  return {
    inUse: (): boolean => !doc.hidden && now() - at <= IN_USE_MS,
    onUse(cb: () => void): () => void { subs.add(cb); return () => { subs.delete(cb); }; },
    stop(): void {
      for (const type of ACTIONS) win.removeEventListener(type, used, opts);
      doc.removeEventListener("visibilitychange", used, opts);
      clearTimeout(timer);
      at = -Infinity;
    },
  };
}

const page = typeof window !== "undefined" && typeof document !== "undefined" ? watchUse(window, document, () => Date.now()) : undefined;
export const inUse = (): boolean => page?.inUse() ?? false;
export const onUse = (cb: () => void): (() => void) => page?.onUse(cb) ?? (() => {});
