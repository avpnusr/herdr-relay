// ws wiring for push and view (push spec: Protocol): every message through the real
// server + fixture, the store and the sender faked at the service's seams only.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieOf, login, nap, req, start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";
import { createPushService } from "./pushservice.ts";
import { createPushStore } from "./pushstore.ts";

const EP = (i: number) => `https://fcm.googleapis.com/fcm/send/dev${i}`;
const P256 = "A".repeat(87);
const AUTH = "B".repeat(22);
const KEY = "K".repeat(87); // the fixture service's public key
const isState = (x: Frame) => x.t === "push.state";
const isPushErr = (x: Frame) => x.t === "error" && x.ref === "push";
const tick = (f: F) => { f.clock.t += 1000; }; // a fresh per-second window for the next push.* message
const addMsg = (i: number) => ({ t: "push.add", endpoint: EP(i), p256dh: P256, auth: AUTH });

test("push.sub answers push.state; subscribed flips to true after an add", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "push.sub" });
  assert.deepEqual(await c.waitFor(isState), { t: "push.state", available: true, publicKey: KEY, subscribed: false });
  tick(f);
  c.send(addMsg(0));
  await until(() => c.frames.filter(isState).length === 2, "the state frame");
  assert.equal(c.frames.filter(isState)[1].subscribed, true);
  assert.ok(f.pushF.store.has(EP(0)));
  assert.ok(f.auditLines.some((l) => l.includes("push_add")), "push_add audit line");
});

test("a hostile or oversized endpoint is refused and never reaches the store; the connection survives", async () => {
  const f = await start();
  const c = await wsOpen(f);
  tick(f);
  c.send({ t: "push.add", endpoint: "https://evil.example/x", p256dh: P256, auth: AUTH }); // not on the allowlist
  assert.deepEqual(await c.waitFor(isPushErr), { t: "error", code: "bad_request", ref: "push" });
  tick(f);
  c.send({ t: "push.add", endpoint: `https://fcm.googleapis.com/${"a".repeat(2100)}`, p256dh: P256, auth: AUTH }); // over 2048 chars
  await until(() => c.frames.filter(isPushErr).length === 2, "the second bad_request");
  assert.equal(c.frames.filter(isPushErr)[1].code, "bad_request");
  tick(f);
  c.send({ t: "push.sub" }); // still alive and answering
  assert.equal((await c.waitFor(isState)).available, true);
  assert.equal(f.pushF.store.list().length, 0);
});

test("the 21st distinct endpoint is refused with limit; the first 20 stay", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (let i = 0; i < 20; i++) {
    tick(f);
    c.send(addMsg(i));
    await until(() => f.pushF.store.list().length === i + 1, `sub ${i} stored`);
  }
  tick(f);
  c.send(addMsg(20));
  assert.deepEqual(await c.waitFor(isPushErr), { t: "error", code: "limit", ref: "push" });
  assert.equal(f.pushF.store.list().length, 20);
  assert.ok(!f.pushF.store.has(EP(20)));
});

test("a malformed push message answers bad_request ref push (extra field, short key, wrong type)", async () => {
  const f = await start();
  const c = await wsOpen(f);
  const send = async (raw: string) => {
    tick(f);
    c.send(raw);
    await until(() => c.frames.filter(isPushErr).length === n + 1, "bad_request");
    n += 1;
  };
  let n = 0;
  await send(`{"t":"push.add","endpoint":"${EP(0)}","p256dh":"${P256}","auth":"${AUTH}","extra":1}`);
  await send(`{"t":"push.add","endpoint":"${EP(0)}","p256dh":"${"A".repeat(86)}","auth":"${AUTH}"}`);
  await send(`{"t":"push.sub","endpoint":5}`);
  for (const fr of c.frames.filter(isPushErr)) assert.equal(fr.code, "bad_request");
  assert.equal(f.pushF.store.list().length, 0);
});

test("push.remove removes and audits once; an unknown endpoint audits nothing", async () => {
  const f = await start();
  const c = await wsOpen(f);
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  tick(f);
  c.send({ t: "push.remove", endpoint: EP(0) });
  await until(() => c.frames.filter(isState).length === 2, "the state frame");
  await until(() => !f.pushF.store.has(EP(0)), "condition");
  assert.equal(f.auditLines.filter((l) => l.includes("push_remove")).length, 1);
  tick(f);
  c.send({ t: "push.remove", endpoint: EP(9) }); // unknown: a state, no audit
  await until(() => c.frames.filter(isState).length === 3, "the third state frame");
  assert.equal(c.frames.filter(isState)[2].subscribed, false);
  assert.equal(f.auditLines.filter((l) => l.includes("push_remove")).length, 1);
});

test("push.test: one test payload to that endpoint only, 10 s cooldown, unknown, exhausted shared budget", async () => {
  const f = await start();
  const c = await wsOpen(f);
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  tick(f);
  c.send({ t: "push.test", endpoint: EP(0) });
  await until(() => f.pushF.calls.length === 1, "one test send");
  assert.equal(f.pushF.calls[0].target.endpoint, EP(0));
  assert.deepEqual(JSON.parse(f.pushF.calls[0].payload), { v: 1, kind: "test" });
  assert.equal(f.pushF.calls[0].options.urgency, "normal");
  await nap(30); // "ok" is silent: no error frame may appear
  assert.equal(c.frames.filter((x) => x.t === "error").length, 0);
  tick(f); // still inside the 10 s cooldown
  c.send({ t: "push.test", endpoint: EP(0) });
  assert.deepEqual(await c.waitFor(isPushErr), { t: "error", code: "limit", ref: "push" });
  assert.equal(f.pushF.calls.length, 1);
  f.clock.t += 20_000; // past the cooldown
  c.send({ t: "push.test", endpoint: EP(7) }); // unknown endpoint
  await until(() => c.frames.filter(isPushErr).length === 2, "the second bad_request");
  assert.equal(c.frames.filter(isPushErr)[1].code, "not_found");
  assert.equal(f.pushF.calls.length, 1);
  f.clock.t += 1000;
  for (let i = 0; i < 5; i++) c.send({ t: "push.sub" }); // fill the shared 5/s window
  await until(() => c.frames.filter(isState).length === 6, "five sub states");
  c.send({ t: "push.test", endpoint: EP(0) }); // exhausted shared budget
  await until(() => c.frames.filter(isPushErr).length === 3, "the third push error");
  assert.equal(c.frames.filter(isPushErr)[2].code, "limit");
  assert.equal(f.pushF.calls.length, 1); // never sent
});

test("a sixth push message inside one second is dropped with ONE limit error; view is exempt", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (let i = 0; i < 6; i++) c.send({ t: "push.sub" });
  await until(() => c.frames.filter(isState).length === 5, "five states");
  await until(() => c.frames.some((x) => x.t === "error"), "the limit error");
  assert.deepEqual(c.frames.filter((x) => x.t === "error"), [{ t: "error", code: "limit", ref: "push" }]);
  for (let i = 0; i < 50; i++) c.send({ t: "view", session: "webui-test-1", tab: "w1:t1" });
  await until(() => f.views.fresh("webui-test-1", "w1:t1"), "view applied");
  await nap(50); // all 50 applied: not one is dropped or answered with an error
  assert.deepEqual(c.frames.filter((x) => x.t === "error"), [{ t: "error", code: "limit", ref: "push" }]);
});

test("view sets and clears the registry; a half view is a bare bad_request", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "view", session: "webui-test-1", tab: "w1:t1" });
  await until(() => f.views.fresh("webui-test-1", "w1:t1"), "view set");
  c.send({ t: "view" });
  await until(() => !f.views.fresh("webui-test-1", "w1:t1"), "view cleared");
  c.send('{"t":"view","session":"webui-test-1"}'); // half pair
  assert.deepEqual(await c.waitFor((x) => x.t === "error"), { t: "error", code: "bad_request" }); // bare: no ref
  c.send({ t: "view", session: "webui-test-1", tab: "w1:t1" });
  await until(() => f.views.fresh("webui-test-1", "w1:t1"), "view set again");
  c.ws.close();
  await until(() => !f.views.fresh("webui-test-1", "w1:t1"), "socket close clears the registry");
});

test("[af2-edge A6-3] /api/logout clears the view and ends that login's subscription; /api/logout-all revokes the rest", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const c = await wsOpen(f, { cookie });
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  c.send({ t: "view", session: "webui-test-1", tab: "w1:t1" });
  await until(() => f.views.fresh("webui-test-1", "w1:t1"), "view set");
  await req(f, "POST", "/api/logout", { cookie });
  await until(() => !f.views.fresh("webui-test-1", "w1:t1"), "logout clears the view");
  await until(() => !f.pushF.store.has(EP(0)), "logout ends the login's subscription");
  await c.closed; // the connection dies with its session
  const c2 = await wsOpen(f);
  tick(f);
  c2.send(addMsg(1));
  await until(() => f.pushF.store.list().length === 1, "second device");
  const legacy = { endpoint: EP(2), p256dh: P256, auth: AUTH };
  assert.equal(f.pushF.store.add(legacy), "ok"); // a subscription saved without a login
  assert.equal(f.pushF.store.list().length, 2);
  c2.send({ t: "view", session: "webui-test-1", tab: "w1:t1" });
  await until(() => f.views.fresh("webui-test-1", "w1:t1"), "view set");
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  await until(() => f.pushF.store.list().length === 0, "logout-all revokes every subscription");
  await until(() => !f.views.fresh("webui-test-1", "w1:t1"), "logout-all clears the view");
  assert.ok(f.auditLines.some((l) => l.includes("push_remove") && l.includes("\"count\":2") && l.includes("\"all\":1")));
});

test("unavailable push: state says so, add answers state and stores nothing", async () => {
  const dir = tmpDir("pushws-");
  const store = createPushStore({ dir, fingerprint: "fp", log: () => {} });
  const service = createPushService({ store, audit: () => {}, budget: { take: () => true } });
  const f = await start({ push: service });
  const c = await wsOpen(f);
  c.send({ t: "push.sub" });
  assert.deepEqual(await c.waitFor(isState), { t: "push.state", available: false, subscribed: false });
  c.send(addMsg(0));
  await until(() => c.frames.filter(isState).length === 2, "the state frame");
  assert.deepEqual(c.frames.filter(isState)[1], { t: "push.state", available: false, subscribed: false });
  assert.equal(store.list().length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("logout-all audits push_remove_failed when the store write fails", async () => {
  const f = await start();
  const c = await wsOpen(f);
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  f.pushF.failWrites(true); // the disk write fails, memory rolls back
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  await until(() => f.auditLines.some((l) => l.includes("push_remove_failed")), "the failed-revoke audit");
  assert.ok(f.auditLines.some((l) => l.includes("push_remove_failed") && l.includes('"count":1')));
  assert.ok(f.pushF.store.has(EP(0)), "the subscription survives in memory");
});

test("no audit line contains an endpoint, its host or path, or a key", async () => {
  const f = await start();
  const c = await wsOpen(f);
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  tick(f);
  c.send({ t: "push.test", endpoint: EP(0) });
  await until(() => f.pushF.calls.length === 1, "one test send");
  tick(f);
  c.send({ t: "push.remove", endpoint: EP(0) });
  await until(() => !f.pushF.store.has(EP(0)), "condition");
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  const text = f.auditLines.join("\n");
  assert.ok(text.includes("push_add") && text.includes("push_remove") && text.includes("push_sent"), "the events are there");
  assert.ok(!text.includes("googleapis"), "endpoint host in audit");
  assert.ok(!text.includes("/fcm/send"), "endpoint path in audit");
  assert.ok(!text.includes(P256), "p256dh in audit");
  assert.ok(!text.includes(AUTH), "auth in audit");
});

test("[af2-edge A6-3] an expired login's subscription is never alerted and is pruned", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const c = await wsOpen(f, { cookie });
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  f.clock.t += 31 * 24 * 3600_000; // past the 30 day login TTL
  await f.push.deliver({ kind: "finished", session: "webui-test-1", tab: "w1:t1", pane: "w1:p1" });
  assert.equal(f.pushF.calls.length, 0, "no alert went to the expired login's device");
  assert.equal(f.pushF.store.has(EP(0)), false, "the subscription was pruned");
});

test("[af2-edge A6-3] an evicted login's subscription ends", async () => {
  const f = await start({ limits: { sessionMax: 1 } });
  const cookieA = cookieOf(await login(f));
  const c = await wsOpen(f, { cookie: cookieA });
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  await login(f); // the cap evicts login A
  await until(() => !f.pushF.store.has(EP(0)), "the evicted login's subscription was removed");
});

test("[af2-edge A6-3] push.json stores only the hashed login key, never the session id", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const id = cookie.split("=")[1]!;
  const c = await wsOpen(f, { cookie });
  tick(f);
  c.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "subscribed");
  const raw = readFileSync(join(f.dir, "push", "push.json"), "utf8");
  assert.equal(raw.includes(id), false, "session id not in push.json");
  const parsed = JSON.parse(raw) as { subs: Array<{ login?: string }> };
  assert.equal(parsed.subs[0]!.login, createHash("sha256").update(id).digest("hex"));
  assert.equal(f.auditLines.join("\n").includes(id), false, "session id not in any audit line");
});

test("[af2-edge A6-3] a legacy subscription gets the login that reconnects with its endpoint", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const id = cookie.split("=")[1]!;
  const c = await wsOpen(f, { cookie });
  const legacy = { endpoint: EP(2), p256dh: P256, auth: AUTH };
  assert.equal(f.pushF.store.add(legacy), "ok");
  assert.equal(f.pushF.store.list()[0]!.login, undefined);
  tick(f);
  c.send({ t: "push.sub", endpoint: EP(2) });
  await until(() => f.pushF.store.list()[0]!.login !== undefined, "the legacy subscription got a login");
  assert.equal(f.pushF.store.list()[0]!.login, createHash("sha256").update(id).digest("hex"));
  await req(f, "POST", "/api/logout", { cookie });
  await until(() => !f.pushF.store.has(EP(2)), "once bound, it ends with that login");
});

test("[af2-edge-r rev7] a newer login takes over the device subscription; the old login's logout leaves it", async () => {
  const f = await start();
  const cookieA = cookieOf(await login(f));
  const cookieB = cookieOf(await login(f));
  const idB = cookieB.split("=")[1]!;
  assert.notEqual(cookieA, cookieB);
  const cA = await wsOpen(f, { cookie: cookieA });
  tick(f);
  cA.send(addMsg(0));
  await until(() => f.pushF.store.has(EP(0)), "device subscribed by login A");
  const cB = await wsOpen(f, { cookie: cookieB });
  tick(f);
  cB.send({ t: "push.sub", endpoint: EP(0) });
  await until(() => f.pushF.store.list()[0]?.login === createHash("sha256").update(idB).digest("hex"), "login B took the device over");
  await req(f, "POST", "/api/logout", { cookie: cookieA });
  await until(() => f.pushF.store.has(EP(0)), "the old login's logout leaves the device");
  await nap(50);
  assert.equal(f.pushF.store.has(EP(0)), true);
});
