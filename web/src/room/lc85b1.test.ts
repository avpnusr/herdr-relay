// [lc85 B1] the Working now card, the shared progress block, the activity numbers in the drawer and the one-row team header. ProgressBlock is rendered as a vnode tree; the rest are source pins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { blockOf, colorLiterals, stripComments } from "../colortest.ts";

registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { ProgressBlock } = await import("./ProgressBlock.tsx");

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
interface El { type: string; props: Record<string, unknown> }
function render(node: unknown, out: { els: El[]; text: string[] } = { els: [], text: [] }): { els: El[]; text: string[] } {
  if (Array.isArray(node)) for (const n of node) render(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text.push(String(node));
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: unknown; props: Record<string, unknown> };
    if (typeof type === "function") render(type(props), out);
    else { out.els.push({ type: String(type), props }); render(props.children, out); }
  }
  return out;
}
const byClass = (els: El[], c: string): El[] => els.filter((e) => String(e.props.class ?? "").split(" ").includes(c));
const view = { label: "End-to-end tests", reported: "reported 2 min ago", old: false };
const stages = [{ name: "Build", state: "ok" }, { name: "Unit tests", state: "fail" }, { name: "End-to-end", state: "now" }, { name: "Report", state: "todo" }] as const;

test("ProgressBlock: stages with a state word each, one live dot, counts, next step and who reported", () => {
  const s = render(ProgressBlock({ progress: { ...view, done: 222, total: 400, failed: 14, stages: [...stages], next: "Report", by: "lead" }, leadName: "Milo", testId: "card-progress" }));
  assert.equal(s.els[0]!.props["data-testid"], "card-progress");
  assert.equal(byClass(s.els, "r-stage").length, 4);
  for (const word of ["done", "failed", "now", "to do"]) assert.ok(s.text.includes(word), word);
  assert.equal(byClass(s.els, "r-stage-live").length, 1);
  assert.equal(byClass(s.els, "sr-only").length, 3, "failed is a visible word, never colour alone");
  const bar = s.els.find((e) => e.type === "progress")!;
  assert.deepEqual([bar.props.max, bar.props.value, bar.props["aria-label"]], [400, 222, "222 of 400, 14 failed"]);
  for (const t of ["End-to-end tests", "222 of 400, 14 failed", "Report", "reported 2 min ago · reported by Milo"]) assert.ok(s.text.includes(t), t);
  for (const e of s.els) assert.ok(!("style" in e.props) && !("dangerouslySetInnerHTML" in e.props));
});

test("ProgressBlock: no counts = no bar and no numbers; an old report has no live dot; agent text is isolated", () => {
  const s = render(ProgressBlock({ progress: { label: "Implementing", reported: "last reported 20 min ago", old: true, stages: [{ name: "Build", state: "now" }] }, leadName: "Milo", testId: "x" }));
  assert.equal(s.els.some((e) => e.type === "progress"), false);
  assert.equal(byClass(s.els, "r-stage-live").length, 0);
  assert.match(String(s.els[0]!.props.class), /\bis-old\b/);
  assert.ok(!s.text.join("|").includes("undefined"));
  for (const c of ["r-progress-l", "r-stage-nm"]) assert.equal(byClass(s.els, c)[0]!.props.dir, "auto", c);
  assert.equal(render(ProgressBlock({ progress: view, leadName: "Milo", testId: "x" })).els.some((e) => e.props.role === "list"), false, "no stages, no list");
});

test("RosterCard: one quiet 'last seen' line instead of bars and counters; the report is the shared block; the lead's message is a quote", () => {
  const card = read("RosterCard.tsx");
  assert.doesNotMatch(card, /card-activity|r-abars|cardActivity/);
  assert.match(card, /const seen = lastSeen\(activity, now\);/);
  assert.match(card, /<span class="r-act">\{working && <span class="r-act-st">\{status\}<\/span>\}\{seen !== undefined && <small data-testid="card-lastseen" dir="auto">\{seen\}<\/small>\}<\/span>/);
  assert.match(card, /<ProgressBlock progress=\{progress\} leadName=\{leadName\} testId="card-progress" id=\{`r-pr-\$\{card\.paneId\}`\} \/>/);
  assert.match(card, /\.\.\.\(brief\?\.src !== undefined \? \{ quote: brief\.title \} : \{\}\)/);
});

test("the activity numbers moved to the Activity tab, with their ids", () => {
  const stats = read("ActivityStats.tsx");
  for (const id of ["card-activity-bars", "card-activity-summary", "card-activity-count", "card-activity-day", "card-activity-since"]) assert.ok(stats.includes(`data-testid="${id}"`), id);
  assert.match(stats, /useSignal\(activities\)/);
  assert.match(stats, /cardActivity\(activityOf\(session, pane\), now\)/);
  assert.match(read("ActivityTab.tsx"), /<div class="r-ag" ref=\{root\}>\s*<ActivityStats session=\{session\} pane=\{card\.paneId\} now=\{now\} \/>/);
});

test("drawer Overview: the same report block, and the exact date and time of the assignment", () => {
  const tab = read("OverviewTab.tsx");
  assert.match(tab, /progressView\(progressOf\(assigns, card\.role, card\.cs\.task\?\.task\), now, card\.state === "working"\)/);
  assert.match(tab, /<ProgressBlock progress=\{progress\} leadName=\{leadName\} testId="drawer-progress" \/>/);
  assert.match(tab, /data-testid="drawer-task-at">\{`Assigned \$\{new Date\(current\.at\)\.toLocaleString\(\)\}`\}/);
});

test("Roster: a report is live only while the agent works; one working card gets its own layout; heading, filters and pill are one head", () => {
  const roster = read("Roster.tsx");
  assert.match(roster, /progressView\(progressOf\(queue\?\.assignments, c\.role, c\.cs\.task\?\.task\), now, c\.state === "working"\)/);
  assert.match(roster, /class=\{`r-now-body\$\{working\.length > 2 \? " is-many" : ""\}\$\{working\.length === 1 \? " is-one" : ""\}`\}/);
  assert.match(roster, /<div class="r-teamhead">\s*<div class="r-sec">[\s\S]*r-updates-slot[\s\S]*<FilterChips [^>]*\/>\s*<\/div>/);
});

test("CSS: one card is wide from 720 px; the team head is one row where it fits (1181 px) with a reserved place for the pill; phone cards are not stretched", () => {
  const css = stripComments(read("room-team.css"));
  assert.deepEqual(colorLiterals(css), []);
  const media = (q: string): string => [...css.matchAll(new RegExp(`@media \\(${q}\\) \\{([\\s\\S]*?)\\n\\}`, "g"))].map((m) => m[1]!).join("\n");
  const wide = media("min-width: 720px");
  assert.match(wide, /\.r-now-body\.is-one \.r-card\s*{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)/);
  assert.match(wide, /\.r-now-body\.is-one \.r-card \.r-task, \.r-now-body\.is-one \.r-card > \.r-act\s*{[^}]*grid-column:\s*2/);
  assert.match(wide, /\.r-now-body\.is-one \.r-card > \.r-av\s*{[^}]*grid-row:\s*1 \/ span 3/);
  assert.match(media("min-width: 1181px"), /\.r-teamhead\s*{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\) 13rem/);
  assert.match(media("max-width: 719px"), /\.r-now-grid\s*{[^}]*grid-auto-rows:\s*auto/);
  assert.equal(blockOf(css, ".r-stage-live").get("background"), "var(--accent)");
});

test("[lc85 b3] a card that needs you says why even without a task; it is a roster tile now, no short working card [lc90]", () => {
  const card = read("RosterCard.tsx");
  assert.match(card, /const label = line\.label;/, "'Needs your approval' is never blanked: the chip does not say why");
  assert.doesNotMatch(card + stripComments(read("room-team.css")), /is-bare/);
});
