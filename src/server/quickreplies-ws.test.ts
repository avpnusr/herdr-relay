// quickReplies settings.put through the real server + fixture (quick replies spec, Q1):
// the list reaches every subscriber and the reply text appears ONLY in the request and the push.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Client, type F, type Frame } from "./http-fixture.ts";

const MARKER = "QR-SECRET-5e2";
const isSettings = (x: Frame) => x.t === "settings";
const sub = async (f: F): Promise<Client> => {
  const c = await wsOpen(f);
  c.send({ t: "settings.sub" });
  await c.waitFor(isSettings, "the settings frame");
  return c;
};
const putQ = (c: Client, list: unknown) => c.send(JSON.stringify({ t: "settings.put", key: "quickReplies", value: list }));
const tick = (f: F, ms = 1000) => { f.clock.t += ms; };

test("a quickReplies put reaches every subscriber; ONE audit line with count, never the text", async () => {
  const f = await start();
  const a = await sub(f);
  const b = await sub(f);
  const aFrames = a.frames.filter(isSettings).length;
  const bFrames = b.frames.filter(isSettings).length;
  putQ(a, [` ${MARKER} `, "no"]);
  await until(() => a.frames.filter(isSettings).length === aFrames + 1 && b.frames.filter(isSettings).length === bFrames + 1, "both subscribers got the push");
  const pushed = a.frames.filter(isSettings).at(-1)!.settings.quickReplies;
  assert.deepEqual(pushed, [MARKER, "no"], "normalised in the push");
  const lines = f.auditLines.filter((l) => l.includes("quickReplies"));
  assert.equal(lines.length, 1, "ONE audit line");
  assert.ok(lines[0].includes('"key":"quickReplies"') && lines[0].includes('"count":2') && lines[0].includes('"browser"'), "key, count and fingerprint");
  assert.ok(!f.auditLines.join("\n").includes(MARKER), "never the reply text in any audit line");
});

test("bad lists: bad_request ref settings:quickReplies, the store unchanged, no budget spent", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (const bad of [Array.from({ length: 13 }, (_, i) => `r${i}`), ["a", "a"], ["!ls"], ["a".repeat(201)]]) {
    putQ(c, bad);
    await c.waitFor((x: Frame) => x.t === "error" && x.ref === "settings:quickReplies" && x.code === "bad_request");
  }
  assert.equal(f.auditLines.filter((l) => l.includes("quickReplies")).length, 0, "never audited");
  for (let i = 0; i < 2; i++) { // both shared-budget slots still intact
    tick(f);
    putQ(c, [`ok ${i}`]);
    await until(() => f.settings.get().quickReplies.join(",") === `ok ${i}`, `applied ${i + 1}`);
  }
});

test("a bidi text is stored without its bidi characters", async () => {
  const f = await start();
  const c = await wsOpen(f);
  putQ(c, [`a\u202eb`]);
  await until(() => f.settings.get().quickReplies.length === 1 && f.settings.get().quickReplies[0] === "ab", "stored clean");
});
