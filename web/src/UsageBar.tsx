// One usage bar [lc67 C2-T1b], shared by the Usage page and the ring popovers.
import { localTime, type Row } from "./usageformat.ts";
import { usedView } from "./usagepage.ts";

/** One usage bar, a <progress> coloured by its level class (no style attribute), in % used, with an amount where there is one and the reset time. */
export function UsageBar({ row }: { row: Row }) {
  const { head, amount } = usedView(row);
  return (
    <div class="usage-row">
      <div class="usage-row-head"><span>{row.label}</span><span class={`usage-text level-${row.level}`}>{head}</span></div>
      <div class="usage-bar">
        <progress class={`usage-progress level-${row.level}`} max={100} value={row.percent} aria-label={`${row.label}: ${head}${amount === undefined ? "" : `, ${amount}`}`} />
        {row.tick !== undefined && <progress class="usage-tick" max={1} value={row.tick} aria-hidden="true" />}
      </div>
      {row.pace && <p class="usage-small">{row.pace}</p>}
      {amount !== undefined && <p class="usage-small">{amount}</p>}
      {row.reset && <p class="usage-small">{row.reset}{row.resetAtMs !== undefined ? ` (${localTime(row.resetAtMs)})` : ""}</p>}
    </div>
  );
}
