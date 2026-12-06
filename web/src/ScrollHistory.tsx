// SPIKE (throwaway): the scrollable history overlay. A read-only xterm laid over the live terminal (same box), loaded with the pane's last lines WITH colours.
// It takes no control lease and sends no input (disableStdin; createTerminal swallows OSC 52 and restricts links like the live terminal). Pane text is hostile:
// it only ever goes into xterm's write(), after the SGR-only filter. The live terminal keeps receiving frames underneath.
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { Terminal } from "@xterm/xterm";
import { createTerminal, termTheme } from "./term.ts";
import { palette } from "./settingsstore.ts";
import { refreshScroll, scrollState } from "./scrollstate.ts";
import {
  atBottom, errorText, fitGrid, keyDecision, overlayFont, LIVE_LABEL, LOADING_TEXT, onlySgr, OVERLAY_SCROLLBACK, REFRESH_LABEL, shouldRefresh, SPIKE_LABEL,
  toTerminalText, touchScrollLines, TRUNCATED_TEXT,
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
  const cur = useRef({ instance, onClose, st });
  cur.current = { instance, onClose, st };

  useLayoutEffect(() => {
    const el = host.current;
    const box = root.current;
    if (!el || !box) return;
    const css = () => getComputedStyle(document.documentElement);
    const made = createTerminal<Terminal>(
      { mode: () => "observe", openLink, onData: () => {} },
      (o) => new Terminal({
        ...o, scrollback: OVERLAY_SCROLLBACK, disableStdin: true, cols: 80, rows: 24, fontSize: overlayFont(font(), box.getBoundingClientRect().width),
        fontFamily: css().getPropertyValue("--font-mono").trim() || FALLBACK_FONT, theme: termTheme((n) => css().getPropertyValue(n)),
      }),
    );
    const t = made.term;
    term.current = t;
    t.open(el);
    const fit = () => { // whole cells of the live font, measured from the rendered terminal like the live fit does
      const f = overlayFont(font(), box.getBoundingClientRect().width);
      if (t.options.fontSize !== f) t.options.fontSize = f;
      const screen = el.querySelector<HTMLElement>(".xterm-screen");
      const sr = screen?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (!sr || sr.width === 0 || r.width === 0) return;
      const g = fitGrid({ w: r.width, h: r.height }, { w: sr.width / t.cols, h: sr.height / t.rows });
      if (g.cols !== t.cols || g.rows !== t.rows) { const wasBottom = atBottom(t.buffer.active.viewportY, t.buffer.active.baseY); t.resize(g.cols, g.rows); if (wasBottom) t.scrollToBottom(); }
    };
    fit();
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    const paletteSub = palette.subscribe(() => { t.options.theme = termTheme((n) => css().getPropertyValue(n)); });
    const bottom = () => atBottom(t.buffer.active.viewportY, t.buffer.active.baseY);
    // scrolling inside the view is native (wheel, scrollbar, selection); touch is scrolled by hand (a finger moving down shows older lines). There is NO gesture exit: scrolling never leaves the view.
    let lastY = 0;
    let rest = 0;
    const cellH = () => { const sr = el.querySelector<HTMLElement>(".xterm-screen")?.getBoundingClientRect(); return sr && t.rows > 0 ? sr.height / t.rows : 0; };
    const onTouchStart = (e: TouchEvent) => { lastY = e.touches[0]?.clientY ?? 0; rest = 0; };
    const onTouchMove = (e: TouchEvent) => {
      const p = e.touches[0];
      if (!p) return;
      rest += p.clientY - lastY; lastY = p.clientY;
      const n = touchScrollLines(rest, cellH());
      if (n !== 0) { t.scrollLines(n); rest -= -n * cellH(); }
      e.preventDefault();
    };
    // Esc, or typing inside THIS pane (which would reach the live terminal unseen): close and swallow the key. Keys in other elements (reply dialog, settings, other panes) are left alone.
    const onKey = (e: KeyboardEvent) => {
      const pane = box.closest(".pane");
      const t = e.target as Node | null;
      const where = t !== null && pane?.contains(t) ? "inside" : t === document.body || t === document.documentElement ? "body" : "outside";
      if (keyDecision(e, where) !== "close") return;
      e.preventDefault();
      e.stopPropagation();
      cur.current.onClose();
    };
    box.addEventListener("touchstart", onTouchStart, { passive: true });
    box.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("keydown", onKey, true);
    // refresh every ~3 s, only at the bottom: a view scrolled up must never jump
    const tick = setInterval(() => {
      const s = cur.current.st;
      if (s !== undefined && shouldRefresh({ open: true, atBottom: bottom(), loading: s.loading, visible: !document.hidden, now: Date.now(), lastAt: last.current })) { last.current = Date.now(); refreshScroll(cur.current.instance); }
    }, TICK_MS);
    last.current = Date.now();
    return () => {
      clearInterval(tick);
      document.removeEventListener("keydown", onKey, true);
      box.removeEventListener("touchstart", onTouchStart);
      box.removeEventListener("touchmove", onTouchMove);
      paletteSub();
      ro.disconnect();
      made.dispose();
      term.current = undefined;
    };
  }, []);

  // a new answer: rewrite the terminal and show the newest line (a request made at the bottom, or by the Refresh button, wants the bottom)
  useEffect(() => {
    const t = term.current;
    if (!t || st === undefined || st.text === undefined || st.rev === shown.current) return;
    shown.current = st.rev;
    t.reset();
    t.write(toTerminalText(onlySgr(st.text)), () => t.scrollToBottom());
  }, [st?.rev]);

  const refresh = () => { last.current = Date.now(); refreshScroll(instance); };
  const note = st?.error !== undefined ? errorText(st.error) : st?.text === undefined ? LOADING_TEXT : st.truncated ? TRUNCATED_TEXT : undefined;
  return (
    <div class="scroll-overlay" ref={root} data-testid="scroll-overlay" role="region" aria-label={SPIKE_LABEL}>
      <div class="scroll-bar">
        {note !== undefined && <span class="scroll-note" role="status" data-testid="scroll-note">{note}</span>}
        <button type="button" class="scroll-refresh" data-testid="scroll-refresh" disabled={st?.loading === true} onClick={refresh}>{REFRESH_LABEL}</button>
        <button type="button" class="scroll-live primary" data-testid="scroll-live" onClick={onClose}>{LIVE_LABEL}</button>
      </div>
      <div class="scroll-term" ref={host} />
    </div>
  );
}
