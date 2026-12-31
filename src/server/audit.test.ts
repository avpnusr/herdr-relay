import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudit } from "./audit.ts";

test("audit escapes and caps agent-controlled fields", () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l));
  audit.log("take_control", { pane: "w1:p" + "A".repeat(300), agent: 'ev"il\u001b[2J', cols: 500 }, "deadbeef");
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.event, "take_control");
  assert.equal(rec.browser, "deadbeef");
  assert.ok(rec.pane.length <= 200, `pane capped, got ${rec.pane.length}`);
  assert.ok(rec.pane.startsWith("w1:pAAAA"));
  assert.equal(rec.agent, 'ev"il[2J'); // control chars stripped, quote kept (JSON escapes it)
  assert.equal(rec.cols, 500); // numbers stay numbers
  // one JSON line, no raw control characters or newlines inside it
  assert.ok(!/[\u0000-\u001f]/.test(lines[0].replace(/\\[n"\\]/g, "")));
});

test("audit never contains the bytes payload (frame-shaped object is refused)", () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l));
  audit.log("term.frame", { bytes: "SGVsbG8gd29ybGQ=", data: "raw paste", text: "secret prompt", input: "keys" });
  assert.equal(lines.length, 1);
  const line = lines[0];
  assert.ok(!line.includes("SGVsbG8gd29ybGQ="), "base64 frame payload leaked");
  assert.ok(!line.includes("raw paste"), "input payload leaked");
  assert.ok(!line.includes("secret prompt"), "prompt text leaked");
  assert.ok(!line.includes("keys"), "input payload leaked");
  const rec = JSON.parse(line);
  assert.equal(rec.bytes, "[refused]");
  assert.equal(rec.data, "[refused]");
  assert.ok(rec.event === "term.frame"); // the event itself is still visible for debugging
});

test("audit refuses push credential fields (endpoint, keys)", () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l));
  audit.log("push_evil", {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc:APA91x",
    p256dh: "A".repeat(87),
    auth: "B".repeat(22),
    privateKey: "k".repeat(43),
    publicKey: "K".repeat(87),
  });
  const line = lines[0];
  assert.ok(!line.includes("fcm.googleapis.com"), "endpoint leaked");
  assert.ok(!line.includes("A".repeat(87)), "p256dh leaked");
  assert.ok(!line.includes("B".repeat(22)), "auth leaked");
  assert.ok(!line.includes("K".repeat(87)), "public key leaked");
  const rec = JSON.parse(line);
  assert.equal(rec.endpoint, "[refused]");
  assert.equal(rec.p256dh, "[refused]");
  assert.equal(rec.auth, "[refused]");
  assert.equal(rec.privateKey, "[refused]");
  assert.equal(rec.publicKey, "[refused]");
});

test("audit caps the cap parameter", () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l), 10);
  audit.log("stop", { name: "a-very-long-session-name" });
  const rec = JSON.parse(lines[0]);
  assert.ok(rec.name.length <= 10);
});

test("audit refuses the label field (tab rename spec)", () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l));
  audit.log("tab_evil", { label: "  Build Tab  " });
  const line = lines[0];
  assert.ok(!line.includes("Build"), "the label leaked");
  assert.equal(JSON.parse(line).label, "[refused]");
});

test("an idea note field is refused (ideas view spec: the note never reaches the journal)", () => {
  const lines: string[] = [];
  const audit = createAudit((l) => lines.push(l));
  audit.log("idea_set", { session: "webui-test-1", note: "the owner's private note" });
  const line = lines[0];
  assert.ok(!line.includes("private note"), "the note leaked");
  const rec = JSON.parse(line) as { note: string; session: string };
  assert.equal(rec.note, "[refused]");
  assert.equal(rec.session, "webui-test-1");
});

test("[w114e39fb-b15] audit refuses the agent API's credential and request-text fields", () => {
  const lines: string[] = [];
  const names = ["authorization", "bearer", "verifier", "client_secret", "code_verifier", "access_token", "refresh_token", "title", "brief", "expect", "expectedOutcome"];
  createAudit((l) => lines.push(l)).log("x", { ...Object.fromEntries(names.map((n) => [n, "w114-secret"])), code: "not_found" });
  const got = JSON.parse(lines[0]!) as Record<string, string>;
  for (const n of names) assert.equal(got[n], "[refused]", n);
  assert.equal(got.code, "not_found", "reasons are logged as code");
});
