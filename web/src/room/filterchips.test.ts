// lc67 D7: source pins of the filter chips, the sections and the stable-layout hook (no render library in the repo: these read the sources; the words and the order logic are tested in layoutview.test.ts / roomlayout.test.ts / layoutstate.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockOf, colorLiterals, stripComments } from "../colortest.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const chips = read("FilterChips.tsx");
const roster = read("Roster.tsx");
const hook = read("useStableLayout.ts");
const css = stripComments(read("room-team.css")).replace(/\n[ \t]+/g, "\n");

test("FilterChips: a toggle button per visible filter, aria-pressed, test id per key, label and the real count, text nodes only", () => {
  assert.match(chips, /visibleFilters\(counts\)\.map\(\(k\) =>/);
  assert.match(chips, /<button key=\{k\} type="button" class="r-fchip" data-testid=\{`room-filter-\$\{k\}`\} aria-pressed=\{selected === k\}/);
  assert.match(chips, /\{FILTER_LABEL\[k\]\} <b>\{counts\[k\]\}<\/b>/);
  assert.match(chips, /role="group" aria-label="Filter the team"/);
  assert.doesNotMatch(chips, /\sstyle=|innerHTML/);
});
test("Roster: chips over the real counts, the selection is state (not persisted), a gone chip falls back to All, a session switch resets it", () => {
  assert.match(roster, /<FilterChips counts=\{countsOf\(cards\)\} selected=\{filter\} onSelect=\{setPicked\} \/>/);
  assert.match(roster, /useState<FilterKey>\("all"\)/);
  assert.match(roster, /effectiveFilter\(picked, cards\)/);
  assert.match(roster, /useEffect\(\(\) => setPicked\("all"\), \[session\]\)/);
  assert.doesNotMatch(roster, /localStorage|sessionStorage/);
  assert.match(roster, /data-testid="room-filter-empty"/, "a filter with nobody says so");
});
test("Roster: Working now only when it has cards, Everyone else only when it has cards; the pill only with pending changes, role=status, its button applies now", () => {
  assert.match(roster, /\{working\.length > 0 && \(\s*<section class="r-now" data-testid="room-now"/);
  assert.match(roster, /\{working\.length \+ rest\.length > 0 && \(\s*<section class="r-rest"/, "[lc76] the heading row carries Show models and Grid | List, also while everybody works");
  assert.match(roster, /\{rest\.length > 0 && \(\s*<div class=\{`r-roster/);
  assert.match(roster, /\{pending > 0 && <div class="r-updates" role="status" data-testid="room-updates"><button type="button" onClick=\{applyNow\}>/);
  assert.match(roster, /<h3 class="r-subsec" id="room-now-h">Working now<\/h3>/);
  assert.match(roster, /<h3 class="r-subsec" id="room-rest-h">Team roster<\/h3>/);
  assert.equal(roster.match(/<RosterCard /g)?.length, 1, "one render site: the same card is never in both sections");
  assert.doesNotMatch(roster, /\sstyle=|innerHTML/);
});
test("Roster: the hold is the drawer; the zone around heading, pill, chips and grid is the freeze zone", () => {
  assert.match(roster, /const hold = openId !== undefined;/);
  assert.match(roster, /useStableLayout\(\{ cards, filter, scope: session, hold, zoneRef: zone \}\)/);
  assert.match(roster, /<div class="r-zone" ref=\{zone\}>/);
});
test("useStableLayout: pointer and focus freeze the grid, the 1 s tick runs only while something waits and the tab is visible, both are cleaned up", () => {
  assert.match(hook, /return bindInside\(el, \(v\) => \{/, "the four events and their cleanup are inside.ts (inside.test.ts)");
  assert.match(hook, /frozen = inside\.current \|\| hold;/);
  assert.match(hook, /stepLayout\(state\.current, computed, \{ frozen, now: t \}\)/);
  assert.match(hook, /const ticking = shouldTick\(pending, frozen, hidden\);/, "no tick while frozen [lc67 FX4 N3]");
  assert.match(hook, /if \(!ticking\) return;/);
  assert.match(hook, /\}, \[ticking\]\);/);
  assert.match(hook, /pending: pillCount\(pending, frozen\)/, "the pill only while frozen [lc67 FX4 N2]");
  assert.match(hook, /inside\.current = v;\s*setTick\(\(n\) => n \+ 1\);/, "entering re-renders too: the freeze and the pill show at once");
  assert.match(hook, /setInterval\(\(\) => setTick\(\(n\) => n \+ 1\), TICK_MS\)/);
  assert.match(hook, /return \(\) => clearInterval\(id\)/);
  assert.match(hook, /const TICK_MS = 1000;/);
  assert.match(hook, /visibilitychange/);
  assert.match(hook, /lastFilter\.current !== filter/, "a filter change applies at once");
  assert.match(hook, /const SETTLE_MS = 2000;/);
  assert.match(hook, /lastScope\.current !== scope/, "a session switch starts a new settle period");
  assert.match(hook, /t < settleUntil\.current/, "the first moments apply at once: loading data is not an update");
  assert.match(hook, /applyLayout\(state\.current, computedRef\.current, nowMs\(\)\)/, "the pill applies the CURRENT computation");
  assert.match(hook, /displayOrder\(state\.current\.shown, computed\.cards\)/, "the card content is the live card");
});
test("RosterCard is memoised by content (class + shouldComponentUpdate), the page passes stable callbacks and no preact/compat is used", () => {
  const card = read("RosterCard.tsx");
  assert.match(card, /export class RosterCard extends Component<Props>/);
  assert.match(card, /shouldComponentUpdate\(next: Props\): boolean \{ return !sameRoster\(this\.props, next\); \}/);
  assert.match(card, /const sameRoster = [^;]*sameCardProps\([^;]*a\.showModels === b\.showModels[^;]*a\.facts/);
  assert.doesNotMatch(card + roster + hook, /preact\/compat/);
  const page = read("RoomPage.tsx");
  assert.match(page, /const messageCard = useCallback\(/);
  assert.match(page, /const closeDrawer = useCallback\(/);
  assert.match(page, /onOpen=\{openFromRoster\} onMessage=\{messageCard\} openId=\{open\} \/>/);
  assert.match(page, /<AgentDrawer [^>]*onClose=\{closeDrawer\} \/>/);
});
test("room-team.css: the chips are tokens, 44 px and a two-row grid on a phone, the pressed state beats the shared accent fill AND the shared hover", () => {
  assert.equal(blockOf(css, '.r-fchip[aria-pressed="true"]').get("background"), "var(--fg)");
  assert.match(css, /@media \(hover: hover\)\s*{[^@]*\.r-fchip:hover:not\(:disabled\)[^}]*}\s*\.r-fchip\[aria-pressed="true"\]:hover:not\(:disabled\)\s*{[^}]*background:\s*var\(--fg\)/, "the shared hover would otherwise blank the selected chip");
  assert.doesNotMatch(css.slice(css.indexOf("@media (max-width: 719px) {\n.r-filters")), /\.r-filters\s*{[^}]*overflow-x/, "[lc85] nothing scrolls sideways on a phone");
  assert.match(css, /\.r-fchip\s*{\s*flex:\s*none;\s*min-height:\s*2\.75rem;/);
  assert.match(css, /\.r-updates button\s*{\s*min-height:\s*2\.75rem;/);
  assert.match(css, /\.r-now-grid\s*{[^}]*repeat\(auto-fit, minmax\(min\(18\.75rem, 100%\), 1fr\)\)/, "[lc76 p1] no empty columns at 2560");
  assert.match(css, /\.r-now-grid\s*{[^}]*grid-auto-rows:\s*1fr/, "equal cards [lc76]");
  assert.match(css, /\n\.r-card-nm\s*{[^}]*flex-direction:\s*column/, "[lc76 p1] name over role on every card");
  assert.match(css, /\.r-now-aside\s*{/);
  assert.match(css, /\.r-now-grid\s*{\s*grid-template-columns:\s*minmax\(0, 1fr\);/, "one column on a phone");
  assert.doesNotMatch(css, /touch-action|overscroll-behavior/, "the scrollhistory pin owns those");
  assert.deepEqual(colorLiterals(css), []);
});
test("room-team.css: from tablet up the chips stay on one line, scrolling if they must; a narrow desktop gives them their own row [lc85 e1]", () => {
  assert.match(css, /@media \(min-width: 720px\) \{\n\.r-filters \{ flex-wrap: nowrap; overflow-x: auto;/);
  assert.match(css, /@media \(min-width: 1181px\) and \(max-width: 1439px\) \{\n\.r-teamhead \.r-filters \{ grid-area: 2 \/ 1 \/ 3 \/ -1; \}/);
});
