// The diagnostics ws surface ([lc49] diagnostics spec, T4): diag.get answers ONE snapshot
// under its OWN 4/s window (never shared with the activity window); a malformed diag.*
// is attributable (ref: "diag"); a server built without the diag dep stays silent and usable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, fakeDiag, type Client, type F, type Frame } from "./http-fixture.ts";
import { parseDiag, type Diag } from "../shared/diag.ts";

const isDiag = (x: Frame) => x.t === "diag";
const isLimit = (x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "diag";
const diagFrames = (c: Client) => c.frames.filter(isDiag);
const askDiagN = async (c: Client, n: number, f: F): Promise<void> => {
  const before = c.frames.length;
  for (let i = 0; i < n; i++) c.send({ t: "diag.get" });
  await until(() => c.frames.slice(before).length >= n, `the ${n} diag answers`);
};

test("diag.get answers one diag message that passes parseDiag and deep-equals the fake snapshot", async () => {
  const f = await start({ diag: fakeDiag });
  const c = await wsOpen(f);
  c.send({ t: "diag.get" });
  await until(() => diagFrames(c).length >= 1, "the diag answer");
  const frame = diagFrames(c)[0] as unknown as { t: string; diag: Diag };
  assert.deepEqual(parseDiag(frame.diag), frame.diag, "the answer is a valid Diag");
  assert.deepEqual(frame.diag, fakeDiag(), "the dep's snapshot arrives untouched");
});

test("two connections are independent: a full window on one never limits the other", async () => {
  const f = await start({ diag: fakeDiag });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  await askDiagN(a, 4, f); // a's window is exactly full
  const before = b.frames.length;
  b.send({ t: "diag.get" });
  await until(() => b.frames.slice(before).filter(isDiag).length >= 1, "b still gets a diag after a's window is full");
  assert.equal(a.frames.filter(isLimit).length, 0); // positive control: 4 in a 4/s window answer
});

test("diag has its OWN window: 4 diag.get + 1 activity.list in one second all answer on one connection", async () => {
  const f = await start({ diag: fakeDiag });
  const c = await wsOpen(f);
  await askDiagN(c, 4, f);
  const before = c.frames.length;
  c.send({ t: "activity.list" });
  await until(() => c.frames.slice(before).some((x) => x.t === "activity"), "the list answers although the diag window is full");
  assert.equal(c.frames.filter(isLimit).length, 0);
});

test("the 5th diag.get inside the window answers the limit error with ref diag - once", async () => {
  const f = await start({ diag: fakeDiag });
  const c = await wsOpen(f);
  await askDiagN(c, 4, f);
  const before = c.frames.length;
  c.send({ t: "diag.get" });
  await until(() => c.frames.slice(before).some(isLimit), "the limit error for the 5th ask");
  assert.deepEqual(c.frames.filter(isLimit).length, 1);
  c.send({ t: "diag.get" }); // a further ask in the SAME window: refused silently, no second error
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.filter(isLimit).length, 1, "the limit error is sent once per window");
});

test("a malformed diag.get (extra key) answers bad_request with ref diag, never bare; the connection stays usable", async () => {
  const f = await start({ diag: fakeDiag });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "diag.get", x: 1 } as never);
  await until(() => c.frames.slice(before).some((x) => x.t === "error" && (x as { ref?: string }).ref === "diag"), "the attributable error");
  const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.deepEqual(e, { t: "error", code: "bad_request", ref: "diag" });
  await askDiagN(c, 1, f); // positive control: the clean ask still answers afterwards
});

test("a server without the diag dep answers nothing and stays usable", async () => {
  const f = await start({}); // no diag: the app without the diagnostics surface
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "diag.get" });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.slice(before), [], "no diag, no error, nothing");
  const l = c.frames.length;
  c.send({ t: "activity.list" });
  await until(() => c.frames.slice(l).some((x) => x.t === "activity"), "activity.list still answers");
});

test("the diag answer never carries a path or hostname", async () => {
  const f = await start({ diag: fakeDiag });
  const c = await wsOpen(f);
  await askDiagN(c, 1, f);
  const frame = diagFrames(c)[0] as unknown as { t: string; diag: Diag };
  const json = JSON.stringify(frame);
  assert.ok(!json.includes("/"), "no slash anywhere in the diag message");
  assert.ok(json.includes('"uptimeS"') && json.includes("aaa1111"), "positive control: the snapshot content really left");
});
