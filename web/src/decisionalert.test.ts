// lc113-a4: the two opt-in decision alerts: one server setting `decisionAlerts` {ask, result}, both off by default, and their two rows in Settings > Alerts.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { pendings } from "./pendingsetting.ts";
import "./settingsstore.ts";
import { pushSettings } from "./settingstest.ts";
import { decisionAlerts, decisionAlertsStatus, lastAlertTapped, setDecisionAlert } from "./decisionalert.ts";
import { rowTab } from "./settingstabs.ts";
import { resetOnLogout, setTransport } from "./store.ts";

let sent: ClientMsg[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { sent.push(m); return true; } });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("registered as the pending `decisionAlerts`; both off until the first push", () => {
  assert.ok(pendings.has("decisionAlerts"));
  assert.deepEqual(decisionAlerts.get(), { ask: false, result: false });
});

test("a switch sends both values, keeping the other one as the server has it", () => {
  pushSettings({ decisionAlerts: { ask: false, result: true } });
  setDecisionAlert("ask", true);
  assert.deepEqual(sent, [{ t: "settings.put", key: "decisionAlerts", value: { ask: true, result: true } }]);
  assert.equal(lastAlertTapped.get(), "ask", "the status line shows under the switch that was tapped");
  assert.equal(decisionAlertsStatus.get().kind, "saving");
  setDecisionAlert("result", false); // before the server answered: built on what is shown
  assert.deepEqual((sent[1] as { value: unknown }).value, { ask: true, result: false });
  pushSettings({ decisionAlerts: { ask: true, result: false } });
  assert.deepEqual(decisionAlertsStatus.get(), { kind: "saved", text: "Saved" });
});

test("the two rows sit in the Alerts tab; each switch waits for the first settings push, is a tap-size button with its own testid", () => {
  const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
  const panel = read("SettingsPanel.tsx"), control = read("DecisionAlertControl.tsx");
  assert.equal(rowTab("notifications", "ask-alert"), "alerts");
  assert.equal(rowTab("notifications", "result-alert"), "alerts");
  assert.match(panel, /\{ id: "ask-alert", title: "Alert when the lead asks a question", Control: AskAlertControl \}/);
  assert.match(panel, /\{ id: "result-alert", title: "Alert when a result needs approval", Control: ResultAlertControl \}/);
  assert.match(control, /class="usage-alert-switch" data-testid=\{`\$\{kind\}-alert-switch`\} aria-pressed=/);
  assert.match(control, /disabled=\{!loaded\}/);
  assert.match(control, /role="status" data-testid=\{`\$\{kind\}-alert-status`\}/);
  assert.doesNotMatch(control, /\sstyle=|innerHTML|dangerouslySetInnerHTML/);
});
