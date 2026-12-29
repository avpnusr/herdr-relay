// [lc130-u3c] A reply without a known price is never zero spend: "price unknown", never "$0.00" or "nothing used".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { mount, text } = await import("./setup/uiharness.ts");
const { HomeSpend } = await import("./HomeFacts.tsx");
const { TodayUsageControl } = await import("./TodayUsage.tsx");
const { BudgetLimitsControl } = await import("./BudgetLimits.tsx");
const { budgetAnswer, budgetsValue, formView } = await import("./budgets.ts");
const { daySnapshot } = await import("./usagetoday.ts");
const { summaryStats } = await import("./usagepage.ts");
const { spendOf } = await import("./usagerings.ts");
const { usageRows } = await import("./room/usageview.ts");
const { unpricedText } = await import("./usageformat.ts");

const AT = 1_700_000_000_000;
const day = (totalUsd: number, unpricedReplies?: number, partial = false) => ({ day: "2026-12-29", totalUsd, rows: totalUsd > 0 ? [{ names: ["shop"], usd: totalUsd }] : [], otherUsd: 0, partial, ...(unpricedReplies !== undefined ? { unpricedReplies } : {}) }) as never;
const month = (spent: number, unpricedReplies?: number) => ({ month: "2026-12", reading: false, partial: false, rows: [{ session: "shop", spent, limit: 10, state: "ok" }], ...(unpricedReplies !== undefined ? { unpricedReplies } : {}) }) as never;
const fact = (ui: ReturnType<typeof mount>, label: string) => String(ui.find((n) => n.props.label === label)!.props.value);
(globalThis as unknown as { document: unknown }).document = { visibilityState: "hidden", getElementById: () => null, addEventListener() {}, removeEventListener() {} };

test("the words: one reply, more replies, nothing when there is none", () => {
  assert.deepEqual([unpricedText(undefined), unpricedText(0), unpricedText(1), unpricedText(3)], [undefined, undefined, "1 reply: price unknown", "3 replies: price unknown"]);
});

test("Home: today and budgets name unpriced replies; a day of only unpriced replies is not 'nothing recorded'", () => {
  const home = (d: unknown, m: unknown) => {
    daySnapshot.set({ day: d as never, at: AT });
    budgetAnswer.set({ a: m as never, at: AT });
    const ui = mount(HomeSpend, { fold: false });
    return [fact(ui, "Spend today (estimated, Pi sessions)"), fact(ui, "Budgets")];
  };
  assert.deepEqual(home(day(0, 3), month(0, 3)), ["3 replies: price unknown", "No budget warnings · 3 replies: price unknown"]);
  assert.deepEqual(home(day(0, 1, true), month(0, 0)), ["1 reply: price unknown · incomplete", "No budget warnings"]);
  assert.equal(home(day(2, 3), month(2))[0], "$2.00 · 3 replies: price unknown");
  assert.equal(home(day(0, 0), month(0))[0], "Nothing recorded today");
});

test("Settings and the usage page, today: never $0.00 or 'No usage' while replies have no price", () => {
  const today = (d: unknown) => { daySnapshot.set({ day: d as never, at: AT }); return mount(TodayUsageControl, {}).text(); };
  const none = today(day(0, 2));
  assert.match(none, /Price unknown/);
  assert.match(none, /2 replies: price unknown, not in the total/);
  assert.doesNotMatch(none, /\$0\.00|No usage/);
  assert.match(today(day(2, 2)), /\$2\.00.*2 replies: price unknown, not in the total/s);
  assert.match(today(day(0, 0)), /\$0\.00.*No usage yet today/s);
});

test("monthly limits: says a limit cannot stop a model without a price; a row without priced cost is not $0.00", () => {
  budgetsValue.set({ sessions: { shop: { limit: 10 } } } as never);
  const show = (m: unknown) => { budgetAnswer.set({ a: m as never, at: AT }); return mount(BudgetLimitsControl, {}).text(); };
  const unknown = show(month(0, 4));
  assert.match(unknown, /A limit cannot stop a model without a price\./);
  assert.match(unknown, /This month, 4 replies: price unknown\./);
  assert.match(unknown, /No cost recorded/);
  assert.doesNotMatch(unknown, /\$0\.00/);
  assert.match(show(month(2, 4)), /\$2\.00/);
  const priced = show(month(0, 0));
  assert.match(priced, /A limit cannot stop a model without a price\./);
  assert.match(priced, /\$0\.00/);
  assert.doesNotMatch(priced, /price unknown/);
  const form = formView({ session: "shop", spent: 0, limit: 10, state: "continued" } as never, month(0, 4), "idle", "enable", "10");
  assert.equal(form.note, "Spent this month: no cost recorded of $10. The session keeps running until it reaches the limit.");
});

test("usage page summary: unknown instead of $0.00; a priced total says what it leaves out", () => {
  const saved = { sessions: {} } as never;
  const [t, m] = summaryStats(day(0, 2), month(0, 5), saved, false, false);
  assert.deepEqual([t!.value, t!.note, m!.value], ["Price unknown", "Since midnight · 2 replies: price unknown", "Price unknown"]);
  assert.match(m!.note, /5 replies: price unknown$/);
  const [t2, m2] = summaryStats(day(1, 2), month(3, 5), saved, false, false);
  assert.deepEqual([t2!.value, m2!.value], ["$1.00", "$3.00"]);
  const [t3, m3] = summaryStats(day(0, 0), month(0, 0), saved, false, false);
  assert.deepEqual([t3!.value, m3!.value], ["$0.00", "$0.00"]);
});

test("rings and Team room: a total that leaves replies out reads as 'at least', and the room names them", () => {
  assert.deepEqual(spendOf({ day: day(2, 1), at: AT }, AT), { amount: "$2.00+", aria: "Estimated spending today: at least $2.00" });
  assert.equal(spendOf({ day: day(0, 1), at: AT }, AT), undefined);
  const rows = (d: unknown, m: unknown) => usageRows({ meters: [], budget: { a: m as never, at: AT }, session: "shop", quota: undefined, today: { day: d as never, at: AT }, now: AT }).rows;
  const [budget, today] = rows(day(2, 1), month(0, 4));
  assert.equal(budget!.detail, "No cost recorded · limit $10.00 this month");
  assert.equal(today!.detail, "$2.00 · 1 reply: price unknown");
  assert.deepEqual(rows(day(0, 1), month(1, 4)).map((r) => r.detail), ["$1.00 of $10.00 this month", "1 reply: price unknown"]);
});

test("a container start says where to look when the model does not answer", () => {
  assert.match(readFileSync(new URL("./NewSessionDialog.tsx", import.meta.url), "utf8"), /\{wantContainer && <p class="hint" data-testid="container-allow">A container reaches only the hosts on its allow list \(<code>containers\.allow<\/code>\)\. If the model does not answer, look at that list\.<\/p>\}/);
});

test("Settings says the optional packages and where to install them", async () => {
  const { SettingsProviders } = await import("./providers/SettingsRows.tsx");
  const store = await import("./store.ts");
  const sent: unknown[] = [];
  const place = { hash: "" };
  (globalThis as unknown as { location: unknown }).location = place;
  store.setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  store.connection.set("up");
  const ui = mount(SettingsProviders, {});
  const box = ui.find((n) => n.props["data-testid"] === "optional-packages")!;
  assert.match(text(box), /Claude Code \(claude-bridge\) and Ollama Cloud are optional pi packages\. Install them in setup, step 4\./);
  sent.length = 0;
  ui.button("Open setup")!.props.onClick();
  assert.deepEqual([sent, place.hash], [[{ t: "setup.get", rerun: true }], "#/setup"]);
});
