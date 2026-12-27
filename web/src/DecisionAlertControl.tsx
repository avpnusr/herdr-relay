// Settings > Alerts: "the lead asks a question" and "a result needs approval" [lc113-a4] (one setting for all devices). Texts are text nodes.
import { decisionAlerts, decisionAlertsStatus, lastAlertTapped, setDecisionAlert, type DecisionAlertSwitch } from "./decisionalert.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { useSignal } from "./useSignal.ts";

const TEXT: Record<DecisionAlertSwitch, { label: string; note: string }> = {
  ask: { label: "Question alert", note: "On all devices with alerts on. Held while snoozed or in quiet hours, then sent if the question is still open." },
  result: { label: "Approval alert", note: "On all devices with alerts on. Held while snoozed or in quiet hours, then sent if the result still waits." },
};

function DecisionAlertControl({ kind }: { kind: DecisionAlertSwitch }) {
  const on = useSignal(decisionAlerts)[kind];
  const st = useSignal(decisionAlertsStatus);
  const mine = useSignal(lastAlertTapped) === kind;
  const loaded = useSignal(settingsLoaded); // before it, the other switch is unknown and a tap would send it as off
  return (
    <div class="usage-alert-control">
      <button type="button" class="usage-alert-switch" data-testid={`${kind}-alert-switch`} aria-pressed={on ? "true" : "false"} aria-label={TEXT[kind].label} disabled={!loaded} onClick={() => setDecisionAlert(kind, !on)}>{on ? "On" : "Off"}</button>
      <p class="usage-alert-status" role="status" data-testid={`${kind}-alert-status`} data-kind={mine ? st.kind : "idle"}>{!mine ? "" : st.kind === "saving" ? "Saving…" : st.text ?? ""}</p>
      <p class="usage-alert-note">{TEXT[kind].note}</p>
    </div>
  );
}

export const AskAlertControl = () => <DecisionAlertControl kind="ask" />;
export const ResultAlertControl = () => <DecisionAlertControl kind="result" />;
