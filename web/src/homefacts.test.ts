// [lc130] Home's side column: the Diagnostics verdict and numbers, today's spend, budget warnings and provider limits. Missing data says so; it is never $0.00.
import { all, mount, text, type Node } from "./setup/uiharness.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { Diag } from "../../src/shared/diag.ts";
import type { Usage } from "../../src/shared/usage.ts";
import { diagSnapshot, diagState } from "./diag.ts";
import { daySnapshot } from "./usagetoday.ts";
import { budgetAnswer } from "./budgets.ts";
import { nowMs } from "./clock.ts";
import { connection, resetOnLogout, usage, UNKNOWN_USAGE } from "./store.ts";

const { HomeHealth, HomeSpend } = await import("./HomeFacts.tsx");

const GB = 1024 ** 3;
const DIAG: Diag = { uptimeS: 5, versions: { running: "abcdef0" }, disks: [{ id: "home", usedB: 100 * GB, freeB: 400 * GB, totalB: 500 * GB }], load5: 2, cores: 4, memFreeB: 8 * GB, memTotalB: 16 * GB };
const id = (testid: string) => (n: Node) => n.props["data-testid"] === testid;
/** Label -> value of the fact rows. */
const facts = (tree: unknown): Record<string, string> => Object.fromEntries(all(tree).filter((n) => typeof n.type === "function" && n.props.label !== undefined).map((n) => [n.props.label, n.props.value]));
beforeEach(() => {
  resetOnLogout();
  diagSnapshot.set(undefined); diagState.set("idle"); daySnapshot.set(undefined); budgetAnswer.set(undefined); usage.set(UNKNOWN_USAGE);
  connection.set("up");
});

test("no reading: Unknown with its reason, every number says Not available", () => {
  const p = mount(HomeHealth, { fold: false });
  assert.equal(p.find(id("home-verdict"))!.props["data-level"], "unknown");
  assert.match(p.text(), /Unknown.*No reading yet/s);
  assert.deepEqual(facts(p.tree()), { Memory: "Not available", Disk: "Not available", Load: "Not available", Connection: "Connected" });
});

test("a reading: verdict, memory, disk, load per core; a lost connection says so and the verdict is Unknown", () => {
  diagSnapshot.set({ diag: DIAG, at: nowMs() });
  const p = mount(HomeHealth, { fold: false });
  assert.equal(p.find(id("home-verdict"))!.props["data-level"], "ready");
  assert.deepEqual(facts(p.tree()), { Memory: "8.0 GB free of 16.0 GB", "Disk home": "400.0 GB free of 500.0 GB (100.0 GB used, 20 %)", Load: "0.50 per core, 4 cores", Connection: "Connected" });
  assert.match(p.text(), /Updated/);
  assert.match(p.text(), /Version could not be read/, "a version that is not 'same' is noted");
  connection.set("down");
  const lost = mount(HomeHealth, { fold: false });
  assert.equal(lost.find(id("home-verdict"))!.props["data-level"], "unknown");
  assert.equal(facts(lost.tree()).Connection, "Lost");
});

test("an old server: says that no answer came", () => {
  diagState.set("noanswer");
  assert.match(mount(HomeHealth, { fold: false }).text(), /No answer: the server is probably older/);
});

test("fold (phone): the verdict is in the summary of a closed details, the rest inside", () => {
  diagSnapshot.set({ diag: DIAG, at: nowMs() });
  const p = mount(HomeHealth, { fold: true });
  const d = p.find((n) => n.type === "details")!;
  assert.equal(d.props.open, undefined);
  assert.match(text(all(d).find((n) => n.type === "summary")), /Health.*Ready/s);
});

test("spend: nothing known is Not available, never $0.00", () => {
  const p = mount(HomeSpend, { fold: false });
  assert.deepEqual(facts(p.tree()), { "Spend today (estimated, Pi sessions)": "Not available", Budgets: "Not available", "Provider limits": "Not available" });
  assert.doesNotMatch(p.text(), /\$0\.00/);
  assert.equal(p.find((n) => n.type === "a" && n.props.href === "#/usage") !== undefined, true);
  assert.equal(p.find((n) => n.type === "a" && n.props.href === "#/activity") !== undefined, true);
});

test("spend: a day without any record says so; incomplete reads are marked", () => {
  daySnapshot.set({ day: { totalUsd: 0, rows: [], otherUsd: 0, partial: false }, at: nowMs() });
  assert.equal(facts(mount(HomeSpend, { fold: false }).tree())["Spend today (estimated, Pi sessions)"], "Nothing recorded today");
  daySnapshot.set({ day: { totalUsd: 0, rows: [], otherUsd: 0, partial: true }, at: nowMs() });
  assert.equal(facts(mount(HomeSpend, { fold: false }).tree())["Spend today (estimated, Pi sessions)"], "Not available");
  daySnapshot.set({ day: { totalUsd: 1.5, rows: [], otherUsd: 1.5, partial: true }, at: nowMs() });
  assert.equal(facts(mount(HomeSpend, { fold: false }).tree())["Spend today (estimated, Pi sessions)"], "$1.50 · incomplete");
});

test("budgets: only the warned and paused sessions; none set and all fine are different answers", () => {
  const budgets = () => facts(mount(HomeSpend, { fold: false }).tree()).Budgets;
  const answer = (rows: unknown[], partial = false) => budgetAnswer.set({ a: { month: "2026-12", reading: false, partial, rows } as never, at: nowMs() });
  answer([{ session: "shop", spent: 2, state: "ok" }]);
  assert.equal(budgets(), "No limits set");
  answer([{ session: "shop", spent: 2, limit: 100, state: "ok" }]);
  assert.equal(budgets(), "No budget warnings");
  answer([{ session: "shop", spent: 85, limit: 100, state: "warn" }, { session: "docs", spent: 11, limit: 10, state: "paused" }, { session: "ok", spent: 1, limit: 10, state: "ok" }]);
  assert.equal(budgets(), "shop: 80 % used; docs: PAUSED");
  answer([{ session: "shop", spent: 2, limit: 100, state: "ok" }], true);
  assert.equal(budgets(), "No budget warnings · incomplete");
});

test("[r1w] spend and budgets carry the age of their answer; without an answer there is none", () => {
  const age = (label: string): { at: number; text: string } | undefined => {
    const fact = all(mount(HomeSpend, { fold: false }).tree()).find((n) => typeof n.type === "function" && n.props.label === label)!;
    return all((fact.type as (p: unknown) => unknown)(fact.props)).find((n) => n.props.at !== undefined && typeof n.props.text === "string")?.props as never;
  };
  const SPEND = "Spend today (estimated, Pi sessions)";
  assert.deepEqual([age(SPEND), age("Budgets")], [undefined, undefined]);
  const at = nowMs() - 3 * 3_600_000;
  daySnapshot.set({ day: { totalUsd: 1.5, rows: [], otherUsd: 1.5, partial: false }, at });
  budgetAnswer.set({ a: { month: "2026-12", reading: false, partial: false, rows: [] } as never, at: at - 3_600_000 });
  assert.deepEqual([age(SPEND)?.at, age(SPEND)?.text], [at, "3h ago"]);
  assert.deepEqual([age("Budgets")?.at, age("Budgets")?.text], [at - 3_600_000, "4h ago"]);
});

test("provider limits: only fresh readings of configured providers", () => {
  usage.set({ ...UNKNOWN_USAGE, ollama: { state: "ok", plan: "usage", session: { remainingPercent: 58 }, weekly: { remainingPercent: 90 }, purchasedUsd: 0 } } as unknown as Usage);
  assert.equal(facts(mount(HomeSpend, { fold: false }).tree())["Provider limits"], "Ollama 42 % used");
});
