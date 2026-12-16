// One slim line: where you are, the connection, live streams n/4, and the controller state of the focused pane.
import { useEffect } from "preact/hooks";
import { connection, liveStreams, usage, viewState } from "./store.ts";
import { openPanel } from "./panelstate.ts";
import { refreshAtNextReset, type Chip, type Level } from "./usageformat.ts";
import { metersOf } from "./meteradapters.ts";
import { KEEP_PHONE, KEEP_WIDE, orderedChips, overflowOf } from "./meters.ts";
import { STREAM_CAP } from "./mainstate.ts";
import { alertChip, msUntilSnoozeEnds, quietHours, snooze } from "./snooze.ts";
import { nowMs } from "./clock.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";

/** SPIKE (throwaway): a usage meter pill (label, thin bar, percent or remaining); a tap opens the Settings panel at "Usage". */
function UsageChip({ id, chip }: { id: string; chip: Chip | undefined }) {
  if (!chip) return null;
  const meter = chip.percent !== undefined;
  return (
    <button type="button" class={`usage-chip level-${chip.level}${meter ? " meter" : ""}${chip.dim ? " dim" : ""}`} data-testid={`usage-${id}`} data-level={chip.level} aria-label={chip.aria} title={chip.aria} onClick={() => openPanel("usage")}>
      <span>{chip.label}</span>
      {meter && (
        <span class="usage-bar">
          <progress class={`usage-progress level-${chip.level}`} max={100} value={chip.percent} aria-hidden="true" />
          {chip.tick !== undefined && <progress class="usage-tick" max={1} value={chip.tick} aria-hidden="true" />}
        </span>
      )}
      {chip.value && <span>{chip.value}</span>}
    </button>
  );
}

/** The `+N` chip for the meters that do not fit: two of them are rendered (phone and wide count) and the CSS hides the wrong one per width. */
function MoreChip({ testid, extra, n, level }: { testid: string; extra: string; n: number; level: Level }) {
  const label = `${n} more usage meter${n === 1 ? "" : "s"}${level === "ok" ? "" : level === "crit" ? ", one nearly used up" : ", one running high"}`; // the level is not only a colour
  return (
    <button type="button" class={`usage-chip usage-more ${extra} level-${level}`} data-level={level} data-testid={testid} aria-label={label} title={label} onClick={() => openPanel("usage")}>+{n}</button>
  );
}

export function StatusBar({ where }: { where: string }) {
  const conn = useSignal(connection);
  const live = useSignal(liveStreams);
  const view = useSignal(viewState);
  const u = useSignal(usage);
  const [now, refreshNow] = useNow(30_000); // "as of" and the reset flip age without a new push
  const sn = useSignal(snooze);
  const qh = useSignal(quietHours);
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
  const chips = orderedChips(metersOf(u, now), now);
  const phone = overflowOf(chips, KEEP_PHONE);
  const wide = overflowOf(chips, KEEP_WIDE);
  const controlling = view.focused !== undefined && view.focused === view.controlled;
  return (
    <div class="statusbar" data-testid="status-bar" role="contentinfo">
      <span class="sb-sel">{where || "herdr-webui"}</span>
      <span role="status" class="sb-conn" data-conn={conn}><span class="sb-dot" aria-hidden="true" /><span class="sb-conn-text">{conn === "up" ? "connected" : "disconnected"}</span></span> {/* the only live region: stream counts do not chatter; on a phone the text is for screen readers and a dot shows it */}
      <span>streams {live}/{STREAM_CAP}</span>
      {(alert || chips.length > 0) && (
        <span class="sb-usage">
          {alert && <button type="button" class="alert-chip" data-testid="alert-chip" data-kind={alert.kind} aria-label={alert.text} onClick={() => openPanel("notifications")}>{alert.text}</button>}
          <span class="meter-chips">
            {chips.map((c) => <UsageChip key={c.id} id={c.id} chip={c.chip} />)}
          </span>
          {phone && <MoreChip testid="usage-more-phone" extra="usage-more-phone" n={phone.n} level={phone.level} />}
          {wide && <MoreChip testid="usage-more-wide" extra="usage-more-wide" n={wide.n} level={wide.level} />}
        </span>
      )}
      <span class="sb-end sb-ctl">{view.focused === undefined ? "" : controlling ? "controlling" : "read-only"}</span>
    </div>
  );
}
