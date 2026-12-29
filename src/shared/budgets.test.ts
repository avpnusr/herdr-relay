// [lc55 S1] The shared spend-limit model: the setting validator, the month arithmetic, the answer validator
// and the state-file parser. Invented names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSessionName as idsIsSessionName } from "../server/ids.ts";
import { UNPRICED_REPLIES_MAX as DAY_UNPRICED_REPLIES_MAX } from "./usageday.ts";
import {
  DEFAULT_BUDGETS, LIMIT_MAX, SESSIONS_MAX, SESSION_NAME_RE, STATE_MAX_BYTES, UNPRICED_REPLIES_MAX, isSessionName, monthKey, monthStart,
  parseBudgetAnswer, parseBudgetStateFile, serializeBudgetStateFile, validBudgets,
  FLOOR_MAX_BYTES, FLOOR_NAMES_MAX, SPENT_MAX, parseSpendFloor, serializeSpendFloor,
} from "./budgets.ts";

const NOW = new Date(2026, 11, 16, 12, 0).getTime();
const ok = (sessions: Record<string, unknown>, now = NOW, file = false) => validBudgets({ sessions }, now, file);

test("validBudgets: a good value is frozen and keeps limit and until", () => {
  const v = ok({ alpha: { limit: 150 }, "b.c-d_e": { limit: 0.01, until: "2026-12" } });
  assert.ok(v !== undefined);
  assert.equal(v.sessions.alpha.limit, 150);
  assert.equal(v.sessions["b.c-d_e"].until, "2026-12");
  assert.ok(Object.isFrozen(v));
  assert.deepEqual(validBudgets(DEFAULT_BUDGETS, NOW), DEFAULT_BUDGETS);
});

test("validBudgets: limits outside 0.01..100000 or with more than 2 decimals are refused", () => {
  for (const limit of [0.005, 0, -1, LIMIT_MAX + 0.01, NaN, Infinity, 1.234, "5", null, true]) {
    assert.equal(ok({ alpha: { limit } }), undefined, String(limit));
  }
  assert.ok(ok({ alpha: { limit: LIMIT_MAX } }) !== undefined);
  assert.ok(ok({ alpha: { limit: 12.5 } }) !== undefined);
});

test("validBudgets: until must be YYYY-MM, a real month and not in the future", () => {
  for (const until of ["2026-13", "2026-00", "2026-1", "26-12", "2026-12-01", 202612, "", "2027-01"]) {
    assert.equal(ok({ alpha: { limit: 1, until } }), undefined, String(until));
  }
  assert.ok(ok({ alpha: { limit: 1, until: "2026-11" } }) !== undefined);
});

test("validBudgets: a future until is refused on the wire but only dropped from a file", () => {
  assert.equal(ok({ alpha: { limit: 5, until: "2999-01" } }), undefined);
  const f = ok({ alpha: { limit: 5, until: "2999-01" } }, NOW, true);
  assert.ok(f !== undefined);
  assert.deepEqual(f.sessions.alpha, { limit: 5 });
});

test("validBudgets: names by the session rule, no __proto__, at most 200, no extra keys", () => {
  for (const name of ["../x", "a/b", "-a", "", "a..b", "x".repeat(65), "__proto__"]) {
    const raw = JSON.parse(`{"sessions":{${JSON.stringify(name)}:{"limit":1}}}`);
    assert.equal(validBudgets(raw, NOW), undefined, name);
  }
  const many: Record<string, unknown> = {};
  for (let i = 0; i <= SESSIONS_MAX; i++) many[`s${i}`] = { limit: 1 };
  assert.equal(ok(many), undefined);
  delete many.s0;
  assert.ok(ok(many) !== undefined);
  assert.equal(validBudgets({ sessions: {}, extra: 1 }, NOW), undefined);
  assert.equal(ok({ alpha: { limit: 1, extra: 1 } }), undefined);
  assert.equal(validBudgets(null, NOW), undefined);
  assert.equal(validBudgets([], NOW), undefined);
});

test("SESSION_NAME_RE equals the ids.ts rule and isSessionName agrees on samples", () => {
  const src = readFileSync(new URL("../server/ids.ts", import.meta.url), "utf8");
  assert.ok(src.includes(`const SESSION_RE = ${SESSION_NAME_RE.toString()};`), "same regex source as ids.ts");
  for (const n of ["a", "a.b", "a..b", "a-b_c", "-a", ".a", "a/b", "a b", "", "x".repeat(64), "x".repeat(65), "w1", "herdr-relay.lead", "A..", "..a", 5, null]) {
    assert.equal(isSessionName(n), idsIsSessionName(n), String(n));
  }
});

test("monthKey and monthStart are local, across a 31-day month, February and a year change", () => {
  assert.equal(monthKey(new Date(2026, 11, 31, 23, 59).getTime()), "2026-12");
  assert.equal(monthKey(new Date(2027, 0, 1, 0, 0).getTime()), "2027-01");
  assert.equal(monthKey(new Date(2027, 1, 28, 12, 0).getTime()), "2027-02");
  assert.equal(monthStart(new Date(2026, 11, 31, 23, 59).getTime()), new Date(2026, 11, 1).getTime());
  assert.equal(monthStart(new Date(2027, 0, 1, 0, 0).getTime()), new Date(2027, 0, 1).getTime());
  assert.equal(monthStart(new Date(2027, 2, 1, 0, 0).getTime()), new Date(2027, 2, 1).getTime());
});

const row = (over: Record<string, unknown> = {}) => ({ session: "alpha", spent: 12.5, limit: 100, state: "ok", ...over });
const answer = (over: Record<string, unknown> = {}) => ({ month: "2026-12", reading: false, partial: false, rows: [row()], ...over });

test("parseBudgetAnswer: round-trips a good answer and refuses the bad ones", () => {
  const good = answer({ rows: [row(), row({ session: "beta", limit: undefined, state: "ok", container: true })] });
  const p = parseBudgetAnswer(JSON.parse(JSON.stringify(good)));
  assert.ok(p !== undefined);
  assert.equal(p.rows.length, 2);
  assert.equal(p.rows[1].container, true);
  assert.equal(parseBudgetAnswer(answer({ rows: Array.from({ length: 201 }, (_, i) => row({ session: `s${i}` })) })), undefined);
  assert.equal(parseBudgetAnswer(answer({ rows: [row({ spent: -1 })] })), undefined);
  assert.equal(parseBudgetAnswer(answer({ rows: [row({ spent: NaN })] })), undefined);
  assert.equal(parseBudgetAnswer(answer({ rows: [row({ state: "evil" })] })), undefined);
  assert.equal(parseBudgetAnswer(answer({ rows: [row({ session: "../x" })] })), undefined);
  assert.equal(parseBudgetAnswer(answer({ rows: [row({ extra: 1 })] })), undefined);
  assert.equal(parseBudgetAnswer(answer({ month: "2026-13" })), undefined);
  assert.equal(parseBudgetAnswer(answer({ reading: "no" })), undefined);
  assert.equal(parseBudgetAnswer(null), undefined);
});

test("[lc130-b1] parseBudgetAnswer: unpricedReplies is optional for old data and a bounded count when present", () => {
  assert.equal(UNPRICED_REPLIES_MAX, DAY_UNPRICED_REPLIES_MAX, "the shared bound is mirrored for the standalone installer");
  const old = parseBudgetAnswer(answer());
  assert.ok(old !== undefined);
  assert.equal("unpricedReplies" in old, false, "old cached data stays readable and the count stays absent");
  const withCount = parseBudgetAnswer(answer({ unpricedReplies: 7 }));
  assert.ok(withCount !== undefined && withCount.unpricedReplies === 7);
  assert.equal(parseBudgetAnswer(answer({ unpricedReplies: 0 }))?.unpricedReplies, 0);
  assert.equal(parseBudgetAnswer(answer({ unpricedReplies: 1_000_000 }))?.unpricedReplies, 1_000_000);
  for (const v of [-1, 1.5, NaN, Infinity, 1_000_001, "2", null]) {
    assert.equal(parseBudgetAnswer(answer({ unpricedReplies: v })), undefined, `unpricedReplies ${String(v)} refused`);
  }
});

const state = (over: Record<string, unknown> = {}) => ({ v: 1, at: NOW, month: "2026-12", paused: ["alpha"], notified: { alpha: { month: "2026-12", warn: true, reached: false } }, ...over });

test("parseBudgetStateFile: round-trips and is strict", () => {
  const s = parseBudgetStateFile(JSON.stringify(state()));
  assert.ok(s !== undefined);
  assert.deepEqual(parseBudgetStateFile(serializeBudgetStateFile(s)), s);
  for (const bad of [
    state({ v: 2 }), state({ at: "x" }), state({ at: NaN }), state({ at: 1.5 }), state({ at: -1 }), { v: 1, month: "2026-12", paused: [], notified: {} },
    state({ month: "2026-13" }), state({ month: "2026-1" }), state({ paused: ["a..b"] }), state({ paused: [5] }),
    state({ paused: Array.from({ length: 201 }, (_, i) => `s${i}`) }), state({ notified: { "a..b": { month: "2026-12", warn: true, reached: true } } }),
    state({ notified: { alpha: { month: "2026-12", warn: "y", reached: true } } }), state({ extra: 1 }),
  ]) assert.equal(parseBudgetStateFile(JSON.stringify(bad)), undefined, JSON.stringify(bad).slice(0, 80));
  assert.equal(parseBudgetStateFile('{"v":1,"at":1,"month":"2026-12","paused":[],"notified":{"__proto__":{"month":"2026-12","warn":true,"reached":true}}}'), undefined);
  assert.equal(parseBudgetStateFile("not json"), undefined);
  assert.equal(parseBudgetStateFile(" ".repeat(STATE_MAX_BYTES + 1)), undefined);
});

test("[lc105] parseSpendFloor: round-trips and is strict", () => {
  const floor = (over: Record<string, unknown> = {}) => ({ v: 1, month: "2026-12", spend: { shop: 1.25, docs: 0, lead: SPENT_MAX }, ...over });
  const f = parseSpendFloor(JSON.stringify(floor()));
  assert.ok(f !== undefined);
  assert.deepEqual([...f.spend], [["shop", 1.25], ["docs", 0], ["lead", SPENT_MAX]]);
  assert.deepEqual(parseSpendFloor(serializeSpendFloor(f)), f);
  const names = (n: number, name = (i: number) => `s${i}`) => Object.fromEntries(Array.from({ length: n }, (_, i) => [name(i), 1]));
  for (const bad of [
    floor({ v: 2 }), floor({ extra: 1 }), floor({ month: "2026-13" }), floor({ spend: [] }), floor({ spend: null }),
    floor({ spend: { "a..b": 1 } }), floor({ spend: { shop: -1 } }), floor({ spend: { shop: "1" } }), floor({ spend: { shop: null } }),
    floor({ spend: { shop: SPENT_MAX + 1 } }), floor({ spend: names(FLOOR_NAMES_MAX + 1) }),
  ]) assert.equal(parseSpendFloor(JSON.stringify(bad)), undefined, JSON.stringify(bad).slice(0, 80));
  assert.equal(parseSpendFloor('{"v":1,"month":"2026-12","spend":{"__proto__":1}}'), undefined);
  assert.equal(parseSpendFloor('{"v":1,"month":"2026-12","spend":{"shop":1e999}}'), undefined);
  assert.equal(parseSpendFloor("not json"), undefined);
  assert.equal(parseSpendFloor(JSON.stringify(floor()) + " ".repeat(FLOOR_MAX_BYTES)), undefined);
  // the fullest file the service can write still fits under the size cap
  const full = serializeSpendFloor({ month: "2026-12", spend: new Map(Array.from({ length: FLOOR_NAMES_MAX }, (_, i) => [`${i}`.padStart(64, "n"), 123456789.12345679])) });
  assert.equal(parseSpendFloor(full)?.spend.size, FLOOR_NAMES_MAX);
});
