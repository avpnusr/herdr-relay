// The monthly limits client [lc55 F1]: the pure helpers, the ask loop (same harness as usagetoday.test.ts) and source pins for the component, the row and the css.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { SESSIONS_MAX, type BudgetAnswer, type BudgetRow, type Budgets } from "../../src/shared/budgets.ts";
import { colorLiterals, stripComments } from "./colortest.ts";
import { diagEnv } from "./diag.ts";
import { BUDGET_ANSWER_MS, BUDGET_POLL_MS, budgetAnswer, budgetPending, budgetState, continueThisMonth, putLimit, rowView, startBudgets } from "./budgets.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport } from "./store.ts";
import { isReplayable } from "./ws.ts";
import { cssSource } from "./csssource.ts";

const MONTH = "2026-12";
const GOOD: BudgetAnswer = { month: MONTH, reading: false, partial: false, rows: [{ session: "a", spent: 12.5, limit: 150, state: "ok" }] };
const raw = (a: unknown) => applyServerMsg({ t: "budget", ...(a as object) } as never);
const reply = (o: Partial<BudgetAnswer> = {}) => raw({ ...GOOD, ...o });

// ---- rowView ----
const r = (o: Partial<BudgetRow> = {}): BudgetRow => ({ session: "a", spent: 87.4, limit: 150, state: "ok", ...o });

test("rowView: ok / warn / paused / continued / no limit / container words and tones, spent with two decimals, limit as the input value", () => {
  assert.deepEqual(rowView(r(), MONTH), { spent: "87.40", limit: "150", text: "ok", tone: "ok" });
  assert.deepEqual(rowView(r({ state: "warn", spent: 120 }), MONTH), { spent: "120.00", limit: "150", text: "80 % used", tone: "warn" });
  assert.deepEqual(rowView(r({ state: "paused", spent: 150 }), MONTH), { spent: "150.00", limit: "150", text: "PAUSED", tone: "paused" });
  assert.deepEqual(rowView(r({ state: "continued" }), MONTH), { spent: "87.40", limit: "150", text: "continued until the 1st of next month", tone: "continued" });
  assert.deepEqual(rowView({ session: "b", spent: 12.1, state: "ok" }, MONTH), { spent: "12.10", limit: "", text: "no limit", tone: "none" });
  assert.deepEqual(rowView({ session: "c", spent: 0, state: "ok", container: true }, MONTH), { spent: "0.00", limit: "", text: "not supported for container sessions", tone: "none" });
});

test("rowView: rounding of spent, a fractional limit keeps its digits, a container row never shows a limit, a hostile spent shows ?", () => {
  assert.equal(rowView(r({ spent: 0.005 }), MONTH).spent, "0.01");
  assert.equal(rowView(r({ spent: 0.004 }), MONTH).spent, "0.00");
  assert.equal(rowView(r({ limit: 12.5 }), MONTH).limit, "12.5");
  assert.equal(rowView(r({ container: true }), MONTH).limit, "");
  assert.equal(rowView(r({ spent: Number.NaN }), MONTH).spent, "?");
});

// ---- putLimit ----
const NONE: Budgets = { sessions: {} };
const withA: Budgets = { sessions: { a: { limit: 50, until: "2026-11" }, b: { limit: 9 } } };

test("putLimit: valid values set { limit }", () => {
  for (const [v, n] of [["12", 12], [" 12 ", 12], ["12.5", 12.5], ["0.01", 0.01], ["100000", 100000], ["100,5", 100.5], ["12.50", 12.5]] as const) {
    assert.deepEqual(putLimit(NONE, "a", v), { sessions: { a: { limit: n } } }, v);
  }
});

test("putLimit: 12.345 (more than 2 decimals) is refused, so are -1, abc, 1e9, 0, 100000.01, NaN, Infinity, 1,000 and half numbers", () => {
  for (const v of ["12.345", "-1", "abc", "1e9", "0", "0.00", "0.009", "100000.01", "NaN", "Infinity", "1,000", "12.", ".5", "1 2", "0x10", "+5"]) assert.equal(putLimit(NONE, "a", v), undefined, v);
});

test("putLimit: an existing `until` is kept when only the limit changes", () => {
  assert.deepEqual(putLimit(withA, "a", "75"), { sessions: { a: { limit: 75, until: "2026-11" }, b: { limit: 9 } } });
});

test("putLimit: an empty field clears the entry (until goes with it); clearing a session without an entry changes nothing; input is not mutated", () => {
  assert.deepEqual(putLimit(withA, "a", ""), { sessions: { b: { limit: 9 } } });
  assert.deepEqual(putLimit(withA, "a", "   "), { sessions: { b: { limit: 9 } } });
  assert.deepEqual(putLimit(NONE, "z", ""), NONE);
  assert.deepEqual(withA, { sessions: { a: { limit: 50, until: "2026-11" }, b: { limit: 9 } } });
});

test("putLimit: a name that is not a session name is refused", () => {
  for (const n of ["", "../x", "a b", "a/b", "__proto__x\n"]) assert.equal(putLimit(NONE, n, "5"), undefined, JSON.stringify(n));
});

const many = (n: number): Budgets => ({ sessions: Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, { limit: 5 }])) });

test("the 201st session is refused by putLimit; an existing one can still change and any can be cleared", () => {
  const full = many(SESSIONS_MAX);
  assert.equal(putLimit(full, "extra", "5"), undefined);
  assert.equal(putLimit(many(SESSIONS_MAX - 1), "extra", "5")?.sessions.extra?.limit, 5, "positive control: the 200th is fine");
  assert.equal(putLimit(full, "s3", "7")?.sessions.s3?.limit, 7);
  assert.equal(Object.keys(putLimit(full, "s3", "")!.sessions).length, SESSIONS_MAX - 1);
});

// ---- continueThisMonth ----
test("continueThisMonth: sets until and keeps the limit; a session without a limit is returned unchanged", () => {
  assert.deepEqual(continueThisMonth({ sessions: { a: { limit: 150 } } }, "a", MONTH), { sessions: { a: { limit: 150, until: MONTH } } });
  assert.deepEqual(continueThisMonth(withA, "a", MONTH).sessions.a, { limit: 50, until: MONTH });
  assert.equal(continueThisMonth(NONE, "a", MONTH), NONE);
  assert.equal(continueThisMonth(withA, "zzz", MONTH), withA);
});

test("continueThisMonth never grows the list: the same session count in, the same out (a missing entry is not created at 200)", () => {
  const full = many(SESSIONS_MAX);
  assert.equal(continueThisMonth(full, "extra", MONTH), full);
  assert.equal(Object.keys(continueThisMonth(full, "s1", MONTH).sessions).length, SESSIONS_MAX);
});

// ---- the loop ----
let sent: ClientMsg[];
let visible: boolean;
let visListeners: Set<() => void>;
let connectionUp = true;
const origEnv = { ...diagEnv };
const asks = () => sent.filter((m) => m.t === "budget.get").length;
const setVisible = (v: boolean) => { visible = v; for (const f of [...visListeners]) f(); };

beforeEach(() => {
  resetOnLogout();
  sent = [];
  visible = true;
  visListeners = new Set();
  diagEnv.visible = () => visible;
  diagEnv.onChange = (fn) => { visListeners.add(fn); return () => { visListeners.delete(fn); }; };
  mock.timers.enable({ apis: ["setTimeout"] });
  connectionUp = true;
  setTransport({ send: (m) => { if (connectionUp) sent.push(m); return connectionUp; } });
  setConnection("up");
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); Object.assign(diagEnv, origEnv); });

test("a good answer sets the snapshot and settles; a second start asks once; not replayable", () => {
  const dispose = startBudgets();
  assert.deepEqual(sent, [{ t: "budget.get" }]);
  assert.equal(budgetState.get(), "waiting");
  reply();
  assert.deepEqual(budgetAnswer.get()?.a, GOOD);
  assert.equal(budgetState.get(), "idle");
  const second = startBudgets(); // [x2fix] reference counted: the loop is already running, a second user only counts
  assert.equal(asks(), 1);
  dispose(); // the first disposer must not stop the second user's loop
  mock.timers.tick(BUDGET_POLL_MS);
  assert.equal(asks(), 2, "the surviving loop still ticks");
  second();
  assert.equal(isReplayable({ t: "budget.get" }), false);
});

test("[x2fix] two starts, one disposer: still active; both: stopped; a disposer called twice counts once", () => {
  const a = startBudgets();
  const b = startBudgets();
  assert.equal(asks(), 1, "the second user does not restart the loop");
  reply();
  a();
  a(); // idempotent: the second call must not take b's place
  mock.timers.tick(BUDGET_POLL_MS);
  assert.equal(asks(), 2, "b keeps the loop alive");
  reply();
  b();
  mock.timers.tick(BUDGET_POLL_MS * 4);
  assert.equal(asks(), 2, "both gone: stopped");
  assert.equal(visListeners.size, 0);
  const c = startBudgets();
  assert.equal(asks(), 3, "a new first user starts again");
  c();
});

test("asks at once, then every 30 s while visible once the answer is in", () => {
  const dispose = startBudgets();
  assert.equal(asks(), 1);
  reply();
  mock.timers.tick(BUDGET_POLL_MS - 1);
  assert.equal(asks(), 1, "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(asks(), 2);
  reply();
  mock.timers.tick(BUDGET_POLL_MS);
  assert.equal(asks(), 3);
  dispose();
});

test("no ask while the connection is down; up again asks exactly once; hidden pauses and visible asks at once", () => {
  const dispose = startBudgets();
  reply();
  connectionUp = false;
  setConnection("down");
  mock.timers.tick(BUDGET_POLL_MS * 3);
  assert.equal(asks(), 1);
  connectionUp = true;
  setConnection("up");
  assert.equal(asks(), 2);
  reply();
  setVisible(false);
  mock.timers.tick(BUDGET_POLL_MS * 3);
  assert.equal(asks(), 2, "no ask while hidden");
  setVisible(true);
  assert.equal(asks(), 3);
  dispose();
});

test("the disposer stops everything: no ask, no timer changes the state", () => {
  const dispose = startBudgets();
  dispose();
  mock.timers.tick(BUDGET_POLL_MS * 4);
  assert.equal(asks(), 1);
  assert.equal(budgetState.get(), "idle");
  assert.equal(visListeners.size, 0);
});

test("a refusal with ref budget.get settles the ask without noanswer, never reaches lastError or an open dialog; the next tick asks again", () => {
  const dispose = startBudgets();
  progress.set(new Map([["x", { step: "server" as const }]]));
  applyServerMsg({ t: "error", code: "limit", ref: "budget.get" } as never);
  assert.equal(lastError.get(), undefined);
  assert.equal(progress.get().get("x")?.step, "server", "failInFlight was not called");
  assert.equal(budgetState.get(), "idle");
  mock.timers.tick(BUDGET_ANSWER_MS + 1);
  assert.equal(budgetState.get(), "idle", "the 5 s timer was cancelled");
  mock.timers.tick(BUDGET_POLL_MS);
  assert.equal(asks(), 2);
  applyServerMsg({ t: "error", code: "bad_request" } as never); // an ask is in flight again, but this is a bare one
  assert.equal(budgetState.get(), "noanswer", "bare bad_request while in flight = an old server");
  applyServerMsg({ t: "error", code: "bad_request" } as never);
  assert.equal(progress.get().get("x")?.step, "failed", "positive control: later the same message ends the dialog");
  dispose();
});

test("no answer in 5 s -> noanswer and the loop stops; a late answer resumes it", () => {
  const dispose = startBudgets();
  mock.timers.tick(BUDGET_ANSWER_MS - 1);
  assert.equal(budgetState.get(), "waiting", "positive control: not yet");
  mock.timers.tick(1);
  assert.equal(budgetState.get(), "noanswer");
  mock.timers.tick(BUDGET_POLL_MS * 4);
  assert.equal(asks(), 1, "the loop stopped");
  reply();
  assert.equal(budgetState.get(), "idle");
  mock.timers.tick(BUDGET_POLL_MS);
  assert.equal(asks(), 2);
  dispose();
});

test("an invalid answer is ignored and settles the ask; the last good snapshot stays; a valid one replaces it", () => {
  const dispose = startBudgets();
  reply();
  const kept = budgetAnswer.get();
  mock.timers.tick(BUDGET_POLL_MS);
  assert.equal(budgetState.get(), "waiting");
  for (const bad of [{ ...GOOD, month: "2026-13" }, { ...GOOD, rows: [{ session: "a", spent: -1, state: "ok" }] }, { ...GOOD, rows: "x" }, { ...GOOD, rows: [{ session: "../x", spent: 1, state: "ok" }] }]) {
    raw(bad);
    assert.equal(budgetAnswer.get(), kept, "the previous snapshot stays");
    assert.equal(budgetState.get(), "idle", "settled by the refusal");
    mock.timers.tick(BUDGET_POLL_MS);
  }
  assert.equal(asks() > 2, true, "the loop goes on");
  reply({ month: "2027-01" });
  assert.equal(budgetAnswer.get()?.a.month, "2027-01");
  dispose();
});

test("an invalid FIRST answer gives no snapshot but not noanswer; logout clears snapshot and state", () => {
  const dispose = startBudgets();
  raw(null);
  assert.equal(budgetAnswer.get(), undefined);
  assert.equal(budgetState.get(), "idle");
  reply();
  resetOnLogout();
  assert.equal(budgetAnswer.get(), undefined);
  assert.equal(budgetState.get(), "idle");
  dispose();
});

test("the extra keys of the wire message do not leak into the snapshot", () => {
  const dispose = startBudgets();
  reply({ rows: [{ session: "a", spent: 1, state: "ok", evil: "x" } as never] }); // a row with an unknown key is refused as a whole
  assert.equal(budgetAnswer.get(), undefined);
  dispose();
});

test("budgetPending saves the whole value as one settings.put and equals by canonical session order", () => {
  const ok = budgetPending.save({ sessions: { b: { limit: 2 }, a: { limit: 1 } } });
  assert.equal(ok, true);
  assert.deepEqual(sent.at(-1), { t: "settings.put", key: "budgets", value: { sessions: { b: { limit: 2 }, a: { limit: 1 } } } });
});

// ---- source pins (the repo has no preact render helper) ----
const comp = readFileSync(new URL("BudgetLimits.tsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("SettingsPanel.tsx", import.meta.url), "utf8");
const rawCss = cssSource();

test("BudgetLimits.tsx: no style attribute, no raw HTML, session names are text nodes, the loop starts on mount, the test ids and sentences exist", () => {
  assert.doesNotMatch(comp, /\sstyle=|innerHTML|dangerouslySetInnerHTML|confirm\(/);
  assert.match(comp, /useEffect\(\(\) => startBudgets\(\), \[\]\)/);
  for (const id of ["budget-limits", "budget-row", "budget-input", "budget-continue", "budget-status"]) assert.match(comp, new RegExp(`data-testid="${id}"`), id);
  assert.match(comp, /<span class="budget-name">\{row\.session\}<\/span>/);
  assert.match(comp, /inputMode="decimal"/);
  assert.match(comp, /aria-label=\{`Monthly limit in USD for \$\{row\.session\}`\}/);
  for (const s of ["List-price estimate, not a bill.", "Counting starts when the budget guard is installed. A long model call can overshoot the limit.", "Continue this month", "Still reading the session files, totals may be low.", "Incomplete: some files could not be read, totals may be low.", "No answer: the server is busy, or older than this app (restart it)", "Loading"]) {
    assert.ok(comp.includes(s), s);
  }
  assert.match(comp, /role="status"/);
});

test("BudgetLimits.tsx: save on blur and on Enter through putLimit and budgetPending.save; the container rows have no input; Continue only for paused", () => {
  assert.match(comp, /onBlur=/);
  assert.match(comp, /e\.key === "Enter"/);
  assert.match(comp, /putLimit\(/);
  assert.match(comp, /budgetPending\.save\(/);
  assert.match(comp, /continueThisMonth\(/);
  assert.match(comp, /row\.container !== true/);
  assert.match(comp, /row\.state === "paused"/);
});

test("the Monthly limits control lives on the Usage page [lc67 C2-T1c], no longer in the Settings panel", () => {
  assert.doesNotMatch(panel, /BudgetLimits|id: "budgets"/);
  assert.match(readFileSync(new URL("UsagePage.tsx", import.meta.url), "utf8"), /import \{ BudgetLimitsControl \} from "\.\/BudgetLimits\.tsx"/);
});

const cs = rawCss.indexOf("/* budget limits");
const ce = rawCss.indexOf("/* end budget limits */");
const block = stripComments(rawCss.slice(cs, ce));
test("budget CSS: its own block of .budget-* rules after the today block, tokens only, rows wrap, 16 px input font, touch height", () => {
  assert.ok(cs > rawCss.indexOf("/* end today usage */") && ce > cs);
  for (const m of block.matchAll(/(?:^|})\s*([^{}]+){([^}]*)}/g)) {
    for (const part of m[1]!.split(",")) assert.match(part.trim(), /^\.budget(?:-|$)/, part);
    assert.deepEqual(colorLiterals(m[2]!), [], m[1]);
  }
  assert.match(block, /\.budget-row\s*{[^}]*flex-wrap:\s*wrap/);
  assert.match(block, /\.budget-name\s*{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere|\.budget-name\s*{[^}]*overflow-wrap:\s*anywhere[^}]*min-width:\s*0/);
  assert.match(block, /\.budget-input\s*{[^}]*font-size:\s*max\(16px, var\(--fs-md\)\)/);
  assert.match(block, /\.budget-input\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(block, /\.budget-input\s*{[^}]*width:\s*\d+(?:ch|px|rem)/, "a fixed width: the global input is 100 %");
  assert.match(block, /\.budget-state\[data-tone="paused"\]\s*{[^}]*color:\s*var\(--danger\)/);
  assert.match(block, /\.budget-state\[data-tone="warn"\]\s*{[^}]*color:\s*var\(--st-wait\)/);
});
