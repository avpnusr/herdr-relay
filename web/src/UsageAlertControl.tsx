// Settings > Notifications: the switch for the usage limit alert (one setting for all devices). Texts are text nodes; its status line is its own.
import { setUsageAlert, usageAlert, usageAlertStatus } from "./usagealert.ts";
import { useSignal } from "./useSignal.ts";

export function UsageAlertControl() {
  const v = useSignal(usageAlert);
  const st = useSignal(usageAlertStatus);
  return (
    <div class="usage-alert-control">
      <button type="button" class="usage-alert-switch" data-testid="usage-alert-switch" aria-pressed={v.on ? "true" : "false"} aria-label="Usage limit alert" onClick={() => setUsageAlert(!v.on)}>{v.on ? "On" : "Off"}</button>
      <p class="usage-alert-status" role="status" data-testid="usage-alert-status" data-kind={st.kind}>{st.kind === "saving" ? "Saving…" : st.text ?? ""}</p>
      <p class="usage-alert-note">One alert per window at 90 %. Stale readings never alert.</p>
    </div>
  );
}
