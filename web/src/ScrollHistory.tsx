// The scrollable history overlay. A read-only xterm laid over the live terminal (same box), loaded with the pane's last lines WITH colours.
// It takes no control lease and sends no input (disableStdin; createTerminal swallows OSC 52 and restricts links like the live terminal). Pane text is hostile:
// it only ever goes into xterm's write(), after the SGR-only filter. The live terminal keeps receiving frames underneath.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Terminal } from "@xterm/xterm";
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search";
import { createTerminal, termTheme } from "./term.ts";
import { palette } from "./settingsstore.ts";
import { refreshScroll, scrollState, setScrollView, type HistoryView } from "./scrollstate.ts";
import {
  atBottom, CONVERSATION_LABEL, fitGrid, historyNote, HISTORY_LABEL, keyDecision, overlayFont, overlayScrollback, LIVE_LABEL, onlySgr, REFRESH_LABEL, SCREEN_LABEL, SEARCH_CLOSE_LABEL, SEARCH_DEBOUNCE_MS, SEARCH_INPUT_LABEL, SEARCH_LABEL, SEARCH_LIMIT,
  SEARCH_NEXT_LABEL, SEARCH_PREV_LABEL, searchLabel, shouldRefresh, toTerminalText, touchScrollLines,
} from "./scrollhistory.ts";
import { useSignal } from "./useSignal.ts";

const FALLBACK_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace";
const TICK_MS = 500;

export interface ScrollHistoryProps {
  session: string;
  pane: string;
  instance: string;
  /** the live terminal's current font size: the history reads at the same size */
  font(): number;
  openLink(url: string): void;
  onClose(): void;
}

export function ScrollHistory({ session, pane, instance, font, openLink, onClose }: ScrollHistoryProps) {
  const st = useSignal(scrollState);
  const root = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | undefined>(undefined);
  const shown = useRef(-1); // the answer (rev) the terminal shows
  const last = useRef(0); // when the last request went out (the refresh policy)
  const [noConv, setNoConv] = useState(false); // this pane has no conversation: kept for the life of the overlay
  const cur = useRef({ instance, onClose, st, closeSearch: () => {}, openSearch: () => {} });
  // history search: the query lives only here (never sent, stored or logged); the refs let the mount effect (keys, refresh tick, palette) read the current values
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [count, setCount] = useState<ISearchResultChangeEvent | undefined>(undefined); // undefined = not known yet ("...")
  const [focusTick, setFocusTick] = useState(0);
  const searchOpenRef = useRef(false);
  const queryRef = useRef("");
  searchOpenRef.current = searchOpen;
  queryRef.current = query;
  const searchRef = useRef<SearchAddon | undefined>(undefined);
  const findRef = useRef<((dir: "next" | "prev", incremental?: boolean) => void) | undefined>(undefined);
  const searched = useRef(""); // the query the last find ran with (a pending debounce does not repeat an Enter)
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const searchBtn = useRef<HTMLButtonElement>(null);
  const wipeSearch = () => { searchRef.current?.clearDecorations(); setCount(undefined); };
  const dropSearch = () => { wipeSearch(); term.current?.clearSelection(); }; // closing: the last match must not stay selected // after every terminal reset the old matches are gone
  const closeSearch = () => { searchOpenRef.current = false; queryRef.current = ""; searched.current = ""; setSearchOpen(false); setQuery(""); dropSearch(); searchBtn.current?.focus(); };
  const openSearch = () => { setSearchOpen(true); setFocusTick((n) => n + 1); };
  cur.current = { instance, onClose, st, closeSearch, openSearch };

  useLayoutEffect(() => {
    const el = host.current;
    const box = root.current;
    if (!el || !box) return;
    const css = () => getComputedStyle(document.documentElement);
    const made = createTerminal<Terminal>(
      { mode: () => "observe", openLink, onData: () => {} },
      (o) => new Terminal({
        ...o, allowProposedApi: true, /* the add-on's decorations need it; pane text cannot reach it */ scrollback: overlayScrollback(cur.current.st?.view ?? "screen"), disableStdin: true, cols: 80, rows: 24, fontSize: overlayFont(font(), box.getBoundingClientRect().width),
        fontFamily: css().getPropertyValue("--font-mono").trim() || FALLBACK_FONT, theme: termTheme((n) => css().getPropertyValue(n)),
      }),
    );
    const t = made.term;
    term.current = t;
    t.open(el);
    const search = new SearchAddon({ highlightLimit: SEARCH_LIMIT });
    t.loadAddon(search);
    searchRef.current = search;
    const countSub = search.onDidChangeResults((r) => setCount(r));
    const hex = (n: string) => { const v = css().getPropertyValue(n).trim(); return /^#[0-9a-f]{6}$/i.test(v) ? v : "#808080"; }; // the add-on takes #RRGGBB only
    findRef.current = (dir, incremental = false) => {
      const q = queryRef.current;
      searched.current = q;
      if (q === "") { search.clearDecorations(); t.clearSelection(); setCount(undefined); return; }
      const o = { caseSensitive: false, incremental, decorations: { matchBackground: hex("--term-match"), activeMatchBackground: hex("--term-match-active"), matchOverviewRuler: hex("--term-match-active"), activeMatchColorOverviewRuler: hex("--term-match-active") } };
      if (!(dir === "next" ? search.findNext(q, o) : search.findPrevious(q, o))) setCount({ resultIndex: -1, resultCount: 0 });
    };
    const fit = () => { // whole cells of the live font, measured from the rendered terminal like the live fit does
      const f = overlayFont(font(), box.getBoundingClientRect().width);
      if (t.options.fontSize !== f) t.options.fontSize = f;
      const screen = el.querySelector<HTMLElement>(".xterm-screen");
      const sr = screen?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (!sr || sr.width === 0 || r.width === 0) return;
      const g = fitGrid({ w: r.width, h: r.height }, { w: sr.width / t.cols, h: sr.height / t.rows });
      if (g.cols !== t.cols || g.rows !== t.rows) { const wasBottom = atBottom(t.buffer.active.viewportY, t.buffer.active.baseY); t.resize(g.cols, g.rows); if (searchOpenRef.current) { const sel = t.getSelectionPosition(); if (sel) t.scrollToLine(Math.max(0, sel.start.y - (t.rows >> 1))); } else if (wasBottom) t.scrollToBottom(); } // an active match stays in view when the keyboard resizes the box
    };
    fit();
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    const paletteSub = palette.subscribe(() => {
      t.options.theme = termTheme((n) => css().getPropertyValue(n));
      if (searchOpenRef.current && queryRef.current !== "") { search.clearDecorations(); findRef.current?.("next"); } // the match colours follow the palette; clearing the add-on's cached term makes findNext start at the active match
    });
    const bottom = () => atBottom(t.buffer.active.viewportY, t.buffer.active.baseY);
    // scrolling inside the view is native (wheel, scrollbar, selection); touch is scrolled by hand (a finger moving down shows older lines). There is NO gesture exit: scrolling never leaves the view.
    let lastY = 0;
    let rest = 0;
    const cellH = () => { const sr = el.querySelector<HTMLElement>(".xterm-screen")?.getBoundingClientRect(); return sr && t.rows > 0 ? sr.height / t.rows : 0; };
    const onTouchStart = (e: TouchEvent) => { lastY = e.touches[0]?.clientY ?? 0; rest = 0; };
    const onTouchMove = (e: TouchEvent) => {
      const p = e.touches[0];
      if (!p || !el.contains(e.target as Node)) return; // a drag in the search row must not scroll the terminal
      rest += p.clientY - lastY; lastY = p.clientY;
      const n = touchScrollLines(rest, cellH());
      if (n !== 0) { t.scrollLines(n); rest -= -n * cellH(); }
      e.preventDefault();
    };
    // Esc, or typing inside THIS pane (which would reach the live terminal unseen): close and swallow the key. Keys in other elements (reply dialog, settings, other panes) are left alone.
    const onKey = (e: KeyboardEvent) => {
      const pane = box.closest(".pane");
      const tgt = e.target as Node | null;
      const where = tgt !== null && rowRef.current?.contains(tgt) ? "search" : tgt !== null && pane?.contains(tgt) ? "inside" : tgt === document.body || tgt === document.documentElement ? "body" : "outside";
      const dec = keyDecision(e, where);
      const d = dec === "close" && e.key === "Escape" && searchOpenRef.current ? "closeSearch" : dec; // Esc closes the search row first, wherever the focus is
      if (d === "ignore") return;
      e.preventDefault();
      e.stopPropagation();
      if (d === "close") cur.current.onClose();
      else if (d === "closeSearch") cur.current.closeSearch();
      else cur.current.openSearch();
    };
    box.addEventListener("touchstart", onTouchStart, { passive: true });
    box.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("keydown", onKey, true);
    // refresh every ~3 s, only at the bottom: a view scrolled up must never jump
    const tick = setInterval(() => {
      const s = cur.current.st;
      if (s !== undefined && shouldRefresh({ open: true, atBottom: bottom(), loading: s.loading, visible: !document.hidden, searching: searchOpenRef.current && queryRef.current !== "", slow: s.note === "text", now: Date.now(), lastAt: last.current })) { last.current = Date.now(); refreshScroll(cur.current.instance); }
    }, TICK_MS);
    last.current = Date.now();
    return () => {
      clearInterval(tick);
      document.removeEventListener("keydown", onKey, true);
      box.removeEventListener("touchstart", onTouchStart);
      box.removeEventListener("touchmove", onTouchMove);
      paletteSub();
      countSub.dispose();
      ro.disconnect();
      made.dispose(); // disposes the loaded add-on with the terminal
      term.current = undefined;
      searchRef.current = undefined;
      findRef.current = undefined;
    };
  }, []);

  // a new answer: rewrite the terminal and show the newest line (a request made at the bottom, or by the Refresh button, wants the bottom)
  useEffect(() => {
    const t = term.current;
    if (!t || st === undefined || st.text === undefined || st.rev === shown.current) return;
    shown.current = st.rev;
    t.reset();
    wipeSearch();
    // the newest match is the active one (findPrevious from the end), never a jump to the top
    t.write(toTerminalText(onlySgr(st.text)), () => { t.scrollToBottom(); if (searchOpenRef.current && queryRef.current !== "") findRef.current?.("prev"); });
  }, [st?.rev]);

  // the other view's text must never stay on screen: wipe the terminal; the next answer rewrites it
  useEffect(() => {
    const t = term.current;
    if (!t || st === undefined) return;
    t.reset();
    wipeSearch();
    t.options.scrollback = overlayScrollback(st.view);
    shown.current = -1;
  }, [st?.view]);
  // no conversation: land on the screen view once instead of an empty page, and keep the Conversation button off
  useEffect(() => {
    if (noConv || st?.view !== "conversation" || st.error !== "no_conversation") return;
    setNoConv(true);
    setScrollView("screen", instance);
  }, [st?.view, st?.error]);

  // the debounced search of the typed query (an Enter that already searched it is not repeated)
  useEffect(() => {
    if (!searchOpen || query === searched.current) return;
    const id = setTimeout(() => { if (queryRef.current !== searched.current) findRef.current?.("prev", true); }, SEARCH_DEBOUNCE_MS); // newest match first; an Enter that already searched it is not repeated
    return () => clearTimeout(id);
  }, [searchOpen, query]);
  useEffect(() => { if (searchOpen) { inputRef.current?.focus(); inputRef.current?.select(); } }, [searchOpen, focusTick]);

  const refresh = () => { last.current = Date.now(); refreshScroll(instance); };
  const pick = (v: HistoryView) => { setScrollView(v, instance); last.current = Date.now(); };
  const note = historyNote(st, noConv);
  return (
    <div class="scroll-overlay" ref={root} data-testid="scroll-overlay" role="region" aria-label={HISTORY_LABEL}>
      <div class="scroll-bar">
        <div class="scroll-views" role="group" aria-label="History view">
          {(["screen", "conversation"] as const).map((v) => (
            <button type="button" key={v} data-testid={`scroll-view-${v}`} aria-pressed={st?.view === v} disabled={st?.loading === true || (v === "conversation" && noConv)} onClick={() => pick(v)}>
              {v === "screen" ? SCREEN_LABEL : CONVERSATION_LABEL}
            </button>
          ))}
        </div>
        {note !== undefined && <span class="scroll-note" role="status" data-testid="scroll-note">{note}</span>}
        <button type="button" ref={searchBtn} class="scroll-search-btn" aria-label={SEARCH_LABEL} title={SEARCH_LABEL} data-testid="scroll-search" aria-pressed={searchOpen} onClick={() => (searchOpen ? closeSearch() : openSearch())}>Find</button>
        <button type="button" class="scroll-refresh" data-testid="scroll-refresh" disabled={st?.loading === true} onClick={refresh}>{REFRESH_LABEL}</button>
        <button type="button" class="scroll-live primary" data-testid="scroll-live" onClick={onClose}>{LIVE_LABEL}</button>
      </div>
      {searchOpen && (
        <div class="scroll-search" ref={rowRef} role="search" data-testid="scroll-search-row">
          <input
            type="search" ref={inputRef} value={query} aria-label={SEARCH_INPUT_LABEL} data-testid="scroll-search-input" autocomplete="off" spellcheck={false}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); findRef.current?.(e.shiftKey ? "prev" : "next"); } }}
          />
          <button type="button" aria-label={SEARCH_PREV_LABEL} title={SEARCH_PREV_LABEL} data-testid="scroll-search-prev" onClick={() => findRef.current?.("prev")}>&#x25B2;</button>
          <button type="button" aria-label={SEARCH_NEXT_LABEL} title={SEARCH_NEXT_LABEL} data-testid="scroll-search-next" onClick={() => findRef.current?.("next")}>&#x25BC;</button>
          <span role="status" aria-live="polite" data-testid="scroll-search-count" class="scroll-search-count">{searchLabel(count, query)}</span>
          <button type="button" aria-label={SEARCH_CLOSE_LABEL} title={SEARCH_CLOSE_LABEL} data-testid="scroll-search-close" onClick={closeSearch}>&#x2715;</button>
        </div>
      )}
      <div class="scroll-term" ref={host} />
    </div>
  );
}
