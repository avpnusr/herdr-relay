import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalEndpoint, PUSH_HOSTS } from "./pushendpoint.ts";

const accepted: Array<[string, string]> = [
  ["https://fcm.googleapis.com/fcm/send/abc:APA91x", "https://fcm.googleapis.com/fcm/send/abc:APA91x"],
  ["https://web.push.apple.com/Qabc", "https://web.push.apple.com/Qabc"],
  ["https://push.apple.com/x", "https://push.apple.com/x"],
  ["https://updates.push.services.mozilla.com/wpush/v2/gAAA", "https://updates.push.services.mozilla.com/wpush/v2/gAAA"],
  ["https://wns2-par02p.notify.windows.com/w/?token=x", "https://wns2-par02p.notify.windows.com/w/?token=x"],
  ["https://FCM.GOOGLEAPIS.COM/x", "https://fcm.googleapis.com/x"],
  ["https://fcm.googleapis.com:443/x", "https://fcm.googleapis.com/x"],
];
for (const [raw, want] of accepted) {
  test(`accepts ${raw}`, () => assert.equal(canonicalEndpoint(raw), want));
}

const refused: unknown[] = [
  "http://fcm.googleapis.com/x",
  "https://u:p@fcm.googleapis.com/x",
  "https://:p@fcm.googleapis.com/x",
  "https://u@fcm.googleapis.com/x",
  "https://fcm.googleapis.com@evil.com/x",
  "https://evil.com\\@fcm.googleapis.com/x",
  "https://fcm.googleapis.com:444/x",
  "https://fcm.googleapis.com./x",
  "https://web.push.apple.com.evil/x",
  "https://evilpush.apple.com/x",
  "https://evil.com/fcm.googleapis.com",
  "https://127.0.0.1/x",
  "https://[::1]/x",
  "https://2130706433/x",
  "https://fcm.googleapis.com/\t.evil",
  "https://fcm.googleapis.com/\n",
  "https://fcm.googleapis.com/ x",
  "https://fcm.googleapis.com/\x7f",
  "https://fcm.googleapis.com/\x00",
  "https://fcm.googleapis.com/é",
  "",
  5,
  null,
  undefined,
  {},
  "//fcm.googleapis.com/x",
  "fcm.googleapis.com/x",
  "javascript:alert(1)",
  "https://" + "a".repeat(2049),
  "https://fcm.googleapis.com/" + "a".repeat(2048 - "https://fcm.googleapis.com/".length + 1),
];
for (const raw of refused) {
  test(`refuses ${JSON.stringify(typeof raw === "string" && raw.length > 60 ? raw.slice(0, 40) + "..." : raw)}`, () =>
    assert.equal(canonicalEndpoint(raw), undefined));
}

test("an endpoint of exactly 2048 chars is accepted", () => {
  const base = "https://fcm.googleapis.com/";
  const raw = base + "a".repeat(2048 - base.length);
  assert.equal(raw.length, 2048);
  assert.equal(canonicalEndpoint(raw), raw);
});

test("the allowlist is exactly the four documented hosts", () => {
  assert.deepEqual([...PUSH_HOSTS], ["fcm.googleapis.com", "push.apple.com", "updates.push.services.mozilla.com", "notify.windows.com"]);
});

test("canonical output is idempotent", () => {
  const c = canonicalEndpoint("https://FCM.googleapis.com:443/x?y=1")!;
  assert.equal(canonicalEndpoint(c), c);
});

test("a fragment is stripped: #a and #b are the same endpoint", () => {
  const a = canonicalEndpoint("https://fcm.googleapis.com/x#a");
  assert.equal(a, "https://fcm.googleapis.com/x");
  assert.equal(canonicalEndpoint("https://fcm.googleapis.com/x#b"), a);
  assert.equal(canonicalEndpoint("https://fcm.googleapis.com/x?q=1#"), "https://fcm.googleapis.com/x?q=1");
});
