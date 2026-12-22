// Source pins of the room shell [lc62 A5a] (house style: shellroom.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("./", import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, dir), "utf8");
const sources = readdirSync(dir).filter((n) => /\.(ts|tsx)$/.test(n) && !n.endsWith(".test.ts"));
const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;

test("startQueue( is called exactly once in the whole app, in the Shell, for a running or disconnected session, with its disposer [lc63 T1a-3]", () => {
  const all = readdirSync(new URL("../", import.meta.url)).filter((n) => /\.(ts|tsx)$/.test(n) && !/\.test\.ts$/.test(n)).map((n) => [n, new URL(`../${n}`, import.meta.url)] as const).concat(sources.map((n) => [`room/${n}`, new URL(n, dir)] as const));
  const calls = all.map(([f, u]) => [f, count(readFileSync(u, "utf8").replace(/\/\/.*$/gm, ""), /(?<!function )\bstartQueue\(/g)] as const).filter(([, n]) => n > 0);
  assert.deepEqual(calls, [["Shell.tsx", 1]]);
  assert.match(readFileSync(new URL("../Shell.tsx", import.meta.url), "utf8"), /useEffect\(\(\) => \(ideaSession === undefined \? undefined : startQueue\(ideaSession\)\), \[ideaSession\]\)/);
});
test("no style attribute and no innerHTML in any room source", () => {
  for (const f of sources) assert.doesNotMatch(read(f), /\sstyle=|innerHTML|dangerouslySetInnerHTML/, f);
});
test("the test ids exist in the sources", () => {
  const all = sources.map(read).join("\n");
  for (const id of ["room-page", "room-skeleton", "room-empty", "room-open-terminals", "room-roster-slot"]) assert.match(all, new RegExp(`data-testid="${id}"`), id);
});
test("the room has no banner and no sidebar of its own (the Shell's .banner and Sidebar serve it); the switch is a plain link to the terminals", () => {
  const page = read("RoomPage.tsx");
  assert.doesNotMatch(page, /room-banner|r-banner|RoomSidebar|showBanner/);
  assert.match(page, /<a class="r-sw" data-testid="room-open-terminals" href=\{terminalsHref\(session\)\}><Icon name="terminal" \/>Terminals<\/a>/);
  assert.doesNotMatch(page, /aria-pressed|setUiMode|sessionHref|toClassic/);
  assert.doesNotMatch(page, /Roster arrives/);
  assert.ok(!sources.includes("RoomSidebar.tsx"), "RoomSidebar.tsx is deleted");
});
test("Shell renders the room inside the ONE .shell (its page slot), passes onNewSession, and the shared New-session dialog sits once at the end", () => {
  const shell = readFileSync(new URL("../Shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /<RoomPage session=\{resolved\.session\} view=\{resolved\.view\} onNewSession=\{\(\) => setNewOpen\(true\)\} dialogOpen=\{newOpen\} \/>/);
  assert.equal(count(shell, /<RoomPage\b/g), 1);
  assert.equal(count(shell, /<div class=\{`shell/g), 1, "one shell for both routes");
  assert.ok(shell.indexOf('<div class="work">') < shell.indexOf("<RoomPage") && shell.indexOf("<TopBar") < shell.indexOf("<RoomPage") && shell.indexOf("<RoomPage") < shell.indexOf("<PhoneNav"), "the page slot is inside .work, below the top bar");
  assert.equal(count(shell, /<NewSessionDialog\b/g), 1);
  assert.equal(count(shell, /\{newDialog\}/g), 1);
  assert.equal(count(shell, /class="banner"/g) >= 3, true, "the banners are the Shell's, for every route");
  assert.doesNotMatch(shell, /resolved\.kind === "room" \? <>/, "no second tree outside .shell");
});
test("room.css has the shell classes, a shimmer keyframe and a phone collapse", () => {
  const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const c of [".r-page", ".r-hdr", ".r-skel", ".r-empty"]) assert.ok(css.includes(`${c} `) || css.includes(`${c}{`) || css.includes(`${c},`), c);
  assert.match(css, /@keyframes r-shimmer\s*{/);
  for (const dead of [".r-side", ".r-nav", ".r-banner", ".r-conn", ".r-brand", ".r-sep"]) assert.ok(!css.includes(dead), `${dead} was the room sidebar's / banner's and is gone`);
  assert.match(css, /\.r-page\s*{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/, "the page is the body of .work, a column");
  assert.match(css, /\.r-main\s*{[^}]*flex:\s*1/);
  assert.doesNotMatch(css, /820px/, "the room follows the one phone breakpoint (719)");
  assert.match(css, /@media \(max-width: 719px\)/);
});

test("A5d: the Terminals link uses Icon; it is a plain link button (no switch look); the summary and section header are in the roster", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /<Icon name="terminal"/);
  assert.match(page, /class="r-sw"/);
  assert.doesNotMatch(page, /r-toggle|Classic terminal/);
  assert.match(page, /data-testid="room-open-terminals"/);
  const roster = read("Roster.tsx");
  assert.doesNotMatch(roster, /teamSummary|room-summary/, "[lc67 D7] the filter chips replace the summary text");
  assert.match(roster, /<FilterChips /);
  assert.match(roster, /<h2>Your team<\/h2>/);
  const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /r-toggle/);
  assert.match(css, /\.r-sw\s*{[^}]*white-space:\s*nowrap/);
  assert.match(css, /\.r-ico\s*{/);
  assert.match(css, /\.r-sec\s*{/);
});
