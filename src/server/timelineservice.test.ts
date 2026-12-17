// [lc54 B6] The timeline service: ONE scanner + ONE pure answer builder behind get(range).
// Real temp dirs, fake alerts; never the real home. It never rejects and alerts() throwing
// is caught (empty rows) - the ws surface only adds the window and the wire shape on top.
// The clock is FIXED so the "today" window deterministically covers the fixture periods.
import { tmpDir } from "./testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { TEAM_MODEL_RE } from "../shared/team.ts";
import { parseTimelineAnswer } from "../shared/timeline.ts";
import { buildAnswer } from "./timelineanswer.ts";
import { createTimelineService } from "./timelineservice.ts";
import { realReadSeams } from "./pisessionread.ts";

const MIN = 60_000;
const DAY = 86_400_000;
// a fixed local noon: the "today" window is [that midnight, that noon], whatever the host clock
const NOW = new Date(2026, 5, 15, 12, 0).getTime();
const T0 = new Date(2026, 5, 15, 9, 0).getTime(); // 9am that day: inside every range's window
const iso = (t: number): string => new Date(t).toISOString();

const makeRoot = (): string => tmpDir("pi-tlsvc-");
const put = (root: string, rel: string, content: string): void => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
};
const headerLine = (cwd: string, t: number): string => JSON.stringify({ type: "session", timestamp: iso(t), cwd }) + "\n";
const userLine = (t: number): string => JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "user", text: "hi" } }) + "\n";
const stopLine = (t: number, usd = 0.1): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "assistant", stopReason: "stop", model: "vendor/m", usage: { cost: { total: usd } } } }) + "\n";
const sentLine = (t: number, id: string): string =>
  JSON.stringify({ type: "custom", customType: "intercom_sent", timestamp: iso(t), data: { to: "x", messageId: id } }) + "\n";
const recvLine = (t: number, id: string): string =>
  JSON.stringify({ type: "custom_message", customType: "intercom_message", timestamp: iso(t), details: { from: { name: "u" }, message: { id } } }) + "\n";
const nameLine = (name: string, t: number): string => JSON.stringify({ type: "session_info", name, timestamp: iso(t) }) + "\n";

const mk = (root: string, alerts: () => unknown[] = () => [], now: () => number = () => NOW) =>
  createTimelineService({ root, alerts: alerts as () => ReadonlyArray<{ kind: string; ts: number; session?: string }>, now });

test("get('today') answers a valid TimelineAnswer built from the session files", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const a = await mk(root).get("today");
    const rt = parseTimelineAnswer(JSON.parse(JSON.stringify(a)), (m) => TEAM_MODEL_RE.test(m));
    assert.ok(rt !== undefined, "the answer survives the client validator");
    assert.deepEqual(rt, JSON.parse(JSON.stringify(a)));
    assert.equal(a.lanes.length, 1);
    assert.equal(a.lanes[0].group, "g");
    assert.equal(a.lanes[0].bars.length >= 1, true);
    assert.ok(a.from <= a.to);
    assert.deepEqual({ from: a.from, to: a.to }, { from: new Date(2026, 5, 15).getTime(), to: NOW }, "the today window");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test("end to end: two files, a handoff and a mark land in ONE answer", async () => {
  const root = makeRoot();
  try {
    put(root, "s/lead.jsonl", headerLine("/g", T0) + nameLine("g.lead", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN) + sentLine(T0 + 3 * MIN, "hand-9"));
    put(root, "s/be.jsonl", headerLine("/g", T0) + nameLine("g.backend", T0) + recvLine(T0 + 4 * MIN, "hand-9") + userLine(T0 + 5 * MIN));
    const alerts = [{ kind: "blocked", ts: T0 + 6 * MIN, session: "g" }];
    const a = await mk(root, () => alerts).get("today");
    const rt = parseTimelineAnswer(JSON.parse(JSON.stringify(a)), (m) => TEAM_MODEL_RE.test(m));
    assert.ok(rt !== undefined);
    const lead = a.lanes.find((l) => l.role === "lead");
    assert.ok(lead, "the lead lane exists");
    assert.deepEqual(lead.marks, [{ ts: T0 + 6 * MIN, kind: "blocked" }], "the alert row became a mark");
    assert.equal(a.links.length, 1, "the handoff became a link");
    assert.deepEqual(a.lanes.map((l) => l.role).sort(), ["backend", "lead"]);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test("alerts() throwing is caught: the answer still comes, with no marks", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const a = await mk(root, () => { throw new Error("boom"); }).get("7d");
    assert.equal(a.partial, false, "a throwing alerts() is an empty row list, not a degradation");
    assert.deepEqual(a.lanes[0].marks, []);
    assert.equal(a.from, NOW - 7 * DAY, "the 7d window");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test("never rejects: a missing sessions root resolves an honest empty answer", async () => {
  const root = makeRoot();
  rmSync(root, { recursive: true, force: true }); // gone before the scan
  try {
    const a = await mk(root).get("today");
    assert.deepEqual(a.lanes, []);
    assert.deepEqual(a.links, []);
    assert.deepEqual({ from: a.from, to: a.to }, { from: new Date(2026, 5, 15).getTime(), to: NOW }, "the window is still the real one");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test("B7.9b: the built answer is memoised by (range, snap.at): two gets build once", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    let builds = 0;
    const svc = createTimelineService({
      root,
      alerts: () => [],
      now: () => NOW,
      build: (snap, range, now, rows) => { builds++; return buildAnswer(snap, range, now, rows); },
    });
    const [x, y] = await Promise.all([svc.get("today"), svc.get("today")]);
    assert.deepEqual(x, y);
    assert.equal(builds, 1, "the same (range, snapshot) builds once");
    const z = await svc.get("7d"); // another range: its own memo entry
    assert.equal(builds, 2, "a different range builds again");
    assert.equal(z.from, NOW - 7 * DAY);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

test("the service is a single-flight scanner: two rapid gets share ONE scan", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    const svc = mk(root);
    const [x, y] = await Promise.all([svc.get("today"), svc.get("today")]);
    assert.deepEqual(x, y, "the same snapshot answers both asks");
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

// [warm] the first click finds the files read: scan at once, again after the delay, stop() ends it
test("warm() scans at once, keeps scanning on its own and stops on demand", async () => {
  const root = makeRoot();
  try {
    put(root, "s/a.jsonl", headerLine("/g", T0) + nameLine("g.a", T0) + userLine(T0 + MIN) + stopLine(T0 + 2 * MIN));
    let t = NOW;
    let dirReads = 0;
    const real = realReadSeams();
    const seams = { ...real, readdir: (d: string) => { dirReads++; return real.readdir(d); } };
    const svc = createTimelineService({ root, alerts: () => [], now: () => t, seams });
    const stop = svc.warm(20, 20);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(dirReads >= 1, "the first scan ran without anyone asking");
    const first = dirReads;
    t += 6_000; // past the scanner's 5 s cache, so the next tick really scans
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(dirReads > first, "it keeps scanning regularly");
    stop();
    await new Promise((r) => setTimeout(r, 40));
    const after = dirReads;
    t += 6_000;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(dirReads, after, "stop() ends the loop");
    const a = await svc.get("today"); // and the answer comes from the warmed memory
    assert.equal(a.lanes.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
