// The sidebar look [lc63 T1a-2b]: the Team room's base rules are global, the sidebar wears the room look through its own rules, tokens only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cssFile } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");
const base = strip(cssFile("base.css"));
const chrome = strip(cssFile("chrome.css"));
const rule = (css: string, sel: string): string => css.match(new RegExp(`(?:^|[\\s}])${sel.replace(/[.[\]()>:*"=,+$^|~]/g, "\\$&")}\\s*{([^}]*)}`))?.[1] ?? "";

test("base.css: the focus ring (3px solid accent, 2px offset), the control fonts and the smoothing are global; terminals keep the dense ring and the default smoothing", () => {
  const ring = rule(base, ":focus-visible");
  assert.match(ring, /outline:\s*3px solid var\(--accent\)/);
  assert.match(ring, /outline-offset:\s*2px/);
  const term = rule(base, ".main :focus-visible");
  assert.match(term, /outline:\s*2px solid var\(--accent\)/);
  assert.match(term, /outline-offset:\s*1px/);
  assert.match(rule(base, "textarea, select"), /font:\s*inherit;\s*color:\s*inherit/);
  assert.match(base, /\nbody\s*{[^}]*-webkit-font-smoothing:\s*antialiased/);
  assert.match(rule(base, ".main"), /-webkit-font-smoothing:\s*auto/);
});

test("room.css has no base rule of its own any more (font, box model, control fonts, focus ring)", () => {
  const room = strip(read("room/room.css"));
  assert.doesNotMatch(room, /\.room :where|\.room :focus-visible|\.room \*, \.room \*::before/);
});

const shellCss = strip(cssFile("shell.css"));

test("Sidebar: still `sidebar drawer` (no .room class), brand first, the foot is its own component with the connection pill", () => {
  const side = read("Sidebar.tsx");
  assert.match(side, /<aside ref=\{aside\} class=\{`sidebar drawer\$\{p\.open \? " open" : ""\}`\}/);
  assert.doesNotMatch(side, /class="room|class=\{`room|"room /);
  assert.ok(side.indexOf('class="side-brand"') < side.indexOf("<SessionList"), "the brand stays first");
  const foot = read("SidebarFoot.tsx");
  assert.match(foot, /data-testid="sidebar-conn"/);
  assert.match(foot, /"Connected" : "Reconnecting…"/);
  assert.doesNotMatch(side + foot, /\sstyle=|innerHTML/);
});

test("SidebarNav: an icon per entry (decorative), the count is a badge, the entries are plain links", () => {
  const nav = read("SidebarNav.tsx");
  assert.match(nav, /import \{ Icon \} from "\.\/room\/Icon\.tsx";/);
  assert.match(nav, /<Icon name=\{e\.icon\} \/>/);
  assert.match(nav, /class="side-bdg"/);
  assert.match(nav, /<a key=\{e\.testid\}[^>]*onClick=\{onNavigate\}>/, "a tap closes the phone drawer");
  assert.match(nav, /if \(entries\.length === 0\) return null;/);
});

test("shell.css: the sidebar look block (ground, rounded rows, soft selection, badge, pill) reads tokens only", () => {
  assert.match(rule(shellCss, ".side-i, .sidebar .row, .side-tm"), /border-radius:\s*var\(--r-1\)/);
  const sel = rule(shellCss, ".side-i.is-on, .sidebar .row.selected, .sidebar .row-wrap:has(> .row.selected)");
  assert.match(sel, /background:\s*var\(--accent-bg\)/);
  assert.match(sel, /color:\s*var\(--accent-fg\)/);
  assert.match(rule(shellCss, ".side-bdg"), /background:\s*var\(--surface-2\)/);
  assert.match(rule(shellCss, ".side-conn b"), /background:\s*var\(--live\)/);
  assert.match(rule(shellCss, ".side-conn.is-down b"), /background:\s*var\(--attn\)/);
  assert.match(rule(shellCss, ".side-foot"), /background:\s*var\(--side-bg\)/);
  const look = shellCss.slice(shellCss.indexOf(".side-brand {"));
  assert.doesNotMatch(look, /#[0-9a-fA-F]{3,8}\b|rgba?\(|!important|font-size:\s*[\d.]+px/);
  assert.doesNotMatch(look, /transition:[^;]*\d+m?s/, "durations are --dur tokens");
});

test("the sidebar keeps the session list's class names (e2e)", () => {
  const side = read("Sidebar.tsx") + read("SessionList.tsx");
  for (const c of ["sidebar-section", "section-head", 'data-testid="space-row"']) assert.ok(side.includes(c), c);
});

test("the foot: usage, settings and diagnostics rows, the Terminals link, the connection pill, the account menu; the foot needs no positioning", () => {
  const foot = read("SidebarFoot.tsx");
  const at = (s: string): number => foot.indexOf(s);
  assert.ok(at('data-testid="side-usage"') > 0 && at('data-testid="settings-open"') > at('data-testid="side-usage"') && at('data-testid="side-diagnostics"') > at('data-testid="settings-open"'), "order");
  assert.ok(at("sidebar-conn") > at("side-diagnostics") && at("side-account") > at("sidebar-conn"), "pill, then the account menu");
  assert.doesNotMatch(rule(shellCss, ".side-foot"), /position:/, "it scrolls with the column [lc85]: a sticky foot covered My team on a short screen [T5]");
  assert.match(rule(shellCss, ".side-foot"), /margin:\s*auto /, "...and stays at the bottom of a tall one");
  assert.match(rule(shellCss, ".side-foot"), /env\(safe-area-inset-bottom\)/);
  assert.doesNotMatch(shellCss, /\.side-menu/, "the account menu is the shared Menu in the top layer [lc91 D]: nothing positions it here");
  assert.doesNotMatch(shellCss, /\.side-foot span\b/, "the rail hides only the rows' own words, never the words of the open menu inside the foot");
  assert.match(rule(shellCss, '.sidebar .sidebar-section[aria-label="sessions"] .row-main'), /flex-direction:\s*row/);
  assert.match(rule(shellCss, '.sidebar .sidebar-section[aria-label="sessions"] .row-sub'), /color:\s*var\(--muted\)/);
  assert.doesNotMatch(rule(cssFile("pages.css"), ".timeline-entry"), /inline-flex/);
});
