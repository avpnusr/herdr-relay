import { test } from "node:test";
import assert from "node:assert/strict";
import { delayLabel, pushRowView } from "./pushview.ts";
import { ALERT_DELAY_IDS } from "../../src/shared/settings.ts";
import type { PushUi } from "./pushstore.ts";

const ALL: PushUi[] = ["needs-install", "unsupported", "unavailable", "denied", "off", "on", "error"];

test("pushRowView: action and test button per state", () => {
  const expected: Record<PushUi, { action?: "enable" | "disable"; showTest: boolean }> = {
    "needs-install": { showTest: false }, unsupported: { showTest: false }, unavailable: { showTest: false }, denied: { showTest: false },
    off: { action: "enable", showTest: false }, on: { action: "disable", showTest: true }, error: { action: "enable", showTest: false },
  };
  for (const ui of ALL) {
    const v = pushRowView(ui);
    assert.equal(v.action, expected[ui].action, ui);
    assert.equal(v.showTest, expected[ui].showTest, ui);
  }
});

test("pushRowView: every text is non-empty, free of undefined, and states are told apart", () => {
  const texts = ALL.map((ui) => pushRowView(ui).text);
  for (const t of texts) { assert.ok(t.length > 0); assert.ok(!/undefined|null|\[object/.test(t), t); }
  assert.equal(new Set(texts).size, ALL.length);
  assert.equal(pushRowView("needs-install").text, "Add herdr to your Home Screen first, then open it from there.");
  assert.match(pushRowView("unavailable").text, /https/);
  assert.match(pushRowView("unavailable").text, /pushSubject/);
  assert.match(pushRowView("denied").text, /settings/i);
});

test("delayLabel: every delay has its own chip text, '0' is right away", () => {
  const labels = ALERT_DELAY_IDS.map(delayLabel);
  assert.deepEqual(labels, ["Right away", "1 min", "2 min", "5 min", "10 min", "15 min"]);
});
