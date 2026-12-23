// The avatar crop [lc91 C]: a square window on the picture, given by its centre in picture pixels and a zoom of 1..4 (1 = the whole short side). Pure: the component only feeds it
// pointer positions and keys. A drag moves the PICTURE, so the window goes the other way.
export interface Size { w: number; h: number }
export interface Crop { cx: number; cy: number; zoom: number }
export interface Point { x: number; y: number }

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 4;
export const AVATAR_MIN_EDGE = 128; // the server refuses a side under 16 px
export const AVATAR_MAX_EDGE = 512;

const within = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const sideOf = (s: Size, zoom: number): number => Math.min(s.w, s.h) / zoom;

/** The nearest crop inside the picture. */
export function clampCrop(c: Crop, s: Size): Crop {
  const zoom = Number.isFinite(c.zoom) ? within(c.zoom, ZOOM_MIN, ZOOM_MAX) : ZOOM_MIN;
  const half = sideOf(s, zoom) / 2;
  return { cx: within(c.cx, half, s.w - half), cy: within(c.cy, half, s.h - half), zoom };
}

export const initialCrop = (s: Size): Crop => ({ cx: s.w / 2, cy: s.h / 2, zoom: ZOOM_MIN });

export function cropRect(c: Crop, s: Size): { x: number; y: number; side: number } {
  const side = sideOf(s, c.zoom);
  return { x: c.cx - side / 2, y: c.cy - side / 2, side };
}

export const zoomTo = (c: Crop, s: Size, zoom: number): Crop => clampCrop({ cx: c.cx, cy: c.cy, zoom }, s);

const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The pointers moved from `before` to `after` (same order) over a view `view` px wide: one drags, the first two pinch. */
export function gesture(c: Crop, s: Size, before: readonly Point[], after: readonly Point[], view: number): Crop {
  if (view <= 0 || before.length === 0) return c;
  let { zoom } = c;
  let from = before[0]!;
  let to = after[0]!;
  if (before.length > 1) {
    const d = apart(before[0]!, before[1]!);
    if (d > 0) zoom = within(zoom * apart(after[0]!, after[1]!) / d, ZOOM_MIN, ZOOM_MAX);
    from = middle(before[0]!, before[1]!);
    to = middle(after[0]!, after[1]!);
  }
  const k = sideOf(s, zoom) / view;
  return clampCrop({ cx: c.cx - (to.x - from.x) * k, cy: c.cy - (to.y - from.y) * k, zoom }, s);
}

const ARROWS: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
const ZOOM_KEYS: Record<string, 1 | -1> = { "+": 1, "=": 1, "-": -1, _: -1 };

/** Arrows move, + and - zoom, Shift takes bigger steps; undefined for any other key. */
export function keyCrop(c: Crop, s: Size, key: string, shift: boolean): Crop | undefined {
  if (Object.hasOwn(ZOOM_KEYS, key)) return zoomTo(c, s, Math.round((c.zoom + ZOOM_KEYS[key]! * (shift ? 0.5 : 0.1)) * 100) / 100);
  if (!Object.hasOwn(ARROWS, key)) return undefined;
  const step = sideOf(s, c.zoom) / (shift ? 4 : 20);
  return clampCrop({ cx: c.cx - ARROWS[key]!.x * step, cy: c.cy - ARROWS[key]!.y * step, zoom: c.zoom }, s);
}

/** The side of the saved square: the crop's own pixels, within the limits. */
export const outputEdge = (side: number): number => within(Math.round(side), AVATAR_MIN_EDGE, AVATAR_MAX_EDGE);
