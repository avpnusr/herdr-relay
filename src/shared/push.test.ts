import { test } from "node:test";
import assert from "node:assert/strict";
import { isLeadPane, buildPayload, buildUsagePayload, buildDecisionPayload, USAGE_WINDOWS, isEndpointShape, isP256dh, isAuth, MAX_ENDPOINT_CHARS } from "./push.ts";
import type { AgentStatus } from "./protocol.ts";

const lead = (status: AgentStatus | undefined, agentName?: string) =>
  isLeadPane({ status, agentName });

test("isLeadPane: unnamed, empty-named or 'lead' agent panes with a status", () => {
  for (const status of ["idle", "working", "blocked", "done", "unknown"] as AgentStatus[]) {
    assert.equal(lead(status), true, `no name + ${status}`);
    assert.equal(lead(status, ""), true, `empty name + ${status}`);
    assert.equal(lead(status, "lead"), true, `'lead' + ${status}`);
    assert.equal(lead(status, "worker"), false, `'worker' + ${status}`);
    assert.equal(lead(status, "Lead"), false, `'Lead' + ${status}`);
    assert.equal(lead(status, "lead "), false, `'lead ' + ${status}`);
  }
  assert.equal(lead(undefined), false, "shell with no name");
  assert.equal(lead(undefined, "lead"), false, "shell with name 'lead'");
  assert.equal(lead(undefined, "worker"), false, "shell with name 'worker'");
});

test("buildPayload: alert kinds carry exactly the 5 fixed keys under 512 bytes", () => {
  const ids = { session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" };
  for (const kind of ["blocked", "finished"] as const) {
    const raw = buildPayload(kind, ids);
    assert.ok(raw, `${kind} builds`);
    assert.ok(raw.length < 512, `${kind} payload under 512 bytes`);
    const got = JSON.parse(raw);
    assert.deepEqual(Object.keys(got).sort(), ["kind", "pane", "session", "tab", "v"]);
    assert.equal(got.v, 1);
    assert.equal(got.kind, kind);
    assert.equal(got.session, "webui-test-1");
    assert.equal(got.tab, "w1:t1");
    assert.equal(got.pane, "w1:p1");
  }
});

test("buildPayload: 'test' carries no ids, and bad or missing ids give undefined", () => {
  const raw = buildPayload("test");
  assert.ok(raw);
  const got = JSON.parse(raw);
  assert.deepEqual(got, { v: 1, kind: "test" });
  assert.equal(buildPayload("test", { session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" }), raw);

  const ids = { session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" };
  assert.equal(buildPayload("blocked"), undefined); // no ids
  assert.equal(buildPayload("finished", { ...ids, pane: "w1:p1;rm" }), undefined);
  assert.equal(buildPayload("blocked", { ...ids, tab: "x" }), undefined);
  assert.equal(buildPayload("blocked", { ...ids, session: "a".repeat(65) }), undefined);
});

test("isEndpointShape: printable ASCII 1..2048, no space or control", () => {
  assert.equal(MAX_ENDPOINT_CHARS, 2048);
  assert.equal(isEndpointShape("https://fcm.googleapis.com/fcm/send/abc:APA91x"), true);
  assert.equal(isEndpointShape(""), false);
  assert.equal(isEndpointShape("a".repeat(2048)), true);
  assert.equal(isEndpointShape("a".repeat(2049)), false);
  assert.equal(isEndpointShape("https://fcm.googleapis.com/ x"), false); // space
  assert.equal(isEndpointShape("https://fcm.googleapis.com/\tx"), false); // tab
  assert.equal(isEndpointShape("https://fcm.googleapis.com/\nx"), false); // newline
  assert.equal(isEndpointShape(5), false);
  assert.equal(isEndpointShape(null), false);
  assert.equal(isEndpointShape(undefined), false);
});

test("isP256dh and isAuth: exact base64url lengths only", () => {
  const b64 = (n: number) => "A".repeat(n);
  assert.equal(isP256dh(b64(87)), true);
  assert.equal(isP256dh(b64(86)), false);
  assert.equal(isP256dh(b64(88)), false);
  assert.equal(isP256dh(b64(87).replace(/A$/, "+")), false);
  assert.equal(isP256dh(b64(87).replace(/A$/, "=")), false);
  assert.equal(isAuth(b64(22)), true);
  assert.equal(isAuth(b64(21)), false);
  assert.equal(isAuth(b64(23)), false);
  assert.equal(isAuth(b64(22).replace(/A$/, "+")), false);
  assert.equal(isAuth(b64(22).replace(/A$/, "=")), false);
  assert.equal(isP256dh(5), false);
  assert.equal(isAuth(null), false);
});

test("buildUsagePayload: every window with pct 0, 90 and 100 is exactly {v, kind, window, pct} and short", () => {
  assert.deepEqual([...USAGE_WINDOWS], ["claude5h", "claude7d", "ollamaSession", "ollamaWeek", "ollamaCredits"]);
  for (const window of USAGE_WINDOWS) {
    for (const pct of [0, 90, 100]) {
      const p = buildUsagePayload(window, pct);
      assert.ok(p !== undefined, `${window} ${pct}`);
      assert.ok(p.length < 512);
      const o = JSON.parse(p) as Record<string, unknown>;
      assert.deepEqual(Object.keys(o).sort(), ["kind", "pct", "v", "window"]);
      assert.deepEqual(o, { v: 1, kind: "usage", window, pct });
    }
  }
});

test("buildUsagePayload: anything outside the vocabulary is undefined (prototype keys included)", () => {
  for (const w of ["__proto__", "constructor", "toString", "hasOwnProperty", "claude5H", "claude5h ", "", 5, null, undefined, {}, ["claude5h"]]) {
    assert.equal(buildUsagePayload(w, 90), undefined, String(w));
  }
  for (const pct of [90.5, "90", -1, 101, NaN, Infinity, null, undefined, {}, [90], 1e9]) {
    assert.equal(buildUsagePayload("claude5h", pct), undefined, String(pct));
  }
});

// --- activity seq (activity feed spec, T3): an OPTIONAL last key; invalid seq omitted; a payload without seq is byte-identical ---

test("buildPayload: a valid seq is the LAST key; an invalid seq is omitted; the cap drops seq, never the alert", () => {
  const ids = { session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" };
  assert.equal(buildPayload("blocked", ids, 7), '{"v":1,"kind":"blocked","session":"webui-test-1","tab":"w1:t1","pane":"w1:p1","seq":7}');
  for (const bad of [0, -1, 1.5, 2 ** 31, "5", NaN, null, undefined]) {
    assert.equal(buildPayload("blocked", ids, bad as number), buildPayload("blocked", ids), `seq ${String(bad)} is omitted`);
  }
  assert.equal(buildPayload("test", undefined, 7), '{"v":1,"kind":"test"}', "the test payload never carries ids or seq");
  assert.equal(buildPayload("blocked", undefined, 7), undefined);
  // the 512 B rule applies AFTER seq: the longest VALID id set still fits with the seq (the
  // cap is unreachable through valid ids - max ~130 B - so the seq-first drop is defense)
  const longIds = { session: "s".repeat(64), tab: "w1:t1", pane: "w1:p1" };
  const plain = buildPayload("finished", longIds);
  assert.ok(plain !== undefined && plain.length < 512);
  const withSeq = buildPayload("finished", longIds, 123456);
  assert.equal(withSeq, `${plain!.slice(0, -1)},"seq":123456}`, "the longest valid ids keep the seq");
});

test("buildUsagePayload: a valid seq is the LAST key; anything else is omitted; the base stays byte-identical", () => {
  assert.equal(buildUsagePayload("claude5h", 90, 12), '{"v":1,"kind":"usage","window":"claude5h","pct":90,"seq":12}');
  for (const bad of [0, -1, 1.5, 2 ** 31, "5", NaN, null, undefined]) {
    assert.equal(buildUsagePayload("ollamaWeek", 95, bad as number), '{"v":1,"kind":"usage","window":"ollamaWeek","pct":95}', `seq ${String(bad)} is omitted`);
  }
  assert.equal(buildUsagePayload("claude5h", 90), '{"v":1,"kind":"usage","window":"claude5h","pct":90}', "unchanged without seq");
});

test("buildBudgetPayload: a state enum, a valid session and whole cents, nothing else [lc55]", async () => {
  const { buildBudgetPayload } = await import("./push.ts");
  assert.equal(buildBudgetPayload("warn", "alpha", 12000), JSON.stringify({ v: 1, kind: "budget", state: "warn", session: "alpha", limit: 12000 }));
  assert.equal(buildBudgetPayload("reached", "a.b-c", 1), JSON.stringify({ v: 1, kind: "budget", state: "reached", session: "a.b-c", limit: 1 }));
  for (const state of ["", "warned", "__proto__", 1, null]) assert.equal(buildBudgetPayload(state, "alpha", 100), undefined, String(state));
  for (const s of ["../x", "a..b", "", "-a", "x".repeat(65), 5, undefined]) assert.equal(buildBudgetPayload("warn", s, 100), undefined, String(s));
  for (const c of [0, -1, 1.5, 10_000_001, NaN, "100", undefined]) assert.equal(buildBudgetPayload("warn", "alpha", c), undefined, String(c));
});


// --- decision alerts (lc113-a2): fixed vocabulary, no free text ---

test("[lc113-a2] buildDecisionPayload: asked carries v/kind/session only; result adds an 8-hex assignment id", () => {
  assert.equal(buildDecisionPayload("asked", "shop"), '{"v":1,"kind":"asked","session":"shop"}');
  assert.equal(buildDecisionPayload("result", "shop", "abcdef12"), '{"v":1,"kind":"result","session":"shop","a":"abcdef12"}');
  assert.equal(buildDecisionPayload("asked", "shop", "abcdef12"), '{"v":1,"kind":"asked","session":"shop"}', "asked never carries a");
  assert.ok(buildDecisionPayload("asked", "s".repeat(64))!.length < 512);
  assert.ok(buildDecisionPayload("result", "s".repeat(64), "abcdef12")!.length < 512);
});

test("[lc113-a2] buildDecisionPayload: hostile session, kind or a is refused", () => {
  for (const s of ["../x", "a..b", "", "-a", "a b", "x".repeat(65), 5, null, undefined, {}]) {
    assert.equal(buildDecisionPayload("asked", s), undefined, JSON.stringify(s));
    assert.equal(buildDecisionPayload("result", s, "abcdef12"), undefined, JSON.stringify(s));
  }
  for (const k of ["blocked", "finished", "usage", "__proto__", "ASKED", "", 1, null, undefined]) {
    assert.equal(buildDecisionPayload(k as never, "shop"), undefined, String(k));
  }
  for (const a of ["", "abcdef1", "ABCDEF12", "abcdef123", "zzzzzzzz", "../x", 5, null, undefined, {}]) {
    assert.equal(buildDecisionPayload("result", "shop", a), undefined, JSON.stringify(a));
  }
  assert.equal(buildDecisionPayload("result", "shop"), undefined, "result needs a");
});
