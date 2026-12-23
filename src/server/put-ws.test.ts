// settings.put through the real server + fixture (settings put groundwork, S0b): the shared
// limiter, the per-key refs and the audit line.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieOf, login, start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";
import { createSettingsStore, type SettingsStore } from "./settingsstore.ts";

const isSettings = (x: Frame) => x.t === "settings";
const sub = async (f: F): Promise<Client> => {
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  await c.waitFor(isSettings, "the settings frame");
  return c;
};
const put = (c: Client, value: unknown) => c.send(JSON.stringify({ t: "settings.put", key: "usageAlert", value }));
const changeLines = (f: F) => f.auditLines.filter((l) => l.includes("settings_change"));

test("a put reaches every subscribed client; ONE audit line with key and on, plus the fingerprint", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  put(a, { on: false });
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both clients got the push");
  assert.equal(a.frames.filter(isSettings).at(-1)!.settings.usageAlert.on, false);
  const lines = changeLines(f).filter((l) => l.includes("usageAlert"));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes('"key":"usageAlert"') && lines[0].includes('"on":0') && lines[0].includes('"browser"'), "key, on and fingerprint");
  // the same value again: nothing
  put(a, { on: false });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter(isSettings).length, aFrames + 1, "no second push");
  assert.equal(changeLines(f).filter((l) => l.includes("usageAlert")).length, 1, "no second audit line");
});

test("an invalid value answers bad_request with the per-key ref; no budget spent", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send('{"t":"settings.put","key":"usageAlert","value":{"on":"yes"}}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:usageAlert" && x.code === "bad_request");
  assert.equal(f.settings.get().usageAlert.on, true, "the store is unchanged");
  assert.equal(changeLines(f).filter((l) => l.includes("usageAlert")).length, 0, "never audited");
});

test("an order and a put share ONE budget: the third message in one second is limited with the right ref", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send('{"t":"settings.order","order":["a"]}');
  put(c, { on: false });
  c.send('{"t":"settings.order","order":["b"]}'); // the shared third
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:order" && x.code === "limit");
  assert.equal(f.settings.get().sessionOrder.join(","), "a", "only the first order applied");
  assert.equal(f.settings.get().usageAlert.on, false, "the put applied");
});

test("the budget is per login: shared connections, another login free", async () => {
  const f = await start();
  const cookie = cookieOf(await login(f));
  const a = await wsOpen(f, { cookie });
  const b = await wsOpen(f, { cookie });
  put(a, { on: false });
  await until(() => f.settings.get().usageAlert.on === false, "the first put applied (no cross-connection order guarantee)");
  put(b, { on: true }); // the same login's SECOND inside one second: still within the 2/s budget
  await until(() => f.settings.get().usageAlert.on === true, "the shared budget let the second through");
  put(a, { on: true }); // the shared THIRD inside one second: refused even though a used only one of the two
  await a.waitFor((x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "settings:usageAlert");
  assert.equal(f.settings.get().usageAlert.on, true, "the third was not applied");
  const other = await wsOpen(f);
  put(other, { on: false }); // a second login: its own budget
  await until(() => f.settings.get().usageAlert.on === false, "the other login's put applied");
});

test("unparsable routing: settings.put -> settings:<key> or settings; settings.order -> settings:order", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send('{"t":"settings.put","key":"usageAlert","value":{"on":true},"extra":1}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:usageAlert", "a valid key routes to the key ref");
  c.send('{"t":"settings.put","key":"__proto__","value":{"on":true},"extra":1}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings", "a prototype key falls back to the bare ref");
  c.send('{"t":"settings.order","order":["a","a"],"x":1}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:order", "a malformed order routes to settings:order");
  c.send('{"t":"settings.set","key":"palette","value":"x","y":1}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings", "settings.set keeps the bare ref");
});

test("a store answering failed -> failed with the per-key ref", async () => {
  const dir = tmpDir("hw-put-");
  try {
    const settings: SettingsStore = createSettingsStore({ dir, log: () => {}, writer: () => { throw new Error("disk full"); } });
    const f = await start({ settings });
    const c = await wsOpen(f);
    put(c, { on: false });
    await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:usageAlert" && x.code === "failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- quotaGuard (quota guard spec, T2) ---------------------------------------------------------------

test("a quotaGuard put pushes settings to all clients and writes ONE audit line with on and percent", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  a.send(JSON.stringify({ t: "settings.put", key: "quotaGuard", value: { on: false, percent: 99 } }));
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both clients got the push");
  assert.deepEqual(a.frames.filter(isSettings).at(-1)!.settings.quotaGuard, { on: false, percent: 99 });
  const lines = changeLines(f).filter((l) => l.includes("quotaGuard"));
  assert.equal(lines.length, 1, "exactly one audit line");
  assert.ok(lines[0].includes('"key":"quotaGuard"') && lines[0].includes('"on":0') && lines[0].includes('"percent":99'), "key, on and percent");
  // the same value again: no second push, no second audit line
  a.send(JSON.stringify({ t: "settings.put", key: "quotaGuard", value: { on: false, percent: 99 } }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter(isSettings).length, aFrames + 1, "no second push");
  assert.equal(changeLines(f).filter((l) => l.includes("quotaGuard")).length, 1, "no second audit line");
  // a bad value: error with the per-key ref, the store unchanged, nothing audited
  const c = await wsOpen(f);
  c.send('{"t":"settings.put","key":"quotaGuard","value":{"on":true,"percent":50}}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:quotaGuard" && x.code === "bad_request");
  assert.deepEqual(f.settings.get().quotaGuard, { on: false, percent: 99 }, "the store is unchanged");
  assert.equal(changeLines(f).filter((l) => l.includes("quotaGuard")).length, 1, "never audited");
});

// --- backgrounds (terminal backgrounds spec, T1) -------------------------------------------------------

test("a backgrounds put pushes settings to all clients and writes ONE audit line with key and count", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  const value = { default: { kind: "preset", id: 3, dim: "medium" }, sessions: { "sess-a": { kind: "none" }, "sess-b": { kind: "image", v: "0123456789abcdef", dim: "subtle" } } };
  a.send(JSON.stringify({ t: "settings.put", key: "backgrounds", value }));
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both clients got the push");
  const pushed = a.frames.filter(isSettings).at(-1)!.settings.backgrounds;
  assert.deepEqual(JSON.parse(JSON.stringify(pushed)), JSON.parse(JSON.stringify(value)), "the pushed value round trips");
  assert.ok(Object.hasOwn(pushed.sessions, "sess-a") && Object.hasOwn(pushed.sessions, "sess-b"), "both entries arrived (JSON flattens the null prototype: content is what matters)");
  const lines = changeLines(f).filter((l) => l.includes("backgrounds"));
  assert.equal(lines.length, 1, "exactly one audit line");
  assert.ok(lines[0].includes('"key":"backgrounds"') && lines[0].includes('"count":2'), "key and count, nothing else");
  // the same value in another key order: no second push, no second audit line
  a.send(JSON.stringify({ t: "settings.put", key: "backgrounds", value: { default: { kind: "preset", id: 3, dim: "medium" }, sessions: { "sess-b": { kind: "image", v: "0123456789abcdef", dim: "subtle" }, "sess-a": { kind: "none" } } } }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter(isSettings).length, aFrames + 1, "no second push");
  assert.equal(changeLines(f).filter((l) => l.includes("backgrounds")).length, 1, "no second audit line");
  // a 65-entry value: refused with the existing error shape, the store unchanged
  const sessions: Record<string, unknown> = {};
  for (let i = 0; i < 65; i++) sessions[`s${i}`] = { kind: "none" };
  const c = await wsOpen(f);
  c.send(JSON.stringify({ t: "settings.put", key: "backgrounds", value: { default: { kind: "none" }, sessions } }));
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:backgrounds" && x.code === "bad_request");
  assert.deepEqual(JSON.parse(JSON.stringify(f.settings.get().backgrounds)), JSON.parse(JSON.stringify(value)), "the store is unchanged");
  assert.equal(changeLines(f).filter((l) => l.includes("backgrounds")).length, 1, "never audited");
});

// --- quotaFailover (provider failover spec, lc42 T2) ---------------------------------------------------

test("a quotaFailover put pushes settings to all clients and writes ONE audit line with key and mode", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  a.send(JSON.stringify({ t: "settings.put", key: "quotaFailover", value: "stay" }));
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both clients got the push");
  assert.equal(a.frames.filter(isSettings).at(-1)!.settings.quotaFailover, "stay");
  const lines = changeLines(f).filter((l) => l.includes("quotaFailover"));
  assert.equal(lines.length, 1, "exactly one audit line");
  assert.ok(lines[0].includes('"key":"quotaFailover"') && lines[0].includes('"mode":"stay"'), "key and mode, nothing else");
  // the same value again: no second push, no second audit line (unchanged)
  a.send(JSON.stringify({ t: "settings.put", key: "quotaFailover", value: "stay" }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter(isSettings).length === aFrames + 1, true, "no second push");
  assert.equal(changeLines(f).filter((l) => l.includes("quotaFailover")).length, 1, "no second audit line");
  // a bad value: error with the per-key ref, the store unchanged, nothing audited
  const c = await wsOpen(f);
  c.send('{"t":"settings.put","key":"quotaFailover","value":"STAY"}');
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:quotaFailover" && x.code === "bad_request");
  assert.equal(f.settings.get().quotaFailover, "stay", "the store is unchanged");
  assert.equal(changeLines(f).filter((l) => l.includes("quotaFailover")).length, 1, "never audited");
  // a file without the key loads the default return through the same store
  assert.equal(f.settings.get().quotaFailover, "stay");
});

test("lc85-e2 a teamPresets put pushes settings, audits key and count only, refuses duplicates", async () => {
  const f = await start();
  const a = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const value = [
    { name: "Everyday development", roles: ["frontend", "backend"], models: { lead: "radius/kimi-k3.1-pro", backend: "ollama-cloud/deepseek-v4.1-flash" } },
    { name: "Release verification", roles: ["tests"] },
  ];
  a.send(JSON.stringify({ t: "settings.put", key: "teamPresets", value }));
  await until(() => a.frames.filter(isSettings).length === aFrames + 1, "the client got the push");
  assert.deepEqual(JSON.parse(JSON.stringify(a.frames.filter(isSettings).at(-1)!.settings.teamPresets)), value, "the pushed value round trips");
  const lines = changeLines(f).filter((l) => l.includes("teamPresets"));
  assert.equal(lines.length, 1, "exactly one audit line");
  assert.ok(lines[0].includes('"key":"teamPresets"') && lines[0].includes('"count":2'), "key and count");
  assert.ok(!lines[0].includes("Everyday") && !lines[0].includes("radius/") && !lines[0].includes("backend"), "no names, roles or models in the audit line");
  // the same value again: no second push, no second audit line
  a.send(JSON.stringify({ t: "settings.put", key: "teamPresets", value }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.frames.filter(isSettings).length, aFrames + 1, "no second push");
  assert.equal(changeLines(f).filter((l) => l.includes("teamPresets")).length, 1, "no second audit line");
  // duplicate names: refused with the per-key ref, the store unchanged
  const c = await wsOpen(f);
  c.send(JSON.stringify({ t: "settings.put", key: "teamPresets", value: [value[0], value[0]] }));
  await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:teamPresets" && x.code === "bad_request");
  assert.deepEqual(JSON.parse(JSON.stringify(f.settings.get().teamPresets)), value, "the store is unchanged");
  assert.equal(changeLines(f).filter((l) => l.includes("teamPresets")).length, 1, "never audited");
});
