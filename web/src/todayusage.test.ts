// "Today by session" in the Quota tab [lc50 T6]: source pins (the repo has no preact render helper), the sentences, the CSS block. The logic lives in usagetoday.ts (own tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "./colortest.ts";

const tab = readFileSync(new URL("TodayUsage.tsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("SettingsPanel.tsx", import.meta.url), "utf8");
const rawCss = readFileSync(new URL("app.css", import.meta.url), "utf8");

test("no inline style, no confirm(), no raw HTML injection: every session name is a text node", () => {
  assert.doesNotMatch(tab, /\sstyle=/);
  assert.doesNotMatch(tab, /confirm\(/);
  assert.doesNotMatch(tab, /dangerouslySetInnerHTML|innerHTML/);
  assert.match(tab, /<span class="today-label">\{r\.label\}<\/span>/, "the herdr session names are rendered as a text child");
});

test("the test ids exist", () => {
  for (const id of ["today-usage", "today-row", "today-status"]) assert.match(tab, new RegExp(`data-testid="${id}"`), id);
});

test("the loop starts on mount and its disposer runs on unmount; the live signals are read in render", () => {
  assert.match(tab, /useEffect\(\(\) => startDay\(\), \[\]\)/);
  for (const s of ["daySnapshot", "dayState"]) assert.match(tab, new RegExp(`useSignal\\(${s}\\)`), s);
  assert.match(tab, /shares\(snap\.day\)/);
});

test("the exact sentences", () => {
  assert.match(tab, />Estimated cost at API prices, all providers, since midnight; not a bill</);
  assert.match(tab, /"No usage yet today"/);
  assert.match(tab, /"Loading"/);
  assert.match(tab, /"No answer: the server is busy, or older than this app \(restart it\)"/);
  assert.doesNotMatch(tab, /Not available/, "a timeout is not proof of skew");
  assert.match(tab, /incomplete/);
});

test("the total is dollars with two decimals (usd2), each row has a percent and a neutral progress bar with a label", () => {
  assert.match(tab, /`\$\$\{usd2\(snap\.day\.totalUsd\)\}`/);
  assert.match(tab, /\{r\.percent\} %/);
  assert.match(tab, /<progress class="usage-progress today-progress" max=\{100\} value=\{r\.percent\} aria-label=\{`\$\{r\.label\}: \$\{r\.percent\} %`\} \/>/);
  assert.doesNotMatch(tab, /level-/, "a share is not a level: no level class");
});

test("the status line is a polite live region", () => {
  assert.match(tab, /<p class="usage-small" data-testid="today-status" role="status">/);
});

test("SettingsPanel: the today row sits in the usage section right after the generated Quotas row (the Monthly limits row follows it, lc55)", () => {
  assert.match(panel, /import \{ TodayUsageControl \} from "\.\/TodayUsage\.tsx"/);
  assert.match(panel, /id: "usage", title: "Usage", rows: \[\{ id: "meters", title: "Quotas", Control: MetersControl \}, \{ id: "today", title: "Today by session", Control: TodayUsageControl \}, \{ id: "budgets", title: "Monthly limits", Control: BudgetLimitsControl \}\] \}/);
  assert.equal((panel.match(/id: "today"/g) ?? []).length, 1);
});

const start = rawCss.indexOf("/* today usage");
const end = rawCss.indexOf("/* end today usage */");
const block = stripComments(rawCss.slice(start, end));
test("today CSS: its own block of .today-* rules, tokens only, the neutral bar colour, rows wrap (no overflow at 390 px)", () => {
  assert.ok(start > 0 && end > start);
  for (const m of block.matchAll(/(?:^|})\s*([^{}]+){([^}]*)}/g)) {
    for (const part of m[1]!.split(",")) assert.match(part.trim(), /^\.today(?:-|$)/, part);
    assert.deepEqual(colorLiterals(m[2]!), [], m[1]);
  }
  assert.match(block, /\.today-progress\s*{[^}]*--lv:\s*var\(--accent\)/);
  assert.match(block, /\.today-label\s*{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(block, /\.today-label\s*{[^}]*min-width:\s*0/);
  assert.match(block, /\.today-pct\s*{[^}]*flex:\s*none/, "the percent never shrinks away");
  assert.match(block, /\.today-other \.today-label\s*{[^}]*color:\s*var\(--muted\)/);
});
