import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuietGate } from "./quietgate.ts";
import type { Settings } from "../shared/settings.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";

const fakeSettings = (get: () => Settings) => ({ get });

test("the gate reads settings; a throwing check fails open and audits once per minute", () => {
  const lines: Array<{ event: string; fields: Record<string, string | number> }> = [];
  let t = 1_000;
  let boom = false;
  const s: Settings = {
    ...DEFAULT_SETTINGS,
    snooze: { until: t + 5 },
  };
  const gate = createQuietGate({
    settings: fakeSettings(() => {
      if (boom) throw new Error("settings blew up");
      return s;
    }),
    now: () => t,
    audit: (event, fields) => { lines.push({ event, fields }); },
  });
  assert.equal(gate(), "snoozed", "a standing snooze");
  boom = true;
  assert.equal(gate(), undefined, "a throwing check fails OPEN: never silence alerts");
  assert.equal(gate(), undefined);
  assert.equal(gate(), undefined);
  assert.deepEqual(lines, [{ event: "quiet_check_failed", fields: { reason: "error" } }], "one audit line per minute");
  t += 61_000;
  boom = false;
  s.snooze = { until: 0 };
  s.quietHours = { on: true, from: 0, to: 1439, tz: "UTC" };
  assert.equal(gate(), "quiet", "recovered");
});
