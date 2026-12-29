// The directory -> session mapper ([lc50] usage-by-session spec, "Matching"). Every output
// must pass parseDayUsage (asserted here); every refusal has its positive control.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDayMapper, panesOfHost, type PaneDirs } from "./usagemap.ts";
import { parseDayUsage, type DayUsage, type DirSpend } from "../shared/usageday.ts";

const panes = (session: string, cwds: string[]): PaneDirs => ({ session, cwds });
const spend = (cwd: string, usd: number): DirSpend => ({ cwd, usd });

test("a cwd equal to a pane cwd or below it maps to that session; /a/bc is NOT below /a/b; the longest key wins", async () => {
  const { map } = createDayMapper();
  const r = map([spend("/proj", 1)], [panes("s1", ["/proj"])], false);
  assert.deepEqual(r, { totalUsd: 1, rows: [{ names: ["s1"], usd: 1 }], otherUsd: 0, partial: false, unpricedReplies: 0 });
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(r))) === undefined, false, "the output passes parseDayUsage");
  const below = map([spend("/proj/deep/er", 2)], [panes("s1", ["/proj"])], false);
  assert.deepEqual(below?.rows, [{ names: ["s1"], usd: 2 }], "a sub-directory counts for its session");
  const bare = map([spend("/a/bc", 3)], [panes("s1", ["/a/b"])], false);
  assert.equal(bare?.otherUsd, 3, "/a/bc is not below /a/b (no bare startsWith)");
  assert.deepEqual(bare?.rows, []);
  const longest = map([spend("/p/sub/leaf", 4)], [panes("s1", ["/p"]), panes("s2", ["/p/sub"])], false);
  assert.deepEqual(longest?.rows, [{ names: ["s2"], usd: 4 }], "the longest matching key wins");
});

test("a root key / matches everything, but the longest key still wins", async () => {
  const { map } = createDayMapper();
  const r = map([spend("/x/y", 5), spend("/z/sub", 0.5)], [panes("all", ["/"]), panes("z", ["/z/sub"])], false);
  assert.deepEqual(r?.rows[0], { names: ["all"], usd: 5 }, "the root key catches the rest (larger usd sorts first)");
  assert.deepEqual(r?.rows[1], { names: ["z"], usd: 0.5 }, "longest key wins: /z/sub beats /");
  assert.deepEqual(r?.otherUsd, 0);
});

test("[lc130-b1] the mapper carries the unpriced reply count and clamps a hostile one", async () => {
  const { map } = createDayMapper();
  const r = map([spend("/proj", 1)], [panes("s1", ["/proj"])], false, 7);
  assert.equal(r.unpricedReplies, 7);
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(r)))?.unpricedReplies, 7, "the output passes parseDayUsage");
  assert.equal(map([], [], false, 0).unpricedReplies, 0, "zero is sent, not omitted");
  const huge = map([], [], false, 5_000_000);
  assert.equal(huge.unpricedReplies, 1_000_000, "a hostile count is clamped to the validator cap");
  assert.equal(huge.partial, true, "clamping marks the answer incomplete");
});

test("two sessions sharing one key share one row, names sorted in plain string order (\"B\" before \"a\")", async () => {
  const { map } = createDayMapper();
  const r = map([spend("/proj", 3)], [panes("a", ["/proj"]), panes("B", ["/proj"])], false);
  assert.deepEqual(r?.rows, [{ names: ["B", "a"], usd: 3 }], "plain sort: B (0x42) before a (0x61)");
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(r))) === undefined, false);
});

test("no match goes to otherUsd; the total is always the returned sum, and trailing slashes are normalised on both sides", async () => {
  const { map } = createDayMapper();
  const r = map([spend("/nowhere", 1.5), spend("/proj", 1), spend("/proj/", 1)], [panes("s1", ["/proj/"])], true);
  assert.deepEqual(r?.rows, [{ names: ["s1"], usd: 2 }]);
  assert.equal(r?.otherUsd, 1.5);
  assert.equal(r?.totalUsd, 3.5);
  assert.equal(r?.partial, true, "the partial flag passes through");
});

test("a session that stopped keeps its share through the seen-today memory; the memory resets at local midnight", async () => {
  let t = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const { map } = createDayMapper({ now: () => t });
  map([spend("/proj", 1)], [panes("s1", ["/proj"])], false);                       // s1 is registered in the memory
  const stopped = map([spend("/proj", 2)], [], false);                             // s1's panes are gone
  assert.deepEqual(stopped?.rows, [{ names: ["s1"], usd: 2 }], "the stopped session keeps its share");
  t = new Date(2026, 5, 10, 23, 59).getTime() + 86_500_000;                        // past local midnight
  const nextDay = map([spend("/proj", 4)], [], false);
  assert.deepEqual(nextDay?.rows, [], "the memory reset at midnight");
  assert.deepEqual(nextDay?.otherUsd, 4, "unmapped spend goes to Other");
});

test("current panes win over the memory, the longest key still wins on each side", async () => {
  let t = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const { map } = createDayMapper({ now: () => t });
  map([spend("/old/x", 1)], [panes("old", ["/old"]), panes("new", ["/new/y"])], false); // both into the memory
  const r = map([spend("/old/x", 2)], [panes("other", ["/old/x/deeper"])], false); // current maps /old/x/deeper, NOT /old/x
  assert.deepEqual(r?.rows, [{ names: ["old"], usd: 2 }], "no CURRENT match: the memory decides");
  const r2 = map([spend("/new/y/z", 3)], [panes("new", ["/new/y"])], false);
  assert.deepEqual(r2?.rows, [{ names: ["new"], usd: 3 }], "a current match beats the memory keys");
});

test("rows with 0 spend are left out; rows sort by usd descending (ties by names) and only the 64 largest stay", async () => {
  const dirs: DirSpend[] = [spend("/z", 0.125), spend("/y", 0.5), spend("/x", 0)];
  const { map } = createDayMapper();
  const small = map(dirs, [panes("z1", ["/z"]), panes("y1", ["/y"]), panes("x1", ["/x"])], false);
  assert.deepEqual(small?.rows, [{ names: ["y1"], usd: 0.5 }, { names: ["z1"], usd: 0.125 }]);
  assert.deepEqual(small?.rows.some((r) => r.names.includes("x1")), false, "a 0 spend row is left out");
  const many = Array.from({ length: 70 }, (_, i) => spend(`/d${String(i).padStart(3, "0")}`, 1 / (i + 1)));
  const names = many.map((_, i) => panes(`n${String(i).padStart(3, "0")}`, [`/d${String(i).padStart(3, "0")}`]));
  const big = map(many, names, false);
  assert.equal(big?.rows.length, 64, "only 64 rows");
  const folded = big ? many.length - big.rows.length : 0;
  assert.equal(folded, 6, "6 rows folded");
  assert.ok((big?.totalUsd ?? 0) >= (big?.otherUsd ?? 0), "the folded rows are inside Other");
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(big))) === undefined, false, "the folded output still passes parseDayUsage");
  const sum = big ? big.rows.reduce((s, r) => s + r.usd, 0) + big.otherUsd : 0;
  assert.ok(Math.abs(sum - (big?.totalUsd ?? 0)) < 1e-9, "totalUsd = sum(rows) + otherUsd");
});

test("hostile keys and cwds: control characters or more than 4096 characters never match, and never become a name", async () => {
  const { map } = createDayMapper();
  const badKey = map([spend("/proj", 1)], [panes("s1", ["/proj\tx"]), panes("s2", ["x".repeat(4097)])], false);
  assert.deepEqual(badKey?.rows, [], "the hostile keys are ignored");
  assert.equal(badKey?.otherUsd, 1, "the cwd lands in Other");
  const badCwd = map([spend("/evil\tcwd", 2), spend("x".repeat(4097), 1), spend("/good", 3)], [panes("s1", ["/good"])], false);
  assert.deepEqual(badCwd?.rows, [{ names: ["s1"], usd: 3 }], "the hostile cwds go to Other");
  assert.equal(badCwd?.otherUsd, 3);
});

test("one row per SESSION SET, not per directory key: a session with panes in two folders shows once", async () => {
  const { map } = createDayMapper();
  const r = map([spend("/p", 1), spend("/p/sub", 2), spend("/p/sub/f", 0.5)], [panes("A", ["/p", "/p/sub"])], false);
  assert.deepEqual(r?.rows, [{ names: ["A"], usd: 3.5 }], "one row with the summed usd, not A twice");
  assert.deepEqual(parseDayUsage(JSON.parse(JSON.stringify(r))), r, "the output passes parseDayUsage");
  assert.equal(r?.totalUsd, r ? r.rows.reduce((s, x) => s + x.usd, 0) + r.otherUsd : 0, "total = sum of the returned parts");
  const ctrl = map([spend("/p", 1), spend("/p/sub", 2)], [panes("B", ["/p"]), panes("C", ["/p/sub"])], false);
  assert.equal(ctrl?.rows.length, 2, "positive control: two different sessions stay two rows");
  const unrelated = map([spend("/x", 1), spend("/y", 2)], [panes("A", ["/x", "/y"])], false);
  assert.deepEqual(unrelated?.rows, [{ names: ["A"], usd: 3 }], "two unrelated folders, one session: one row");
  const sets = map([spend("/p", 1), spend("/q", 4)], [panes("A", ["/p", "/q"]), panes("B", ["/q"])], false);
  assert.deepEqual(sets?.rows.map((x) => x.usd).sort((a, b) => b - a), [4, 1], "{A} and {A,B} stay separate rows (different sets)");
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(sets))) === undefined, false);
});

test("100 sessions sharing one directory give one valid row with 8 sorted names; invalid names are skipped", async () => {
  const { map } = createDayMapper();
  const names = Array.from({ length: 100 }, (_, i) => `n${String(i).padStart(3, "0")}`); // sort(): n000..n099
  const p = names.map((n) => panes(n, ["/proj"]));
  p.push(panes("", ["/proj"]), panes("x".repeat(129), ["/proj"]));                 // two invalid names: skipped
  const r = map([spend("/proj", 7)], p, false);
  assert.equal(r?.rows.length, 1);
  assert.equal(r?.rows[0]?.names.length, 8, "8 names kept");
  assert.deepEqual(r?.rows[0]?.names[0], "n000");
  assert.deepEqual(r?.rows[0]?.names[7], "n007");
  assert.equal(r?.rows[0]?.usd, 7, "the 102 spend stays in the row");
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(r))) === undefined, false, "parseDayUsage accepts the 8-name row");
  assert.equal(parseDayUsage({ ...r, rows: [{ names: r.rows[0]!.names, usd: r.rows[0]!.usd }] } as DayUsage) === undefined, false);
});

// ---- lc50 t4b: security-review fixes ----
test("t4b P2-A: panesOfHost maps ONLY running host sessions; a container session never appears", () => {
  const sessions = [
    { name: "host", state: "running" },
    { name: "box", state: "running" },       // a container session: adversarial herdr, cwds "/" and a host path
    { name: "stoppedOne", state: "stopped" },
    { name: "gone", state: "running" },      // the tree vanished between read and call
    { name: "empty", state: "running" },     // only panes without a cwd
  ];
  const trees: Record<string, { panes: Record<string, { cwd: string }> } | undefined> = {
    host: { panes: { p1: { cwd: "/proj" } } },
    box: { panes: { p1: { cwd: "/" }, p2: { cwd: "/proj" } } },
    stoppedOne: { panes: { p1: { cwd: "/proj" } } },
    gone: undefined,
    empty: { panes: { p1: { cwd: "" } } },
  };
  const r = panesOfHost(sessions, (n) => trees[n], (n) => n === "box");
  assert.deepEqual(r, [{ session: "host", cwds: ["/proj"] }], "a container cwd / never becomes a key, and the other filters hold");
  assert.deepEqual(panesOfHost(sessions, (n) => trees[n], () => false).find((p) => p.session === "box"), { session: "box", cwds: ["/", "/proj"] }, "positive control: the same session, as a host session, DOES contribute");
  const r2 = panesOfHost([{ name: "boom", state: "running" }, { name: "ok", state: "running" }], (n) => { if (n === "boom") throw new Error("x"); return trees.host; }, () => false);
  assert.deepEqual(r2, [{ session: "ok", cwds: ["/proj"] }], "one failing tree never fails the whole answer");
});

test("t4b P2-A: the seen-today memory stops taking NEW keys beyond 4096: a late session is not remembered, an early one is", async () => {
  let t = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const { map } = createDayMapper({ now: () => t });
  map([], [panes("early", ["/early"])], false);                                           // early: remembered before the cap fills
  const batches = 5;
  for (let b = 0; b < batches; b++) {
    const p = Array.from({ length: 1000 }, (_, i) => panes(`b${b}n${String(i).padStart(4, "0")}`, [`/big${b}-${String(i).padStart(4, "0")}`]));
    map([], p, false);                                                                    // 5000 distinct new keys: the memory caps at 4096
  }
  map([], [panes("late", ["/late"])], false);                                             // mapped AFTER the cap is full (current: still maps)
  t = new Date(2026, 5, 10, 23, 59).getTime();                                            // same day, no reset
  const early = map([spend("/early", 2)], [], false);                                     // early stopped: the memory has it
  assert.deepEqual(early?.rows, [{ names: ["early"], usd: 2 }], "an early session is remembered when it stops");
  const late = map([spend("/late", 4)], [], false);                                       // late stopped: NOT remembered
  assert.deepEqual(late?.rows, [], "a session first seen after the cap is not remembered when it stops");
  assert.equal(late?.otherUsd, 4, "its share goes to Other instead");
});

test("t4c 1: observe() feeds the seen-today memory at background speed: spend lands under the name with NO panes in the ask", () => {
  let t = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const { map, observe } = createDayMapper({ now: () => t });
  observe([panes("bg", ["/bg"])]);
  const r = map([spend("/bg", 1.5)], [], false); // no panes at all in this ask
  assert.deepEqual(r?.rows, [{ names: ["bg"], usd: 1.5 }], "the background observation mapped it");
  assert.equal(r?.otherUsd, 0);
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(r))) === undefined, false);
  const neverObserved = createDayMapper({ now: () => t }).map([spend("/bg", 1.5)], [], false);
  assert.deepEqual(neverObserved?.rows, [], "positive control: without the observe it lands in Other");
  assert.equal(neverObserved?.otherUsd, 1.5);
  observe([panes("bg2", ["/bg2"])]); // wait: t must cross midnight via the injected clock
  t = new Date(2026, 5, 10, 23, 59).getTime() + 86_500_000;                               // past local midnight
  observe([panes("bg2", ["/bg2"])]);                                                      // observed on the NEW day
  const forgot = map([spend("/bg", 3)], [], false);
  assert.deepEqual(forgot?.rows, [], "an observation from yesterday is forgotten across midnight");
  assert.equal(forgot?.otherUsd, 3);
  const kept = map([spend("/bg2", 2)], [], false);
  assert.deepEqual(kept?.rows, [{ names: ["bg2"], usd: 2 }], "the today observation still maps");
});

test("t4c 2: returned amounts are clamped to 1_000_000 and the clamp marks the day incomplete", () => {
  const { map } = createDayMapper();
  const p = Array.from({ length: 2 }, (_, i) => panes(`s${i}`, [`/big${i}`]));
  const r = map([spend("/big0", 1.5e6), spend("/big1", 1.2e6), spend("/other", 1e6)], p, false);
  assert.ok(r && r.rows.every((row) => row.usd <= 1e6), "every row is clamped");
  assert.ok(r && r.totalUsd <= 1e6 && r.otherUsd <= 1e6, "total and Other are clamped");
  assert.equal(r?.totalUsd, 1e6);
  assert.equal(r?.partial, true, "a clamp says so");
  assert.equal(parseDayUsage(JSON.parse(JSON.stringify(r))) === undefined, false, "the clamped output passes parseDayUsage");
  const calm = map([spend("/big0", 0.5)], p, true);
  assert.deepEqual(calm?.rows[0]?.usd, 0.5, "positive control: small amounts are untouched");
  assert.equal(calm?.partial, true, "an honest partial reaches the client unchanged");
});
