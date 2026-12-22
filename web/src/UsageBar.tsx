// One usage bar [lc67 C2-T1b], shared by the Usage page and the Settings panel.
import { localTime, type Row } from "./usageformat.ts";

/** One usage bar, a <progress> coloured by its level class (no style attribute), with the reset time and, for Claude, the raw reading. */
export function UsageBar({ row }: { row: Row }) {
  return (
    <div class="usage-row">
      <div class="usage-row-head"><span>{row.label}</span><span class={`usage-text level-${row.level}`}>{row.text}</span></div>
      <div class="usage-bar">
        <progress class={`usage-progress level-${row.level}`} max={100} value={row.percent} aria-label={`${row.label}: ${row.text}`} />
        {row.tick !== undefined && <progress class="usage-tick" max={1} value={row.tick} aria-hidden="true" />}
      </div>
      {row.pace && <p class="usage-small">{row.pace}</p>}
      {(row.reset || row.raw !== undefined) && (
        <p class="usage-small">{row.reset}{row.resetAtMs !== undefined ? ` (${localTime(row.resetAtMs)})` : ""}{row.raw !== undefined ? ` · raw ${row.raw}` : ""}</p>
      )}
    </div>
  );
}
