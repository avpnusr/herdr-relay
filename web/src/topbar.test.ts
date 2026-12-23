// The top bar [lc67 C1-T5]: the session switcher's pure view, and source pins of TopBar / UsageRings / Shell (no render library: UI is pinned as text, like its neighbours).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SessionState, SessionSummary } from "../../src/shared/protocol.ts";
import { switchItems, switchLabel } from "./topbarview.ts";
import { cssFile, cssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const code = (f: string): string => read(f).replace(/\/\/.*$/gm, "");
const s = (name: string, state: SessionState = "running", blocked = 0): SessionSummary => ({ name, state, directory: "/x", counts: { idle: 0, working: 0, blocked, done: 0, unknown: 0 } });

test("switchItems: only sessions that can be opened (running, disconnected), in the sidebar's order, the selected one flagged, hrefs like the sidebar's rows", () => {
  const list = [s("c"), s("a", "stopped"), s("b"), s("d", "disconnected"), s("e", "incompatible")];
  const items = switchItems(list, [], "b");
  assert.deepEqual(items.map((i) => i.name), ["b", "c", "d"], "sortSessions order: running by name, then disconnected");
  assert.deepEqual(items.map((i) => i.current), [true, false, false]);
  assert.equal(items[0]!.href, "#/s/b");
  assert.deepEqual(switchItems(list, ["d", "c"], undefined).map((i) => i.name), ["d", "c", "b"], "the owner's order wins");
  assert.deepEqual(switchItems(list, [], undefined).map((i) => i.current), [false, false, false]);
});

test("switchItems: the dot is the sidebar's (blocked beats working beats running, a disconnected session says so); names are sanitized and encoded in the href", () => {
  const items = switchItems([s("a", "running", 2), s("d", "disconnected"), s("x‮y z")], [], undefined);
  assert.equal(items.find((i) => i.name === "a")!.dot, "blocked");
  assert.equal(items.find((i) => i.name === "d")!.dot, "disconnected");
  const hostile = items.find((i) => i.name.startsWith("x"))!;
  assert.doesNotMatch(hostile.label, /‮/, "no bidi override in a label");
  assert.equal(hostile.href, `#/s/${encodeURIComponent("x‮y z")}`);
});

test("switchLabel: the selected session's name; 'Sessions' while none is selected; a selected session that is not in the list still shows its name", () => {
  const items = switchItems([s("a"), s("b")], [], "b");
  assert.equal(switchLabel(items, "b"), "b");
  assert.equal(switchLabel(items, undefined), "Sessions");
  assert.equal(switchLabel(switchItems([s("a")], [], "gone"), "gone"), "gone");
  assert.equal(switchLabel([], undefined), "Sessions");
});

test("TopBar.tsx: one bar with the session switcher, the command menu's ONE trigger and the usage chips; no page title, no style attribute, no drawer toggle of its own", () => {
  const bar = code("TopBar.tsx");
  assert.match(bar, /data-testid="top-bar"/);
  assert.match(bar, /<UsageRings \/>/);
  assert.match(bar, /useDismiss\(menu, wrap, close\)/, "Escape or an outside press closes the list");
  assert.doesNotMatch(bar, /\bstyle=|dangerouslySetInnerHTML|innerHTML/);
  assert.equal((bar.match(/data-testid="palette-open"/g) ?? []).length, 1, "exactly one trigger (C2-T3; the dialog itself is mounted by the Shell)");
  assert.doesNotMatch(bar, /<h1|<h2/, "pages keep their own heading");
  assert.doesNotMatch(bar, /drawer-toggle/, "every phone route already has exactly one (PhoneNav's Menu, or the tab strip's)");
  assert.match(bar, /aria-expanded=\{menu\}/);
  assert.match(bar, /href=\{i\.href\}/);
  assert.match(bar, /aria-current=\{i\.current \? "true" : undefined\}/);
  assert.doesNotMatch(bar, /<header/, "no second banner landmark: the page has its own header");
});

test("Shell.tsx: no StatusBar, one TopBar as the FIRST child of .work (above the banners and the page), inside .shell so the open settings panel makes it inert; the drawer toggle stays unique", () => {
  const shell = code("Shell.tsx");
  assert.doesNotMatch(shell, /StatusBar|statusBarText/);
  assert.equal((shell.match(/<TopBar\b/g) ?? []).length, 1);
  assert.ok(shell.indexOf('<div class="work">') < shell.indexOf("<TopBar") && shell.indexOf("<TopBar") < shell.indexOf('class="banner"'), "work, then the bar, then the banners");
  assert.ok(shell.indexOf("<TopBar") < shell.indexOf("<RoomPage") && shell.indexOf("</div>", shell.indexOf("<RoomPage")) < shell.indexOf("<PhoneNav"), "the bar is part of .work, the phone bar stays outside");
  assert.ok(shell.indexOf('data-testid="shell" inert=') < shell.indexOf("<TopBar"));
  assert.match(shell, /<TopBar sessions=\{list\} order=\{order\} selected=\{sel\.session\} \/>/);
  const drawerToggles = ["Shell.tsx", "TopBar.tsx", "TabStrip.tsx", "room/PhoneNav.tsx", "UsageRings.tsx"].reduce((n, f) => n + (read(f).match(/<button[^>]*data-testid="drawer-toggle"/g) ?? []).length, 0);
  assert.equal(drawerToggles, 2, "PhoneNav (every route but the tab routes) and TabStrip (the tab routes): one per route");
});

test("the status bar is gone: no file, no class, no rule, no test id", () => {
  assert.throws(() => read("StatusBar.tsx"), /ENOENT/);
  const css = cssSource();
  assert.doesNotMatch(css, /\.statusbar|\.sb-(?:dot|conn|sel|usage|ctl|end)|grid-area:\s*status|"status"/);
  for (const f of ["Shell.tsx", "TopBar.tsx", "UsageRings.tsx"]) assert.doesNotMatch(read(f), /data-testid="status-bar"|class="statusbar"/, f);
});

test("CSS: the bar is a flex row of .work (not sticky over scrolling content); the phone makes room for the fixed bottom bar in .work, not in a status row; the grid has no status row", () => {
  const shellCss = cssFile("shell.css");
  const chrome = cssFile("chrome.css");
  assert.match(shellCss, /\.shell \{[^}]*grid-template-rows:\s*minmax\(0, 1fr\);/);
  assert.match(shellCss, /grid-template-areas:\s*"sidebar work";/);
  assert.match(chrome, /\.shell \{[^}]*grid-template-areas:\s*"work";/);
  const bar = /(?:^|\n)\.top-bar\s*\{([^}]*)\}/.exec(shellCss)?.[1] ?? "";
  assert.match(bar, /flex:\s*none/);
  assert.doesNotMatch(bar, /position:\s*sticky|position:\s*fixed/);
  assert.match(bar, /env\(safe-area-inset-top\)/, "the first row of .work carries the top inset on a phone with a notch");
  assert.match(chrome, /\.shell:has\(> \.r-pnav\) \.work \{[^}]*padding-bottom:\s*calc\(56px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(shellCss, /\.ring-txt, \.top-spend \{\s*display:\s*none;/, "phone: the rings alone");
});

test("a ring carries its provider's mark in its middle; the switcher renders nothing without a session; My team has no scroll box of its own [lc67 T5 step 0, lc76-1c, lc76-2b]", () => {
  assert.match(code("UsageRings.tsx"), /<\/svg>\s*\n\s*<ProviderMark provider=\{r\.id\} \/>/);
  assert.match(code("TopBar.tsx"), /if \(items\.length === 0\) return null;/);
  assert.doesNotMatch(cssFile("shell.css"), /#side-team-list \{[^}]*overflow/, "one scroller in the sidebar: the sidebar itself");
});


// lc70-t2, lc76-1c: from 1280 px the usage block keeps its natural width, so it never wraps to two rows; the session name gives way.
test("top bar at 1280 px and wider: the usage block keeps its width and never wraps; the base rule still wraps (a narrow window and the snooze chip)", () => {
  const css = cssFile("shell.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(/(?:^|\n)\.top-usage\s*{([^}]*)}/.exec(css)?.[1] ?? "", /flex-wrap:\s*wrap/);
  const wide = [...css.matchAll(/@media \(min-width: 1280px\)\s*{\s*\.top-usage\s*{([^}]*)}\s*}/g)].map((m) => m[1]).join(" ");
  assert.match(wide, /flex:\s*none/);
  assert.match(wide, /flex-wrap:\s*nowrap/);
});

test("top bar [lc76-1c]: a 32 px ring with a 3 px stroke and tabular figures, in rem", () => {
  const css = cssFile("shell.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(/(?:^|\n)\.ring-g\s*{([^}]*)}/.exec(css)?.[1] ?? "", /width:\s*2rem;\s*height:\s*2rem/);
  assert.match(css, /\.ring-svg circle \{[^}]*stroke-width:\s*3;/);
  assert.match(/(?:^|\n)\.ring-txt\s*{([^}]*)}/.exec(css)?.[1] ?? "", /font-variant-numeric:\s*tabular-nums/);
});

