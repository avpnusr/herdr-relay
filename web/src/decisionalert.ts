// The two decision alert switches [lc113-a4]: one server setting (`decisionAlerts`, {ask, result}) every device shares, both off until the owner turns one on.
import { DEFAULT_DECISION_ALERTS, type DecisionAlerts } from "../../src/shared/settings.ts";
import { createPending, type PendingStatus } from "./pendingsetting.ts";
import { signal, type Signal } from "./store.ts";

export type DecisionAlertSwitch = keyof DecisionAlerts;

const pending = createPending<DecisionAlerts>({
  key: "decisionAlerts", noun: "the decision alerts", initial: DEFAULT_DECISION_ALERTS,
  encode: (v) => ({ t: "settings.put", key: "decisionAlerts", value: { ask: v.ask, result: v.result } }),
  equal: (a, b) => a.ask === b.ask && a.result === b.result,
});

export const decisionAlerts: Signal<DecisionAlerts> = pending.value;
export const decisionAlertsStatus: Signal<PendingStatus> = pending.status;
/** One setting, two rows: the status line shows under the switch that was tapped. */
export const lastAlertTapped: Signal<DecisionAlertSwitch | undefined> = signal<DecisionAlertSwitch | undefined>(undefined);

export function setDecisionAlert(which: DecisionAlertSwitch, on: boolean): void {
  lastAlertTapped.set(which);
  pending.save({ ...pending.value.get(), [which]: on });
}
