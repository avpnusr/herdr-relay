// The header's usage rings [lc76-1c] (they replace the chips of the top bar): one 32px ring per provider with a popover, today's estimated spend and the snooze chip.
// A narrow phone whose rings do not fit shows ONE ring (the most critical) that opens everything as a bottom sheet; which of the two is visible is CSS (shell.css).
import { useEffect } from "preact/hooks";
import { usage } from "./store.ts";
import { openPanel } from "./panelstate.ts";
import { usageHref } from "./route.ts";
import { refreshAtNextReset } from "./usageformat.ts";
import { metersOf } from "./meteradapters.ts";
import type { Meter } from "./meters.ts";
import { alertChip, msUntilSnoozeEnds, quietHours, snooze } from "./snooze.ts";
import { quotaFailover, quotaGuard } from "./quotaguard.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { daySnapshot, startDay } from "./usagetoday.ts";
import { mostCritical, ringDetail, ringOf, spendOf, switchingLine, type Ring } from "./usagerings.ts";
import { nowMs } from "./clock.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";
import { ProviderMark } from "./ui/ProviderMark.tsx";
import { Popover } from "./ui/Popover.tsx";
import { UsageBar } from "./UsageBar.tsx";

/** The ring itself: an SVG arc (attributes, no style), the mark in the middle and a "!" near the limit so that it is not only a colour. */
function Graphic({ r }: { r: Ring }) {
  return (
    <span class="ring-g">
      <svg class="ring-svg" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <circle class="ring-track" cx="16" cy="16" r="14.5" />
        {r.percent !== undefined && <circle class="ring-val" cx="16" cy="16" r="14.5" pathLength="100" stroke-dasharray={`${r.percent} 100`} />}
      </svg>
      <ProviderMark provider={r.id} />
      {r.level !== "ok" && <span class="ring-bang" aria-hidden="true">!</span>}
    </span>
  );
}

function Detail({ r, m, now }: { r: Ring; m: Meter; now: number }) {
  const d = ringDetail(m, now);
  return (
    <div class={`ring-d level-${r.level}`} data-provider={r.id}>
      <p class="ring-d-h"><ProviderMark provider={r.id} /> {r.title}</p>
      {r.percent === undefined && <p class="ring-d-warn">{r.aria}</p>}
      {d.sentence !== undefined && <p class="ring-d-warn">{d.sentence}</p>}
      {d.note !== undefined && <p class="usage-small">{d.note}</p>}
      {d.rows.map((row) => <UsageBar key={row.label} row={row} />)}
      {d.lines.map((l) => <p key={l} class="usage-small">{l}</p>)}
    </div>
  );
}

const closePopover = (e: MouseEvent) => (e.currentTarget as HTMLElement).closest<HTMLElement>("[popover]")?.hidePopover();

/** The end of a panel: today's spending, the switching setting and the way to the page. The bar stays mounted on that page, so a link closes the popover.
 *  `phoneOnly` [lc76-fx4]: in a ring popover the spending shows only on a phone, where the header has no room for it. */
function Foot({ switching, spend, phoneOnly }: { switching: string | undefined; spend: ReturnType<typeof spendOf>; phoneOnly?: boolean }) {
  return (
    <>
      {spend && <a class={`usage-page-link${phoneOnly ? " ring-spend" : ""}`} href={usageHref()} aria-label={spend.aria} onClick={closePopover}>{spend.amount} today (estimated)</a>}
      {switching !== undefined && <p class="usage-small">{switching}</p>}
      <a class="usage-page-link" href={usageHref()} onClick={closePopover}>View usage &amp; budget</a>
    </>
  );
}

export function UsageRings() {
  const u = useSignal(usage);
  const [now, refreshNow] = useNow(30_000); // "as of" and the reset flip age without a new push
  const sn = useSignal(snooze);
  const qh = useSignal(quietHours);
  const guard = useSignal(quotaGuard);
  const failover = useSignal(quotaFailover);
  const loaded = useSignal(settingsLoaded); // before the first `settings` push the guard is the default, not the owner's setting
  const today = useSignal(daySnapshot);
  useEffect(() => startDay(), []); // reference counted; the budgets loop is NOT started here
  // the snooze chip disappears BY ITSELF at `until` on every device: a one-shot timer at the end (the 30 s tick alone would leave it up to 30 s late)
  useEffect(() => {
    const ms = msUntilSnoozeEnds(sn, Date.now());
    if (ms === undefined) return;
    const t = setTimeout(refreshNow, Math.min(ms + 50, 2_147_483_647)); // a timer over 2^31 ms would fire at once; the 30 s tick covers a snooze that far away
    return () => clearTimeout(t);
  }, [sn.until]);
  // a window's "0% · reset" flip comes AT the next reset (server clock), not up to 30 s later; `now` in the deps re-arms it for the next reset after it fired
  useEffect(() => refreshAtNextReset(u.claude, nowMs(), refreshNow), [u.claude, now]);
  const alert = alertChip({ snooze: sn, quietHours: qh }, now);
  const items = metersOf(u, now).flatMap((m) => { const r = ringOf(m, now); return r === undefined ? [] : [{ m, r }]; });
  const spend = spendOf(today, now);
  const top = mostCritical(items.map((i) => i.r));
  const switching = switchingLine(loaded ? { guard, failover } : undefined, now);
  if (!alert && items.length === 0 && !spend) return null; // nothing to show: no empty wrapper
  const spendLink = spend && (
    <a class="top-spend" data-testid="top-spend" href={usageHref()} aria-label={spend.aria} title={`${spend.aria}, all sessions. Not a bill.`}><b>{spend.amount}</b> <span>today</span></a>
  );
  return (
    <span class="top-usage" data-testid="top-usage" data-n={items.length}>
      {alert && <button type="button" class="alert-chip" data-testid="alert-chip" data-kind={alert.kind} aria-label={alert.text} onClick={() => openPanel("notifications")}>{alert.text}</button>}
      <span class="rings">
        {items.map(({ m, r }) => (
          <span key={r.id} class={`ring-w ring level-${r.level} prov-${r.mark}${r.alt ? " is-alt" : ""}${r.dim ? " dim" : ""}`} data-testid={`usage-${r.id}`} data-level={r.level}>
            <Popover label={r.aria} trigger={<>
              <Graphic r={r} />
              <span class="ring-txt">
                <span class="ring-nm">{r.title}</span>
                <span>{r.percent === undefined ? "–" : `${r.percent}%`}</span>
                {r.window !== undefined && <span class="ring-win">{r.window}</span>}
              </span>
            </>}>
              <div class="ring-pop" data-testid="usage-pop">
                <Detail r={r} m={m} now={now} />
                <Foot switching={switching} spend={spend} phoneOnly />
              </div>
            </Popover>
          </span>
        ))}
      </span>
      {spendLink}
      {top && (
        <span class={`ring-w ring-one ring-sheet level-${top.level} prov-${top.mark}${top.dim ? " dim" : ""}`} data-level={top.level}>
          <Popover label={`Usage of ${items.length} providers. ${top.percent === undefined ? "Needs attention" : "Most used"}: ${top.aria}`} trigger={<Graphic r={top} />}>
            <div class="ring-pop" data-testid="usage-sheet">
              {items.map(({ m, r }) => <Detail key={r.id} r={r} m={m} now={now} />)}
              <Foot switching={switching} spend={spend} />
            </div>
          </Popover>
        </span>
      )}
    </span>
  );
}
