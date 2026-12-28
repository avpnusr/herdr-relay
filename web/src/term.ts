// Terminal glue around xterm.js. Hostile pane output is the threat model here (spec "Untrusted terminal output (H2)"):
//  - OSC 52 (clipboard) is swallowed and no ClipboardAddon is ever loaded;
//  - terminal queries (DA, DSR, DECRQM, XTVERSION, OSC colour queries, ...) are swallowed, so the pane can never make this
//    terminal "type" a reply into another pane's input (and `onData` is dropped outside control mode anyway);
//  - links only open through `isSafeLink` (http/https) after the UI showed the full URL;
//  - titles are sanitized text.
// herdr owns the pty size: frames resize xterm, nothing here ever resizes the real pty.
// herdr frames carry no DECCKM/bracketed-paste/mouse modes (docs/spike-m0.md, item 8): arrow keys in application-cursor apps and bracketed paste are best-effort; multi-line paste always asks for confirmation.
import type { ITerminalOptions, ITheme } from "@xterm/xterm";
import type { ErrorCode } from "../../src/shared/protocol.ts";
import { clampSize } from "../../src/server/ids.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import { isSafeLink, safeLinkHref } from "./safelink.ts";

export { isSafeLink, safeLinkHref };

/** The part of xterm's Terminal API used here; `@xterm/xterm` and `@xterm/headless` (tests) both satisfy it. */
export interface TermLike {
  readonly cols: number;
  readonly rows: number;
  readonly parser: {
    registerOscHandler(ident: number, cb: (data: string) => boolean): { dispose(): void };
    registerCsiHandler(id: { prefix?: string; intermediates?: string; final: string }, cb: () => boolean): { dispose(): void };
    registerDcsHandler(id: { prefix?: string; intermediates?: string; final: string }, cb: () => boolean): { dispose(): void };
  };
  onData(cb: (data: string) => void): { dispose(): void };
  onTitleChange(cb: (title: string) => void): { dispose(): void };
  write(data: string | Uint8Array, cb?: () => void): void;
  /** Only the screen's terminal has it; `@xterm/headless` does not. */
  paste?(data: string): void;
  resize(cols: number, rows: number): void;
  reset(): void;
  dispose(): void;
}

export interface Frame { full: boolean; width: number; height: number; bytes: string }

export interface TermOpts {
  onData(d: string): void;
  mode(): "observe" | "control";
  openLink(url: string): void;
  /** The sanitized title of the pane (OSC 0/2). */
  onTitle?(title: string): void;
  /** Input was refused (`too_large`: a chunk over 1 MB): the view tells the user. */
  onDrop?(reason: "too_large"): void;
  /** Typed text with a line break inside: not sent. The view asks as for a paste; without a handler it is dropped. */
  onMultiline?(text: string): void;
  /** The frame size changed (herdr resized the pane): the view refits the font. */
  onSize?(cols: number, rows: number): void;
}

export const SCROLLBACK = 5000;

// The validator lives in safelink.ts so markdown and terminal share one rule; re-exported above for existing callers.

/** Removes ESC, other C0 controls, DEL and C1 controls; keeps tab, LF and CR. */
// eslint-disable-next-line no-control-regex
export const stripControls = (s: string): string => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");

export const MAX_PASTE = 1024 * 1024;
export const PASTE_CHUNK = 32 * 1024;

/**
 * A paste is hostile text: controls go first (an ESC[201~ inside would end bracketed paste early and run the rest as commands),
 * then the cap and the multi-line check look at what will really be sent. A one-line paste loses its trailing line break: the terminal would run it unasked, so the owner presses Enter.
 */
export function preparePaste(raw: string): { text: string; lines: number; multi: boolean } | "too_large" {
  const text = stripControls(raw);
  if (text.length > MAX_PASTE) return "too_large";
  const line = text.replace(/\r?\n$/, "");
  const multi = line.search(/[\r\n]/) >= 0;
  return { text: multi ? text : line, lines: text.split(/\r\n|\r|\n/).length, multi };
}

// exactly one key: ESC, ESC + char (Alt), SS3 (ESC O x) or one CSI sequence; anything longer that starts with ESC is text
const KEY_SEQUENCE = /^\x1b(?:\[[0-?]*[ -\/]*[@-~]|O.|[^\x1b])?$/;
const WRAPPED = /^\x1b\[200~([\s\S]*)\x1b\[201~$/;

/**
 * Last filter on everything xterm emits as input while controlling. A single character or exactly one key sequence passes untouched; a bracketed paste
 * has its inside stripped again; everything else (IME, drop, ESC-led text) is stripped; a chunk over the cap is dropped (undefined).
 */
export function sanitizeInput(d: string): string | undefined {
  const w = WRAPPED.exec(d);
  if (w) return w[1].length > MAX_PASTE ? undefined : `\x1b[200~${stripControls(w[1])}\x1b[201~`;
  if (d.length > MAX_PASTE) return undefined;
  return d.length === 1 || KEY_SEQUENCE.test(d) ? d : stripControls(d);
}

/** Typed text that is not one key (a phone keyboard's clipboard suggestion) loses its trailing line break, as a one-line paste does [af2 A6-5]. */
const dropLineEnd = (d: string): string => d.replace(/(?<=[^\r\n])[\r\n]+$/, "");

/** What "control ended" means for the client: no lease, nothing pending, buffered keystrokes gone. Returns whether control was active. */
export interface ControlState { mode: "observe" | "control"; lease?: number; ctrlArmed: boolean; pendingControl: boolean }
export function endControl(s: ControlState, batch?: { cancel(): void }): boolean {
  const was = s.mode === "control";
  batch?.cancel();
  s.mode = "observe";
  s.lease = undefined;
  s.ctrlArmed = false;
  s.pendingControl = false;
  return was;
}

/** Sequences xterm would answer by emitting data: swallowing them keeps pane output from typing into the pane. */
function swallowQueries(term: TermLike): void {
  const csi = [
    { final: "c" }, { prefix: ">", final: "c" }, { prefix: "=", final: "c" }, // device attributes
    { final: "n" }, { prefix: "?", final: "n" }, // device status reports
    { intermediates: "$", final: "p" }, { prefix: "?", intermediates: "$", final: "p" }, // DECRQM
    { final: "t" }, // window ops (title/size reports)
    { prefix: ">", final: "q" }, // XTVERSION
    { final: "x" }, // DECREQTPARM
  ];
  for (const id of csi) term.parser.registerCsiHandler(id, () => true);
  term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => true); // DECRQSS
  for (const osc of [4, 10, 11, 12]) term.parser.registerOscHandler(osc, (data) => data.includes("?")); // colour queries only; sets still apply
}

export function decodeBase64(b64: string): Uint8Array | undefined {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

/**
 * Builds the terminal through `make` (the caller passes `o => new Terminal(o)`; tests pass a headless one) and wires the safety rules.
 * `term.open` and the FitAddon stay with the caller (they need the DOM).
 */
export function createTerminal<T extends TermLike>(opts: TermOpts, make: (o: ITerminalOptions) => T): {
  term: T;
  applyFrame(f: Frame): void;
  /** The one way to paste: what comes out of it keeps its line breaks, the caller has asked already. */
  paste(text: string): void;
  dispose(): void;
} {
  const term = make({
    scrollback: SCROLLBACK,
    cursorBlink: false,
    convertEol: false,
    allowProposedApi: false,
    linkHandler: {
      allowNonHttpProtocols: false,
      activate: (_ev, text) => { const href = safeLinkHref(text); if (href !== undefined) opts.openLink(href); },
    },
  });
  let pasting = false; // term.paste emits its data before it returns
  const subs = [
    term.onData((d) => {
      if (opts.mode() !== "control") return; // observe: nothing leaves the browser
      const out = sanitizeInput(d);
      if (out === undefined) opts.onDrop?.("too_large");
      else if (pasting || KEY_SEQUENCE.test(out)) opts.onData(out);
      else {
        const typed = dropLineEnd(out);
        if (/[\r\n]/.test(typed) && /[^\r\n]/.test(typed)) opts.onMultiline?.(out); // it would run a line unasked [af2 A6-5]
        else opts.onData(typed);
      }
    }),
    term.onTitleChange((t) => opts.onTitle?.(sanitizeLabel(t))),
    term.parser.registerOscHandler(52, () => true), // clipboard read/write from pane output: never
  ];
  swallowQueries(term);

  return {
    term,
    applyFrame(f) {
      const bytes = typeof f.bytes === "string" ? decodeBase64(f.bytes) : undefined;
      if (bytes === undefined || !Number.isFinite(f.width) || !Number.isFinite(f.height)) return; // a broken frame is dropped, the server resyncs
      const w = clampSize(f.width);
      const h = clampSize(f.height);
      if (term.cols !== w || term.rows !== h) {
        term.resize(w, h);
        opts.onSize?.(w, h);
      }
      if (f.full) term.reset(); // a full frame is a complete screen: drop what was there
      term.write(bytes);
    },
    paste(text) {
      pasting = true;
      try { term.paste?.(text); } finally { pasting = false; }
    },
    dispose() {
      for (const s of subs) s.dispose();
      term.dispose();
    },
  };
}

/** Input (keys, paste, focus) is accepted only under control and while the pane is on screen. */
export const canType = (mode: "observe" | "control", offscreen: boolean): boolean => mode === "control" && !offscreen;

export const NORMAL_MAX_FONT = 18;
/** A zoomed terminal may grow to 1.6x of the 14px base (spec: zoom scales the font up, capped). */
export const ZOOM_MAX_FONT = 22;
export type PaneVariant = "cell" | "zoom" | "single";
export const maxFontFor = (v: PaneVariant): number => (v === "zoom" ? ZOOM_MAX_FONT : NORMAL_MAX_FONT);

/**
 * Content-driven GROWTH under 2px is ignored (a redrawing TUI must not make the text jump); shrinking always applies, otherwise a line that
 * just got wider would be clipped. A resize-driven fit stays exact.
 */
export const hysteresis = (current: number, next: number, contentDriven: boolean): number =>
  contentDriven && next > current && next - current < 2 ? current : next;

export const MIN_FONT = 8;
/** Space kept free around the frame inside the stage (desk margin) and the frame's own border, in px per axis. */
export const STAGE_MARGIN = 12;
/** A grid cell keeps a smaller edge (4px of desk padding per side): the terminal should fill its cell. */
export const CELL_STAGE_MARGIN = 8;
export const FRAME_BORDER = 2;
const MIN_FRAME_COLS = 80;

export interface StageFitResult { font: number; cols: number; rows: number; w: number; h: number }

/**
 * The font that makes a frame of max(80, used) x rows cells fit the STAGE (the full-size box the terminal lives in), from the stage's pixel size
 * and the cell size per point of font (`cell`: px of one cell at font size 1, measured from the rendered terminal). It never looks at the frame's
 * own size, so a bigger window always gives a bigger font. `w`/`h` are the frame's px size at that font; they may exceed the stage at the floor
 * (the stage then scrolls instead of clipping).
 */
export function stageFit(
  stage: { w: number; h: number }, cell: { w: number; h: number }, frame: { cols: number; rows: number }, o: { min: number; max: number },
): StageFitResult {
  const cols = Math.max(MIN_FRAME_COLS, frame.cols);
  const rows = Math.max(1, frame.rows);
  const fit = Math.floor(Math.min(stage.w / (cols * cell.w), stage.h / (rows * cell.h)));
  const font = Math.max(o.min, Math.min(o.max, Number.isFinite(fit) ? fit : o.min));
  return { font, cols, rows, w: cols * cell.w * font, h: rows * cell.h * font };
}

/**
 * The title bar's height depends on the frame's width, which depends on the font: at 15px it wraps to two rows, at 14px to one, so "what fits" would
 * flip between them (measured in a real browser). The reserved height therefore only grows while the stage (and mode/variant) stays the same.
 */
export function holdTitle(prev: { key: string; h: number } | undefined, key: string, h: number): { key: string; h: number } {
  return prev?.key === key ? { key, h: Math.max(prev.h, h) } : { key, h };
}

/** The stage a frame is fitted to: the body's pixels minus the desk margin, the frame border and the title bar. */
export const stageOf = (body: { w: number; h: number }, titleH: number, margin: number): { w: number; h: number } =>
  ({ w: body.w - margin - FRAME_BORDER, h: body.h - margin - FRAME_BORDER - titleH });

/**
 * The font to apply. Grid cells fit independently and apply every change (filling the cell matters more than identical fonts between
 * neighbours, and the fit itself rests: fitStep never shrinks a font that was measured to fit and caps an overshoot). Single and zoom keep the
 * content-driven hysteresis.
 */
export const nextFont = (variant: PaneVariant, current: number, target: number, contentDriven: boolean): number =>
  variant === "cell" ? target : hysteresis(current, target, contentDriven);

/** `key` = the stage (px) and rows the overshoot was measured for; `cols` = the used width then (wider content overshoots at least as much). */
export interface FitCap { key: string; cols: number; font: number }

/**
 * One fit decision from what was measured at the current font (`cw`/`ch` = px of one cell). Cell sizes are not linear in the font (xterm
 * rounds), so a font predicted from the current one can overflow the stage; then it is capped one below for this exact stage size, which
 * stops a grow/shrink flip. A different stage size or row count drops the cap; a wider used width keeps it. A fitting font probes one step up until capped.
 */
export function fitStep(i: {
  stage: { w: number; h: number }; cw: number; ch: number; cur: number; rows: number; usedCols: number; cap?: FitCap; min: number; max: number; probe?: boolean;
}): { want: number; cap?: FitCap } {
  const cols = Math.max(MIN_FRAME_COLS, i.usedCols);
  const key = `${Math.round(i.stage.w)}x${Math.round(i.stage.h)}x${i.rows}`;
  // a cap stays valid while only the used width GROWS (a TUI streaming wider lines must not make the font flash one px bigger per step)
  let cap = i.cap?.key === key && cols >= i.cap.cols ? i.cap : undefined;
  const over = cols * i.cw > i.stage.w + 0.5 || i.rows * i.ch > i.stage.h + 0.5;
  if (over && i.cur > i.min) cap = { key, cols, font: i.cur - 1 };
  const fit = stageFit(i.stage, { w: i.cw / i.cur, h: i.ch / i.cur }, { cols, rows: i.rows }, { min: i.min, max: i.max }).font;
  // a font that was MEASURED to fit is never shrunk on a prediction (float rounding at an exact fit would flip f <-> f-1). Because xterm rounds
  // its cells to whole pixels the prediction from a small font is pessimistic (8px: 5x9 cells although 9px fits too), so a fitting font also
  // PROBES one step up (`probe`, grid cells only: single and zoom keep their exact look) until an overshoot capped it for this stage: the overshoot costs one frame, then the cap holds and the fit rests.
  const want = Math.min(over ? fit : Math.max(fit, i.probe === true ? i.cur + 1 : i.cur), cap?.font ?? Infinity);
  return { want: Math.max(i.min, Math.min(i.max, want)), ...(cap !== undefined ? { cap } : {}) };
}

/** Fill mode options from the URL query: on unless `?fill=off` (the old `fill=pty` still means on); `fillfont` = the grid cell font, `singlefont` = the single view font (both 8..18, default 14). */
export function parseFill(search: string): { on: boolean; font: number; singleFont: number; singleFontSet: boolean } {
  const q = new URLSearchParams(search);
  const pick = (name: string, dflt: number) => { const n = Math.round(Number(q.get(name))); return n >= 8 && n <= 18 ? n : dflt; };
  // singleFontSet: ?singlefont is present at all. An invalid value keeps the default 14 but the option still counts as set: the URL wins over the Text size setting.
  return { on: q.get("fill") !== "off", font: pick("fillfont", 14), singleFont: pick("singlefont", 14), singleFontSet: q.has("singlefont") };
}

/** The wait before a fill view asks for its lease again: 2, 4, 8, 16, 30 s (cap); after a lease that was held for 10 s or more the next loss starts over at 1 s. */
export const fillRetryDelay = (prev: number | undefined, heldMs: number | undefined): number =>
  heldMs !== undefined && heldMs >= 10_000 ? 1000 : Math.min(30_000, (prev ?? 1000) * 2);
/** What follows a control request that failed or whose child died: a background fill ask is always forgotten (and never shown as an error); it is retried only while the view is still fill-active. */
export const fillAskEnded = (asked: boolean, active: boolean): { clearAsk: boolean; retry: boolean; notice: boolean } =>
  ({ clearAsk: asked, retry: asked && active, notice: !asked });
/**
 * A control confirmation with a lease the pane was not fitted under, while the fill lease is held: re-fit ONLY when NO fit was ever sent (`fillSent` undefined). A fit that was already sent
 * stays applied on the server (a re-take spawns at the applied size), so a take must stay resize-free: no term.resize at all. The same lease confirmed twice is not a change.
 */
export const leaseChanged = (prev: number | undefined, next: number | undefined): boolean => next !== undefined && next !== prev;
export const refitOnNewLease = (o: { prev: number | undefined; next: number | undefined; fillHeld: boolean; fillSent: string | undefined }): boolean => leaseChanged(o.prev, o.next) && o.fillHeld && o.fillSent === undefined;
/**
 * A view that lost the size of its pane to another device (`elsewhere`), or was refused it (`busy`: somebody pressed Take control there), waits WITHOUT a timer [lc120]:
 * it asks again when the server says the pane is `free`, or when its owner uses this device (at most once per second, so two people cannot flap a pane).
 */
export interface FitAway { away?: "elsewhere" | "busy"; askedAt?: number }
export function fitAway(s: FitAway, e: "elsewhere" | "busy" | "free" | "use", now: number): { next: FitAway; ask: boolean } {
  if (e === "elsewhere" || e === "busy") return { next: { ...s, away: e }, ask: false };
  if (e === "free") return { next: {}, ask: true };
  if (s.away === undefined || (s.askedAt !== undefined && now - s.askedAt < 1000)) return { next: s, ask: false };
  return { next: { askedAt: now }, ask: true };
}
export const fillFont = (variant: PaneVariant, f: { font: number; singleFont: number }): number => (variant === "cell" ? f.font : f.singleFont);

/**
 * The fixed terminal font chosen in Settings > Text size for the single and zoom views; undefined = today's rule (Auto, grid cells, and ?singlefont in the URL, which wins).
 */
export const terminalFont = (variant: PaneVariant, choice: number | undefined, urlSingleFontSet: boolean): number | undefined =>
  variant === "cell" || choice === undefined || urlSingleFontSet ? undefined : choice;

/** The fewest real columns the chosen font may leave on a phone or tablet [lc120]: readable text, so no 80-column minimum there. */
export const SMALL_MIN_COLS = 32;
/**
 * The font of a FILL view (the real pane is sized to the stage at this font). Grid cells keep `fillfont`. Single and zoom use the chosen font unless the URL set one; the real pane then
 * never gets fewer than 80 columns on a desktop and 32 on a phone or tablet (`small`, where Auto is the 14 px of `singleFont`): while the stage holds fewer, the font shrinks (never below MIN_FONT).
 * `cellWidthAt(font)` = px of one cell at that font (the same measurement the fit uses).
 */
export function fillFontFor(
  variant: PaneVariant, f: { font: number; singleFont: number; singleFontSet: boolean }, choice: number | undefined, stage: { width: number }, cellWidthAt: (font: number) => number, small = false,
): number {
  if (variant === "cell" || f.singleFontSet || (choice === undefined && !small)) return fillFont(variant, f);
  const least = small ? SMALL_MIN_COLS : MIN_FRAME_COLS;
  let font = choice ?? f.singleFont;
  while (font > MIN_FONT && Math.floor(stage.width / cellWidthAt(font)) < least) font -= 1;
  return font;
}

/** The fewest rows of a phone or tablet fill: pi's input box and status line stay on the real screen (the server reads them). */
export const SMALL_MIN_ROWS = 12;
/** The tallest stage (px) seen at `at` (view and width) while `typing`, else the present one [lc120]: only the on-screen keyboard is ignored; a turn or a shorter layout starts over. */
export interface Tallest { at: string; h: number }
export const tallest = (prev: Tallest | undefined, at: string, h: number, typing: boolean): Tallest => ({ at, h: typing && prev?.at === at ? Math.max(prev.h, h) : h });
/** The rows to ask for [lc120]: while the owner types on a touch device the keyboard takes rows away from the stage, so the pane gets the rows of the `tall` stage. */
export const fillRows = (o: { now: number; small: boolean; typing: boolean; tall?: number }): number =>
  o.small ? Math.max(SMALL_MIN_ROWS, o.now, o.typing ? o.tall ?? 0 : 0) : o.now;

/** The rows under the cursor that stay visible with it: pi's box border and status lines. */
const ROWS_UNDER_CURSOR = 3;
/** Where the desk of a view taller than its stage is scrolled to [lc120]: the cursor row (px from the top of the content), else the end. */
export function followTop(o: { cursorTop?: number; cursorBottom?: number; view: number; full: number }): number {
  const end = Math.max(0, o.full - o.view);
  if (o.cursorTop === undefined || o.cursorBottom === undefined) return end;
  return Math.max(0, Math.min(end, o.cursorTop, o.cursorBottom + ROWS_UNDER_CURSOR * (o.cursorBottom - o.cursorTop) - o.view));
}
/**
 * The desk follows `target` until the owner scrolls away (no scroll listener: the desk is then not where we `left` it) and again once they are back there.
 * `max` = the furthest it can scroll (a browser that clamped the position is not the owner). `move` = scroll there now.
 */
export function followDesk(o: { at: number; left?: number; stick?: boolean; target: number; max: number }): { stick: boolean; left?: number; move?: number } {
  if (o.max <= 1) return { stick: true };
  const moved = o.left !== undefined && Math.abs(o.at - Math.min(o.left, o.max)) > 1;
  const stick = moved ? Math.abs(o.at - o.target) <= 2 : o.stick !== false;
  if (!stick) return { stick, left: o.left };
  return Math.abs(o.at - o.target) > 1 ? { stick, left: o.target, move: o.target } : { stick, left: o.at };
}

/** The key of the reserved title-bar height (holdTitle): the stage, variant, fill/mode AND the interface scale (a smaller scale must be able to shrink the held height again). */
export const termTitleKey = (o: { stageW: number; stageH: number; variant: PaneVariant; fill: boolean; cols: number; mode: "observe" | "control"; tail: boolean; scale: number }): string =>
  `${o.stageW}x${o.stageH}/${o.variant}/${o.fill ? `fill${o.cols}` : `${o.mode}/${o.tail ? "tail" : "whole"}`}/ui${o.scale}`;

/** Grid cells fit `tailRows(rows)` instead of all rows: the bigger font shows the bottom of the pane and the top rows are cut. */
export const TAIL_FRACTION = 0.75;
export const tailRows = (rows: number): number => Math.max(1, Math.ceil(TAIL_FRACTION * rows));
/** The rows a stage of `stageH` px holds at `ch` px per row, 1..rows; same 0.5 px tolerance as fitStep's overflow test, so what fitStep accepted is visible. */
export const visibleRows = (stageH: number, ch: number, rows: number): number => Math.max(1, Math.min(rows, Math.floor((stageH + 0.5) / ch)));
/** The cursor's row in the viewport (xterm's cursorY counts from baseY, the clip cuts viewport rows); undefined when scrolled out of the view. */
export const cursorViewRow = (b: { baseY: number; cursorY: number; viewportY: number }, rows: number): number | undefined => {
  const y = b.baseY + b.cursorY - b.viewportY;
  return y >= 0 && y < rows ? y : undefined;
};
/** The cursor row lies in the `cut` rows hidden above the clip. */
export const cursorHidden = (cursorY: number, cut: number): boolean => cut > 0 && cursorY < cut;

/**
 * The used width of a stream only grows until the frame size (cols x rows) changes, so a TUI that redraws narrower content does not make the
 * frame jump. Reset by a new stream (pass undefined).
 */
export function growUsed(prev: { cols: number; rows: number; used: number } | undefined, now: { cols: number; rows: number; used: number }): { cols: number; rows: number; used: number } {
  return prev !== undefined && prev.cols === now.cols && prev.rows === now.rows ? { ...now, used: Math.max(prev.used, now.used) } : now;
}

/** The "herdr sets the size" hint: only when the centered frame leaves a spare cell row above and below it in the stage (rounding must not flicker it). */
export const hintVisible = (stageH: number, frameH: number, cellH: number): boolean => stageH - frameH >= 2 * cellH;

interface CellLike { getChars(): string; getWidth(): number }
/**
 * The used width of the visible rows measured in terminal CELLS: the column after the rightmost cell that holds a non-blank character
 * (a wide character occupies two). `string.length` would undercount CJK text and surrogate pairs.
 */
export function bufferCols(
  buf: { viewportY: number; getNullCell?(): CellLike; getLine(y: number): { getCell(x: number, cell?: CellLike): CellLike | undefined } | undefined },
  rows: number,
  cols: number,
): number {
  let used = 0;
  const scratch = buf.getNullCell?.(); // one cell object for every probe: a refit looks at up to rows x cols cells
  for (let y = 0; y < rows; y++) {
    const line = buf.getLine(buf.viewportY + y);
    if (!line) continue;
    for (let x = cols - 1; x >= used; x--) {
      const cell = line.getCell(x, scratch);
      const ch = cell?.getChars() ?? "";
      if (cell && ch.trim() !== "") { used = Math.max(used, x + Math.max(1, cell.getWidth())); break; }
    }
  }
  return used;
}

/**
 * xterm's colours come from the page's palette tokens (named theme keys, values trimmed), so a terminal and its cell share one background and a palette
 * change re-themes it live. `read` = getComputedStyle(...).getPropertyValue. A missing token leaves its key out (xterm's default), except the background/foreground (the fixed dark terminal pair).
 */
export function termTheme(read: (name: string) => string): ITheme {
  const v = (name: string) => read(name).trim() || undefined;
  const ansi = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
  const theme: ITheme = {
    background: v("--term-bg") ?? "#101319", foreground: v("--term-fg") ?? "#e3e6ea",
    cursor: v("--term-cursor"), cursorAccent: v("--term-cursor-accent"), selectionBackground: v("--term-sel"),
  };
  ansi.forEach((k, i) => { theme[k] = v(`--ansi-${i}`); });
  for (const k of Object.keys(theme) as (keyof ITheme)[]) if (theme[k] === undefined) delete theme[k];
  return theme;
}

/** Cols/rows the container would hold at `target` font size, for "Fit pane to this screen". */
export function dimsAtFont(current: number, fit: { cols: number; rows: number }, target = 14): { cols: number; rows: number } {
  const k = current / target;
  return { cols: clampSize(Math.floor(fit.cols * k)), rows: clampSize(Math.floor(fit.rows * k)) };
}

export type BatchedSend = ((s: string) => void) & { cancel(): void };

/**
 * Coalesces everything typed within `ms` into one send. `cancel()` drops what is still buffered (disconnect, mode change).
 * With `limit`, a batch never holds more than `max` characters: the excess and everything after it in the same batch is dropped and `onOverflow` is told once.
 */
export function batchInput(send: (s: string) => void, ms = 16, limit?: { max: number; onOverflow(): void }): BatchedSend {
  let buf = "";
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      over = false; // the flush also ends an overflow, even when nothing was buffered
      const out = buf;
      buf = "";
      if (out !== "") send(out);
    }, ms);
  };
  const fn = ((s: string) => {
    if (over) return; // after an overflow the rest of this batch goes too: input with a missing middle is worse than none
    if (limit && buf.length + s.length > limit.max) {
      over = true;
      limit.onOverflow();
      arm();
      return;
    }
    buf += s;
    arm();
  }) as BatchedSend;
  fn.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    buf = "";
    over = false;
  };
  return fn;
}

/** Splits at `max` UTF-16 units without cutting a surrogate pair; order is kept. */
export function chunkPaste(s: string, max: number): string[] {
  if (max < 2) throw new RangeError("max must be at least 2");
  const out: string[] = [];
  for (let i = 0; i < s.length;) {
    let end = Math.min(s.length, i + max);
    if (end < s.length) {
      const c = s.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--; // do not split a surrogate pair
    }
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}

/** A single character typed while Ctrl is armed becomes its control code ("c" -> ETX); anything else is left alone. */
export function ctrlOf(d: string): string | undefined {
  if (d.length !== 1) return undefined;
  const c = d.toUpperCase().charCodeAt(0);
  return c >= 0x40 && c <= 0x5f ? String.fromCharCode(c & 0x1f) : undefined;
}

export type ExtraKey = "esc" | "tab" | "up" | "down" | "left" | "right";

/** Byte sequence of an extra key; arrows honour the application cursor mode the program switched on. */
export function keySeq(k: ExtraKey, appCursor: boolean): string {
  switch (k) {
    case "esc": return "\x1b";
    case "tab": return "\t";
    case "up": return appCursor ? "\x1bOA" : "\x1b[A";
    case "down": return appCursor ? "\x1bOB" : "\x1b[B";
    case "right": return appCursor ? "\x1bOC" : "\x1b[C";
    case "left": return appCursor ? "\x1bOD" : "\x1b[D";
  }
}

/** Streams exist only while the socket is up, the pane is in the current tree, and the tab is visible (spec: streams of hidden tabs are closed). */
export function shouldStream(s: { connected: boolean; instance: string | undefined; paneKnown: boolean; hidden: boolean }): boolean {
  return s.connected && !s.hidden && s.paneKnown && s.instance !== undefined && s.instance !== "";
}

export type ControlErrorKind =
  | { kind: "busy" } // another browser holds the pane: offer "Take over"
  | { kind: "control_failed"; code: ErrorCode }
  | { kind: "request_failed"; code: ErrorCode }
  | { kind: "none" }; // not about control: the caller decides (e.g. a failed open)

/**
 * An error attributed to this stream. `busy` may arrive with or without a preceding `term.mode control`: either way control is dropped
 * and "Take over" is offered, and "Controlling" is never shown on the strength of a request alone (only `term.mode control` sets it).
 */
export function controlError(s: ControlState, code: ErrorCode, batch?: { cancel(): void }): ControlErrorKind {
  if (code === "busy" && (s.pendingControl || s.mode === "control")) {
    endControl(s, batch);
    return { kind: "busy" };
  }
  if (s.pendingControl) {
    s.pendingControl = false;
    return { kind: "control_failed", code };
  }
  if (s.mode === "control") return { kind: "request_failed", code };
  return { kind: "none" };
}
