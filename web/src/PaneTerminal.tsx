// One pane as a live terminal, reusable as a grid cell, zoomed, or a single big pane. Opens read-only (observe); "Take control" is an explicit
// click. herdr owns the pty size: the view follows the frame size and scales the font to fit its STAGE (the full-size box around the framed
// terminal; see stageFit). The real pty is resized only by fill mode (below) and, with ?fill=off, by the confirmed "Fit pane to this screen" action. Everything the pane prints is hostile (see term.ts).
// The xterm instance and the stream live in effects that do NOT depend on `variant`: zoom and back only change the layout around them, so
// sid, lease and mode survive (re-mounting would end control).
import { useEffect, useRef, useState } from "preact/hooks";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { PHONE_QUERY } from "./breakpoint.ts";
import { inUse, onUse } from "./devuse.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { connection, markStreamClosed, nextSid, registerTerminal, send, trees, unregisterTerminal } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { members } from "./members.ts";
import {
  batchInput, bufferCols, chunkPaste, createTerminal, ctrlOf, dimsAtFont, fillFontFor, fillRows, followDesk, followTop, tallest, terminalFont, termTitleKey, refitOnNewLease, controlError, endControl, fitStep, CELL_STAGE_MARGIN, growUsed, hintVisible, holdTitle, keySeq, MAX_PASTE, maxFontFor, MIN_FONT,
  PASTE_CHUNK, canType, fillAskEnded, fillRetryDelay, parseFill, fitAway, cursorHidden, cursorViewRow, nextFont, preparePaste, stageOf, STAGE_MARGIN, shouldStream, tailRows, termTheme, visibleRows, type BatchedSend, type ControlState, type FitCap, type ExtraKey, type PaneVariant, type FitAway, type Tallest,
} from "./term.ts";
import { attachIme, parseInputDiag } from "./ime.ts";
import { palette } from "./settingsstore.ts";
import { termFont, termText, uiScale, uiText } from "./textsize.ts";
import { ScrollHistory } from "./ScrollHistory.tsx";
import { closeScroll, closeScrollFor, openScroll, scrollState } from "./scrollstate.ts";
import { defaultView } from "./scrollhistory.ts";
import { containersStatus, isContainerSession } from "./containers.ts";
import { closeComposerFor, composerSlot, openComposer, terminalMayFocus } from "./composer.ts";
import { ReplyDialog } from "./ReplyDialog.tsx";
import { PaneHeader } from "./PaneHeader.tsx";
import { personasOf } from "./room/roomview.ts";
import { extraCtrl, registerPaneIO } from "./paneio.ts";
import { headerText, paneKey, paneLabel } from "./panes.ts";
import { shouldRelease } from "./mainstate.ts";
import { cutAttr, isWhole, toggleWhole, wholePanes } from "./tailview.ts";

const FALLBACK_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace";
const BASE_FONT = 14;
// Fill mode (on unless ?fill=off): every view on every device [lc120] (grid cells, single, zoom) holds the control lease underneath (the local mode stays observe) and resizes the
// REAL pane to what the stage shows at a fixed font (fillfont / singlefont, see parseFill). Design: docs/superpowers/specs/2026-11-29-fill-pty-design.md.
const FILL_CONFIG = parseFill(typeof location === "undefined" ? "" : location.search);
const INPUT_DIAG = parseInputDiag(typeof location === "undefined" ? "" : location.search); // ?inputdiag=1: the input events overlay (iOS dictation debugging)

type Phase = "connecting" | "live" | "closed";
type Created = ReturnType<typeof createTerminal<Terminal>>;

/** Imperative state of the current stream; kept out of Preact state because the socket handlers read it at event time. */
interface Live extends ControlState {
  made?: Created;
  /** Used width of this stream's frame (grows until the frame size changes); reset with every stream. */
  used?: { cols: number; rows: number; used: number };
  /** What the stage holds at the font it was measured at: for "Fit pane to this screen". */
  avail?: { cols: number; rows: number; font: number };
  /** A font that overflowed this stage size: the fit may not grow past it again (breaks grow/shrink cycles from cell rounding). */
  cap?: FitCap;
  /** The frame size last written to the CSS variables (an unchanged value is not written again). */
  frameVars?: string;
  /** The desk follows the end of a fixed-size view (false once the owner scrolled up). */
  stick?: boolean;
  /** Where the desk was left when it last followed the end (a different scrollTop later means the owner scrolled). */
  stickTop?: number;
  /** The title bar height reserved from the stage (grows only; see holdTitle). */
  title?: { key: string; h: number };
  sid?: number;
  established: boolean; // the first frame of this stream arrived: errors after that are not "the open failed"
  batch?: BatchedSend;
  /** Fill mode: a fill control request is out / the lease is held / the size last sent / wanted, and the debounce timer. */
  fillAsk?: boolean;
  /** Another device sets the size: no timer, see fitAway. */
  fit?: FitAway;
  fillHeld?: boolean;
  fillSent?: string;
  /** The stage from before the on-screen keyboard: the rows while it is up. */
  tall?: Tallest;
  fillWant?: string;
  fillTimer?: ReturnType<typeof setTimeout>;
  /** retry of a refused/lost fill lease: backoff (ms), do-not-ask-before time and its timer */
  fillBackoff?: number;
  fillHeldAt?: number;
  fillBlockedUntil?: number;
  fillRetry?: ReturnType<typeof setTimeout>;
}

const confirmOpen = (url: string) => {
  // the full URL first; opened without opener/referrer
  if (confirm(`Open this link?\n\n${url}`)) window.open(url, "_blank", "noopener,noreferrer");
};

/** True while the tab is in the background: its streams are closed and reopened (as observe) when it is visible again. */
function usePageHidden(): boolean {
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return hidden;
}

export interface PaneTerminalProps {
  session: string;
  pane: string;
  variant: PaneVariant;
  focused: boolean;
  /** Mounted but not on screen (a controlled pane while another is zoomed or chosen on a phone): it must receive no keys. */
  hidden: boolean;
  /** Another pane of this view is under control: this one releases its own control (one controlled pane per view). */
  controlledElsewhere: boolean;
  onFocus(): void;
  onZoom(): void;
  onControlChange(controlled: boolean): void;
}

export function PaneTerminal({ session, pane, variant, focused, hidden: offscreen, controlledElsewhere, onFocus, onZoom, onControlChange }: PaneTerminalProps) {
  useSignal(members); // the header face [lc94]
  const conn = useSignal(connection);
  const all = useSignal(trees);
  const [mode, setMode] = useState<"observe" | "control">("observe");
  const [pending, setPendingState] = useState(false); // a control request is out (L.pendingControl): shown as data-pending so the `r` shortcut treats the pane as controlled from the first key
  // data-pending shows only the USER's request (Take control): the automatic fill lease is held underneath, the UI stays observe, nothing the owner types goes anywhere (so `r` still works)
  const exposedPending = (): boolean => live.current.pendingControl && !live.current.fillAsk;
  const setPending = (v: boolean): void => { live.current.pendingControl = v; setPendingState(exposedPending()); };
  const [phase, setPhase] = useState<Phase>("connecting");
  const [reason, setReason] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [held, setHeld] = useState(false); // another browser holds control: offer "Take over"
  const [title, setTitle] = useState("");
  const [hasSel, setHasSel] = useState(false);
  const hasSelRef = useRef(false);
  hasSelRef.current = hasSel;
  const [reopen, setReopen] = useState(0);
  const hidden = usePageHidden(); // the browser tab is in the background
  const offscreenRef = useRef(offscreen);
  offscreenRef.current = offscreen;
  const scroll = useSignal(scrollState); // the history overlay
  const containers = useSignal(containersStatus); // which sessions are container sessions (their conversation stays on the screen view)
  const slot = useSignal(composerSlot); // the one reply dialog, shown inside the pane it belongs to
  const host = useRef<HTMLDivElement>(null);
  const desk = useRef<HTMLDivElement>(null);
  const frameEl = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ rows: 24, vis: 24, cut: 0, cursorHidden: false }); // rows of the pty, rows shown, rows cut above
  const [togglePending, setTogglePending] = useState(false);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const whole = useSignal(wholePanes).has(paneKey(session, pane));
  const [short, setShort] = useState(false);
  const live = useRef<Live>({ mode: "observe", ctrlArmed: false, pendingControl: false, established: false });
  const maxFont = useRef(maxFontFor(variant));
  maxFont.current = maxFontFor(variant);
  const variantRef = useRef(variant);
  variantRef.current = variant;
  const cb = useRef({ onControlChange, onFocus });
  cb.current = { onControlChange, onFocus };
  const refitNow = useRef<() => void>(() => {});
  const fillOn = useRef(false);
  const fillOk = FILL_CONFIG.on; // this view sizes the real pane
  const fillOkRef = useRef(fillOk);
  fillOkRef.current = fillOk;
  const [fillTick, setFillTick] = useState(0);
  const [fillHeldUi, setFillHeldUi] = useState(false); // L.fillHeld for rendering (the whole/tail toggle is not shown while fill holds the pane)
  const holdFill = (v: boolean) => { const L = live.current; L.fillHeld = v; L.fillHeldAt = v ? Date.now() : undefined; setFillHeldUi(v); };
  const [away, setAway] = useState<FitAway["away"]>(); // L.fit.away for rendering (the hint)
  const setFit = (next: FitAway) => { live.current.fit = next; setAway(next.away); };
  const fitDo = (e: Parameters<typeof fitAway>[1]) => {
    const L = live.current;
    const r = fitAway(L.fit ?? {}, e, Date.now());
    setFit(r.next);
    if (r.next.away !== undefined || r.ask) clearTimeout(L.fillRetry);
    if (r.ask) { L.fillBlockedUntil = undefined; setFillTick((n) => n + 1); }
  };

  const tree = all.get(session);
  const node = tree !== undefined && Object.hasOwn(tree.panes, pane) ? tree.panes[pane] : undefined;
  const instance = tree?.instance;
  const persona = tree !== undefined && node?.agent !== undefined ? personasOf(tree).get(pane) : undefined; // the room card's person, for the header avatar

  // 1. the xterm instance: one per (session, pane)
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const L = live.current;
    const refit = (contentDriven = false, depth = 0) => {
      const t = L.made?.term;
      const stageEl = desk.current?.parentElement; // .cell-body: never scrolls, so a scrollbar of the desk cannot change what the fit is measured from
      const frame = frameEl.current;
      const screen = el.querySelector<HTMLElement>(".xterm-screen");
      if (!t || !stageEl || !frame || !screen || stageEl.clientWidth === 0) return; // a display:none cell cannot be measured: keep the font instead of dropping to 8px
      const sr = screen.getBoundingClientRect();
      if (sr.width === 0 || sr.height === 0) return; // not rendered yet
      const dk = desk.current;
      const cur = t.options.fontSize ?? BASE_FONT;
      const cw = sr.width / t.cols; // px of one cell at the current font
      const ch = sr.height / t.rows;
      const fill = fillOkRef.current && L.fillHeld === true; // fill: the pty IS the stage (also while the user controls it: no resize, no flicker on take)
      const tail = variantRef.current === "cell" && !isWhole(paneKey(session, pane)) && !fill; // grid cells show the bottom 75 % at a bigger font
      const titleKey = termTitleKey({ stageW: stageEl.clientWidth, stageH: stageEl.clientHeight, variant: variantRef.current, fill, cols: t.cols, mode: L.mode, tail, scale: uiScale(uiText.get()) });
      const titleNow = frame.firstElementChild?.getBoundingClientRect().height ?? 0;
      // fill: the pty width (hence the frame and the header width) is the stage's, rows never feed back into it, so the header height is taken as measured (a height held from the narrow
      // frame before the first resize wrapped the header and cost two rows). The key has no mode: a controlling header or one with the Copy button (a text selection) that wraps keeps the plain observe height, so Take control and selecting text never resize the pane.
      L.title = fill ? ((L.mode === "control" || hasSelRef.current) && L.title?.key === titleKey ? L.title : { key: titleKey, h: titleNow }) : holdTitle(L.title, titleKey, titleNow);
      const titleH = L.title.h;
      const stage = stageOf({ w: stageEl.clientWidth, h: stageEl.clientHeight }, titleH, variantRef.current === "cell" ? CELL_STAGE_MARGIN : STAGE_MARGIN);
      const coarse = matchMedia("(pointer: coarse)").matches;
      const a = document.activeElement;
      const typing = coarse && (L.mode === "control" || (a instanceof HTMLElement && (a.matches("input, textarea") || a.isContentEditable))); // the on-screen keyboard may be up
      L.tall = tallest(L.tall, `${variantRef.current} ${stage.w}`, stage.h, typing); // on every refit, also while another device holds the size
      // the font follows the frame's USED width in terminal cells (herdr pads frames), never the padded one; it only grows until the frame size changes
      L.used = growUsed(L.used, { cols: t.cols, rows: t.rows, used: bufferCols(t.buffer.active, t.rows, t.cols) });
      const usedCols = Math.max(80, L.used.used);
      const step = fitStep({ stage, cw, ch, cur, rows: tail ? tailRows(t.rows) : t.rows, usedCols, cap: L.cap, min: MIN_FONT, max: maxFont.current, probe: variantRef.current === "cell" });
      L.cap = step.cap;
      const want = step.want;
      // the chosen terminal size (Settings > Text size) is read HERE, at call time: this closure is built once per terminal, so a captured value would never follow a change
      const chosen = termFont(termText.get());
      const fixed = terminalFont(variantRef.current, chosen, FILL_CONFIG.singleFontSet); // single and zoom only; undefined = Auto, a cell, or ?singlefont in the URL
      const small = coarse || matchMedia(PHONE_QUERY).matches; // a phone, a tablet or a narrow window
      const ff = fill ? fillFontFor(variantRef.current, FILL_CONFIG, chosen, { width: stage.w }, (f) => (cw / cur) * f, small) : undefined; // fill: the chosen font, but never under 80 (small: 32) real columns
      const font = ff ?? fixed ?? nextFont(variantRef.current, cur, want, contentDriven); // grid cells fit independently (each fills its own cell)
      if (font !== cur) {
        t.options.fontSize = font;
        if (depth < (variantRef.current === "cell" ? 6 : 3)) requestAnimationFrame(() => refit(false, depth + 1)); // measure again at the new font (cell sizes are not exactly linear)
      }
      // the frame wraps max(80, used) x rows cells at the font the terminal renders with now
      // in tail mode the frame is only as tall as the rows the stage holds; the rows above are clipped (CSS, see .term-wrap[data-cut])
      const vis = tail ? visibleRows(stage.h, ch, t.rows) : t.rows;
      const cut = t.rows - vis;
      const frameH = cut > 0 ? vis * ch : sr.height;
      const frameW = fill ? t.cols * cw : usedCols * cw;
      const vars = `${frameW}px ${frameH}px`;
      if (L.frameVars !== vars) { // the title bar's width follows --fw: an unchanged value must not wake the observer again
        L.frameVars = vars;
        frame.style.setProperty("--fw", `${frameW}px`);
        frame.style.setProperty("--fh", `${frameH}px`);
      }
      const attr = cutAttr(variantRef.current, cut);
      if (attr === undefined) el.removeAttribute("data-cut"); else if (el.getAttribute("data-cut") !== attr) el.setAttribute("data-cut", attr);
      L.avail = { cols: Math.floor(stage.w / cw), rows: Math.floor(stage.h / ch), font: cur };
      const cy = cursorViewRow(t.buffer.active, t.rows);
      const curHidden = cy !== undefined && cursorHidden(cy, cut);
      setView((v) => (v.rows === t.rows && v.vis === vis && v.cut === cut && v.cursorHidden === curHidden ? v : { rows: t.rows, vis, cut, cursorHidden: curHidden }));
      if (fill && font === cur && L.sid !== undefined) { // fill: size the real pane once per lease, again (debounced) when the stage changes
        const { cols, rows } = dimsAtFont(ff!, { cols: Math.floor(stage.w / cw), rows: fillRows({ now: Math.floor(stage.h / ch), small, typing, tall: Math.floor(L.tall.h / ch) }) }, ff!);
        const key = `${cols}x${rows}`;
        if (key === L.fillSent) { clearTimeout(L.fillTimer); L.fillWant = undefined; } // back to the size the pane has: nothing to send (A -> B -> A within the debounce)
        else if (key !== L.fillWant) {
          L.fillWant = key;
          clearTimeout(L.fillTimer);
          L.fillTimer = setTimeout(() => {
            const { sid, lease } = L;
            if (L.fillHeld && sid !== undefined && lease !== undefined) { send({ t: "term.resize", sid, lease, cols, rows }); L.fillSent = key; }
          }, L.fillSent === undefined ? 0 : 300);
        }
      }
      if (cut > 0) setTogglePending(false); // the cut is on screen: the chip no longer needs to be held as a button
      setShort(hintVisible(stage.h, frameH, ch));
      // a filled pane can be taller than the stage (keyboard up, a sideways phone), and so can a fixed size without fill: the desk scrolls and keeps showing the cursor (without fill: the end) unless the owner scrolled away
      if (dk && (fill || fixed !== undefined)) {
        const row = fill ? cy : undefined;
        const top = row === undefined ? undefined : screen.getBoundingClientRect().top - dk.getBoundingClientRect().top + dk.scrollTop + row * ch;
        const target = followTop({ cursorTop: top, cursorBottom: top === undefined ? undefined : top + ch, view: dk.clientHeight, full: dk.scrollHeight });
        const next = followDesk({ at: dk.scrollTop, left: L.stickTop, stick: L.stick, target, max: dk.scrollHeight - dk.clientHeight });
        L.stick = next.stick;
        if (next.move !== undefined) { dk.scrollTop = next.move; L.stickTop = dk.scrollTop; } else L.stickTop = next.left;
      }
    };
    let later: ReturnType<typeof setTimeout> | undefined;
    const settle = () => { refit(); requestAnimationFrame(() => refit()); };
    const settleLater = () => { later ??= setTimeout(() => { later = undefined; refit(true); }, 250); }; // content grows wider while a TUI draws
    refitNow.current = settle;
    L.stick = true; // a view that just opened follows
    L.stickTop = undefined;
    const batch = batchInput((s) => {
      const { sid, lease } = L;
      if (sid === undefined || lease === undefined || !canType(L.mode, offscreenRef.current)) return;
      for (const data of chunkPaste(s, PASTE_CHUNK)) send({ t: "term.input", sid, lease, data });
    }, 16, { max: MAX_PASTE, onOverflow: () => setNotice("Input dropped: more than 1 MB was waiting to be sent.") });
    L.batch = batch;
    const made = createTerminal<Terminal>(
      {
        mode: () => L.mode,
        openLink: confirmOpen,
        onTitle: setTitle,
        onDrop: () => setNotice("Input dropped: a single chunk was larger than 1 MB."),
        onSize: settle,
        onMultiline: pasteText,
        onData: (d) => {
          if (!canType(L.mode, offscreenRef.current)) return; // off screen: nothing is sent, whatever a soft keyboard still delivers
          let data = d;
          if (extraCtrl.get()) { data = ctrlOf(d) ?? d; extraCtrl.set(false); }
          batch(data);
        },
      },
      (o) => {
        const css = getComputedStyle(document.documentElement);
        return new Terminal({
          ...o, cols: 80, rows: 24, fontSize: BASE_FONT,
          fontFamily: css.getPropertyValue("--font-mono").trim() || FALLBACK_FONT,
          theme: termTheme((n) => css.getPropertyValue(n)),
        });
      },
    );
    L.made = made;
    made.term.open(el);
    const detachIme = attachIme(el, (s) => made.term.input(s, true), INPUT_DIAG); // iOS dictation replaces selected text: sent as backspaces + the new text, once
    // a palette change re-themes this terminal live (the attribute is already set when subscribers run): no resize, no reconnect
    // a text size change refits through the existing path (no new resize machinery): the font is read at call time by refit
    const textSub = termText.subscribe(settle);
    const uiSub = uiText.subscribe(settle);
    const paletteSub = palette.subscribe(() => { const cs = getComputedStyle(document.documentElement); made.term.options.theme = termTheme((n) => cs.getPropertyValue(n)); });
    const selSub = made.term.onSelectionChange(() => setHasSel(made.term.hasSelection()));
    const ro = new ResizeObserver(settle); // the stage (full size) and the title bar (its wrapping changes the room left for the terminal)
    if (desk.current) ro.observe(desk.current);
    if (frameEl.current?.firstElementChild) ro.observe(frameEl.current.firstElementChild);
    // paste: our rules, not xterm's. Observe drops it; control caps it at 1 MB and asks before multi-line pastes.
    const onPaste = (ev: ClipboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      pasteText(ev.clipboardData?.getData("text") ?? "");
    };
    el.addEventListener("paste", onPaste, true);
    made.term.onWriteParsed(settleLater);
    made.term.onScroll(settleLater); // wheel scrolling moves the cursor's view row (debounced; a refit never scrolls, so no loop)
    return () => {
      el.removeEventListener("paste", onPaste, true);
      detachIme();
      clearTimeout(later);
      clearTimeout(L.fillTimer);
      clearTimeout(L.fillRetry);
      ro.disconnect();
      textSub();
      uiSub();
      paletteSub();
      selSub.dispose();
      batch.cancel();
      made.dispose();
      L.made = undefined;
      L.batch = undefined;
    };
  }, [session, pane]);

  function pasteText(raw: string) {
    const L = live.current;
    if (!canType(L.mode, offscreenRef.current) || !L.made) return;
    const p = preparePaste(raw); // control characters first, then the cap and the multi-line check
    if (p === "too_large") { setNotice("Paste is larger than 1 MB: nothing was sent."); return; }
    if (p.multi && !confirm(`Paste ${p.lines} lines into this terminal?`)) return;
    L.made.paste(p.text);
  }

  // 2. the stream: opens as observe whenever the socket is up and the pane exists in the current tree. Never replayed by ws.ts.
  useEffect(() => {
    const L = live.current;
    if (!shouldStream({ connected: conn === "up", instance, paneKnown: node !== undefined, hidden })) return;
    if (instance === undefined) return;
    const sid = nextSid();
    L.sid = sid;
    L.established = false;
    L.used = undefined; // a new stream starts its own used-width estimate
    L.fillAsk = false; holdFill(false); L.fillSent = undefined; L.fillWant = undefined; clearTimeout(L.fillTimer);
    clearTimeout(L.fillRetry); L.fillBackoff = undefined; L.fillBlockedUntil = undefined; setFit({});
    endControl(L, L.batch);
    setPendingState(false);
    extraCtrl.set(false);
    setMode("observe");
    setHeld(false); // a "Take over" offer of the previous stream is stale
    setPhase("connecting");
    setReason(undefined);
    registerTerminal(sid, {
      onMsg(m: Extract<ServerMsg, { t: `term.${string}` }>) {
        if (m.t === "term.frame") {
          L.made?.applyFrame(m);
          L.established = true;
          setPhase("live");
        } else if (m.t === "term.mode") {
          if (m.mode === "control" && (m.fill === true || L.fillAsk)) { // a lease taken for fill mode: held underneath, the UI stays observe (no focus, no input)
            if (!L.fillAsk) return; // the owner pressed Take control meanwhile: that request stays pending (a size lease cannot type, its answer follows)
            setPending(false);
            if (!fillOn.current) { send({ t: "term.release", sid: L.sid ?? m.sid }); L.fillAsk = false; return; }
            L.lease = m.lease;
            setHeld(false); setNotice(undefined); // a retry that got the lease: the "controlled elsewhere" note is over
            holdFill(true);
            setFit({ askedAt: L.fit?.askedAt });
            L.fillBlockedUntil = undefined; // the backoff itself restarts only after a lease that was held long enough (fillRetryDelay)
            L.fillSent = undefined;
            L.fillWant = undefined;
            refitNow.current();
            return;
          }
          const was = L.mode;
          if (m.mode === "control") setFit({ askedAt: L.fit?.askedAt }); // the owner's own control: this view waits for nothing
          const refitNew = m.mode === "control" && refitOnNewLease({ prev: L.lease, next: m.lease, fillHeld: L.fillHeld === true && fillOn.current, fillSent: L.fillSent }); // read BEFORE the resets below: a new lease while the fill lease is held and NO fit was ever sent
          if (m.mode === "control") { // the user's own control in a fill cell: the lease keeps the cell size (fill goes on, nothing is resized on take)
            if (fillOn.current && !L.fillHeld) { holdFill(true); L.fillSent = undefined; L.fillWant = undefined; }
          } else if (L.fillHeld) { // the lease is gone
            const heldMs = L.fillHeldAt === undefined ? undefined : Date.now() - L.fillHeldAt;
            holdFill(false); L.fillSent = undefined; L.fillWant = undefined;
            if (heldMs !== undefined && heldMs >= 10_000) L.fillBackoff = undefined; // held long enough: the next refusals start over
            if (was !== "control" && fillOn.current) { L.fillAsk = false; fillRetry(heldMs); } // lost to another browser: ask again later (backoff). After the user's own Release the effect re-asks at once.
          } else if (L.fillAsk && L.pendingControl) { // the control child died before its first frame: ask again later (while still fill-active), silently
            const o = fillAskEnded(true, fillOn.current);
            if (o.clearAsk) L.fillAsk = false;
            if (o.retry) fillRetry();
          }
          if (m.mode === "observe" && was === "control") L.fillBackoff = undefined; // the user's own Release: a busy right after it waits the first step again
          L.mode = m.mode;
          L.lease = m.mode === "control" ? m.lease : undefined;
          if (refitNew) { L.fillWant = undefined; refitNow.current(); } // no fit was sent yet: send it now, under the new lease. A fit that was already sent stays applied: a take sends NOTHING
          setPending(false);
          L.batch?.cancel();
          setMode(m.mode);
          if (m.mode === "control") { setHeld(false); setNotice(undefined); if (!offscreenRef.current && terminalMayFocus()) L.made?.term.focus(); } // never while the reply dialog is open: the keyboard belongs to its textarea
          else if (was === "control") setNotice(fillOn.current ? undefined : "Control ended. Take control again to type."); // a fill cell takes the lease again by itself
        } else if (m.t === "term.fit") {
          if (m.state === "elsewhere") { setHeld(false); setNotice(undefined); } // another device only sets the size: an older "controls this pane" note is over
          if (m.state === "elsewhere" && L.fillAsk) { L.fillAsk = false; setPending(false); } // only our size ask is answered: a Take control stays pending
          fitDo(m.state);
        } else if (m.t === "term.resync") {
          setPhase("connecting");
        } else if (m.t === "term.closed") {
          endControl(L, L.batch);
          setPendingState(false);
          L.established = false;
          setMode("observe");
          setPhase("closed");
          setReason(m.reason ?? "closed");
        }
      },
      onError(code) {
        const asked = L.fillAsk === true; // a fill request (not the user's click) is what failed
        const r = controlError(L, code, L.batch);
        setPendingState(exposedPending()); // controlError / endControl may have cleared it
        if (r.kind === "busy") { setMode("observe"); setHeld(true); setNotice("Another browser controls this pane."); if (asked) L.fillAsk = false; if (fillOn.current) fitDo("busy"); } // asked again when the pane is free or this device is used
        else if (r.kind === "control_failed") {
          const o = fillAskEnded(asked, fillOn.current); // a background fill ask fails silently and is retried while the view is fill-active
          if (o.clearAsk) L.fillAsk = false;
          if (o.retry) fillRetry();
          if (o.notice) setNotice(`Could not take control (${code}).`);
        }
        else if (r.kind === "request_failed") setNotice(`Request failed (${code}).`);
        else if (!L.established) { setPhase("closed"); setReason(code); if (L.sid !== undefined) markStreamClosed(L.sid); } // the open itself failed (limit, not_found, incompatible)
        else setNotice(`Request failed (${code}).`);
      },
      // the socket went down or came back: the old sid and lease are dead, the UI must not claim control
      onConnection() {
        if (endControl(L, L.batch)) setNotice("Control ended. Take control again to type.");
        setPendingState(false);
        setMode("observe");
        extraCtrl.set(false);
        setReopen((n) => n + 1); // the stream effect must re-run even if no render happened between down and up
      },
      dispose() {},
    });
    send({ t: "term.open", sid, session, pane, instance });
    return () => {
      // socket loss, tree instance change, or leaving the view: control never survives it
      if (endControl(L, L.batch)) setNotice("Control ended. Take control again to type.");
      extraCtrl.set(false);
      send({ t: "term.close", sid });
      unregisterTerminal(sid);
      L.sid = undefined;
      L.established = false;
    };
  }, [session, pane, conn === "up", instance, node !== undefined, hidden, reopen]);

  // Ask again after a refused/lost fill lease, never in a storm: 1 s after a loss, then 2, 4, 8 ... 30 s while the other browser still holds it
  const fillRetry = (heldMs?: number) => {
    const L = live.current;
    const d = fillRetryDelay(L.fillBackoff, heldMs);
    L.fillBackoff = d;
    L.fillBlockedUntil = Date.now() + d;
    clearTimeout(L.fillRetry);
    L.fillRetry = setTimeout(() => setFillTick((n) => n + 1), d);
  };
  // using this device brings the size back [lc120]
  useEffect(() => onUse(() => { if (fillOn.current) fitDo("use"); }), []);
  // A live fill view on screen takes the lease by itself (never a takeover) and gives it back when it leaves the grid or goes off screen
  const fillActive = fillOk && !offscreen && phase === "live" && conn === "up";
  fillOn.current = fillActive;
  useEffect(() => {
    const L = live.current;
    if (!fillActive) {
      L.fillBlockedUntil = undefined; setFit({});
      if (L.fillHeld && L.mode === "observe" && L.sid !== undefined) send({ t: "term.release", sid: L.sid }); // the user's own control goes with them to the zoom
      if (L.fillHeld) { holdFill(false); L.fillAsk = false; if (L.mode === "observe") L.lease = undefined; L.fillSent = undefined; L.fillWant = undefined; clearTimeout(L.fillTimer); }
      return; // an outstanding request is released by the term.mode handler when it arrives
    }
    if (mode === "control" && L.lease !== undefined && !L.fillHeld) { holdFill(true); L.fillSent = undefined; L.fillWant = undefined; refitNow.current(); return; } // back in the grid while controlling
    if (mode === "observe" && !L.fillAsk && !L.pendingControl && L.sid !== undefined && L.fit?.away === undefined && Date.now() >= (L.fillBlockedUntil ?? 0)) {
      L.fillAsk = true;
      setPending(true); // so a `busy` answer takes the existing "controlled elsewhere" path
      if (!send({ t: "term.control", sid: L.sid, fill: inUse() ? "use" : "idle" })) { L.fillAsk = false; setPending(false); }
    }
  }, [fillActive, mode, held, reopen, fillTick]);

  const takeControl = (takeover: boolean) => {
    const sid = live.current.sid;
    if (sid === undefined) return;
    live.current.fillAsk = false; // an explicit Take control is the normal path (BEFORE the pending flag: a user request is exposed, a fill ask is not)
    setPending(true);
    setNotice(undefined);
    if (!send({ t: takeover ? "term.takeover" : "term.control", sid })) { setPending(false); setNotice("Not connected."); }
  };
  // the History button toggles the scrollable coloured history overlay (the only way to open it)
  const scrollOpen = scroll !== undefined && scroll.session === session && scroll.pane === pane;
  const openHistory = () => {
    if (scrollOpen) { closeScroll(); return; }
    if (instance === undefined || instance === "") return;
    openScroll(session, pane, instance, defaultView(node?.agent, isContainerSession(containers, session)));
  };
  const release = () => { const sid = live.current.sid; if (sid !== undefined) send({ t: "term.release", sid }); };
  const fitPane = () => {
    const { sid, lease, avail, made } = live.current;
    if (sid === undefined || lease === undefined || !made || !avail) return;
    const { cols, rows } = dimsAtFont(avail.font, avail, terminalFont(variant, termFont(termText.get()), FILL_CONFIG.singleFontSet) ?? 14); // the chosen font is the target (14 = today)
    if (!confirm(`Resize the real terminal of this pane to ${cols}×${rows}?\n\nAnyone using this pane in herdr will see it change.`)) return;
    send({ t: "term.resize", sid, lease, cols, rows });
  };
  const copySel = () => { const s = live.current.made?.term.getSelection(); if (s) void navigator.clipboard?.writeText(s).catch(() => setNotice("Copy was refused by the browser.")); };
  const pasteClip = () => { void navigator.clipboard?.readText().then(pasteText).catch(() => setNotice("Paste was refused by the browser.")); };

  // the one ExtraKeys row of the view sends its keys through here, to the controlled pane only
  useEffect(() => registerPaneIO(paneKey(session, pane), {
    key: (k: ExtraKey) => { if (live.current.mode === "control" && !offscreenRef.current) live.current.batch?.(keySeq(k, live.current.made?.term.modes.applicationCursorKeysMode ?? false)); },
  }), [session, pane]);

  // off screen: no keys may reach this terminal (a soft keyboard or a browser without focus fix-up would deliver them); back on screen: refit
  useEffect(() => {
    if (offscreen) { live.current.made?.term.blur(); extraCtrl.set(false); closeComposerFor(session, pane); closeScrollFor(session, pane); } // the dialog and the history overlay go with the pane (the draft and an in-flight prompt stay)
    else refitNow.current();
  }, [offscreen]);

  // leaving the pane (tab switch, pane closed) must not leave its dialogs to reopen later
  useEffect(() => () => { closeComposerFor(session, pane); closeScrollFor(session, pane); }, [session, pane]);

  // the layout changed around the terminal (zoom, back, phone): only its font is refitted, the instance and the stream stay
  useEffect(() => {
    live.current.stick = true; // a new layout follows again
    live.current.stickTop = undefined;
    refitNow.current();
    // the kept cell was moved in the DOM (zoom, back), which blurs the xterm: a controller keeps typing without clicking again
    if (canType(live.current.mode, offscreenRef.current) && terminalMayFocus()) live.current.made?.term.focus();
  }, [variant]);

  // one controlled pane per view: tell the view about our mode, and give control up when another pane took it
  useEffect(() => {
    cb.current.onControlChange(mode === "control");
    return () => cb.current.onControlChange(false);
  }, [mode]);
  useEffect(() => { if (shouldRelease(mode, controlledElsewhere)) release(); }, [mode, controlledElsewhere]);

  const onToggleWhole = () => {
    // the chip stays the same button while the fit settles (whole -> tail shows no cut for a few frames); width-limited panes never cut, so a timer ends it
    setTogglePending(true);
    clearTimeout(pendingTimer.current);
    pendingTimer.current = setTimeout(() => setTogglePending(false), 1000);
    toggleWhole(paneKey(session, pane));
    refitNow.current();
  };
  useEffect(() => () => clearTimeout(pendingTimer.current), []);
  const heading = headerText(title, node?.title ?? "");
  const label = node ? paneLabel(node) : sanitizeLabel(pane, 20);
  const controlling = mode === "control";
  return (
    <div
      class={`pane pane-${variant}${focused ? " pane-focused" : ""}`} data-testid="pane" data-mode={mode} data-pending={pending ? "control" : undefined} data-variant={variant}
      onPointerDown={() => cb.current.onFocus()} onFocusIn={() => cb.current.onFocus()}
    >
      {notice && <p class="banner-inline" role="status">{notice}</p>}
      {conn === "down" && <p class="banner-inline" role="status">Disconnected. This pane reopens read-only when the connection is back.</p>}
      {phase === "connecting" && node && conn === "up" && <p class="hint pane-hint" role="status">Connecting…</p>}
      {phase === "closed" && node && (
        <p class="banner-inline" role="status">Stream closed ({sanitizeLabel(reason ?? "closed", 40)}). <button type="button" onClick={() => setReopen((n) => n + 1)}>Reconnect</button></p>
      )}
      <div class="cell-body">
        <div class="desk" ref={desk}>
          <div class="term-frame" ref={frameEl} data-st={node?.status ?? "unknown"} data-mode={mode}>
            <PaneHeader
              variant={variant} label={label} title={heading} persona={persona} status={node?.status} controlling={controlling} canControl={phase === "live"}
              held={held} elsewhere={controlledElsewhere} hasSel={hasSel} hasInstance={instance !== undefined && instance !== ""}
              cwd={node?.cwd} rows={phase === "live" ? view.rows : undefined} vis={view.vis} cut={view.cut} whole={whole && !(fillOk && fillHeldUi)} togglePending={togglePending} cursorHidden={view.cursorHidden} onToggleWhole={onToggleWhole}
              onZoom={onZoom} onHistory={openHistory} historyOpen={scrollOpen} onReply={() => openComposer(session, pane)} onTakeControl={() => takeControl(false)} onTakeOver={() => takeControl(true)}
              onRelease={release} onFit={fillActive ? undefined : fitPane} onPaste={pasteClip} onCopy={copySel}
            />
            <div class="term-area">
              <div class="term-scroll"><div class="term-wrap" ref={host} aria-label={`Terminal ${label}`} /></div>
              {scroll !== undefined && scroll.session === session && scroll.pane === pane && instance !== undefined && (
                <ScrollHistory session={session} pane={pane} instance={instance} font={() => live.current.made?.term.options.fontSize ?? BASE_FONT} openLink={confirmOpen} onClose={closeScroll} />
              )}
            </div>
          </div>
        </div>
        {away === "elsewhere" && fillActive && !controlling && (
          <p class="frame-hint fit-elsewhere" role="status" data-testid="fit-elsewhere">
            <span>Fitted to your other device. Tap or click to fit it here.</span>
          </p>
        )}
        {short && variant !== "cell" && !fillActive && phase === "live" && (
          <p class="frame-hint" data-testid="size-hint">
            <span>herdr sets the size ({view.rows} rows)</span>
            {controlling && <button type="button" onClick={fitPane}>Fit pane to this screen</button>}
          </p>
        )}
      </div>
      {slot !== undefined && slot.session === session && slot.pane === pane && <ReplyDialog session={session} pane={pane} label={label} paneStatus={node?.status} onClose={() => closeComposerFor(session, pane)} />}
    </div>
  );
}
