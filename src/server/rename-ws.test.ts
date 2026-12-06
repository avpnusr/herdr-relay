// tab.rename through the real server + fixture (tab rename spec, R2): gates in the design's
// order, the per-login + global budgets, the audit line, and the mandatory marker scan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, login, start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";

const MARKER = "TAB-SECRET-9c1d";
const isTabErr = (x: Frame) => x.t === "error" && typeof x.ref === "string" && (x.ref === "tab" || x.ref.startsWith("tab:"));
const isRenameResult = (x: Frame) => x.t === "tab.rename.result";
const tick = (f: F, ms = 1000) => { f.clock.t += ms; }; // outside the 1 s gap, inside the minute
const sendRename = (c: Client, label: string, o: { tab?: string; session?: string } = {}) =>
  c.send({ t: "tab.rename", session: o.session ?? "webui-test-1", tab: o.tab ?? "w1:t1", instance: "inst-1", label });
const tabLines = (f: F) => f.auditLines.filter((l) => l.includes("tab_rename"));
const renameCalls = (f: F) => f.hubF.tabCalls.rename;

test("happy path: tab.rename.result, the fake hub got the normalised label, the audit carries chars/result/fingerprint", async () => {
  const f = await start();
  const c = await wsOpen(f);
  sendRename(c, `  ${MARKER}  `); // leading/trailing spaces are trimmed by the normaliser
  assert.deepEqual(await c.waitFor(isRenameResult), { t: "tab.rename.result", session: "webui-test-1", tab: "w1:t1" });
  assert.equal(f.hubF.tabCalls.gate.length, 1);
  assert.deepEqual(renameCalls(f), [{ name: "webui-test-1", tab: "w1:t1", instance: "inst-1", label: MARKER, from: undefined }]);
  const line = tabLines(f).at(-1)!;
  assert.ok(line.includes('"tab":"w1:t1"') && line.includes('"chars":15') && line.includes('"result":"ok"') && line.includes('"browser"'));
  assert.ok(!line.includes(MARKER), "never the label in the audit");
});

test("unchanged: the result is sent, herdr is never called, no global budget consumed", async () => {
  const f = await start({ limits: { tabRenameGlobalPerMin: 1 } });
  const c = await wsOpen(f);
  f.hubF.tabGateResult = { ok: true, unchanged: true };
  sendRename(c, "same label");
  assert.deepEqual(await c.waitFor(isRenameResult), { t: "tab.rename.result", session: "webui-test-1", tab: "w1:t1" });
  assert.equal(renameCalls(f).length, 0, "hub.renameTab is never called");
  assert.ok(tabLines(f).at(-1)!.includes('"result":"unchanged"'));
  f.hubF.tabGateResult = undefined;
  tick(f);
  sendRename(c, "real change"); // the global budget (max 1) is untouched by the unchanged path
  await c.waitFor((x: Frame) => isRenameResult(x) && x !== c.frames.find(isRenameResult));
  assert.equal(renameCalls(f).length, 1);
});

test("empty, over-cap and lone-surrogate labels: bad_request with the tab ref, no budget used, no audit", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (const label of ["", "   ", "a".repeat(41), "\ud800"]) {
    sendRename(c, label);
    const fr = await c.waitFor((x: Frame) => isTabErr(x) && x.ref === "tab:webui-test-1/w1:t1");
    assert.equal(fr.code, "bad_request", JSON.stringify(label.slice(0, 10)));
  }
  assert.equal(renameCalls(f).length, 0, "the hub is never called");
  assert.equal(tabLines(f).length, 0, "never audited");
  for (let i = 0; i < 6; i++) { // all six... the login budget slots are intact (10/min, 1/s)
    tick(f);
    sendRename(c, `ok ${i}`);
    await until(() => renameCalls(f).length === i + 1, `rename ${i + 1}`);
  }
});

test("one rename in flight per connection: a second while held answers limit, a third works after release", async () => {
  const f = await start();
  const c = await wsOpen(f);
  let release: () => void = () => {};
  f.hubF.renameHold = new Promise<void>((r) => { release = r; });
  sendRename(c, "held");
  await until(() => renameCalls(f).length === 1, "in flight");
  sendRename(c, "second");
  await c.waitFor((x: Frame) => isTabErr(x) && x.code === "limit");
  assert.equal(renameCalls(f).length, 1, "still exactly one hub call");
  release();
  await c.waitFor(isRenameResult);
  tick(f);
  sendRename(c, "third");
  await until(() => renameCalls(f).length === 2, "the slot is free again");
});

test("per-login 10/min and 1/s: two connections of one login share it, a reconnect keeps it, another login is free", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie });
  const b = await wsOpen(f, { cookie });
  sendRename(a, "r1");
  await until(() => renameCalls(f).length === 1, "first applied");
  sendRename(b, "r2"); // the same login's second inside one second
  await b.waitFor((x: Frame) => isTabErr(x) && x.code === "limit");
  a.ws.close();
  await a.closed;
  const a2 = await wsOpen(f, { cookie }); // the reconnect keeps the budget
  tick(f);
  sendRename(a2, "r3");
  sendRename(a2, "r4");
  await a2.waitFor((x: Frame) => isTabErr(x) && x.code === "limit", "1 per second still holds after a reconnect");
  await until(() => renameCalls(f).length === 2, "the third applied");
  const other = await wsOpen(f); // a second login: its own budget
  tick(f);
  sendRename(other, "p1");
  await until(() => renameCalls(f).length === 3, "the other login's rename applies");
  // 10 per minute for this login: fill the rest (p1 + 9 more) and check the 11th
  for (let i = 0; i < 9; i++) {
    tick(f);
    sendRename(other, `p${i + 2}`);
    await until(() => renameCalls(f).length === 4 + i, `fill ${i + 1}`);
  }
  tick(f);
  sendRename(other, "over");
  await other.waitFor((x: Frame) => isTabErr(x) && x.code === "limit", "the 11th within the minute");
});

test("the global budget is shared over all logins; gate refusals never consume it", async () => {
  const f = await start({ limits: { tabRenameGlobalPerMin: 2 } });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  const c = await wsOpen(f);
  sendRename(a, "g1");
  sendRename(b, "g2");
  await until(() => renameCalls(f).length === 2, "two applied");
  tick(f);
  sendRename(c, "g3"); // its own login budget is fine, the global one is full
  await c.waitFor((x: Frame) => isTabErr(x) && x.code === "limit");
  assert.ok(!tabLines(f).some((l) => l.includes('"result":"limit"')), "the global refusal is NOT audited");
  // gate refusals leave the global untouched (separate server, max 1 global)
  const f2 = await start({ limits: { tabRenameGlobalPerMin: 1 } });
  const d = await wsOpen(f2);
  f2.hubF.tabGateResult = { ok: false, code: "not_found", why: "gone" };
  sendRename(d, "refused");
  await d.waitFor((x: Frame) => isTabErr(d.frames.filter(isTabErr)[0] ? x : x) && (x as Frame).code === "not_found");
  assert.ok(tabLines(f2).at(-1)!.includes('"result":"not_found"'), "the gate refusal is audited");
  assert.equal(f2.hubF.tabCalls.rename.length, 0);
  f2.hubF.tabGateResult = undefined;
  f2.clock.t += 1000;
  sendRename(d, "real");
  await until(() => f2.hubF.tabCalls.rename.length === 1, "the global budget was untouched by the refusal");
});

test("hub.renameTab rejections map to the same code frame and the matching audit result", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (const code of ["not_found", "bad_request", "failed", "exists"]) {
    f.hubF.renameOutcome = code as never;
    tick(f);
    sendRename(c, `try ${code}`);
    const fr = await c.waitFor((x: Frame) => x.t === "error" && x.code === code);
    assert.equal(fr.ref, "tab:webui-test-1/w1:t1");
    assert.ok(tabLines(f).at(-1)!.includes(`"result":"${code}"`), `${code} audited`);
  }
  f.hubF.renameOutcome = undefined;
  tick(f);
  sendRename(c, "good again");
  await c.waitFor(isRenameResult);
  assert.ok(tabLines(f).at(-1)!.includes('"result":"ok"'));
});

test("the connection closing while the call is held still writes the audit line and throws nothing", async () => {
  const f = await start();
  const c = await wsOpen(f);
  let release: () => void = () => {};
  f.hubF.renameHold = new Promise<void>((r) => { release = r; });
  sendRename(c, "held");
  await until(() => renameCalls(f).length === 1, "in flight");
  c.ws.close();
  await c.closed;
  release();
  await until(() => tabLines(f).length === 1, "the audit line lands after the close");
  const c2 = await wsOpen(f); // the server is alive and serving
  f.clock.t += 1000;
  sendRename(c2, "next");
  await until(() => renameCalls(f).length === 2, "still working");
});

test("an unparsable tab.rename: the tab ref with valid ids, the bare tab ref otherwise, others stay bare", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(`{"t":"tab.rename","session":"webui-test-1","tab":"w1:t1","instance":"i","label":"${MARKER}","extra":1}`);
  await c.waitFor((x: Frame) => isTabErr(x) && x.ref === "tab:webui-test-1/w1:t1");
  assert.equal(c.frames.filter(isTabErr).at(-1)!.code, "bad_request");
  c.send('{"t":"tab.rename","session":"webui-test-1","tab":"nope","instance":"i","label":"x"}');
  await c.waitFor((x: Frame) => isTabErr(x) && x.ref === "tab");
  c.send('{"t":"whatever"}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === undefined);
  assert.equal(renameCalls(f).length, 0, "nothing ever reached the hub");
});

test("marker scan: the label never appears in any audit line, any frame or any console call; error frames stay lean", async () => {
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
    sendRename(c, MARKER); // a success
    await c.waitFor(isRenameResult);
    f.clock.t += 100;
    sendRename(c, MARKER); // a gap limit
    await c.waitFor((x: Frame) => isTabErr(x) && x.code === "limit");
    tick(f);
    sendRename(c, MARKER);
    await c.waitFor((x: Frame) => isRenameResult(x) && c.frames.filter(isRenameResult).length === 2);
    sendRename(c2, ""); // bad_request
    await c2.waitFor((x: Frame) => isTabErr(x) && x.code === "bad_request");
    f.hubF.tabGateResult = { ok: false, code: "exists", why: "duplicate" };
    tick(f);
    sendRename(c2, MARKER); // a gate refusal
    await c2.waitFor((x: Frame) => isTabErr(x) && x.code === "exists");
    f.hubF.tabGateResult = undefined;
    f.hubF.renameOutcome = "failed";
    tick(f);
    sendRename(c2, MARKER); // a failed delivery
    await c2.waitFor((x: Frame) => isTabErr(x) && x.code === "failed");
  } finally {
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
      (console as unknown as Record<string, unknown>)[k] = orig[k];
    }
  }
  const framesText = JSON.stringify(clients.flatMap((c) => c.frames));
  assert.ok(!framesText.includes(MARKER), "the label never reaches any client frame");
  assert.ok(!f.auditLines.join("\n").includes(MARKER), "the label never reaches an audit line");
  assert.ok(!cap.join("\n").includes(MARKER), "the label never reaches the console");
  for (const fr of clients.flatMap((c) => c.frames).filter((x) => x.t === "error")) {
    assert.deepEqual(Object.keys(fr).sort(), (fr.ref === undefined ? ["code", "t"] : ["code", "ref", "t"]), "error frames carry only t, code and ref");
  }
  assert.ok(tabLines(f).length >= 4, "the audit battery ran");
});
