// pane.prompt through the real server + fixture (reply-box T4): every gate in the design's
// order, the budgets, the audit lines, and the mandatory marker scan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, login, start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";

const MARKER = "PROMPT-SECRET-7f3a";
const isPromptErr = (x: Frame) => x.t === "error" && typeof x.ref === "string" && String(x.ref).startsWith("prompt");
const isResult = (x: Frame) => x.t === "prompt.result";
const tick = (f: F, ms = 1500) => { f.clock.t += ms; }; // outside the spacing window, inside the minute
const sendPrompt = (c: Client, text: string, o: { pane?: string; gen?: string; session?: string } = {}) =>
  c.send({ t: "pane.prompt", session: o.session ?? "webui-test-1", pane: o.pane ?? "w1:p1", instance: "inst-1", gen: o.gen ?? "0a1b2c3d", text });
const promptSentLines = (f: F) => f.auditLines.filter((l) => l.includes("prompt_sent"));
const resetPromptCalls = (f: F) => { f.hubF.calls.gate.length = 0; f.hubF.calls.prompt.length = 0; };

test("happy path: prompt.result, the fake hub got the normalised text, the audit carries chars/result/fingerprint", async () => {
  const f = await start();
  const c = await wsOpen(f);
  sendPrompt(c, MARKER);
  assert.deepEqual(await c.waitFor(isResult), { t: "prompt.result", session: "webui-test-1", pane: "w1:p1" });
  assert.equal(f.hubF.calls.gate.length, 1);
  assert.deepEqual(f.hubF.calls.prompt, [{ name: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: MARKER }]);
  const line = promptSentLines(f).at(-1)!;
  assert.ok(line.includes('"session":"webui-test-1"') && line.includes('"pane":"w1:p1"'), "names the pane");
  assert.ok(line.includes(`"chars":${MARKER.length}`), "the normalised length");
  assert.ok(line.includes('"result":"ok"'), "the result");
  assert.ok(line.includes('"browser"'), "the fingerprint");
});

test("the text is normalised before it leaves (CRLF becomes one space, raw pty mode)", async () => {
  const f = await start();
  const c = await wsOpen(f);
  sendPrompt(c, "a\r\nb");
  await c.waitFor(isResult);
  assert.deepEqual(f.hubF.calls.prompt.at(-1)!.text, "a b");
});

test("empty, whitespace-only, lone surrogate and over-cap texts are bad_request with the pane ref; no budget used", async () => {
  const f = await start();
  const c = await wsOpen(f);
  const bad = ["", "   ", "\ud800", "a".repeat(4001)];
  for (const text of bad) {
    sendPrompt(c, text);
    const fr = await c.waitFor((x) => x.t === "error" && x.ref === "prompt:webui-test-1/w1:p1");
    assert.equal(fr.code, "bad_request", JSON.stringify(text.slice(0, 12)));
  }
  assert.equal(f.hubF.calls.prompt.length, 0, "the hub is never called");
  assert.equal(promptSentLines(f).length, 0, "never audited");
  assert.equal(f.auditLines.filter((l) => l.includes("prompt_limited")).length, 0, "no budget line");
  for (let i = 0; i < 6; i++) { // all six login-budget slots still intact
    tick(f);
    sendPrompt(c, MARKER);
    await until(() => f.hubF.calls.prompt.length === i + 1, `good prompt ${i + 1}`);
  }
  await until(() => c.frames.filter(isResult).length === 6, "six results");
});

test("a gate refusal answers its code with the ref, never calls hub.prompt, leaves the global budget untouched, audits", async () => {
  for (const gate of [{ ok: false as const, code: "not_found" as const, why: "gone" as const }, { ok: false as const, code: "blocked" as const, why: "blocked" as const }, { ok: false as const, code: "bad_request" as const, why: "status" as const }]) {
    const f = await start({ limits: { promptGlobalPerMin: 1 } });
    const c = await wsOpen(f);
    f.hubF.promptGateResult = gate;
    sendPrompt(c, MARKER);
    const fr = await c.waitFor((x) => x.t === "error" && x.ref === "prompt:webui-test-1/w1:p1");
    assert.equal(fr.code, gate.code);
    assert.equal(f.hubF.calls.prompt.length, 0, "hub.prompt is never called");
    const line = promptSentLines(f).at(-1)!;
    assert.ok(line.includes(`"result":"${gate.code}"`), "the refusal is audited with its code");
    f.hubF.promptGateResult = undefined;
    tick(f);
    sendPrompt(c, MARKER); // the global budget (max 1 here) is untouched by the refusal
    await c.waitFor(isResult);
  }
});

test("one prompt in flight per connection: a second while held answers limit, a third works after release", async () => {
  const f = await start();
  const c = await wsOpen(f);
  let release: () => void = () => {};
  f.hubF.promptHold = new Promise<void>((r) => { release = r; });
  sendPrompt(c, MARKER);
  await until(() => f.hubF.calls.prompt.length === 1, "the first is in flight");
  sendPrompt(c, MARKER);
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "prompt:webui-test-1/w1:p1");
  assert.equal(f.hubF.calls.prompt.length, 1, "still exactly one hub call");
  release();
  await c.waitFor(isResult);
  tick(f);
  sendPrompt(c, MARKER); // the slot is free again
  await until(() => f.hubF.calls.prompt.length === 2, "the third reached the hub");
  await until(() => c.frames.filter(isResult).length === 2, "the third result");
});

test("per-login budget: two connections of one login share it; a reconnect keeps it; another login is independent", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const c1 = await wsOpen(f, { cookie });
  const c2 = await wsOpen(f, { cookie });
  for (let i = 0; i < 6; i++) {
    tick(f);
    sendPrompt(i % 2 === 0 ? c1 : c2, MARKER);
    await (i % 2 === 0 ? c1 : c2).waitFor(isResult);
  }
  tick(f);
  sendPrompt(c1, MARKER); // the 7th within the minute, over the shared budget
  await c1.waitFor((x) => x.t === "error" && x.code === "limit");
  c1.ws.close();
  await c1.closed;
  const c1b = await wsOpen(f, { cookie }); // a reconnect does not reset the budget
  sendPrompt(c1b, MARKER);
  await c1b.waitFor((x) => x.t === "error" && x.code === "limit");
  const c3 = await wsOpen(f); // a fresh login has its own budget
  tick(f);
  sendPrompt(c3, MARKER);
  await c3.waitFor(isResult);
});

test("spacing: a second prompt within 1.5 s is limited, 1500 ms later it passes", async () => {
  const f = await start();
  const c = await wsOpen(f);
  sendPrompt(c, MARKER);
  await c.waitFor(isResult);
  f.clock.t += 100;
  sendPrompt(c, MARKER);
  await c.waitFor((x) => x.t === "error" && x.code === "limit");
  tick(f); // 1400 more: 1500 since the first
  sendPrompt(c, MARKER);
  await c.waitFor(isResult);
});

test("the global budget is shared over all logins", async () => {
  const f = await start({ limits: { promptGlobalPerMin: 2 } });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  const c = await wsOpen(f);
  for (const cl of [a, b]) {
    sendPrompt(cl, MARKER);
    await cl.waitFor(isResult);
  }
  tick(f);
  sendPrompt(c, MARKER); // its own login budget is fine, the global one is full
  await c.waitFor((x) => x.t === "error" && x.code === "limit");
  assert.ok(promptSentLines(f).at(-1)!.includes('"result":"limit"'), "the global refusal is audited");
  assert.equal(f.hubF.calls.prompt.length, 2, "the third never reached the hub");
});

test("hub.prompt rejections map to the same code frame and the matching audit result", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (const code of ["blocked", "not_found", "failed", "unconfirmed"]) {
    f.hubF.promptOutcome = code as never;
    tick(f);
    sendPrompt(c, MARKER);
    const fr = await c.waitFor((x) => x.t === "error" && x.code === code);
    assert.equal(fr.ref, "prompt:webui-test-1/w1:p1");
    assert.ok(promptSentLines(f).at(-1)!.includes(`"result":"${code}"`), `${code} audited`);
  }
  f.hubF.promptOutcome = undefined;
  tick(f);
  sendPrompt(c, MARKER);
  await c.waitFor(isResult);
  assert.ok(promptSentLines(f).at(-1)!.includes('"result":"ok"'));
});

test("the connection closing while the call is held still writes the audit line and throws nothing", async () => {
  const f = await start();
  const c = await wsOpen(f);
  let release: () => void = () => {};
  f.hubF.promptHold = new Promise<void>((r) => { release = r; });
  sendPrompt(c, MARKER);
  await until(() => f.hubF.calls.prompt.length === 1, "in flight");
  c.ws.close();
  await c.closed;
  release();
  await until(() => promptSentLines(f).length === 1, "the audit line lands after the close");
  assert.ok(promptSentLines(f)[0].includes('"result":"ok"'));
  const c2 = await wsOpen(f); // the server is alive and serving
  tick(f);
  sendPrompt(c2, MARKER);
  await c2.waitFor(isResult);
});

test("prompt_limited appears at most once per minute however many refusals", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (let i = 0; i < 6; i++) {
    tick(f);
    sendPrompt(c, MARKER);
    await until(() => f.hubF.calls.prompt.length === i + 1, `good prompt ${i + 1}`);
  }
  const limitsBefore = c.frames.filter((x: Frame) => x.t === "error" && x.code === "limit").length;
  for (let i = 0; i < 3; i++) {
    tick(f);
    sendPrompt(c, MARKER);
    await until(() => c.frames.filter((x) => x.t === "error" && x.code === "limit").length === limitsBefore + i + 1, `refusal ${i + 1}`);
  }
  assert.equal(f.auditLines.filter((l) => l.includes("prompt_limited")).length, 1, "one line for the whole minute");
  f.clock.t += 60_000; // the minute window slides: the budget is fresh again
  for (let i = 0; i < 6; i++) {
    tick(f);
    sendPrompt(c, MARKER);
    await until(() => f.hubF.calls.prompt.length === 7 + i, `second-minute good prompt ${i + 1}`);
  }
  tick(f);
  sendPrompt(c, MARKER);
  await until(() => c.frames.filter((x) => x.t === "error" && x.code === "limit").length === 4, "the next minute's refusal");
  assert.equal(f.auditLines.filter((l) => l.includes("prompt_limited")).length, 2, "the next minute gets one more");
});

test("malformed pane.prompt: valid ids give the pane ref, an invalid pane the bare prompt ref, others stay bare", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(`{"t":"pane.prompt","session":"webui-test-1","pane":"w1:p1","instance":"i","gen":"0a1b2c3d","text":"${MARKER}","extra":1}`);
  await c.waitFor((x) => x.t === "error" && x.ref === "prompt:webui-test-1/w1:p1");
  assert.equal(c.frames.filter(isPromptErr).at(-1)!.code, "bad_request");
  resetPromptCalls(f);
  c.send(`{"t":"pane.prompt","session":"webui-test-1","pane":"nope","instance":"i","gen":"0a1b2c3d","text":"x"}`);
  await c.waitFor((x) => x.t === "error" && x.ref === "prompt");
  c.send('{"t":"whatever"}');
  await c.waitFor((x) => x.t === "error" && x.ref === undefined);
  assert.equal(f.hubF.calls.prompt.length, 0, "nothing ever reached the hub");
});

test("draft: the hub rejection answers draft with the prompt ref and audits the code only", async () => {
  const f = await start();
  const c = await wsOpen(f);
  f.hubF.promptOutcome = "draft";
  sendPrompt(c, MARKER);
  const fr = await c.waitFor((x) => x.t === "error" && x.ref === "prompt:webui-test-1/w1:p1");
  assert.equal(fr.code, "draft");
  assert.equal(f.hubF.calls.prompt.length, 1);
  const line = promptSentLines(f).at(-1)!;
  assert.ok(line.includes('"result":"draft"'), "audit carries the code");
  assert.ok(!line.includes(MARKER), "the text never reaches the audit line");
});

test("text scan: the marker never appears in any audit line, any frame to any client or any console call; error frames stay lean", async () => {
  const cap: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
    (console as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { cap.push(a.map(String).join(" ")); };
  }
  let f: F;
  let clients: Client[] = [];
  try {
    f = await start();
    const c = await wsOpen(f);
    const c2 = await wsOpen(f);
    clients = [c, c2];
    sendPrompt(c, MARKER); // a success
    await c.waitFor(isResult);
    f.clock.t += 100;
    sendPrompt(c, MARKER); // a spacing limit
    await c.waitFor((x) => x.t === "error" && x.code === "limit");
    tick(f);
    sendPrompt(c, MARKER);
    await c.waitFor(isResult);
    sendPrompt(c2, ""); // bad_request
    await c2.waitFor((x) => x.t === "error" && x.code === "bad_request");
    f.hubF.promptGateResult = { ok: false, code: "not_found", why: "gone" };
    tick(f);
    sendPrompt(c2, MARKER); // a gate refusal
    await c2.waitFor((x) => x.t === "error" && x.code === "not_found");
    f.hubF.promptGateResult = undefined;
    f.hubF.promptOutcome = "unconfirmed";
    tick(f);
    sendPrompt(c2, MARKER); // an unconfirmed delivery
    await c2.waitFor((x) => x.t === "error" && x.code === "unconfirmed");
  } finally {
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
      (console as unknown as Record<string, unknown>)[k] = orig[k];
    }
  }
  const framesText = JSON.stringify(clients.flatMap((c) => c.frames));
  assert.ok(!framesText.includes(MARKER), "the text never reaches any client frame");
  assert.ok(!f.auditLines.join("\n").includes(MARKER), "the text never reaches an audit line");
  assert.ok(!cap.join("\n").includes(MARKER), "the text never reaches the console");
  for (const fr of clients.flatMap((c) => c.frames).filter((x) => x.t === "error")) {
    assert.deepEqual(Object.keys(fr).sort(), (fr.ref === undefined ? ["code", "t"] : ["code", "ref", "t"]), "error frames carry only t, code and ref");
  }
  assert.ok(promptSentLines(f).length >= 4, "the audit battery ran");
});

test("a leading ! is refused as a shell escape: bad_request with the pane ref, the hub never called, no budget used", async () => {
  const f = await start();
  const c = await wsOpen(f);
  sendPrompt(c, " !ls -la"); // leading space: normalised to a leading !
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "prompt:webui-test-1/w1:p1");
  assert.equal(c.frames.filter((x: Frame) => x.t === "error" && x.code === "bad_request").length, 1);
  assert.equal(f.hubF.calls.prompt.length, 0, "the hub is never called");
  assert.equal(promptSentLines(f).length, 0, "never audited");
  for (let i = 0; i < 6; i++) { // all six login slots still intact
    tick(f);
    sendPrompt(c, MARKER);
    await until(() => f.hubF.calls.prompt.length === i + 1, `good prompt ${i + 1}`);
  }
});

test("prompt_limited is once per minute for the WHOLE server: three connections of one login, one line", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie });
  const b = await wsOpen(f, { cookie });
  const c3 = await wsOpen(f, { cookie });
  for (let i = 0; i < 6; i++) {
    tick(f);
    sendPrompt(a, MARKER);
    await until(() => f.hubF.calls.prompt.length === i + 1, `good prompt ${i + 1}`);
  }
  for (const cl of [a, b, c3]) { // each connection's first refusal: still only ONE line
    sendPrompt(cl, MARKER);
    await until(() => (cl.frames.filter((x: Frame) => x.t === "error" && x.code === "limit").length === 1), `refused on ${cl === a ? "a" : cl === b ? "b" : "c"}`);
  }
  assert.equal(f.auditLines.filter((l) => l.includes("prompt_limited")).length, 1, "one line for the whole server in this minute");
  f.clock.t += 60_000; // the window slides: refill, then one more line
  for (let i = 0; i < 6; i++) {
    tick(f);
    sendPrompt(a, MARKER);
    await until(() => f.hubF.calls.prompt.length === 7 + i, `second-minute good prompt ${i + 1}`);
  }
  sendPrompt(b, MARKER);
  await until(() => (b.frames.filter((x: Frame) => x.t === "error" && x.code === "limit").length === 2), "the next minute's refusal");
  assert.equal(f.auditLines.filter((l) => l.includes("prompt_limited")).length, 2, "the next minute gets one more");
});

// [lc58 N1] the input log hook on pane.prompt: accepted prompts only
const touchLog = () => {
  const calls: Array<[string, string]> = [];
  return { calls, inputLog: { touch: (session: string, pane: string) => { calls.push([session, pane]); } } };
};

test("inputLog: a prompt past all gates touches (session, pane) once", async () => {
  const log = touchLog();
  const f = await start({ inputLog: log.inputLog });
  const c = await wsOpen(f);
  sendPrompt(c, MARKER);
  await c.waitFor(isResult);
  assert.deepEqual(log.calls, [["webui-test-1", "w1:p1"]]);
});

test("inputLog: a refusal at gate (2) bad text does not touch", async () => {
  const log = touchLog();
  const f = await start({ inputLog: log.inputLog });
  const c = await wsOpen(f);
  sendPrompt(c, "   ");
  await c.waitFor((x) => x.t === "error" && x.code === "bad_request");
  assert.deepEqual(log.calls, []);
});

test("inputLog: a refusal at gate (3) one in flight does not touch", async () => {
  const log = touchLog();
  const f = await start({ inputLog: log.inputLog });
  const c = await wsOpen(f);
  let release: () => void = () => {};
  f.hubF.promptHold = new Promise<void>((r) => { release = r; });
  sendPrompt(c, MARKER);
  await until(() => f.hubF.calls.prompt.length === 1, "in flight");
  assert.deepEqual(log.calls, [["webui-test-1", "w1:p1"]], "the first touched once");
  sendPrompt(c, MARKER);
  await c.waitFor((x) => x.t === "error" && x.code === "limit" && x.ref === "prompt:webui-test-1/w1:p1");
  assert.equal(log.calls.length, 1, "the in-flight refusal did not touch");
  release();
  await c.waitFor(isResult);
});

test("inputLog: a refusal at gate (4) login budget does not touch", async () => {
  const log = touchLog();
  const f = await start({ inputLog: log.inputLog });
  const c = await wsOpen(f);
  for (let i = 0; i < 6; i++) {
    tick(f);
    sendPrompt(c, MARKER);
    await until(() => c.frames.filter(isResult).length === i + 1, `result ${i + 1}`);
  }
  assert.equal(log.calls.length, 6);
  tick(f);
  sendPrompt(c, MARKER);
  await c.waitFor((x) => x.t === "error" && x.code === "limit");
  assert.equal(log.calls.length, 6, "the login-budget refusal did not touch");
});

test("inputLog: a refusal at gate (5) hub gate does not touch", async () => {
  const log = touchLog();
  const f = await start({ inputLog: log.inputLog });
  const c = await wsOpen(f);
  f.hubF.promptGateResult = { ok: false, code: "not_found", why: "gone" };
  sendPrompt(c, MARKER);
  await c.waitFor((x) => x.t === "error" && x.code === "not_found");
  assert.deepEqual(log.calls, [], "the gate refusal did not touch");
});

test("inputLog: a refusal at gate (6) global budget does not touch", async () => {
  const log = touchLog();
  const f = await start({ inputLog: log.inputLog, limits: { promptGlobalPerMin: 1 } });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  sendPrompt(a, MARKER);
  await a.waitFor(isResult);
  assert.deepEqual(log.calls, [["webui-test-1", "w1:p1"]], "the accepted prompt touched once");
  tick(f);
  sendPrompt(b, MARKER);
  await b.waitFor((x) => x.t === "error" && x.code === "limit");
  assert.equal(log.calls.length, 1, "the global-budget refusal did not touch");
});
