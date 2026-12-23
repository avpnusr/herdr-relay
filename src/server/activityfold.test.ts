// lc65 A3a1: pure fold of one pane's ticks into ActivityItem numbers and summary words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldTicks } from "./activityfold.ts";
import type { Tick } from "./activityparse.ts";
import {
  ACTIVITY_HOURLY_BUCKETS, ACTIVITY_HOURLY_MS, ACTIVITY_RECENT_BUCKETS, ACTIVITY_RECENT_BUCKET_MS,
  ACTIVITY_SUMMARY_WINDOW_MS, ACTIVITY_MAX_TICKS,
} from "../shared/teamactivity.ts";

const P1 = "w1:p1";
const NOW = 1_700_000_000_000;
const tool = (name: string, at: number): Tick => ({ at, kind: "tool", name });
const fold = (ticks: Tick[], now = NOW) => foldTicks(P1, ticks, now);
const names = (ns: string[]): Tick[] => ns.map((name, i) => tool(name, NOW - (ns.length - 1 - i) * 1000));
const summary = (ns: string[]): string => fold(names(ns)).last!.summary;

test("empty -> zeros, no at and no last; ignored ticks also leave it empty", () => {
  const it = fold([]);
  assert.deepEqual(it, {
    pane: P1, recent: Array(12).fill(0), hourly: Array(24).fill(0),
    counts: { tools: 0, replies: 0, prompts: 0, msgIn: 0, msgOut: 0 },
  });
  assert.equal("at" in it, false);
  assert.equal("last" in it, false);
  const ignored = fold([tool("read", NOW + 1), tool("bash", NOW - 24 * ACTIVITY_HOURLY_MS - 1)]);
  assert.equal(ignored.at, undefined);
  assert.equal(ignored.last, undefined);
  assert.equal(ignored.counts.tools, 0);
});

test("window and bucket boundaries: now, exact -10m, exact -24h, -24h-1 and future", () => {
  const H = ACTIVITY_HOURLY_MS, B = ACTIVITY_RECENT_BUCKET_MS;
  assert.equal(ACTIVITY_RECENT_BUCKETS, 12);
  assert.equal(ACTIVITY_HOURLY_BUCKETS, 24);
  const it = fold([
    tool("bin", NOW + 1), // future ignored
    tool("bin", NOW - 24 * H - 1), // too old ignored
    tool("bin", NOW), // last recent bucket + last hourly
    tool("bin", NOW - B), // exact now-10m -> last recent bucket
    { at: NOW - 2 * B, kind: "reply" }, // second-to-last recent bucket
    tool("bin", NOW - 24 * H), // exact now-24h counts (hourly[0])
    { at: NOW - 23 * H, kind: "reply" }, // hourly[1]
  ]);
  assert.equal(it.at, NOW);
  assert.deepEqual(it.counts, { tools: 3, replies: 2, prompts: 0, msgIn: 0, msgOut: 0 });
  assert.equal(it.recent[11], 2);
  assert.equal(it.recent[10], 1);
  assert.equal(it.recent.reduce((a, b) => a + b, 0), 3);
  assert.equal(it.hourly[23], 3); // now, -10m and the -20m reply are all in the last hour
  assert.equal(it.hourly[0], 1);
  assert.equal(it.hourly[1], 1);
  assert.equal(it.hourly.reduce((a, b) => a + b, 0), 5);
});

test("counts per kind; at is the newest counted tick of any kind", () => {
  const it = fold([
    { at: NOW - 5000, kind: "prompt" },
    { at: NOW - 4000, kind: "reply" },
    tool("read", NOW - 3000),
    { at: NOW - 2000, kind: "msg-in" },
    { at: NOW - 1000, kind: "msg-out" },
    tool("bash", NOW - 500),
  ]);
  assert.deepEqual(it.counts, { tools: 2, replies: 1, prompts: 1, msgIn: 1, msgOut: 1 });
  assert.equal(it.at, NOW - 500);
});

test("summary verbs: every verb, singular/plural, case-insensitive", () => {
  assert.equal(summary(["read"]), "Read once");
  assert.equal(summary(["read", "read"]), "Read 2 times");
  assert.equal(summary(["READ"]), "Read once");
  assert.equal(summary(["write"]), "Edited once");
  assert.equal(summary(["edit", "write"]), "Edited 2 times");
  assert.equal(summary(["bash"]), "Ran 1 command");
  assert.equal(summary(["bash", "bash"]), "Ran 2 commands");
  assert.equal(summary(["BASH"]), "Ran 1 command");
  assert.equal(summary(["grep"]), "Searched");
  assert.equal(summary(["find", "ls"]), "Searched 2 times");
  assert.equal(summary(["foo"]), "Used foo");
  assert.equal(summary(["foo", "foo"]), "Used foo 2 times");
});

test("a 100-char tool name is cut to 40 chars; an extra tick key never appears in the output", () => {
  const long = "n".repeat(100);
  assert.equal(summary([long]), `Used ${"n".repeat(40)}`);
  assert.equal(summary([long, long]), `Used ${"n".repeat(40)} 2 times`);
  const hostile = { at: NOW - 1000, kind: "tool", name: "bash", extra: "/etc/passwd" } as Tick;
  const r = fold([hostile]);
  assert.equal(r.last!.summary, "Ran 1 command");
  assert.equal(r.last!.at, NOW - 1000);
  assert.equal(JSON.stringify(r).includes("/etc/passwd"), false);
});

test("verb tie -> the verb of the newest tool tick", () => {
  const r = fold([tool("read", NOW - 2000), tool("bash", NOW - 1000)]);
  assert.equal(r.last!.summary, "Ran 1 command");
  assert.equal(r.last!.at, NOW - 1000);
});

test("summary only counts tool ticks within 30 min of the newest tool tick", () => {
  const r = fold([
    tool("read", NOW - 50 * 60_000),
    tool("read", NOW - 40 * 60_000),
    tool("bash", NOW - 60_000),
  ]);
  assert.equal(ACTIVITY_SUMMARY_WINDOW_MS, 30 * 60_000);
  assert.equal(r.last!.summary, "Ran 1 command");
  assert.equal(r.last!.at, NOW - 60_000);
});

test("since is set at the 4000 cap only when the oldest counted tick is newer than now - 23 h", () => {
  const oldest2h = NOW - 2 * 60 * 60_000;
  const capped = Array.from({ length: ACTIVITY_MAX_TICKS }, (_, i) => tool("read", oldest2h + i * 1000));
  const cappedItem = fold(capped);
  assert.equal(cappedItem.since, oldest2h, "4000 ticks in 2 h: since = oldest tick");
  const few = fold(capped.slice(0, 100));
  assert.equal(Object.hasOwn(few, "since"), false, "100 ticks: no since");
  const oldestOld = NOW - 23 * 60 * 60_000 - 60_000;
  const span = NOW - oldestOld;
  const spread = Array.from({ length: ACTIVITY_MAX_TICKS }, (_, i) => tool("read", oldestOld + Math.floor((i * span) / (ACTIVITY_MAX_TICKS - 1))));
  const spreadItem = fold(spread);
  assert.equal(spreadItem.since, undefined, "oldest older than 23 h: no since");
  assert.equal(Object.hasOwn(spreadItem, "since"), false);
});

test("lc85-b7 last: newest names the newest tool call only when its verb differs from the summary's", () => {
  const r = fold([
    tool("read", NOW - 5 * 60_000), tool("read", NOW - 4 * 60_000), tool("read", NOW - 3 * 60_000),
    tool("bash", NOW - 2 * 60_000),
  ]);
  assert.equal(r.last!.summary, "Read 3 times");
  assert.equal(r.last!.newest, "Ran 1 command");
  assert.equal(r.last!.at, NOW - 2 * 60_000);
  const same = fold([tool("read", NOW - 120_000), tool("read", NOW - 60_000)]);
  assert.equal(same.last!.summary, "Read 2 times");
  assert.equal("newest" in same.last!, false, "same verb: newest omitted");
  const long = "n".repeat(60);
  const custom = fold([tool("read", NOW - 180_000), tool("read", NOW - 160_000), tool("read", NOW - 140_000), tool(long, NOW - 60_000)]);
  assert.equal(custom.last!.summary, "Read 3 times");
  assert.equal(custom.last!.newest, `Used ${"n".repeat(40)}`, "a Used name stays bounded at 40 chars");
  const known = fold([tool("grep", NOW - 180_000), tool("grep", NOW - 160_000), tool("bash", NOW - 60_000)]);
  assert.equal(known.last!.summary, "Searched 2 times");
  assert.equal(known.last!.newest, "Ran 1 command");
});
