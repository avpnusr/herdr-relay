// lc64 R2-B fix 5: parseAt clamps negative dates (pre-1970) -> line skipped as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseThread } from "./threadparse.ts";

const msg = (timestamp: string, text: string): string =>
  JSON.stringify({ type: "message", timestamp, message: { role: "user", content: [{ type: "text", text }] } });
const intercom = (timestamp: string, text: string): string =>
  JSON.stringify({
    type: "custom_message", timestamp, customType: "intercom_message", display: true,
    details: { from: { name: "herdr-relay.lead" }, message: { id: "M1", content: { text } } },
  });

test("negative parsed ms (1900-01-01T00:00:00Z) -> no entry; positive date still parses", () => {
  assert.ok(Date.parse("1900-01-01T00:00:00Z") < 0);
  assert.deepEqual(parseThread([msg("1900-01-01T00:00:00Z", "old")]), []);
  assert.deepEqual(parseThread([intercom("1969-12-31T23:59:59Z", "old")]), []);
  const ok = parseThread([msg("2026-12-19T10:00:00.000Z", "new")]);
  assert.deepEqual(ok, [{ k: "you", at: Date.parse("2026-12-19T10:00:00.000Z"), text: "new" }]);
});
