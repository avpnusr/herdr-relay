// The usage.today ws surface ([lc50] usage-by-session spec, T4): the ask answers ONE DayUsage
// under its OWN 4/s window (never shared with the diag or activity windows); a malformed
// usage.today is attributable (ref: "usage.today"); a server without the dep stays silent and
// usable; a rejected dep answers nothing and never crashes the connection. Names and dollars
// only: the answer carries no path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, fakeDay, fakeDiag, type Client, type F, type Frame } from "./http-fixture.ts";
import { parseDayUsage, type DayUsage } from "../shared/usageday.ts";

const isDay = (x: Frame) => x.t === "usage.day";
const isUsageLimit = (x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "usage.today";
const dayFrames = (c: Client) => c.frames.filter(isDay);
const askDayN = async (c: Client, n: number, f: F): Promise<void> => {
  const before = c.frames.length;
  for (let i = 0; i < n; i++) c.send({ t: "usage.today" });
  await until(() => c.frames.slice(before).length >= n, `the ${n} usage.today answers`);
};

test("usage.today answers one usage.day that passes parseDayUsage and deep-equals the fake day", async () => {
  const f = await start({ usageToday: async () => fakeDay() });
  const c = await wsOpen(f);
  c.send({ t: "usage.today" });
  await until(() => dayFrames(c).length >= 1, "the usage.day answer");
  const frame = dayFrames(c)[0] as unknown as { t: string; day: DayUsage };
  assert.deepEqual(parseDayUsage(JSON.parse(JSON.stringify(frame.day))), frame.day, "the answer is a valid DayUsage");
  assert.deepEqual(frame.day, fakeDay(), "the dep's day arrives untouched");
});

test("usage has its OWN window: 4 usage.today + 1 activity.list + 1 diag.get in one second all answer on one connection", async () => {
  const f = await start({ usageToday: async () => fakeDay(), diag: fakeDiag });
  const c = await wsOpen(f);
  await askDayN(c, 4, f); // the usage window is exactly full
  const before = c.frames.length;
  c.send({ t: "activity.list" });
  c.send({ t: "diag.get" });
  await until(() => c.frames.slice(before).some((x) => x.t === "diag"), "diag answered after the usage window is full");
  await until(() => c.frames.slice(before).some((x) => x.t === "activity"), "the list answers although the usage window is full");
  assert.equal(c.frames.filter(isUsageLimit).length, 0); // positive control: 4 in a 4/s window answer
});

test("the 5th usage.today inside the window answers the limit error with ref usage.today - once", async () => {
  const f = await start({ usageToday: async () => fakeDay() });
  const c = await wsOpen(f);
  await askDayN(c, 4, f);
  const before = c.frames.length;
  c.send({ t: "usage.today" });
  await until(() => c.frames.slice(before).some(isUsageLimit), "the limit error for the 5th ask");
  assert.deepEqual(c.frames.filter(isUsageLimit).length, 1);
  c.send({ t: "usage.today" }); // a further ask in the SAME window: refused silently, no second error
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.filter(isUsageLimit).length, 1, "the limit error is sent once per window");
});

test("a malformed usage.today (extra key) answers bad_request with ref usage.today, never bare; the connection stays usable", async () => {
  const f = await start({ usageToday: async () => fakeDay() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "usage.today", x: 1 } as never);
  await until(() => c.frames.slice(before).some((x) => x.t === "error" && (x as { ref?: string }).ref === "usage.today"), "the attributable error");
  const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.deepEqual(e, { t: "error", code: "bad_request", ref: "usage.today" });
  await askDayN(c, 1, f); // positive control: the clean ask still answers afterwards
});

test("a malformed message of another type is NOT remapped to usage.today (pinned: its ref stays bare)", async () => {
  const f = await start({ usageToday: async () => fakeDay() });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "usage.sub", x: 1 } as never);
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the plain bad_request");
  const e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref?: string };
  assert.ok(e.ref === undefined, `usage.sub is not remapped: got ref ${e.ref ?? "none"}`);
  assert.deepEqual(e, { t: "error", code: "bad_request" });
});

test("a server without the usageToday dep answers nothing and stays usable", async () => {
  const f = await start({}); // no usageToday: the app without the today-by-session surface
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "usage.today" });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.slice(before), [], "no dep, no error, nothing");
  c.send({ t: "activity.list" });
  await until(() => c.frames.slice(before).some((x) => x.t === "activity"), "activity.list still answers");
});

test("two connections asking at once: the dep is called once per ask and never shared", async () => {
  let calls = 0;
  const f = await start({ usageToday: () => { calls++; return Promise.resolve(fakeDay()); } });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  a.send({ t: "usage.today" });
  b.send({ t: "usage.today" });
  await until(() => dayFrames(a).length >= 1 && dayFrames(b).length >= 1, "both answers");
  assert.equal(calls, 2, "one honest dep call per ask (the single-flight lives in the scanner, not here)");
  assert.deepEqual(dayFrames(b)[0] as unknown as { day: DayUsage }, { t: "usage.day", day: fakeDay() });
});

test("a rejected dep answers nothing, does not crash, and the connection stays usable", async () => {
  const f = await start({ usageToday: () => Promise.reject(new Error("dep failed")) }); // hostile dep: any failure
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "usage.today" });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.slice(before), [], "a rejected dep answers nothing");
  const l = c.frames.length;
  c.send({ t: "activity.list" });
  await until(() => c.frames.slice(l).some((x) => x.t === "activity"), "the connection is still usable after the refusal");
});

test("the usage.day answer never carries a path: names and dollars only", async () => {
  const f = await start({ usageToday: async () => fakeDay() });
  const c = await wsOpen(f);
  await askDayN(c, 1, f);
  const json = JSON.stringify(c.frames.filter(isDay));
  assert.ok(!json.includes("/"), "no slash anywhere in the usage.day message");
  assert.ok(json.includes('"totalUsd"') && json.includes('"lead"'), "positive control: the day content really left");
});

// [lc54 B6] the timeline.get ws surface: the same rules as usage.today - its OWN 4/s window,
// absent dep = silent, rejected dep = nothing but usable, malformed = attributable by EXACT name.
const isTlLimit = (x: Frame) => x.t === "error" && x.code === "limit" && x.ref === "timeline.get"; // the limit and the malformed ask share ONE ref: the client settles its ask on it
const tlFrames = (c: Client) => c.frames.filter((x) => x.t === "timeline");

test("timeline.get answers one timeline frame that passes parseTimelineAnswer", async () => {
  const f = await start({ timeline: async () => ({ from: 1, to: 2, partial: false, reading: false, skipped: 0, lanes: [], links: [] }) });
  const c = await wsOpen(f);
  c.send({ t: "timeline.get", range: "today" });
  await until(() => tlFrames(c).length >= 1, "the timeline answer");
  const a = tlFrames(c)[0] as unknown as { t: string; from: number; to: number };
  assert.equal(a.t, "timeline");
  assert.deepEqual({ from: a.from, to: a.to }, { from: 1, to: 2 }, "the dep answer spreads onto the wire frame");
});

test("timeline has its OWN window: interleaved asks do not share the usage.today budget", async () => {
  const dep = async () => ({ from: 1, to: 2, partial: false, reading: false, skipped: 0, lanes: [], links: [] });
  const f = await start({ usageToday: async () => fakeDay(), timeline: dep });
  const c = await wsOpen(f);
  for (let i = 0; i < 4; i++) {
    c.send({ t: "usage.today" });
    c.send({ t: "timeline.get", range: "today" });
  }
  await until(() => tlFrames(c).length >= 4, "all four timeline asks answer");
  assert.equal(dayFrames(c).length, 4, "usage.today was not starved by the timeline window");
  assert.equal(c.frames.filter(isUsageLimit).length, 0);
  assert.equal(c.frames.filter(isTlLimit).length, 0);
});

test("the 5th timeline.get inside the window answers the limit error with ref timeline.get - once", async () => {
  const dep = async () => ({ from: 1, to: 2, partial: false, reading: false, skipped: 0, lanes: [], links: [] });
  const f = await start({ timeline: dep });
  const c = await wsOpen(f);
  for (let i = 0; i < 4; i++) c.send({ t: "timeline.get", range: "today" });
  await until(() => tlFrames(c).length >= 4, "the first four answer");
  const before = c.frames.length;
  c.send({ t: "timeline.get", range: "today" });
  await until(() => c.frames.slice(before).some(isTlLimit), "the limit error for the 5th ask");
  assert.equal(c.frames.filter(isTlLimit).length, 1, "sent once per window");
  c.send({ t: "timeline.get", range: "today" });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(c.frames.filter(isTlLimit).length, 1, "a further ask in the SAME window: refused silently");
});

test("a server without the timeline dep answers nothing and stays usable", async () => {
  const f = await start({}); // no timeline dep: the surface is off
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "timeline.get", range: "today" });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.slice(before), [], "no dep, no error, nothing");
  c.send({ t: "activity.list" });
  await until(() => c.frames.slice(before).some((x) => x.t === "activity"), "still usable");
});

test("a rejected timeline dep answers nothing and the connection stays usable", async () => {
  const f = await start({ timeline: () => Promise.reject(new Error("dep failed")) });
  const c = await wsOpen(f);
  const before = c.frames.length;
  c.send({ t: "timeline.get", range: "today" });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(c.frames.slice(before), [], "a rejected dep answers nothing");
  c.send({ t: "activity.list" });
  await until(() => c.frames.slice(before).some((x) => x.t === "activity"), "still usable");
});

test("a malformed timeline.get answers bad_request with ref timeline.get, never bare; a timeline.getx stays bare", async () => {
  const dep = async () => ({ from: 1, to: 2, partial: false, reading: false, skipped: 0, lanes: [], links: [] });
  const f = await start({ timeline: dep });
  const c = await wsOpen(f);
  let before = c.frames.length;
  c.send({ t: "timeline.get", range: "today", x: 1 } as never); // an extra key
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the attributable error");
  let e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.deepEqual(e, { t: "error", code: "bad_request", ref: "timeline.get" });
  before = c.frames.length;
  c.send({ t: "timeline.get", range: "bogus" } as never); // a bad range
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the bad-range error");
  e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.deepEqual(e, { t: "error", code: "bad_request", ref: "timeline.get" });
  before = c.frames.length;
  c.send({ t: "timeline.get" } as never); // a missing range
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the missing-range error");
  e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.deepEqual(e, { t: "error", code: "bad_request", ref: "timeline.get" });
  before = c.frames.length;
  c.send({ t: "timeline.getx", x: 1 } as never); // NOT attributable: no prefix remap
  await until(() => c.frames.slice(before).some((x) => x.t === "error"), "the plain bad_request");
  e = c.frames.slice(before).find((x) => x.t === "error") as { code: string; ref: string };
  assert.ok(e.ref === undefined, `timeline.getx is not remapped: got ref ${e.ref ?? "none"}`);
  c.send({ t: "timeline.get", range: "today" }); // positive control: the clean ask still answers
  await until(() => tlFrames(c).length >= 1, "still usable after three malformed asks");
});
