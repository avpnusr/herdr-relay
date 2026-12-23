// [lc54 B4] The PURE fold of the work timeline: strings and numbers in, plain data out.
// No fs, no clock, no I/O. Real pi line shapes from the work-timeline spec; hostile input
// never throws. `timeout 120 node --test src/server/timelinefold.test.ts`
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUSY_GAP_MS, IDLE_GAP_MS, TIMELINE_NAME_RE, TIMELINE_MSG_ID_RE } from "../shared/timeline.ts";
import { classifyLine, newFold, foldPoint, allPeriods, pruneFold, laneOf, mergePeriods } from "./timelinefold.ts";

const T0 = 1_765_000_000_000;
const MIN = 60_000;
const iso = (t: number): string => new Date(t).toISOString();

// ---- real pi line shapes ---------------------------------------------------------------------------

const sessionInfo = (name: string, t: number): string =>
  JSON.stringify({ type: "session_info", name, timestamp: iso(t), cwd: "/x" });
const userLine = (t: number): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "user", content: "hi" } });
const toolLine = (t: number): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "toolResult", content: "ok" } });
const assistantLine = (t: number, stop: string, usd: number | unknown, model?: string): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "assistant", stopReason: stop, model, usage: { cost: { total: usd } } } });
const sentLine = (t: number, id: string): string =>
  JSON.stringify({ type: "custom", customType: "intercom_sent", timestamp: iso(t), data: { to: "x", messageId: id, timestamp: 123 } });
const recvLine = (t: number, id: string): string =>
  JSON.stringify({ type: "custom_message", customType: "intercom_message", timestamp: iso(t), details: { from: { name: "u" }, message: { id, text: "m" } } });

// ---- classifyLine ----------------------------------------------------------------------------------

test("classify: every real point kind", () => {
  assert.deepEqual(classifyLine(sessionInfo("my.proj.lead", T0)), { kind: "name", name: "my.proj.lead" });
  assert.deepEqual(classifyLine(userLine(T0 + 1)), { kind: "user", ts: T0 + 1 });
  assert.deepEqual(classifyLine(toolLine(T0 + 2)), { kind: "tool", ts: T0 + 2 });
  assert.deepEqual(classifyLine(assistantLine(T0 + 3, "toolUse", 0.25, "vendor/m")), { kind: "assistant", ts: T0 + 3, stop: "toolUse", usd: 0.25, model: "vendor/m" });
  assert.deepEqual(classifyLine(assistantLine(T0 + 3, "stop", 0)), { kind: "assistant", ts: T0 + 3, stop: "stop", usd: 0 });
  assert.deepEqual(classifyLine(assistantLine(T0 + 3, "aborted", 0.1)), { kind: "assistant", ts: T0 + 3, stop: "aborted", usd: 0.1 });
  assert.deepEqual(classifyLine(assistantLine(T0 + 3, "error", 0.1)), { kind: "assistant", ts: T0 + 3, stop: "error", usd: 0.1 });
  assert.deepEqual(classifyLine(sentLine(T0 + 4, "abc-123")), { kind: "sent", ts: T0 + 4, id: "abc-123" });
  assert.deepEqual(classifyLine(recvLine(T0 + 5, "xyz-9")), { kind: "recv", ts: T0 + 5, id: "xyz-9" });
  assert.equal("model" in (classifyLine(assistantLine(T0, "stop", 0.1)) as object), false, "no model field when the line has none");
});

test("classify: unknown stop word -> other; unknown role and unknown types -> undefined", () => {
  assert.deepEqual(classifyLine(assistantLine(T0, "weird", 0.1)), { kind: "assistant", ts: T0, stop: "other", usd: 0.1 });
  assert.equal(classifyLine(JSON.stringify({ type: "message", timestamp: iso(T0), message: { role: "x" } })), undefined);
  assert.equal(classifyLine(JSON.stringify({ type: "compaction", timestamp: iso(T0) })), undefined);
  assert.equal(classifyLine(JSON.stringify({ type: "model_change", timestamp: iso(T0) })), undefined);
});

test("classify: cost rules (finite 0..1000, else 0) and the model shape (string 1..100)", () => {
  assert.equal((classifyLine(assistantLine(T0, "stop", 1e9)) as { usd: number }).usd, 0);
  assert.equal((classifyLine(assistantLine(T0, "stop", "0.5")) as { usd: number }).usd, 0);
  assert.equal((classifyLine(assistantLine(T0, "stop", NaN)) as { usd: number }).usd, 0);
  assert.equal((classifyLine(assistantLine(T0, "stop", -1)) as { usd: number }).usd, 0);
  assert.equal((classifyLine(assistantLine(T0, "stop", 1000)) as { usd: number }).usd, 1000);
  assert.equal("model" in (classifyLine(assistantLine(T0, "stop", 0, "x".repeat(101))) as object), false, "model over 100 chars dropped");
  assert.equal((classifyLine(assistantLine(T0, "stop", 0, "m")) as { model?: string }).model, "m");
});

test("classify: hostile lines never throw, never classify", () => {
  assert.equal(classifyLine("not json"), undefined);
  assert.equal(classifyLine(""), undefined);
  assert.equal(classifyLine("[1,2,3]"), undefined);
  assert.equal(classifyLine(JSON.stringify({ type: "message", message: { role: "user" } })), undefined, "missing outer timestamp");
  assert.equal(classifyLine(JSON.stringify({ type: "message", timestamp: "glibberish", message: { role: "user" } })), undefined);
  assert.equal(classifyLine(JSON.stringify({ foo: '"type":"message"', timestamp: iso(T0) })), undefined, "the prefilter substring inside a value is not a type");
  assert.equal(classifyLine(sentLine(T0, "a b")), undefined, "a bad intercom id");
  assert.equal(classifyLine(sentLine(T0, "")), undefined);
  assert.equal(classifyLine(sessionInfo("bad name!", T0)), undefined, "an invalid name is no point");
  const big = JSON.stringify({ type: "message", timestamp: iso(T0), message: { role: "user", pad: "x".repeat(2 * 1024 * 1024) } });
  assert.equal(big.length > 2 * 1024 * 1024, true, "positive control: the line really is over 2 MB");
  assert.equal(classifyLine(big), undefined, "an oversized line is refused before JSON.parse");
  assert.equal(classifyLine(sessionInfo(".x", T0))?.kind, "name", "TIMELINE_NAME_RE accepts a leading dot (the fold splits it, classify only validates the shape)");
});

// ---- the two-state machine -------------------------------------------------------------------------

test("fold: the first point opens a period; a 10-minute gap after toolUse stays in the bar", () => {
  const f = newFold();
  foldPoint(f, { kind: "user", ts: T0 });
  assert.equal(f.open !== undefined, true);
  foldPoint(f, { kind: "assistant", ts: T0 + MIN, stop: "toolUse", usd: 0.1 });
  foldPoint(f, { kind: "tool", ts: T0 + 10 * MIN });
  const ps = allPeriods(f);
  assert.equal(ps.length, 1, "one open bar across the 10-minute busy gap");
  assert.equal(ps[0].s, T0);
  assert.equal(ps[0].e, T0 + 10 * MIN);
  assert.equal(f.busy, true);
});

test("fold: a 10-minute gap after a stop splits; a 2-minute gap after a stop merges; a user after a stop within 3 minutes continues", () => {
  const f = newFold();
  foldPoint(f, { kind: "assistant", ts: T0, stop: "stop", usd: 0.1 });
  foldPoint(f, { kind: "user", ts: T0 + 10 * MIN });
  assert.equal(allPeriods(f).length, 2, "10 min > IDLE_GAP: split");
  assert.equal(f.busy, true);

  const g = newFold();
  foldPoint(g, { kind: "assistant", ts: T0, stop: "stop", usd: 0.1 });
  foldPoint(g, { kind: "user", ts: T0 + 2 * MIN });
  assert.equal(allPeriods(g).length, 1, "2 min <= IDLE_GAP: continues");

  const h = newFold();
  foldPoint(h, { kind: "assistant", ts: T0, stop: "stop", usd: 0.1 });
  assert.equal(h.busy, false);
  foldPoint(h, { kind: "user", ts: T0 + IDLE_GAP_MS });
  assert.equal(allPeriods(h).length, 1, "exactly IDLE_GAP continues");
});

test("fold: parallel tool results keep one bar", () => {
  const f = newFold();
  foldPoint(f, { kind: "user", ts: T0 });
  foldPoint(f, { kind: "assistant", ts: T0 + MIN, stop: "toolUse", usd: 0.1 });
  for (let i = 2; i <= 5; i++) foldPoint(f, { kind: "tool", ts: T0 + i * MIN });
  assert.equal(allPeriods(f).length, 1);
  assert.equal(allPeriods(f)[0].e, T0 + 5 * MIN);
});

test("fold: delegated only when a recv OPENS the period; a recv mid-period does not set it", () => {
  const f = newFold();
  foldPoint(f, { kind: "recv", ts: T0, id: "a" });
  assert.equal(f.open?.delegated, true);
  const g = newFold();
  foldPoint(g, { kind: "user", ts: T0 });
  foldPoint(g, { kind: "recv", ts: T0 + MIN, id: "a" });
  assert.equal(g.open?.delegated, false, "the period began with a user");
});

test("fold: all assistant entries count in n and usd and set model; the LAST one decides cancelled; a normal reply clears it", () => {
  const f = newFold();
  foldPoint(f, { kind: "user", ts: T0 });
  foldPoint(f, { kind: "assistant", ts: T0 + MIN, stop: "toolUse", usd: 0.25, model: "m1" });
  foldPoint(f, { kind: "assistant", ts: T0 + 2 * MIN, stop: "aborted", usd: 0.5, model: "m2" });
  const open = allPeriods(f)[0];
  assert.equal(open.n, 2, "toolUse replies count too");
  assert.equal(open.usd, 0.75);
  assert.equal(open.model, "m2", "the last model wins");
  assert.equal(open.cancelled, true, "aborted is the last assistant entry");

  foldPoint(f, { kind: "assistant", ts: T0 + 2 * MIN + 1000, stop: "stop", usd: 0.1, model: "m3" });
  const after = allPeriods(f)[0];
  assert.equal(after.cancelled, false, "a following normal reply clears cancelled");
  assert.equal(after.n, 3);
  assert.equal(after.model, "m3");
});

test("fold: sent is neutral (extends but does not set busy)", () => {
  const f = newFold();
  foldPoint(f, { kind: "assistant", ts: T0, stop: "stop", usd: 0.1 });
  assert.equal(f.busy, false);
  foldPoint(f, { kind: "sent", ts: T0 + 2 * MIN, id: "a" });
  assert.equal(f.busy, false, "sent does not change busy");
  assert.equal(f.open?.e, T0 + 2 * MIN, "sent extends the period");
  foldPoint(f, { kind: "user", ts: T0 + 10 * MIN });
  assert.equal(allPeriods(f).length, 2, "8 min after the sent (> IDLE_GAP): split — sent never made it busy");
});

test("fold: name points are ignored; fork cut drops earlier points; skew is clamped", () => {
  const f = newFold();
  foldPoint(f, { kind: "name", name: "x.y" });
  assert.equal(f.open === undefined, true, "a name point opens nothing");
  assert.equal(f.lastTs, 0);
  const g = newFold();
  foldPoint(g, { kind: "user", ts: T0 }, T0 + MIN);
  assert.equal(g.open === undefined, true, "ts < forkTs is ignored (copied history)");
  foldPoint(g, { kind: "user", ts: T0 + 2 * MIN }, T0 + MIN);
  assert.equal(allPeriods(g)[0]?.s, T0 + 2 * MIN, "at/after the fork it counts");

  const h = newFold();
  foldPoint(h, { kind: "user", ts: T0 });
  foldPoint(h, { kind: "tool", ts: T0 - 5 * MIN }); // clock skew
  const ps = allPeriods(h);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].e, T0, "clamped: e never goes backwards");
  assert.equal(h.lastTs, T0);
  assert.equal(ps[0].e >= ps[0].s, true, "never a negative bar");
});

test("fold: exactly at the gap boundaries (BUSY_GAP_MS after a toolUse splits at +1ms)", () => {
  const f = newFold();
  foldPoint(f, { kind: "assistant", ts: T0, stop: "toolUse", usd: 0 });
  foldPoint(f, { kind: "tool", ts: T0 + BUSY_GAP_MS });
  assert.equal(allPeriods(f).length, 1, "gap == allowed extends");
  foldPoint(f, { kind: "tool", ts: T0 + BUSY_GAP_MS + BUSY_GAP_MS + 1 });
  assert.equal(allPeriods(f).length, 2, "one ms past the busy gap splits");
});

// ---- prune -------------------------------------------------------------------------------------------

test("pruneFold: drops closed periods ending before beforeTs, then the oldest beyond maxPeriods, counted in dropped", () => {
  const f = newFold();
  const t = (i: number): number => T0 + i * 5 * MIN; // 5-min spacing: 4 min after each stop > IDLE_GAP, so the pairs stay separate periods
  // 6 periods, each: user opens, assistant stop +1min closes it by a far gap afterwards
  for (let i = 0; i < 6; i++) {
    foldPoint(f, { kind: "user", ts: t(i) });
    foldPoint(f, { kind: "assistant", ts: t(i) + MIN, stop: "stop", usd: 0.01 });
  }
  foldPoint(f, { kind: "user", ts: t(6) }); // the open one
  assert.equal(f.periods.length, 6);
  pruneFold(f, t(2), 100); // drop everything ending before t(2): periods 0 (ends t0+1m) and 1 (ends t(1)+1m = t6m < t(2) = t10m)
  assert.equal(f.periods.length, 4, "periods ending before t(2) are gone");
  assert.equal(f.dropped, 0, "a time cutoff is a window filter, not a cap drop: not counted");
  pruneFold(f, 0, 2); // keep only the 2 newest closed: the cap drop IS counted
  assert.equal(f.periods.length, 2);
  assert.equal(f.dropped, 2);
  assert.equal(allPeriods(f).length, 3, "the open period survives the prune");
  assert.equal(allPeriods(f)[2].s, t(6));
});

// ---- lanes -------------------------------------------------------------------------------------------

test("laneOf: the table", () => {
  assert.deepEqual(laneOf("my.proj.lead", "/x"), { group: "my.proj", role: "lead" });
  assert.deepEqual(laneOf("architect", "/home/u/dev/myproj"), { group: "myproj", role: "architect", plain: true });
  assert.deepEqual(laneOf(undefined, "/a/b/"), { group: "b", role: "pi", plain: true });
  assert.deepEqual(laneOf(undefined, undefined), { group: "pi", role: "pi", plain: true });
  assert.deepEqual(laneOf(undefined, ""), { group: "pi", role: "pi", plain: true });
  assert.deepEqual(laneOf(undefined, "/"), { group: "pi", role: "pi", plain: true });
  assert.deepEqual(laneOf(undefined, "/x/Not Ok"), { group: "pi", role: "pi", plain: true }, "a cwd part failing TIMELINE_NAME_RE -> pi");
  assert.deepEqual(laneOf(".x", "/y"), { group: "y", role: "pi", plain: true }, "leading dot: unnamed");
  assert.deepEqual(laneOf("x.", "/y"), { group: "y", role: "pi", plain: true }, "trailing dot: unnamed");
  assert.deepEqual(laneOf("a".repeat(65), "/y"), { group: "y", role: "pi", plain: true }, "65 chars: invalid name");
  assert.deepEqual(laneOf("a".repeat(64), "/y"), { group: "y", role: "a".repeat(64), plain: true }, "64 chars: valid dotless");
  assert.deepEqual(laneOf("herdr-relay.backend", "/z"), { group: "herdr-relay", role: "backend" });
});

// ---- mergePeriods ------------------------------------------------------------------------------------

test("mergePeriods: overlap and touch merge, disjoint stays, input untouched, sorted output", () => {
  const mk = (s: number, e: number, n = 1, usd = 0.1): import("./timelinefold.ts").Period => ({ s, e, n, usd, delegated: false, cancelled: false });
  const a = mk(T0, T0 + MIN, 1, 0.1);
  a.cancelled = true; a.model = "m1";
  const b = mk(T0 + MIN, T0 + 2 * MIN, 2, 0.2); // touches a, ends later
  b.cancelled = false; b.model = "m2";
  const c = mk(T0 + 10 * MIN, T0 + 11 * MIN, 3, 0.3); // disjoint
  const input = [c, a, b]; // unsorted on purpose
  const snapshot = JSON.stringify(input);
  const out = mergePeriods(input);
  assert.equal(out.length, 2, "a+b merge, c stays");
  assert.equal(out[0].s, T0);
  assert.equal(out[0].e, T0 + 2 * MIN);
  assert.equal(out[0].n, 3);
  assert.equal(Math.abs(out[0].usd - 0.3) < 1e-9, true, "usd summed");
  assert.equal(out[0].cancelled, false, "cancelled of the later-ending one (b)");
  assert.equal(out[0].model, "m2", "model of the later-ending one");
  assert.deepEqual(JSON.parse(JSON.stringify(input)), JSON.parse(snapshot), "the input was not mutated");
  assert.notEqual(out[0], a, "copies, not references");

  const delegA = { ...mk(T0, T0 + 5 * MIN), delegated: true };
  const delegB = { ...mk(T0 + MIN, T0 + 2 * MIN), delegated: false };
  assert.equal(mergePeriods([delegB, delegA])[0].delegated, true, "delegated of the earlier-starting one");

  const overlapA = mk(T0, T0 + 10 * MIN, 1, 0);
  overlapA.model = "keep";
  const overlapB = mk(T0 + MIN, T0 + 2 * MIN, 1, 0); // fully inside a, ends earlier
  overlapB.model = "inside";
  overlapB.cancelled = true;
  const merged = mergePeriods([overlapA, overlapB])[0];
  assert.equal(merged.model, "keep", "an inner period does not overwrite the model");
  assert.equal(merged.cancelled, false, "an inner period does not overwrite cancelled");
});

// [lc54 B7.8] a later-ending period WITHOUT a model keeps the earlier model (a reply without
// a model line must not erase the model the client already shows)
test("mergePeriods: the model survives a model-less later-ending period", () => {
  const a = { s: 1_000, e: 2_000, n: 1, usd: 0.1, model: "vendor/m", delegated: false, cancelled: false };
  const b = { s: 1_500, e: 3_000, n: 1, usd: 0.2, delegated: false, cancelled: false };
  assert.equal(mergePeriods([a, b])[0].model, "vendor/m", "the earlier model stays");
});

// [lc54 B7.1] "usage":{"cost":null} must not crash: null/arrays/strings are usd 0, the point survives
test("classifyLine: a null cost (and other hostile money shapes) is usd 0, never a throw", () => {
  const line = (usage: unknown): string => JSON.stringify({ type: "message", timestamp: new Date(1_765_000_000_000).toISOString(), message: { role: "assistant", stopReason: "stop", usage } });
  assert.doesNotThrow(() => classifyLine(line(null)));
  const p = classifyLine(line(null));
  assert.ok(p !== undefined && p.kind === "assistant");
  assert.equal((p as { usd: number }).usd, 0, "cost null -> usd 0");
  assert.equal(classifyLine(line({ cost: null }))?.kind, "assistant", "usage.cost null survives");
  assert.equal((classifyLine(line({ cost: null })) as { usd: number }).usd, 0);
  assert.equal(classifyLine(line("x"))?.kind, "assistant", "usage as a string survives");
  assert.equal(classifyLine(line({ cost: 5 }))?.kind, "assistant", "cost as a number survives");
});

// [lc54 B7.6] a hostile file must not grow the fold unbounded: over 10 000 closed periods the
// oldest half goes (counted in dropped)
test("foldPoint: more than 10 000 closed periods keeps at most 10 000 and counts the drop", () => {
  const f = newFold();
  const t0 = 1_765_000_000_000;
  for (let i = 0; i < 12_000; i++) {
    // one assistant "stop" per period, 10 min apart: each opens a period and closes it
    foldPoint(f, { kind: "assistant", ts: t0 + i * 600_000, stop: "stop", usd: 0 });
  }
  assert.ok(f.periods.length <= 10_000, `bounded: ${f.periods.length}`);
  assert.equal(f.dropped, 5000, "one splice of the oldest 5000, counted once");
  assert.equal(f.periods[0].s, t0 + 5000 * 600_000, "the OLDEST went, the newest stay");
});

// ---- lc89-s1: provider/model spending split ---------------------------------------------------------

const providerLine = (t: number, usd: number, provider: unknown, model: unknown, stop = "stop"): string =>
  JSON.stringify({ type: "message", timestamp: iso(t), message: { role: "assistant", stopReason: stop, provider, model, usage: { cost: { total: usd } } } });

test("[lc89-s1] classify: provider is bounded like model (string 1..100), hostile values dropped", () => {
  assert.deepEqual(classifyLine(providerLine(T0, 0.5, "claude-bridge", "claude-sonnet-5-5")), {
    kind: "assistant", ts: T0, stop: "stop", usd: 0.5, model: "claude-sonnet-5-5", provider: "claude-bridge",
  });
  const over = classifyLine(providerLine(T0, 0.5, "p".repeat(101), "m")) as { provider?: string };
  assert.equal("provider" in over, false, "provider over 100 chars is dropped");
  const wrong = classifyLine(providerLine(T0, 0.5, 5, "m")) as { provider?: string };
  assert.equal("provider" in wrong, false, "non-string provider is dropped");
  const noModel = classifyLine(providerLine(T0, 0.5, "radius", undefined)) as { provider?: string };
  assert.equal(noModel.provider, "radius", "provider may stand alone");
});

test("[lc89-s1] fold: per-bar split accumulates provider+model usd; replies without both stay out of the split", () => {
  const f = newFold();
  foldPoint(f, { kind: "user", ts: T0 });
  foldPoint(f, { kind: "assistant", ts: T0 + MIN, stop: "toolUse", usd: 0.25, model: "claude-sonnet-5-5", provider: "claude-bridge" });
  foldPoint(f, { kind: "assistant", ts: T0 + 2 * MIN, stop: "stop", usd: 0.5, model: "claude-sonnet-5-5", provider: "radius" });
  foldPoint(f, { kind: "assistant", ts: T0 + 3 * MIN, stop: "stop", usd: 0.1, model: "claude-sonnet-5-5", provider: "radius" });
  foldPoint(f, { kind: "assistant", ts: T0 + 4 * MIN, stop: "stop", usd: 0.2, model: "no-provider" });
  const p = allPeriods(f)[0]!;
  assert.equal(p.usd, 1.05);
  assert.equal(p.model, "no-provider", "the last model still wins");
  assert.deepEqual(p.split, [
    { provider: "claude-bridge", model: "claude-sonnet-5-5", usd: 0.25 },
    { provider: "radius", model: "claude-sonnet-5-5", usd: 0.6 },
  ]);
});

test("[lc89-s1] fold: a hostile flood of distinct provider/model pairs is capped per bar", async () => {
  const { TIMELINE_SPLIT_MAX } = await import("../shared/timeline.ts");
  const f = newFold();
  foldPoint(f, { kind: "user", ts: T0 });
  for (let i = 0; i < TIMELINE_SPLIT_MAX + 5; i++) {
    foldPoint(f, { kind: "assistant", ts: T0 + i + 1, stop: "stop", usd: 0.01, model: `m${i}`, provider: i % 2 === 0 ? "radius" : "claude-bridge" });
  }
  const split = allPeriods(f)[0]!.split;
  assert.equal(split?.length, TIMELINE_SPLIT_MAX);
  assert.equal(split?.[0]?.model, "m0");
  assert.equal(split?.at(-1)?.model, `m${TIMELINE_SPLIT_MAX - 1}`);
});

test("[lc89-s1] mergePeriods: overlapping splits merge by provider+model, inputs are not mutated, no-split later period keeps the split", () => {
  const a: import("./timelinefold.ts").Period = {
    s: T0, e: T0 + 2 * MIN, n: 2, usd: 0.3, delegated: false, cancelled: false, model: "m1",
    split: [{ provider: "claude-bridge", model: "m1", usd: 0.1 }, { provider: "radius", model: "m2", usd: 0.2 }],
  };
  const b: import("./timelinefold.ts").Period = {
    s: T0 + MIN, e: T0 + 3 * MIN, n: 1, usd: 0.4, delegated: false, cancelled: false,
    split: [{ provider: "radius", model: "m2", usd: 0.4 }],
  };
  const snapshot = JSON.stringify([a, b]);
  const out = mergePeriods([b, a]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.usd, 0.7);
  const split = out[0]!.split ?? [];
  assert.equal(split.length, 2);
  assert.deepEqual([split[0]!.provider, split[0]!.model, split[0]!.usd], ["claude-bridge", "m1", 0.1]);
  assert.equal(split[1]!.provider, "radius");
  assert.equal(split[1]!.model, "m2");
  assert.ok(Math.abs(split[1]!.usd - 0.6) < 1e-9, "radius split 0.2 + 0.4");
  assert.deepEqual(JSON.parse(JSON.stringify([a, b])), JSON.parse(snapshot), "inputs untouched");
  const c = { s: T0 + MIN, e: T0 + 4 * MIN, n: 1, usd: 0.1, delegated: false, cancelled: false };
  const two = mergePeriods([a, c])[0]!;
  assert.deepEqual(two.split, a.split, "the earlier split survives a no-split later-ending period");
});
