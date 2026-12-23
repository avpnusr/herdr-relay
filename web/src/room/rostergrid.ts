// [lc85 d1] The balanced portrait grid (UI-REV3 §6): how many tiles fit the measured width, and from the WHOLE team the columns that avoid an orphaned card. Pure; sizes mirror room-roster.css.
const TILE_MIN_REM = 11.5;
const GAP_REM = 1;
const FIT_MAX = 6;

/** `width` and `rem` (the root font size) in px; an unmeasured width takes the widest grid. */
export function fitOf(width: number, rem: number): number {
  if (!(width > 0 && rem > 0)) return FIT_MAX;
  return Math.max(1, Math.min(FIT_MAX, Math.floor((width + GAP_REM * rem) / ((TILE_MIN_REM + GAP_REM) * rem))));
}

/** 7 = 4+3, 9 = 5+4, 12 = 6+6 at six that fit. */
export function columnsOf(n: number, fit: number): number {
  const rows = Math.ceil(n / fit);
  return rows > 0 ? Math.ceil(n / rows) : 1;
}

/** Where new rows begin. `size` = the columns that size the tiles (whole team); the SHOWN cards are split evenly, larger rows first (7 at 3 wide = 3+2+2), so a hidden "Working now" card never leaves a lone tile [lc85 d1g]. */
export function rowStartsOf(shown: number, size: number): number[] {
  const rows = Math.ceil(shown / size);
  return Array.from({ length: Math.max(0, rows - 1) }, (_, i) => (i + 1) * Math.floor(shown / rows) + Math.min(i + 1, shown % rows));
}
