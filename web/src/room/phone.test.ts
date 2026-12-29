import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moreBadge, phoneCurrentOf, phoneNavItems, teamBadge, teamLabel } from "./phonenav.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("phoneNavItems: Home, Team, Chat, Ideas in order, hrefs from the route helpers, one current item; More is the component's own button [lc67 T6, lc130]", () => {
  const items = phoneNavItems("acme", "team");
  assert.deepEqual(items.map((i) => [i.id, i.label]), [["home", "Home"], ["team", "Team"], ["chat", "Chat"], ["ideas", "Ideas"]]);
  assert.deepEqual(items.map((i) => i.href), ["#/", "#/s/acme/room", "#/s/acme/room/messages", "#/s/acme/ideas"]);
  assert.equal(items.filter((i) => i.current === true).map((i) => i.id).join(), "team");
  for (const c of ["chat", "ideas"] as const) assert.equal(phoneNavItems("acme", c).filter((i) => i.current === true).map((i) => i.id).join(), c);
  assert.equal(phoneNavItems("acme", undefined).filter((i) => i.current === true).length, 0, "no current item on the queue, the timeline, the terminals ...");
});

test("[lc130] on Home the bar has Home only (no arbitrary session's Team, Chat or Ideas), and so it does without a session", () => {
  assert.deepEqual(phoneNavItems("acme", "home"), [{ id: "home", label: "Home", href: "#/", current: true }]);
  assert.deepEqual(phoneNavItems(undefined, undefined), [{ id: "home", label: "Home", href: "#/" }]);
  assert.equal(phoneCurrentOf({ home: true }), "home");
});

test("phoneCurrentOf: the room is Team, its messages are Chat, ideas are Ideas, the queue (reached from More) has no item [lc67 T6]", () => {
  assert.equal(phoneCurrentOf({ session: "a", room: true }), "team");
  assert.equal(phoneCurrentOf({ session: "a", room: true, roomMessages: true }), "chat");
  assert.equal(phoneCurrentOf({ session: "a", room: true, roomQueue: true }), undefined);
  assert.equal(phoneCurrentOf({ session: "a", ideas: true }), "ideas");
  assert.equal(phoneCurrentOf({ session: "a", timeline: true }), undefined);
  assert.equal(phoneCurrentOf({}), undefined);
});

test("moreBadge: the queue's open count rides on More, only above zero [lc67 T6]", () => {
  for (const q of [undefined, 0, -1]) assert.equal(moreBadge(q), undefined, String(q));
  assert.equal(moreBadge(1), 1);
  assert.equal(moreBadge(3), 3);
});

// ---- the CSS and the markup, as source pins ----
const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, (m) => (m.includes("the phone layout") ? m : ""));
const at = css.indexOf("/* the phone layout");
const phone = css.slice(at);
const mediaAt = phone.indexOf("@media (max-width: 719px)");
const outside = phone.slice(0, mediaAt);
const inside = phone.slice(mediaAt);
const rule = (text: string, sel: string): string => text.match(new RegExp(`(?:^|[\\s}])${sel.replace(/[.[\]()]/g, "\\$&")}\\s*{([^}]*)}`))?.[1] ?? "";

test("CSS: the phone block exists, the nav is hidden outside the media query and shown inside it", () => {
  assert.ok(at >= 0 && mediaAt > 0, "block and media query");
  assert.match(rule(outside, ".r-pnav"), /display:\s*none/);
  assert.match(rule(inside, ".r-pnav"), /display:\s*flex/);
  assert.doesNotMatch(css, /\.r-picker/, "the picker is gone: the drawer lists the sessions");
});
test("CSS: the nav is fixed to the bottom, honours the safe area, items are at least 44px (56px as briefed) and share the width", () => {
  const nav = rule(inside, ".r-pnav");
  assert.match(nav, /position:\s*fixed/);
  assert.match(nav, /bottom:\s*0/);
  assert.match(nav, /padding-bottom:\s*env\(safe-area-inset-bottom\)/);
  const item = rule(inside, ".r-pnav-item");
  assert.match(item, /flex:\s*1/);
  const h = item.match(/min-height:\s*(\d+)px/);
  assert.ok(h && Number(h[1]) >= 44, "nav item min-height");
  assert.equal(Number(h![1]), 56);
});
test("CSS: the bar no longer overlays the page [lc67 D4: the phone avatars are in room-team.css: 96 in Working now; the roster tiles are in room-roster.css, lc76]", () => {
  assert.match(rule(inside, ".r-main"), /padding-bottom:\s*var\(--space-5\)/, "the status bar sits above the bar now: no dead 88px");
  const team = read("room-team.css");
  assert.match(team, /@media \(max-width: 719px\)\s*{\s*\.r-card \.r-av\s*{\s*width:\s*96px;\s*height:\s*96px;\s*}/);
  assert.match(rule(inside, ".r-toast"), /bottom:\s*calc\(/, "the toast stays above the nav");
});
test("teamBadge / teamLabel: what needs the owner (open asks + blocked agents, as on the sidebar row) rides on Team, only above zero [lc85]", () => {
  for (const n of [0, -1, Number.NaN]) assert.equal(teamBadge(n), undefined, String(n));
  assert.equal(teamBadge(2), 2);
  assert.equal(teamLabel(1), "Team, 1 waiting for you");
  assert.equal(teamLabel(3), "Team, 3 waiting for you");
});
test("source: PhoneNav shows the Team count as a badge with its aria-label; More keeps the queue count [lc67 p5 T7]", () => {
  const nav = read("PhoneNav.tsx");
  assert.match(nav, /data-testid="room-pnav-team-count"/);
  assert.match(nav, /i\.id === "team" \? teamBadge\(needs\) : undefined/);
  assert.match(nav, /const needs = asks \+ \(row === undefined \? 0 : blockedBadge\(row\)\);/, "[lc85] the sidebar row's number: asks + blocked");
  assert.match(nav, /aria-label=\{count === undefined \? undefined : teamLabel\(count\)\}/);
  assert.match(nav, /useAskCount\(session\)/);
  assert.match(nav, /data-testid="room-pnav-more-count"/);
});
test("source: PhoneNav has the ids, the label and no style attribute; More is the drawer toggle; Settings and the picker are gone", () => {
  const nav = read("PhoneNav.tsx");
  assert.match(nav, /data-testid="room-phone-nav"/);
  assert.match(nav, /aria-label="Main"/);
  assert.match(nav, /data-testid=\{`room-pnav-\$\{i\.id\}`\}/);
  assert.match(nav, /data-testid="room-pnav-more-count"/);
  assert.doesNotMatch(nav, /room-pnav-queue/, "the queue lives in the drawer (nav-queue); its count is on More");
  assert.match(nav, /aria-current=\{i\.current \? "page" : undefined\}/);
  assert.match(nav, /<button type="button" class="r-pnav-item" data-testid="drawer-toggle" aria-expanded=\{drawerOpen\} aria-label=[^\n]*onClick=\{onMenu\}>/);
  assert.match(nav, /<Icon name="more" \/><span>More<\/span>/);
  assert.match(nav, /moreBadge\(queueOpenCount\(q, session\)\)/);
  assert.match(nav, /aria-label=\{badge === undefined \? undefined : `More, \$\{badge\} open in the worker queue`\}/);
  assert.match(nav, /const items = phoneNavItems\(session, current\);/, "no session: Home and More");
  assert.doesNotMatch(nav, /openPanel|onClassic|setUiMode|room-pnav-settings|room-pnav-classic/);
  assert.doesNotMatch(nav, /\sstyle=|innerHTML/);
  assert.throws(() => read("SessionPicker.tsx"), "SessionPicker.tsx is deleted");
  assert.doesNotMatch(read("phonenav.ts"), /pickerNames/);
});
test("CSS: the nav sits below the scrim (18 < 19) so an open drawer is never covered by it [lc63 T1a-3]", () => {
  assert.match(rule(inside, ".r-pnav"), /z-index:\s*18\b/);
});
test("source: RoomPage has neither the nav (the Shell renders one for every route) nor the picker", () => {
  const page = read("RoomPage.tsx");
  assert.doesNotMatch(page, /PhoneNav|SessionPicker/);
});

test("CSS: the queue badge sits on the corner of More's dots, not over them [lc67 T6]", () => {
  const b = rule(inside, ".r-pnav-item .r-bdg");
  assert.match(b, /top:\s*0;/);
  assert.match(b, /left:\s*calc\(50% \+ 8px\);/);
});
