// What this browser tells the server about where the owner is looking (`view`), so a push is not sent for the tab on screen.
// A target is reported only while the page is visible, focused and the owner interacted in the last 60 s; everything else is `{t:"view"}` (none).
// It is re-sent every 20 s (the server treats a report older than 45 s as gone) and replayed after a reconnect (a new connection starts with none).
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { parseRoute, type Route } from "./route.ts";
import { leadTabOf } from "./nav.ts";
import { replayHooks, send, trees } from "./store.ts";

export const HEARTBEAT_MS = 20_000;
export const ACTIVE_MS = 60_000;

/** `leadTab(session)` = the tab holding the session's lead pane: on the room itself (the hero shows the lead; the queue view does not) that tab is the one on screen. No lookup or no lead pane = nothing is reported. */
export function viewMessage(s: { visible: boolean; focused: boolean; lastActivityAt: number; now: number; route: Route; leadTab?: (session: string) => string | undefined }): ClientMsg {
  if (!s.visible || !s.focused || s.now - s.lastActivityAt > ACTIVE_MS) return { t: "view" };
  if (s.route.name === "tab") return { t: "view", session: s.route.session, tab: s.route.tab };
  if (s.route.name === "room" && s.route.view === undefined) {
    const tab = s.leadTab?.(s.route.session);
    if (tab !== undefined) return { t: "view", session: s.route.session, tab };
  }
  return { t: "view" };
}

export interface ViewEnv {
  send(m: ClientMsg): boolean;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
  getRoute(): Route;
  leadTab(session: string): string | undefined;
  isVisible(): boolean;
  isFocused(): boolean;
  listen(type: string, fn: () => void): () => void;
}

const ACTIVITY = ["pointerdown", "keydown", "touchstart", "wheel"];
const CHANGES = ["visibilitychange", "focus", "blur", "hashchange", "trees"]; // "trees": the lead may have moved to another tab (only matters on a room route)

/** Starts reporting; the returned function stops it. */
export function startViewReporter(e: ViewEnv): () => void {
  let lastActivityAt = e.now(); // opening the page is an interaction
  let expired = false; // the 60 s timer fired: idle even at exactly +60 s (viewMessage allows <= 60 s)
  let last = JSON.stringify({ t: "view" }); // a new connection starts with none: nothing to say until there is a target
  let timer: unknown;
  const current = (): ClientMsg => viewMessage({ visible: e.isVisible(), focused: e.isFocused(), lastActivityAt: expired ? Number.NEGATIVE_INFINITY : lastActivityAt, now: e.now(), route: e.getRoute(), leadTab: e.leadTab });
  const sync = (force: boolean): void => {
    const m = current();
    const key = JSON.stringify(m);
    if (force || key !== last) { last = key; e.send(m); } // offline: dropped, the reconnect replays the current one
  };
  const arm = (): void => {
    if (timer !== undefined) e.clearTimer(timer);
    timer = e.setTimer(() => { timer = undefined; expired = true; sync(false); }, Math.max(0, lastActivityAt + ACTIVE_MS - e.now()));
  };
  const onActivity = (): void => { lastActivityAt = e.now(); expired = false; arm(); sync(false); };
  const hook = (): ClientMsg[] => [current()];
  replayHooks.push(hook);
  const offs = [...ACTIVITY.map((t) => e.listen(t, onActivity)), ...CHANGES.map((t) => e.listen(t, () => sync(false)))];
  const beat = e.setInterval(() => sync(true), HEARTBEAT_MS);
  arm();
  sync(false);
  return () => {
    for (const off of offs) off();
    e.clearInterval(beat);
    if (timer !== undefined) e.clearTimer(timer);
    timer = undefined;
    const i = replayHooks.indexOf(hook);
    if (i >= 0) replayHooks.splice(i, 1);
  };
}

/** The real page. Activity is listened for in the capture phase on the window: the settings panel stops key events from bubbling. */
export const realEnv: ViewEnv = {
  send,
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  getRoute: () => parseRoute(location.hash),
  leadTab: (session) => leadTabOf(trees.get().get(session)),
  isVisible: () => document.visibilityState === "visible",
  isFocused: () => document.hasFocus(),
  listen(type, fn) {
    if (type === "trees") return trees.subscribe(fn);
    const target: EventTarget = type === "visibilitychange" ? document : window;
    const opts = { capture: true, passive: true };
    target.addEventListener(type, fn, opts);
    return () => target.removeEventListener(type, fn, opts);
  },
};
