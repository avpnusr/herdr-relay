import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode } from "../../src/shared/protocol.ts";
import { ageOf, ageText } from "./age.ts";

const pane = (since: unknown, status: AgentStatus | null = "blocked"): PaneNode => ({ paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/", title: "", ...(status ? { status } : {}), since } as PaneNode);
const NOW = 10_000_000;

test("ageText: the table", () => {
  const rows: [number, string][] = [
    [-1, "now"], [-5_000_000, "now"], [0, "now"], [59_999, "now"], [60_000, "1 min"], [12 * 60_000, "12 min"], [3_599_999, "59 min"],
    [3_600_000, "1 h"], [7_500_000, "2 h 5 min"], [3 * 3_600_000, "3 h"], [25 * 3_600_000 + 60_000, "1 day"], [108 * 3_600_000 + 40 * 60_000, "4 days"], [NaN, "now"],
  ];
  for (const [ms, text] of rows) assert.equal(ageText(ms), text, String(ms));
});

test("ageOf: only a finite, non-negative number not more than 60 s ahead of now", () => {
  assert.equal(ageOf(pane(NOW - 5000), NOW), 5000, "normal");
  assert.equal(ageOf(pane(NOW + 59_000), NOW), 0, "59 s ahead: clock slack, age 0");
  assert.equal(ageOf(pane(NOW + 60_000), NOW), 0, "exactly 60 s ahead is still slack");
  assert.equal(ageOf(pane(NOW + 61_000), NOW), undefined, "61 s ahead");
  assert.equal(ageOf(pane(0), NOW), NOW, "0 is a valid time");
  for (const bad of [undefined, "5", NaN, Infinity, -Infinity, -1, null, {}, [5], true]) assert.equal(ageOf(pane(bad), NOW), undefined, String(bad));
});

const side = readFileSync(new URL("./Sidebar.tsx", import.meta.url), "utf8");
const shell = readFileSync(new URL("./Shell.tsx", import.meta.url), "utf8");
test("wiring: Shell passes the ticking server time to the sidebar (My team words: \"Working for 12 min\")", () => {
  assert.match(side, /\bnow: number;/);
  assert.match(shell, /useNow\(30_000\)/);
  assert.match(shell, /navSession: navName, now,/);
});
