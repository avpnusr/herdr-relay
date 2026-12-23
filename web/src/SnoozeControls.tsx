// Settings > Notifications: the snooze buttons and the quiet-hours row (two server settings every device shares). Texts are text nodes; each row has its own status line. The state sentence
// comes from the shown value (the server's value once confirmed); a save outcome has its own line.
import { useEffect, useState } from "preact/hooks";
import { alertPreview, cancelSnooze, minutesToTime, msUntilSnoozeEnds, quietForm, quietHours, quietProblemText, quietState, quietStatus, setQuietOn, setQuietTime, snooze, snoozeHour, snoozeKind, snoozeMorning, snoozeState, snoozeStatus } from "./snooze.ts";
import { push } from "./pushstore.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { alertDelay } from "./settingsstore.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";

const statusText = (s: { kind: string; text?: string }): string => (s.kind === "saving" ? "Saving…" : s.text ?? "");

export function SnoozeControl() {
  const s = useSignal(snooze);
  const st = useSignal(snoozeStatus);
  const [now, setNow] = useState(Date.now());
  // the state follows the clock: a one-shot timer at the end (like the status bar's) so the sentence, aria-pressed and Cancel go with the snooze while Settings stays open
  useEffect(() => {
    setNow(Date.now());
    const ms = msUntilSnoozeEnds(s, Date.now());
    if (ms === undefined) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(ms + 50, 2_147_483_647)); // a timer over 2^31 ms would fire at once
    return () => clearTimeout(t);
  }, [s.until]);
  const kind = snoozeKind(s.until, now);
  return (
    <div class="snooze-control">
      <div class="snooze-buttons">
        <button type="button" class="snooze-btn" data-testid="snooze-1h" aria-pressed={kind === "hour" ? "true" : "false"} onClick={snoozeHour}>1 h</button>
        <button type="button" class="snooze-btn" data-testid="snooze-morning" aria-pressed={kind === "morning" ? "true" : "false"} onClick={snoozeMorning}>Until 07:00</button>
        <button type="button" class="snooze-btn" data-testid="snooze-cancel" disabled={kind === undefined} onClick={cancelSnooze}>Cancel</button>
      </div>
      <p class="snooze-state" role="status" data-testid="snooze-status">{snoozeState(s, now)}</p>
      <p class="snooze-save" data-testid="snooze-save-status" data-kind={st.kind}>{statusText(st)}</p>
    </div>
  );
}

export function QuietHoursControl() {
  const q = useSignal(quietHours);
  const form = useSignal(quietForm);
  const problem = useSignal(quietProblemText);
  const st = useSignal(quietStatus);
  const from = form?.from ?? q.from;
  const to = form?.to ?? q.to;
  return (
    <div class="quiet-control">
      <button type="button" class="quiet-switch" data-testid="quiet-switch" aria-pressed={q.on ? "true" : "false"} aria-label="Quiet hours" onClick={() => setQuietOn(!q.on)}>{q.on ? "On" : "Off"}</button>
      <div class="quiet-times">
        <label class="quiet-time">From <input type="time" class="quiet-input" data-testid="quiet-from" value={minutesToTime(from)} onInput={(e) => setQuietTime("from", (e.currentTarget as HTMLInputElement).value)} /></label>
        <label class="quiet-time">To <input type="time" class="quiet-input" data-testid="quiet-to" value={minutesToTime(to)} onInput={(e) => setQuietTime("to", (e.currentTarget as HTMLInputElement).value)} /></label>
      </div>
      {problem !== undefined && <p class="quiet-problem" role="alert" data-testid="quiet-problem">{problem}</p>}
      <p class="quiet-state" role="status" data-testid="quiet-status">{quietState(q)}</p>
      <p class="quiet-save" data-testid="quiet-save-status" data-kind={st.kind}>{statusText(st)}</p>
      <p class="quiet-note">Applies to all your devices; the time zone is that of the device that saved it. Stored time zone: {q.tz}</p>
    </div>
  );
}

/** The next alert, worked out from the snooze, quiet hours and delay shown above. */
export function AlertPreview() {
  const s = useSignal(snooze);
  const q = useSignal(quietHours);
  const delay = useSignal(alertDelay);
  const ui = useSignal(push.ui);
  const loaded = useSignal(settingsLoaded);
  const [now] = useNow(15_000);
  if (!loaded) return <p class="delay-note" role="status">Loading</p>;
  return (
    <div class="delay-control" data-testid="alert-preview">
      {ui !== "on" && <p class="delay-note">Alerts are not on for this device.</p>}
      <ul class="alert-preview">{alertPreview({ snooze: s, quietHours: q }, delay, now).map((l) => <li key={l}>{l}</li>)}</ul>
      <p class="delay-note">Nothing is sent while you are looking at that tab, or right after the same alert.</p>
    </div>
  );
}
