// The Diagnostics tab [lc49 T8]: source pins (the repo has no preact render helper), the sentences, the CSS block. The logic lives in diagverdict.ts / diag.ts (own tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "./colortest.ts";
import { cssSource } from "./csssource.ts";

const tab = readFileSync(new URL("DiagnosticsTab.tsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("SettingsPanel.tsx", import.meta.url), "utf8");
const rawCss = cssSource();

test("no inline style, no confirm(), no raw HTML injection: every server value is a text node", () => {
  assert.doesNotMatch(tab, /\sstyle=/);
  assert.doesNotMatch(tab, /confirm\(/);
  assert.doesNotMatch(tab, /dangerouslySetInnerHTML|innerHTML/);
});

test("the test ids exist", () => {
  for (const id of ["diag-verdict", "diag-disk", "diag-versions", "diag-refresh", "diag-status"]) assert.match(tab, new RegExp(`"${id}"`), id);
  assert.match(tab, /d\?\.disks\.map\(\(k\) => <Row key=\{k\.id\}[^>]*testId="diag-disk" \/>\)/, "one diag-disk row per disk");
});

test("the loop starts on mount and its disposer runs on unmount", () => {
  assert.match(tab, /useEffect\(\(\) => startDiag\(\), \[\]\)/);
});

test("the age text comes from diag.ts ageText (not formatAsOf, which prints 0m for 45 to 59 s)", () => {
  assert.match(tab, /Updated <Ago at=\{snap\.at\} text=\{ageText\(now, snap\.at\)\} \/>/);
  assert.doesNotMatch(tab, /formatAsOf/);
});

test("the version summary sentences, exactly", () => {
  assert.match(tab, /restart: "A newer release is deployed but not running yet, restart needed"/); // [lc109]
  assert.match(tab, /<Row label="Deployed" value=\{versions\.checkout \?\? NA\} \/>/);
  assert.doesNotMatch(tab, /checked out|Checkout"/i);
  assert.match(tab, /rebuild: "The web build is not from the running code, rebuild and restart"/);
  assert.match(tab, /reload: "Reload this app"/);
  assert.match(tab, /unreadable: "Version could not be read"/);
  assert.match(tab, /same: "Everything is the same version"/);
  assert.match(tab, /No answer: the server is probably older than this app, restart it/);
});

test("browserCommit: one tiny exported function, typeof-guarded, null -> undefined", () => {
  assert.match(tab, /export function browserCommit\(\): string \| undefined \{\s*return typeof __BUILD_COMMIT__ === "undefined" \|\| __BUILD_COMMIT__ === null \? undefined : __BUILD_COMMIT__;\s*\}/);
  assert.equal((tab.match(/__BUILD_COMMIT__/g) ?? []).length, 3, "the constant is read only inside browserCommit");
  assert.match(tab, /browser: browserCommit\(\)/);
});

test("the verdict word and reasons are shown next to the dot (colour is never the only signal); the dot is decoration", () => {
  assert.match(tab, /<span class="diag-dot" aria-hidden="true" \/>/);
  assert.match(tab, /LEVEL_TEXT\[v\.level\]/);
  assert.match(tab, /v\.reasons\.map/);
});

test("Refresh: a real button, disabled while waiting, tap-size through the CSS", () => {
  assert.match(tab, /<button type="button" class="diag-refresh" data-testid="diag-refresh" disabled=\{state === "waiting"\}/);
});

test("the live signals are read in render and the clock ticks every 5 s (so 'Reading is old' appears); no Date.now", () => {
  for (const s of ["diagSnapshot", "diagState", "connection", "sessions", "usage"]) assert.match(tab, new RegExp(`useSignal\\(${s}\\)`), s);
  assert.match(tab, /useNow\(5_000\)/);
  assert.match(tab, /nowMs\(\)/);
  assert.doesNotMatch(tab, /Date\.now/);
});

test("SettingsPanel: ONE diagnostics section with the status row", () => {
  assert.match(panel, /import \{ DiagnosticsTab \} from "\.\/DiagnosticsTab\.tsx"/);
  assert.match(panel, /\{ id: "diagnostics", title: "System health", rows: \[\{ id: "status", title: "Status", Control: DiagnosticsTab \}\] \}/);
  assert.equal((panel.match(/id: "diagnostics"/g) ?? []).length, 1);
});

const start = rawCss.indexOf("/* diagnostics tab");
const block = stripComments(rawCss.slice(start, rawCss.indexOf("/* end diagnostics tab */")));
test("diagnostics CSS: its own block of .diag-* rules, tokens only (colour per level from palette tokens), Refresh is tap-size, rows wrap", () => {
  assert.ok(start > 0 && rawCss.indexOf("/* end diagnostics tab */") > start);
  for (const m of block.matchAll(/(?:^|})\s*([^{}]+){([^}]*)}/g)) {
    for (const part of m[1]!.split(",")) assert.match(part.trim(), /^\.diag(?:-|$)/, part);
    assert.deepEqual(colorLiterals(m[2]!), [], m[1]);
  }
  assert.match(block, /\.diag-refresh\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(block, /\.diag-row\s*{[^}]*flex-wrap:\s*wrap/);
  for (const [lv, tok] of [["ready", "--st-done"], ["busy", "--st-wait"], ["notready", "--danger"], ["unknown", "--muted"]]) {
    assert.match(block, new RegExp(`\\.diag-verdict\\[data-level="${lv}"\\] \\.diag-dot\\s*{[^}]*background:\\s*var\\(${tok}\\)`), lv);
  }
  assert.match(block, /overflow-wrap:\s*anywhere/);
});

test("[lc54] the flagged container projects block: only with lines, between the verdict and the numbers, rows are text nodes from gitLines", () => {
  for (const id of ["diag-git", "diag-git-row"]) assert.match(tab, new RegExp(`"${id}"`), id);
  assert.match(tab, /git\.length > 0 && \(/);
  assert.match(tab, /<strong>\{g\.name\}<\/strong> \{g\.text\}/);
  const v = tab.indexOf('data-testid="diag-verdict"'), g = tab.indexOf('data-testid="diag-git"'), l = tab.indexOf('<dl class="diag-list">');
  assert.ok(v > 0 && g > v && l > g, "verdict, then the git block, then the numbers");
  const block = stripComments(rawCss.slice(rawCss.indexOf(".diag-git {"), rawCss.indexOf(".diag-list {")));
  assert.match(block, /border: 1px solid var\(--danger\)/, "the colour of the notready dot, no new token");
  assert.deepEqual(colorLiterals(block), []);
});

test("[lc76 3c] a problem row links to the known agent or terminals, and closes the panel before navigating", () => {
  assert.match(tab, /import \{[^}]*terminalsHref[^}]*\} from "\.\/route\.ts"/);
  assert.match(tab, /import \{[^}]*goToAgent[^}]*\} from "\.\/room\/openagent\.ts"/);
  assert.match(tab, /closePanelThen/);
  assert.match(tab, /data-testid="diag-routes"/);
  assert.match(tab, /data-testid="diag-route"/);
  assert.match(tab, /p\.status[^;]*"blocked"/);
  assert.match(tab, /terminalsHref\(g\.name\)/);
  assert.match(tab, /terminalsHref\(s\.name\)/);
  assert.match(tab, /<a class="link diag-link"/);
  assert.match(tab, /e\.preventDefault\(\)/);
  const start = rawCss.indexOf("/* diagnostics tab");
  const block = stripComments(rawCss.slice(start, rawCss.indexOf("/* end diagnostics tab */")));
  assert.match(block, /\.diag-routes\s*{/);
  assert.match(block, /\.diag-link\s*{[^}]*min-height:\s*var\(--tap\)/);
});

test("[lc76 fx5] a flagged container project's Open terminals link is rendered only while that session is running", () => {
  assert.match(tab, /\{sess\.some\(\(s\) => s\.name === g\.name && s\.state === "running"\) && <DiagLink href=\{terminalsHref\(g\.name\)\}>Open terminals<\/DiagLink>\}/);
});
