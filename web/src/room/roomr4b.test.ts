// Source pins of the visual pass R4b [lc62]: what can be checked from the files (the look itself is checked with the rig after the build).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
const team = read("room-team.css").replace(/\/\*[\s\S]*?\*\//g, ""); // [lc67 D4] the card's layout
/** The body of the first rule with exactly this selector in `text`. */
const rule = (text: string, sel: string): string => text.match(new RegExp(`(?:^|[\\s}])${sel.replace(/[.[\]()>:*"=,+]/g, "\\$&")}\\s*{([^}]*)}`))?.[1] ?? "";
/** The text of the `@media (max-width: 719px)` block that holds `marker` (the phone rules of that part). */
function phoneBlock(marker: string): string {
  const at = css.indexOf(marker);
  assert.ok(at >= 0, marker);
  const start = css.lastIndexOf("@media (max-width: 719px)", at);
  assert.ok(start >= 0, `a phone block before ${marker}`);
  const open = css.indexOf("{", start);
  let depth = 1, j = open + 1;
  while (j < css.length && depth > 0) { if (css[j] === "{") depth++; else if (css[j] === "}") depth--; j++; }
  return css.slice(open + 1, j - 1);
}

test("gap 5: the focus ring is a solid 3 px blue (no alpha) with a 2 px offset and does not touch the border radius", () => {
  const r = rule(readFileSync(new URL("../base.css", import.meta.url), "utf8"), ":focus-visible"); // global since lc63 T1a-2b
  assert.match(r, /outline:\s*3px solid var\(--accent\)/);
  assert.match(r, /outline-offset:\s*2px/);
  assert.doesNotMatch(r, /rgba|hsla|opacity|border-radius/);
});

test("gaps 1 + 2: up to 719 px the title keeps its row (the header's Terminals link went with lc85, the picker with lc63 T1a-4)", () => {
  assert.match(rule(phoneBlock(".r-hdr h1 { font-size: 1.5rem"), ".r-hdr h1"), /flex:\s*0 1 auto/);
});

test("gap 4: the desktop hero is compact: no 292 px floor, a 240 px art column, a 200 px avatar and the 2.5 rem headline clamp", () => {
  const hero = rule(css, ".r-hero");
  assert.doesNotMatch(hero, /min-height/);
  assert.match(hero, /grid-template-columns:\s*240px minmax\(0, 1fr\)/);
  assert.match(rule(css, ".r-hero-art .r-av"), /width:\s*200px;\s*height:\s*200px/);
  assert.match(rule(css, ".r-hero h2"), /font-size:\s*clamp\(1\.75rem, 2\.6vw, 2\.5rem\)/);
});

test("gap 3: on a phone the hero is a compact row: a 48 px avatar beside the who row only, the headline over the full width, the pager inline [lc85]", () => {
  const p = phoneBlock(".r-hero-art .r-av { width: 48px");
  assert.match(rule(p, ".r-hero"), /grid-template-columns:\s*48px minmax\(0, 1fr\)/);
  assert.match(rule(p, ".r-hero-art"), /grid-row:\s*1;\s*grid-column:\s*1/);
  assert.match(rule(p, ".r-hero-art .r-av"), /width:\s*48px;\s*height:\s*48px/);
  assert.match(rule(p, ".r-hero-body"), /display:\s*contents/);
  assert.doesNotMatch(p, /\.r-hero-head \{[^}]*grid-column:\s*2/);
  assert.doesNotMatch(rule(css, ".r-pager"), /position:\s*absolute/, "it covered the status chip at 1024 px");
  assert.match(rule(css, ".r-pager"), /margin-left:\s*auto/);
  const card = read("AttentionCard.tsx");
  const who = card.slice(card.indexOf('class="r-hero-who"'), card.indexOf('class="r-hero-head"'));
  assert.match(who, /room-hero-pager/, "the pager is inside the who row");
  assert.match(card, /class="r-hero-head" aria-live="polite"/);
});

test("gap 4: the composer is ONE row: attach icon, field, counter, round send; the test ids and the hint text stay", () => {
  const c = read("RoomComposer.tsx");
  const bar = c.slice(c.indexOf('class="r-bar"'), c.indexOf("{!inContainer && <span"));
  assert.ok(bar.indexOf("r-attach") < bar.indexOf("<textarea") && bar.indexOf("<textarea") < bar.indexOf("reply-counter") && bar.indexOf("reply-counter") < bar.indexOf("room-hero-send"), "visual order = DOM order");
  assert.match(bar, /<Icon name="paperclip" \/>/);
  assert.match(bar, /<Icon name="send" \/>/);
  assert.match(bar, /title=\{attachNote\(\)\}/, "the limits text is the tooltip");
  assert.match(bar, /<span class="r-visually-hidden">Attach picture<\/span>/);
  assert.match(bar, /<span class="r-visually-hidden">\{v\.sendLabel\}<\/span>/, "the send button keeps its name");
  assert.match(c, /class="r-visually-hidden attach-note" id="attach-note" data-testid="attach-note"/, "the note stays for the screen reader (aria-describedby)");
  assert.match(c, /rows=\{1\}/);
  assert.match(rule(css, ".r-send"), /border-radius:\s*50%/);
  assert.match(rule(css, ".r-send"), /width:\s*44px;\s*height:\s*44px/);
  assert.match(rule(css, ".r-attach"), /width:\s*44px;\s*height:\s*44px/);
  assert.doesNotMatch(rule(css, ".r-reply-text"), /min-height:\s*4\.5lh/);
  assert.doesNotMatch(css, /r-composer-row/);
});

test("gaps 6 + 7 [lc67 D4]: every card sits in its own cell, the positioning box of the Message button; the avatar box is fixed; the container-query layout is gone", () => {
  assert.match(read("RosterCard.tsx"), /<div class="r-cell">\s*<button/);
  assert.match(rule(team, ".r-cell"), /position:\s*relative/);
  assert.doesNotMatch(css + team, /container-type|@container/);
  assert.match(rule(team, ".r-card"), /display:\s*grid/);
  assert.match(rule(team, ".r-card .r-av"), /width:\s*112px;\s*height:\s*112px/);
});

// ---- batch 2 ----
const allCss = ["room.css", "room-team.css"].map(read).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");

test("gap 8: without a current task there is no box at all, on the card and in the drawer's Overview [lc66, lc74]", () => {
  assert.match(read("OverviewTab.tsx"), /\{current !== undefined && \(/);
  assert.doesNotMatch(read("RosterCard.tsx") + read("OverviewTab.tsx") + css, /is-none/);
});

test("gap 10: the closed hero text collapses its paragraph breaks (no dangling … from a blank clamped line); Show all is a 44 px target", () => {
  assert.match(rule(css, ".r-hero-rest"), /white-space:\s*normal/);
  assert.doesNotMatch(rule(css, ".r-hero-rest"), /pre-wrap/);
  assert.match(rule(css, ".r-hero-rest.is-open"), /white-space:\s*pre-wrap/);
  assert.match(rule(css, ".r-hero-ctx .r-link"), /min-height:\s*44px/);
});


test("gap 12: the last-message boxes cut at a whole line (lh), not in the middle of one", () => {
  assert.match(rule(css, ".r-dmsg-text"), /max-height:\s*6lh/);
});

test("gap 13: the briefing's avatar stack (no lead) overlaps [lc67 D5: was .r-calm-stack]", () => {
  assert.match(rule(read("room-brief.css").replace(/\/\*[\s\S]*?\*\//g, ""), ".r-brief-stack .r-av"), /margin-left:\s*calc\(-1 \* var\(--space-2\)\)/);
});

test("gap 15: the empty card is centred and shows avatars; the skeleton has a hero block first", () => {
  assert.match(rule(css, ".r-empty"), /margin:\s*8vh auto 0/);
  assert.match(read("RoomPage.tsx"), /class="r-empty-av" aria-hidden="true"/);
  const s = read("Skeleton.tsx");
  assert.ok(s.indexOf("r-skel-hero") >= 0 && s.indexOf("r-skel-hero") < s.indexOf("[0, 1, 2]"), "hero block first");
  assert.match(rule(css, ".r-skel-hero"), /grid-column:\s*1 \/ -1/);
});

test("gap 16: the faint grey (2.7:1) is never a text colour; the model line uses the muted ink", () => {
  assert.doesNotMatch(allCss, /(?:^|[;{\s])color:\s*var\(--faint\)/);
  assert.match(rule(team, ".r-mdl"), /color:\s*var\(--muted\)/);
});

test("skip link: the first focusable of the page, hidden until focused, moves the focus to <main> without touching the hash route", () => {
  const p = read("RoomPage.tsx");
  const skip = p.indexOf('class="r-skip"');
  assert.ok(skip > 0 && skip < p.indexOf("<main"), "before <main>: the first focusable of the room body");
  assert.match(p, /<a class="r-skip" href="#room-main" onClick=\{\(e\) => \{ e\.preventDefault\(\);/, "a hash href would be read as a route");
  assert.match(p, /<main class="r-main" id="room-main" tabIndex=\{-1\}/);
  const r = rule(css, ".r-skip");
  assert.match(r, /position:\s*fixed/);
  assert.match(r, /top:\s*-\d+px/);
  assert.match(rule(css, ".r-skip:focus"), /top:\s*12px/);
});

test("gap 14: no line under the compact header [lc85]; the queue grid keeps two columns down to 700 px", () => {
  assert.doesNotMatch(rule(css, ".r-hdr"), /border/);
  assert.match(css, /@media \(max-width: 700px\)\s*{\s*\.r-q-grid\s*{\s*grid-template-columns:\s*1fr/);
});

// ---- R4c: found with the rig ----
test("R4c: the phone hero is shorter", () => {
  const p = phoneBlock(".r-hero-art .r-av { width: 48px");
  assert.match(rule(p, ".r-hero-rest"), /-webkit-line-clamp:\s*1/);
  assert.match(rule(p, ".r-hero .r-hero-reply"), /margin:\s*0/, "above the base .r-hero-reply rule that comes later");
  assert.match(rule(css, ".r-hero-head + .r-btn"), /margin-top:\s*10px/);
});

test("the hero names the role in words and hides it when it only repeats the name [lc76]", () => {
  const src = readFileSync(new URL("./AttentionCard.tsx", import.meta.url), "utf8");
  assert.match(src, /const role = roleLine\(card\.label, card\.roleName \?\? card\.role\);/);
  assert.match(src, /<b>\{card\.label\}<\/b>\{role !== undefined && <span>· \{role\}<\/span>\}/);
});
