// [lc74 T5] The reader's place in the conversation: at the bottom it follows new content, elsewhere the first visible message stays where it is (rows carry `data-row`).
// One ResizeObserver covers what grows after a render. The position object lives with the caller, so a tab switch keeps it.
import type { RefObject } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { useLatest } from "../useLatest.ts";
import { shouldStick } from "./convview.ts";
import type { DrawerTab } from "./DrawerHeader.tsx";
import { newCount, restoreTop, rowKeys, type Anchor } from "./readingpos.ts";

export interface ReadPos { stuck: boolean; anchor?: Anchor; lastSeen?: string; sentAt?: number; mark?: string /* a bookmark just opened: the view says it when that row is not loaded */; box?: string; pending?: boolean /* Activity shows a list without the conversation: not a place to keep */ }

const boxOf = (el: HTMLElement): string => `${el.clientHeight}/${el.scrollHeight}`; // the layout the position was last judged in

const rowsOf = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>("[data-row]")];

/** Remembers the row `key`, else the first visible message (a tool group only when nothing else is in view). */
export function recordAnchor(el: HTMLElement, pos: ReadPos, key?: string): void {
  const box = el.getBoundingClientRect();
  const rows = rowsOf(el);
  const visible = key === undefined ? rows.filter((r) => r.getBoundingClientRect().bottom > box.top + 1) : [];
  const row = key === undefined ? (visible.find((r) => !r.classList.contains("r-conv-tools")) ?? visible[0]) : rows.find((r) => r.dataset.row === key);
  pos.anchor = row === undefined ? undefined : { key: row.dataset.row!, offset: row.getBoundingClientRect().top - box.top, scrollTop: el.scrollTop };
}

/** The place to come back to: none at the top, where the newest shows. */
export function keepPlace(el: HTMLElement, pos: ReadPos): void {
  pos.anchor = undefined;
  if (el.scrollTop > 0) recordAnchor(el, pos);
}

/** Where the reader was in one agent's drawer: memory only, gone on reload [lc76 Q2]. A position counts only if the reader had left the newest (restorePos). */
export interface DrawerPlace { tab: DrawerTab; reading: ReadPos; activity: ReadPos; overviewTop: number }
const places = new Map<string, DrawerPlace>();

/** `latest`: a targeted open (push tap, ask, collaboration row) wins over the place kept for that tab. */
export function drawerPlace(session: string, pane: string, latest?: DrawerTab): DrawerPlace {
  const key = `${session}\n${pane}`;
  let p = places.get(key);
  if (p === undefined) places.set(key, (p = { tab: "conversation", reading: { stuck: true }, activity: { stuck: false }, overviewTop: 0 }));
  if (latest === "conversation") p.reading.stuck = true;
  if (latest === "overview") p.overviewTop = 0;
  return p;
}

/** Called before the scroller goes (tab switch, close). The conversation records itself as it is scrolled. */
export function savePlace(el: HTMLElement, p: DrawerPlace): void {
  if (p.tab === "overview") p.overviewTop = el.scrollTop;
  if (p.tab === "activity" && !p.activity.pending) keepPlace(el, p.activity);
}

export function restorePos(el: HTMLElement, pos: ReadPos): void {
  const top = restoreTop({
    stuck: pos.stuck, anchor: pos.anchor, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    rowTop: (key) => { const r = rowsOf(el).find((x) => x.dataset.row === key); return r === undefined ? undefined : r.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop; },
  });
  if (top !== undefined) el.scrollTop = top;
  pos.stuck = shouldStick(el.scrollTop, el.clientHeight, el.scrollHeight);
  pos.box = boxOf(el);
}

/** `root` is the conversation inside its scroller; `sig` changes when the rows do; `ready` while the rows are on the page. */
export function useReadingPosition(root: RefObject<HTMLElement | null>, items: readonly { kind: string; at: number }[], pos: ReadPos, ready: boolean, sig: string) {
  const [below, setBelow] = useState(0);
  const [away, setAway] = useState(false); // not at the bottom: the way back is offered
  const scroller = (): HTMLElement | null => root.current?.closest<HTMLElement>(".r-body") ?? null; // the drawer's body
  const keys = rowKeys(items);
  const last = useLatest(keys[keys.length - 1]);
  const settle = (el: HTMLElement): void => {
    restorePos(el, pos);
    if (pos.stuck) pos.lastSeen = last.current;
    recordAnchor(el, pos);
    setAway(!pos.stuck);
    setBelow(pos.stuck ? 0 : newCount(items, pos.lastSeen));
  };
  const latest = useLatest(settle);

  useLayoutEffect(() => {
    const el = scroller();
    const list = root.current;
    if (!ready || el === null || list === null) return;
    // reopened and the kept row is no longer loaded: the latest, not whatever is at the old scrollTop now [lc76-fx7]
    if (!pos.stuck && pos.anchor !== undefined && !rowsOf(el).some((r) => r.dataset.row === pos.anchor!.key)) pos.stuck = true;
    const onScroll = (): void => {
      const box = boxOf(el);
      // a follower's scroll event in a new layout is the browser clamping, not the reader: the ResizeObserver restores the bottom
      if (pos.stuck && pos.box !== box) { pos.box = box; return; }
      pos.stuck = shouldStick(el.scrollTop, el.clientHeight, el.scrollHeight);
      recordAnchor(el, pos);
      setAway(!pos.stuck);
      if (pos.stuck) { pos.lastSeen = last.current; setBelow(0); }
    };
    const resized = new ResizeObserver(() => latest.current(el));
    resized.observe(el);
    resized.observe(list);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { resized.disconnect(); el.removeEventListener("scroll", onScroll); };
  }, [ready]);
  useLayoutEffect(() => { const el = scroller(); if (ready && el !== null) settle(el); }, [ready, sig]);

  return {
    below,
    away,
    toBottom: (from?: Element): void => {
      const el = scroller();
      if (el !== null) { el.scrollTop = el.scrollHeight; if (document.activeElement === from) el.focus({ preventScroll: true }); } // the button goes away
      pos.stuck = true; pos.lastSeen = last.current; setBelow(0); setAway(false);
    },
    /** Before something is opened, closed or prepended: stop following and pin the clicked row, else the first visible one. Closing never leaves that row above the view. */
    hold: (from?: Element, collapsing = false): void => {
      const el = scroller();
      if (el === null) return;
      pos.stuck = false;
      recordAnchor(el, pos, from?.closest<HTMLElement>("[data-row]")?.dataset.row);
      if (collapsing && pos.anchor !== undefined) pos.anchor.offset = Math.max(0, pos.anchor.offset);
    },
  };
}
