// Source pins of the ONE shell with a page slot [lc63 T1a-3]: the room is a page body inside .shell/.work, not a second tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cssFile } from "./csssource.ts";
import { roomCssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const shell = read("Shell.tsx");
const page = read("room/RoomPage.tsx");

test("Shell: the room is the page slot of .work (no tab strip for it); Sidebar, top bar, banners, inert and dialogs are shared", () => {
  assert.match(shell, /resolved\.kind === "room" \? <RoomPage\b/);
  const slot = shell.indexOf("resolved.kind === \"room\" ? <RoomPage");
  assert.ok(shell.indexOf("<Sidebar") < shell.indexOf('<div class="work">') && shell.indexOf('<div class="work">') < slot, "Sidebar, then .work, then the slot");
  assert.match(shell, /<div class=\{`shell\$\{rail \? " is-rail" : ""\}`\} data-testid="shell" inert=\{open \|\| cmd \? true : undefined\}>/); // the collapsed rail is a class [lc67 T4b]
  assert.equal((shell.match(/<Sidebar\b/g) ?? []).length, 1);
  assert.equal((shell.match(/<TopBar\b/g) ?? []).length, 1);
  assert.doesNotMatch(shell, /StatusBar/, "no status bar [lc67 T5]");
});

test("Shell: one queue loop for a running or disconnected selected session (the Ideas rule); the room and the queue page only read", () => {
  assert.match(shell, /useEffect\(\(\) => \(ideaSession === undefined \? undefined : startQueue\(ideaSession\)\), \[ideaSession\]\)/);
  for (const f of ["room/RoomPage.tsx", "room/PhoneNav.tsx", "Sidebar.tsx"]) assert.doesNotMatch(read(f).replace(/\/\/.*$/gm, ""), /\bstartQueue\b/, f);
});

test("Shell: focus returns from the settings panel to the drawer toggle on a phone (the bar has no Settings), to the entry button elsewhere", () => {
  assert.match(shell, /matchMedia\(PHONE_QUERY\)\.matches \? '\[data-testid="drawer-toggle"\]' : '\[data-testid="settings-open"\]'/);
  assert.doesNotMatch(shell, /room-pnav-settings/);
});

test("Shell: ONE PhoneNav on every route except the tab routes; there the TabStrip's own toggle is the only drawer toggle", () => {
  assert.equal((shell.match(/<PhoneNav\b/g) ?? []).length, 1);
  assert.match(shell, /const phoneNav = resolved\.kind !== "view";/);
  assert.match(shell, /\{phoneNav && <PhoneNav session=\{ideaSession\} current=\{phoneCurrent\} drawerOpen=\{drawer\} onMenu=\{\(\) => setDrawer\(!drawer\)\} \/>\}/);
  const strip = read("TabStrip.tsx");
  assert.match(strip, /<button type="button" class="drawer-toggle" data-testid="drawer-toggle"/);
  assert.match(read("TerminalsPage.tsx"), /<TabStrip\b/);
  assert.doesNotMatch(shell, /<TabStrip\b/, "the tab strip is part of the terminals page only");
  assert.equal((read("room/PhoneNav.tsx").match(/data-testid="drawer-toggle"/g) ?? []).length, 1);
  assert.ok(shell.indexOf("<PhoneNav") > shell.indexOf("<TopBar"), "the bar comes last in the tab order, below the scrim in z");
});

test("the bar's current item: one source: phoneCurrentOf(sel) (Team, Chat, Ideas; none elsewhere)", () => {
  assert.match(shell, /const phoneCurrent = phoneCurrentOf\(sel\);/);
});

test("CSS: the fixed bar sits BELOW the page, not over it (a phone only): .work is lifted by the bar's height [lc67 T5: no status bar any more]", () => {
  assert.match(cssFile("chrome.css"), /@media \(max-width: 719px\) \{[\s\S]*\.shell:has\(> \.r-pnav\) \.work \{[^}]*padding-bottom: calc\(56px \+ env\(safe-area-inset-bottom\)\);/);
  assert.match(shell, /<div class="work">/);
  assert.doesNotMatch(cssFile("chrome.css"), /has-pnav/);
});

test("RoomPage: the body only (skip link, header, states, strips, phone sheet and bar); no sidebar, no banner, no own breakpoint number", () => {
  assert.doesNotMatch(page, /RoomSidebar|room-banner|r-banner|showBanner|\b820\b|\b719\b/);
  assert.match(page, /useMedia\(PHONE_QUERY\)/);
  assert.match(page, /import \{ PHONE_QUERY \} from "\.\.\/breakpoint\.ts";/);
  assert.equal((page.match(/class="r-skip"/g) ?? []).length, 1, "one skip link in the room body");
  assert.match(page, /<div class="room r-page" data-testid="room-page">/);
});

test("one skip link per route: only the room body has one; the terminals, Ideas and Timeline pages have none", () => {
  for (const f of ["Shell.tsx", "Sidebar.tsx", "TabStrip.tsx", "MainArea.tsx", "main.tsx"]) assert.doesNotMatch(read(f), /r-skip|Skip to/, f);
});

test("the room's phone rules follow the one breakpoint (719 like the drawer); the nav is a column item of the page and sits below the drawer scrim", () => {
  const css = roomCssSource();
  assert.doesNotMatch(css, /max-width:\s*820px/);
  assert.match(cssFile("chrome.css"), /\.drawer-scrim\.open \{[^}]*z-index: 19/);
  assert.match(css, /\.r-pnav \{[^}]*z-index: 18/);
});

test("RoomSidebar.tsx is gone; the Sidebar renders the navigation for the room too", () => {
  assert.throws(() => read("room/RoomSidebar.tsx"));
  assert.match(read("Sidebar.tsx"), /<SidebarNav\b/);
});

test("[lc63 T1a-5] TerminalsPage = tab strip + main area (tab routes only); Ideas, Queue and Timeline have no tab strip; TabStrip has no chips and no room prop", () => {
  const tp = read("TerminalsPage.tsx");
  assert.match(tp, /<TabStrip\b[^>]*\/>\s*<MainArea\b/);
  assert.match(shell, /view \? <TerminalsPage\b/);
  assert.doesNotMatch(shell, /<MainArea\b|tabRows|roomBack/);
  const strip = read("TabStrip.tsx");
  assert.doesNotMatch(strip, /ideas-chip|queue-chip|back-to-room|ideasHref|queueHref|roomHref|\bideas\?:|\bqueue\?:|\broom\?:/);
  assert.match(strip, /<button type="button" class="drawer-toggle" data-testid="drawer-toggle"/);
  for (const f of ["IdeasView.tsx", "TimelineView.tsx"]) assert.doesNotMatch(read(f), /TabStrip/, f);
  assert.throws(() => read("room/roomback.ts"));
});

test("[lc63 T1a-5] Shell.tsx stays one readable file (the empty page moved out with the tab strip); the size is only a smell alarm, 320 leaves room for the push-tap and room wiring", () => {
  assert.ok(shell.split("\n").length <= 320, `Shell.tsx has ${shell.split("\n").length} lines`);
  assert.match(shell, /resolved\.kind === "empty" \? <EmptyPage\b/);
  assert.match(read("EmptyPage.tsx"), /data-testid="empty-state"/);
});
