import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode } from "../../src/shared/protocol.ts";
import { ageOf, ageText, rowAge } from "./age.ts";

const pane = (since: unknown, status: AgentStatus | null = "blocked"): PaneNode => ({ paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/", title: "", ...(status ? { status } : {}), since } as PaneNode);
const NOW = 10_000_000;

test("ageText: the table", () => {
  const rows: [number, string][] = [
    [-1, "now"], [-5_000_000, "now"], [0, "now"], [59_999, "now"], [60_000, "1 min"], [12 * 60_000, "12 min"], [3_599_999, "59 min"],
    [3_600_000, "1 h"], [7_500_000, "2 h 5 min"], [3 * 3_600_000, "3 h"], [25 * 3_600_000 + 60_000, "25 h 1 min"], [NaN, "now"],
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

test("rowAge: blocked, done and working with a valid since; nothing for idle, unknown, a shell or a bad since", () => {
  for (const s of ["blocked", "done", "working"] as AgentStatus[]) assert.equal(rowAge(pane(NOW - 125_000, s), NOW), "2 min", s);
  for (const s of ["idle", "unknown", null] as (AgentStatus | null)[]) assert.equal(rowAge(pane(NOW - 125_000, s), NOW), undefined, String(s)); // null = a shell
  assert.equal(rowAge(pane(undefined), NOW), undefined);
  assert.equal(rowAge(pane(NOW + 61_000), NOW), undefined);
});

const side = readFileSync(new URL("./Sidebar.tsx", import.meta.url), "utf8");
const shell = readFileSync(new URL("./Shell.tsx", import.meta.url), "utf8");
test("wiring: the agent row shows rowAge as a text node outside .row-main; Shell passes the ticking server time", () => {
  assert.match(side, /<\/span>\s*\{age !== undefined && <span class="row-age">\{age\}<\/span>\}/);
  assert.match(side, /const age = rowAge\(r\.pane, p\.now\)/);
  assert.match(side, /\bnow: number;/);
  assert.match(shell, /useNow\(30_000\)/);
  assert.match(shell, /\bnow=\{now\}/);
});
