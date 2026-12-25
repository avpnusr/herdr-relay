// [lc54 F1] The pure layout of the work timeline: lane rows, bar and link geometry, axis ticks and the texts of a bar. No DOM, no signals, no Date.now();
// time zone through the LOCAL getters of `new Date(ms)`. Every function takes plain data and never throws on hostile numbers (NaN, Infinity, huge).
import type { TimelineAnswer, TimelineBar, TimelineLink } from "../../src/shared/timeline.ts";

export const ROW_H = 56; // one lane row; the HTML label column and the SVG rows share it (a test of the view pins that)
export const GROUP_H = 24;
export const AXIS_H = 28;
export const BAR_H = 36;
export const MIN_BAR_PX = 3;
export const ZOOM_HOURS = [1, 3, 6, 12, 24, 72, 168, 744] as const; // hours per screen
export const MIN_TICK_PX = 70;

const MAX_X = 1e7; // a coordinate beyond this is clamped: the SVG stays valid for any input
const FALLBACK_PPM = 1e-6;
const finite = (n: number): number => (Number.isFinite(n) ? n : 0);
const clampX = (n: number): number => Math.max(-MAX_X, Math.min(MAX_X, n));
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Pixels per millisecond for a zoom (hours per screen) and the viewport width; a zero, negative or non-finite input gives a small positive fallback. */
export function pxPerMs(zoomHours: number, viewportPx: number): number {
  const p = viewportPx / (zoomHours * 3_600_000);
  return Number.isFinite(p) && p > 0 ? p : FALLBACK_PPM;
}

// --- rows ---
export type Row = { kind: "group"; group: string; y: number; plain?: true } | { kind: "lane"; lane: number; group: string; y: number; plain?: true };

interface Grp { group: string; plain: boolean; lanes: number[] }

/** Team groups by name, then groups of plain lanes by name; lanes of a group: `lead` first, then by role, then in answer order. A team and a plain group with one label stay two groups. */
function groups(a: TimelineAnswer): Grp[] {
  const lanes = Array.isArray(a?.lanes) ? a.lanes : [];
  const by = new Map<string, Grp>();
  lanes.forEach((l, i) => {
    const plain = l?.plain === true;
    const group = String(l?.group ?? "");
    const key = `${plain ? "p" : "t"}:${group}`;
    let g = by.get(key);
    if (g === undefined) by.set(key, (g = { group, plain, lanes: [] }));
    g.lanes.push(i);
  });
  const role = (i: number): string => String(lanes[i]?.role ?? "");
  for (const g of by.values()) g.lanes.sort((x, y) => Number(role(y) === "lead") - Number(role(x) === "lead") || cmp(role(x), role(y)) || x - y);
  return [...by.values()].sort((x, y) => Number(x.plain) - Number(y.plain) || cmp(x.group, y.group));
}

/** The rows from y 0. `onlyGroup` (the phone's one group) keeps the groups with that label; `onlyPlain` narrows it to the plain or the team one. */
export function buildRows(a: TimelineAnswer, onlyGroup?: string, onlyPlain?: boolean): Row[] {
  const rows: Row[] = [];
  let y = 0;
  for (const g of groups(a)) {
    if (onlyGroup !== undefined && (g.group !== onlyGroup || (onlyPlain !== undefined && g.plain !== onlyPlain))) continue;
    rows.push({ kind: "group", group: g.group, y, ...(g.plain ? { plain: true as const } : {}) });
    y += GROUP_H;
    for (const lane of g.lanes) {
      rows.push({ kind: "lane", lane, group: g.group, y, ...(g.plain ? { plain: true as const } : {}) });
      y += ROW_H;
    }
  }
  return rows;
}

/** A chart of one team and nothing else needs no header over its lanes [lc98-f11]. */
export function loneTeam(rows: Row[]): Row[] {
  const heads = rows.filter((r) => r.kind === "group");
  return heads.length === 1 && heads[0]!.plain !== true ? rows.flatMap((r) => (r.kind === "group" ? [] : [{ ...r, y: r.y - GROUP_H }])) : rows;
}

/** The phone's group select: the same order as the rows. */
export function groupChoices(a: TimelineAnswer): { group: string; plain: boolean; lanes: number }[] {
  return groups(a).map((g) => ({ group: g.group, plain: g.plain, lanes: g.lanes.length }));
}

// --- geometry ---
export const markX = (ts: number, from: number, ppm: number): number => clampX(finite((ts - from) * ppm));
export const nowX = markX;
export const chartWidth = (from: number, to: number, ppm: number): number => Math.max(0, clampX(finite((to - from) * ppm)));

/** A bar's rectangle in its lane row; a shorter bar than MIN_BAR_PX is drawn that wide (a 1 ms period must stay visible). */
export function barRect(b: { s: number; e: number }, from: number, ppm: number, row: Row): { x: number; y: number; w: number; h: number } {
  return { x: markX(b.s, from, ppm), y: finite(row.y) + (ROW_H - BAR_H) / 2, w: Math.max(MIN_BAR_PX, clampX(finite((b.e - b.s) * ppm))), h: BAR_H };
}

/** The SVG path of a handoff: from the send point on lane a to the receive point on lane b. undefined for a hidden lane or a time that is no number. */
export function linkPath(l: TimelineLink, rowOfLane: (lane: number) => Row | undefined, from: number, ppm: number): string | undefined {
  const ra = rowOfLane(l.a);
  const rb = rowOfLane(l.b);
  if (ra === undefined || rb === undefined) return undefined;
  const x1 = (l.as - from) * ppm;
  let x2 = (l.bs - from) * ppm;
  const y1 = ra.y + ROW_H / 2;
  const y2 = rb.y + ROW_H / 2;
  if (![x1, x2, y1, y2].every(Number.isFinite)) return undefined;
  const a = clampX(x1);
  const b = x2 < x1 ? a : clampX(x2); // received before sent (clock skew): one x, never a backwards curve
  const dx = (b - a) / 2;
  const r = (n: number): string => String(Math.round(n * 10) / 10);
  return `M ${r(a)} ${r(y1)} C ${r(a + dx)} ${r(y1)} ${r(b - dx)} ${r(y2)} ${r(b)} ${r(y2)}`;
}

// --- axis ---
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const; // fixed English, not Intl: the tests and the page agree
const STEPS_MIN = [5, 15, 60, 180, 360, 720] as const;
const STEPS_DAYS = [1, 2, 7, 14, 28] as const; // beyond one day only where a day tick does not fit the width (a month on a phone)
const MAX_TICKS = 2000;
const pad2 = (n: number): string => String(n).padStart(2, "0");
const dateLabel = (d: Date): string => `${d.getDate()} ${MONTHS[d.getMonth()]}`;

/** Axis ticks on LOCAL multiples of the smallest step that keeps MIN_TICK_PX between ticks; the first tick of a local day (and every day tick) is major and reads `D Mon`. */
export function ticks(from: number, to: number, ppm: number): { x: number; label: string; major: boolean }[] {
  if (!(Number.isFinite(from) && Number.isFinite(to) && to > from && ppm > 0 && Number.isFinite(ppm))) return [];
  const out: { x: number; label: string; major: boolean }[] = [];
  let last = -Infinity;
  let lastDay = "";
  const push = (ts: number): void => {
    if (ts < from || ts > to || ts <= last || out.length >= MAX_TICKS) return;
    last = ts;
    const d = new Date(ts);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const major = day !== lastDay;
    lastDay = day;
    out.push({ x: markX(ts, from, ppm), label: major ? dateLabel(d) : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, major });
  };
  const stepMin = STEPS_MIN.find((m) => m * 60_000 * ppm >= MIN_TICK_PX);
  if (stepMin !== undefined) {
    const start = new Date(from);
    for (let i = 0, n = 0; n < MAX_TICKS && i < 4000; i++) { // days from the local day of `from`
      const dayStart = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      if (dayStart.getTime() > to) break;
      for (let k = 0; k * stepMin < 1440; k++) {
        push(new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(), 0, k * stepMin).getTime());
        n = out.length;
      }
    }
    return out;
  }
  const days = STEPS_DAYS.find((n) => n * 86_400_000 * ppm >= MIN_TICK_PX) ?? STEPS_DAYS[STEPS_DAYS.length - 1]!;
  const sf = new Date(from);
  const first = Math.ceil(Date.UTC(sf.getFullYear(), sf.getMonth(), sf.getDate()) / 86_400_000 / days) * days; // aligned day numbers: every `days`-th local day
  for (let i = 0; i < MAX_TICKS; i++) {
    const u = new Date((first + i * days) * 86_400_000);
    if (!Number.isFinite(u.getTime())) break;
    const ts = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()).getTime();
    if (ts > to) break;
    push(ts);
  }
  return out;
}

// --- texts ---
/** 45s, 12m, 1h 05m, 2d 3h; 0s for anything that is no positive finite number. */
export function fmtDuration(ms: number): string {
  const s = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${pad2(m % 60)}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Local HH:MM. */
export function fmtClock(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "--:--" : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** The aria-label of a bar: `HH:MM-HH:MM, duration`, plus `, delegated` / `, cancelled`. */
export const barLabel = (b: TimelineBar): string => `${fmtClock(b.s)}-${fmtClock(b.e)}, ${fmtDuration(b.e - b.s)}${b.delegated ? ", delegated" : ""}${b.cancelled ? ", cancelled" : ""}`;

export const legendItems = [
  { id: "work", text: "work" }, { id: "delegated", text: "delegated" }, { id: "cancelled", text: "cancelled" },
  { id: "mark-blocked", text: "needs you" }, { id: "mark-finished", text: "finished" }, { id: "now", text: "now" },
] as const;
