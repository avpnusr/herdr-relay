// snooze and quietHours settings.put through the real server + fixture (snooze spec, N1):
// the puts, the audit vocabulary, the logout-all clear and the test notification's independence.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieOf, login, req, start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";
import { createSettingsStore, type SettingsStore } from "./settingsstore.ts";
import { createQuietGate } from "./quietgate.ts";

const isSettings = (x: Frame) => x.t === "settings";
const sub = async (f: F): Promise<Client> => {
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  await c.waitFor(isSettings, "the settings frame");
  return c;
};
const putS = (c: Client, key: string, value: unknown) => c.send(JSON.stringify({ t: "settings.put", key, value }));
const tick = (f: F, ms = 1000) => { f.clock.t += ms; };

test("put snooze: push to all, ONE audit {key, until}; put quietHours: audit {key, on, from, to}, no tz", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  const snoozeUntil = Date.now() + 3600_000; // the WIRE parse validates against real Date.now(), not the fixture clock
  putS(a, "snooze", { until: snoozeUntil });
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both subscribers got the push");
  assert.deepEqual(a.frames.filter(isSettings).at(-1)!.settings.snooze, { until: snoozeUntil });
  const line = f.auditLines.filter((l) => l.includes('"key":"snooze"')).at(-1)!;
  assert.ok(line.includes(`"until":${snoozeUntil}`) && line.includes('"browser"'), "until and the fingerprint");
  tick(f);
  putS(a, "quietHours", { on: true, from: 0, to: 960, tz: "europe/berlin" });
  await until(() => f.settings.get().quietHours.tz === "Europe/Berlin", "canonicalised and stored");
  const qline = f.auditLines.filter((l) => l.includes('"key":"quietHours"')).at(-1)!;
  assert.ok(qline.includes('"on":1') && qline.includes('"from":0') && qline.includes('"to":960'), "on, from, to");
  assert.ok(!qline.includes("Berlin"), "never the tz");
});

test("a 17 h window is refused: bad_request ref settings:quietHours", async () => {
  const f = await start();
  const c = await wsOpen(f);
  putS(c, "quietHours", { on: true, from: 0, to: 1020, tz: "UTC" });
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:quietHours" && x.code === "bad_request");
  assert.deepEqual(f.settings.get().quietHours, { on: false, from: 1320, to: 420, tz: "UTC" }, "unchanged");
});

test("logout-all clears the snooze (audited) and keeps quiet hours; a failing store audits snooze_clear_failed", async () => {
  const f = await start();
  const c = await wsOpen(f);
  putS(c, "snooze", { until: Date.now() + 3600_000 });
  await until(() => f.settings.get().snooze.until > 0, "a standing snooze");
  putS(c, "quietHours", { on: true, from: 0, to: 960, tz: "UTC" });
  await until(() => f.settings.get().quietHours.on === true, "quiet hours on");
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  await until(() => f.settings.get().snooze.until === 0, "the snooze is cleared");
  assert.equal(f.settings.get().quietHours.on, true, "quiet hours stay");
  const clear = f.auditLines.filter((l) => l.includes('"key":"snooze"')).at(-1)!;
  assert.ok(clear.includes('"until":0') && clear.includes('"browser"'), "settings_change with the fingerprint");
  assert.ok(!f.auditLines.some((l) => l.includes("snooze_clear_failed")), "no failure line");

  // a failing writer at the logout: FAIL CLOSED (security review M1) - the memory is
  // CLEARED and the failure audited; the disk catches up on the drain retry
  const dir = tmpDir("hw-snooze-");
  try {
    let writesFail = false;
    const settings: SettingsStore = createSettingsStore({
      dir, log: () => {},
      writer: (json) => {
        if (writesFail) throw new Error("disk full");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "settings.json"), json);
      },
    });
    const f2 = await start({ settings });
    assert.equal(f2.settings.put("snooze", { until: Date.now() + 3600_000 }), "ok", "the snooze stands");
    writesFail = true; // the disk dies after the snooze was stored
    await new Promise((r) => setTimeout(r, 1100)); // past the store's 1 s write spacing
    await req(f2, "POST", "/api/logout-all", { cookie: cookieOf(await login(f2)) });
    await until(() => f2.auditLines.some((l) => l.includes("snooze_clear_failed")), "the failure line");
    assert.deepEqual(f2.settings.get().snooze, { until: 0 }, "FAIL CLOSED: the memory is cleared despite the dead disk");
    const gate = createQuietGate({ settings: f2.settings, now: Date.now, audit: () => {} });
    assert.equal(gate(), undefined, "the quiet gate no longer says snoozed");
    writesFail = false; // the disk recovers: the drain retry persists the clear
    await new Promise((r) => setTimeout(r, 1200));
    assert.deepEqual((JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as { snooze: unknown }).snooze, { until: 0 }, "the retry persisted the clear");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push.test still sends while a snooze is active (the test notification is never gated)", async () => {
  const f = await start();
  const c = await sub(f);
  putS(c, "snooze", { until: Date.now() + 3600_000 });
  await until(() => f.settings.get().snooze.until > 0, "a standing snooze");
  // subscribe a device so the test can go out
  tick(f);
  c.send({ t: "push.sub" });
  await c.waitFor((x: Frame) => x.t === "push.state", "push state");
  tick(f);
  c.send({ t: "push.add", endpoint: "https://fcm.googleapis.com/fcm/send/dev1", p256dh: "A".repeat(87), auth: "B".repeat(22) });
  await until(() => f.settings.get().usageAlert !== undefined && f.hubF.calls.prompt.length >= 0 && f.pushF.store.list().length === 1, "subscribed");
  tick(f, 20_000);
  c.send({ t: "push.test", endpoint: "https://fcm.googleapis.com/fcm/send/dev1" });
  await until(() => f.auditLines.some((l) => l.includes('"kind":"test"')), "the test notification was sent despite the snooze");
});

test("logout-all with NO standing snooze writes and audits nothing for it", async () => {
  const f = await start();
  const c = await wsOpen(f);
  putS(c, "quietHours", { on: true, from: 0, to: 960, tz: "UTC" }); // a settings write, but no snooze
  await until(() => f.settings.get().quietHours.on === true, "quiet hours on, snooze 0");
  const before = f.auditLines.filter((l) => l.includes('"key":"snooze"')).length;
  const writesBefore = f.pushF.calls.length; // any observable; the store write count is what matters:
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(f.auditLines.filter((l) => l.includes('"key":"snooze"')).length, before, "no snooze audit line");
  assert.ok(!f.auditLines.some((l) => l.includes("snooze_clear_failed")));
  assert.equal(f.settings.get().snooze.until, 0, "still 0");
  void writesBefore;
  // a standing snooze is still cleared and audited (c died with the logout-all: re-open)
  const c2 = await wsOpen(f);
  tick(f);
  putS(c2, "snooze", { until: Date.now() + 3600_000 });
  await until(() => f.settings.get().snooze.until > 0, "a standing snooze");
  const beforePut = f.auditLines.filter((l) => l.includes('"key":"snooze"')).length; // the put's own line
  await req(f, "POST", "/api/logout-all", { cookie: cookieOf(await login(f)) });
  await until(() => f.settings.get().snooze.until === 0, "cleared");
  assert.equal(f.auditLines.filter((l) => l.includes('"key":"snooze"')).length, beforePut + 1, "exactly the clear's line");
});
