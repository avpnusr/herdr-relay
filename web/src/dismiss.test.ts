import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldDismiss } from "./dismiss.ts";

test("a menu or drawer closes on Escape and on a press outside, not on a press inside or other keys", () => {
  assert.equal(shouldDismiss({ type: "keydown", key: "Escape", inside: true }), true);
  assert.equal(shouldDismiss({ type: "keydown", key: "Escape", inside: false }), true);
  assert.equal(shouldDismiss({ type: "keydown", key: "Enter", inside: false }), false);
  assert.equal(shouldDismiss({ type: "pointerdown", inside: false }), true);
  assert.equal(shouldDismiss({ type: "pointerdown", inside: true }), false);
});
