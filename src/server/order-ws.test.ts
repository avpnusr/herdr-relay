// settings.order through the real server + fixture (session order spec, O2): the broadcast,
// the per-login limiter and the audit line that never carries a session name.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieOf, login, start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";
import { createSettingsStore, type SettingsStore } from "./settingsstore.ts";

const isSettings = (x: Frame) => x.t === "settings";
const isSettingsErr = (x: Frame) => x.t === "error" && x.ref === "settings:order"; // S0b: order errors carry settings:order
const tick = (f: F, ms = 1000) => { f.clock.t += ms; };
const orderMsg = (order: unknown) => JSON.stringify({ t: "settings.order", order });
const sub = async (f: F): Promise<Client> => {
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  await c.waitFor(isSettings, "the settings frame");
  return c;
};
const orderLines = (f: F) => f.auditLines.filter((l) => l.includes("sessionOrder"));

test("an accepted order reaches every subscribed client; the audit carries key+count, never a name", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  a.send(orderMsg(["webui-test-9", "webui-test-8"]));
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both clients got the push");
  assert.deepEqual(a.frames.filter(isSettings).at(-1)!.settings.sessionOrder, ["webui-test-9", "webui-test-8"]);
  const lines = orderLines(f);
  assert.equal(lines.length, 1, "one audit line");
  assert.ok(lines[0].includes('"key":"sessionOrder"') && lines[0].includes('"count":2') && lines[0].includes('"browser"'), "key, count and fingerprint");
  assert.ok(!lines[0].includes("webui-test-9") && !lines[0].includes("webui-test-8"), "never the list");
  // the same order again costs nothing: no write, no push, no audit
  a.send(orderMsg(["webui-test-9", "webui-test-8"]));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter(isSettings).length, aFrames + 1, "no second push");
  assert.equal(orderLines(f).length, 1, "no second audit line");
});

test("bad orders: bad_request ref settings, the store unchanged, no budget spent", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(orderMsg(["webui-test-1", "webui-test-1"])); // duplicate
  await c.waitFor((x: Frame) => isSettingsErr(x) && x.code === "bad_request");
  c.send(orderMsg(Array.from({ length: 201 }, (_, i) => `s${i}`))); // 201 names
  await until(() => c.frames.filter(isSettingsErr).length === 2, "201 refused");
  c.send('{"t":"settings.order","order":["a"],"x":1}'); // extra key
  await until(() => c.frames.filter(isSettingsErr).length === 3, "extra key refused");
  c.send('{"t":"settings.order","order":5}');
  await until(() => c.frames.filter(isSettingsErr).length === 4, "non-array refused");
  assert.equal(f.auditLines.filter((l) => l.includes("sessionOrder")).length, 0, "never audited");
  assert.deepEqual(f.settings.get().sessionOrder, [], "the store is unchanged");
  for (let i = 0; i < 2; i++) { // both per-second slots still intact
    tick(f);
    c.send(orderMsg([`webui-test-${i}`]));
    await until(() => f.settings.get().sessionOrder.join(",") === `webui-test-${i}`, `applied ${i + 1}`);
  }
});

test("the limiter: a third order inside one second is limited; the 31st inside a minute is limited", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(orderMsg(["a1"]));
  c.send(orderMsg(["a2"]));
  c.send(orderMsg(["a3"]));
  await c.waitFor((x: Frame) => isSettingsErr(x) && x.code === "limit");
  assert.equal(f.settings.get().sessionOrder.join(","), "a2", "only two applied");
  assert.equal(f.auditLines.filter((l) => l.includes("sessionOrder")).length, 2);
  for (let i = 0; i < 28; i++) { // 30 within the minute window (2 + 28 more, one per second)
    tick(f);
    c.send(orderMsg([`m${i}`]));
    await until(() => f.settings.get().sessionOrder.join(",") === `m${i}`, `applied m${i}`);
  }
  tick(f);
  c.send(orderMsg(["m30"]));
  await until(() => c.frames.filter((x: Frame) => isSettingsErr(x) && x.code === "limit").length === 2, "the 31st within the minute");
});

test("the budget is per login: shared connections, reconnect-safe, another login independent", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie });
  const b = await wsOpen(f, { cookie });
  a.send(orderMsg(["o1"]));
  await until(() => f.settings.get().sessionOrder.join(",") === "o1", "first applied");
  b.send(orderMsg(["o2"])); // the same login's SECOND inside the second: shared budget, allowed
  await until(() => f.settings.get().sessionOrder.join(",") === "o2", "second applied over the other connection");
  b.send(orderMsg(["o3"])); // the shared third inside one second
  await b.waitFor((x: Frame) => isSettingsErr(x) && x.code === "limit");
  a.ws.close();
  await a.closed;
  const a2 = await wsOpen(f, { cookie }); // a reconnect does not reset the shared budget
  tick(f);
  a2.send(orderMsg(["o3"]));
  a2.send(orderMsg(["o4"]));
  await until(() => f.settings.get().sessionOrder.join(",") === "o4", "two more after the reconnect");
  a2.send(orderMsg(["o5"])); // still the same login's third inside the second
  await a2.waitFor((x: Frame) => isSettingsErr(x) && x.code === "limit", "the budget survived the reconnect");
  tick(f);
  const other = await wsOpen(f); // a second login has its own budget
  other.send(orderMsg(["p1"]));
  other.send(orderMsg(["p2"]));
  await until(() => f.settings.get().sessionOrder.join(",") === "p2", "the other login's two applied in one second");
});

test("order sends and settings.set share nothing: two orders then five sets in one second all apply", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send(orderMsg(["s1"]));
  c.send(orderMsg(["s2"]));
  for (const p of ["graphite", "contrast", "teal", "graphite", "teal"]) c.send({ t: "settings.set", key: "palette", value: p });
  await until(() => f.settings.get().sessionOrder.join(",") === "s2" && f.settings.get().palette === "teal", "everything applied");
  assert.equal(c.frames.filter((x: Frame) => isSettingsErr(x)).length, 0, "no limit error: separate budgets");
});

test("a failing store answers failed ref settings", async () => {
  const dir = tmpDir("hw-order-");
  try {
    const settings: SettingsStore = createSettingsStore({ dir, log: () => {}, writer: () => { throw new Error("disk full"); } });
    const f = await start({ settings });
    const c = await wsOpen(f);
    c.send(orderMsg(["z1"]));
    await c.waitFor((x: Frame) => isSettingsErr(x) && x.code === "failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
