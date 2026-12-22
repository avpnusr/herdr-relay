// lc67 C1-T4b: the 2.0 sidebar is mounted: its order, the one source of the team cards, the collapsed rail and its CSS. Components are pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { colorLiterals, stripComments } from "./colortest.ts";
import { cssFile } from "./csssource.ts";
import { buildCards } from "./room/roomview.ts";
import { cardsFor } from "./room/roomcards.ts";
import { RAIL_KEY, commitRail, readRail } from "./sidebarrail.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const side = read("Sidebar.tsx");
const shell = read("Shell.tsx");
const css = stripComments(cssFile("shell.css"));
const pane = (id: string, name: string | undefined, status: AgentStatus): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(name !== undefined ? { agentName: name } : {}) });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const T = tree(pane("w1:p1", undefined, "idle"), pane("w1:p2", "backend", "working"));

test("cardsFor: the ONE computation of the room's cards; no tree = none; a queue answer of another session is ignored", () => {
  assert.deepEqual(cardsFor(undefined, undefined, "team", 5), []);
  assert.deepEqual(cardsFor(T, undefined, "team", 5), buildCards({ tree: T, queue: undefined, waits: [], now: 5 }));
  const a = { state: "ok", workers: [], waits: [] } as never;
  assert.deepEqual(cardsFor(T, { a, session: "other" }, "team", 5), cardsFor(T, undefined, "team", 5));
  assert.deepEqual(cardsFor(T, { a, session: "team" }, "team", 5), buildCards({ tree: T, queue: a, waits: [], now: 5 }));
});

test("RoomPage.tsx and Sidebar.tsx both get their cards from cardsFor; neither builds them itself", () => {
  const room = read("room/RoomPage.tsx");
  assert.match(room, /cardsFor\(tree, qa, session, now, \{ timeline, usage: u, guard, last,/);
  assert.doesNotMatch(room, /buildCards/);
  assert.match(side, /cardsFor\(p\.tree, queue, session, p\.now, \{ timeline, usage: u, guard, last \}\)/, "[lc67 D4, fx7] the timeline (the models), usage and guard: the same pause as the room; no feed");
  assert.doesNotMatch(side, /buildCards/);
});

test("the rail flag: expanded by default, its own key, only the collapsed state stored, blocked storage = expanded", () => {
  assert.equal(RAIL_KEY, "hw.sidebar.rail");
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  assert.equal(readRail(store), false);
  commitRail(store, true);
  assert.equal(mem.get(RAIL_KEY), "1");
  assert.equal(readRail(store), true);
  commitRail(store, false);
  assert.equal(mem.has(RAIL_KEY), false);
  mem.set(RAIL_KEY, "junk");
  assert.equal(readRail(store), false, "only an exact 1 collapses");
  const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
  assert.equal(readRail(bad), false);
  assert.doesNotThrow(() => commitRail(bad, true));
});

test("Sidebar.tsx: the mock-up order: brand, sessions, workspace nav, my team, foot; ONE of each", () => {
  const at = (s: string): number => side.indexOf(s);
  const order = ["side-brand", "<SessionList", "<SidebarNav", "<SidebarTeam", "<SidebarFoot"].map(at);
  assert.ok(order.every((i) => i >= 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in this order");
  for (const c of ["<SessionList", "<SidebarNav", "<SidebarTeam", "<SidebarFoot"]) assert.equal(side.split(c).length - 1, 1, c);
  assert.match(side, /herdr relay/);
  assert.match(side, /data-testid="side-collapse"/);
  assert.match(side, /aria-label="Main navigation"/);
  assert.match(side, /workspaceEntries\(/);
  assert.match(side, /terminalsEntry\(/);
  assert.ok(side.split("\n").length < 200);
});

test("Sidebar.tsx: no grouped/flat toggle, no agent rows, no old foot; the callbacks of the sessions and the shell pass through", () => {
  for (const dead of ["agents-toggle", "agent-row", "grouped", "agentRows", "groupAgentRows", "rowAge", "foot-quiet", "row-quiet", "side-conn"]) assert.ok(!side.includes(dead), `${dead} is gone`);
  for (const cb of ["onNavigate", "onStop", "onStart", "onDelete", "onNew"]) assert.ok(side.includes(`${cb}={p.${cb}}`), cb);
  assert.match(side, /<SidebarFoot [^>]*onSettings=\{p\.onSettings\}[^>]*onLogout=\{p\.onLogout\}|<SidebarFoot [^>]*onLogout=\{p\.onLogout\}[^>]*onSettings=\{p\.onSettings\}/);
  assert.doesNotMatch(side, /\sstyle=|innerHTML/);
  assert.match(side, /data-testid="space-row"/, "the spaces list stays: it is the only way to another space of the terminals");
});

test("the removed agent list left no dead code behind", () => {
  const nav = read("nav.ts");
  for (const dead of ["agentRows", "groupAgentRows", "AgentRow", "AgentGroup"]) assert.ok(!nav.includes(dead), `nav.ts: ${dead}`);
  const view = read("sidebarview.ts");
  for (const dead of ["agentLine", "groupHeadShown"]) assert.ok(!view.includes(dead), `sidebarview.ts: ${dead}`);
  assert.ok(!read("age.ts").includes("rowAge"));
});

test("Shell.tsx: the rail class sits on .shell, the flag is stored with the width's convention, the handle is gone in the rail, the sidebar gets the flag", () => {
  assert.match(shell, /class=\{`shell\$\{rail \? " is-rail" : ""\}`\}/);
  assert.match(shell, /useState\(\(\) => readRail\(browserStore\(\)\)\)/);
  assert.match(shell, /commitRail\(browserStore\(\), !rail\); setRail\(!rail\)/, "the toggle stores the NEW value");
  assert.match(shell, /showHandle\(vw\) && !rail/);
  assert.match(shell, /rail=\{rail\} onRail=/);
  assert.match(side, /aria-pressed=\{p\.rail\}/);
  assert.match(side, /aria-label=\{p\.rail \? "Expand sidebar" : "Collapse sidebar"\}/);
});

test("shell.css: the rail is 4.75rem and desktop only; the default width stays; labels are visually hidden (names stay), not display:none; no handle", () => {
  assert.match(css, /@media \(min-width: 720px\) \{[^@]*\.shell\.is-rail \{ --sidebar-w: 4\.75rem; \}/);
  assert.match(read("base.css"), /var\(--sidebar-user, 16\.75rem\)/);
  const rail = css.slice(css.indexOf("@media (min-width: 720px)"));
  assert.match(rail, /\.is-rail \.lbl[^{]*\{[^}]*clip: rect\(0 0 0 0\)/);
  assert.doesNotMatch(rail, /\.lbl[^{]*\{[^}]*display: none/);
  assert.match(rail, /\.is-rail \.sidebar-handle\s*{\s*display:\s*none;/);
});

test("shell.css: every sidebar rule is on tokens (no colour literal, no !important), transitions use --dur tokens, phone rows are tall enough, under 1000 lines", () => {
  assert.deepEqual(colorLiterals(css), []);
  assert.ok(!css.includes("!important"));
  for (const m of css.matchAll(/transition:([^;}]*)/g)) assert.match(m[1]!, /var\(--dur-/, m[0]);
  assert.match(css, /@media \(max-width: 719px\) \{[^@]*\.side-i[^{]*\{[^}]*min-height: 2\.75rem/);
  assert.ok(read("shell.css").split("\n").length < 1000);
  for (const cls of ["side-brand", "side-collapse", "side-sec", "side-i", "side-tm", "side-foot", "side-menu", "side-acct", "side-rule", "side-team"]) assert.ok(css.includes(`.${cls}`), `.${cls} is styled`);
});

test("no text chevron glyph is left in the app: toggles draw <Icon name=chevron-*> [lc67 C2-T0]", () => {
  const dir = new URL("./", import.meta.url);
  const files = [...readdirSync(dir), ...readdirSync(new URL("room/", dir)).map((f) => `room/${f}`)].filter((f) => /\.tsx$/.test(f));
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8").replace(/\/\/.*$/gm, ""), /[▾▸]/, f);
  assert.match(readFileSync(new URL("room/ConversationView.tsx", dir), "utf8"), /<Icon name=\{open \? "chevron-down" : "chevron-right"\} \/>/);
});

test("[lc76-2b] one scroller in the sidebar: brand on top and foot at the bottom stand outside .side-scroll, My team has no inner scroll; a very short screen scrolls the whole sidebar instead", () => {
  const at = (s: string): number => side.indexOf(s);
  const open = at('class="side-scroll"');
  const close = at("<SidebarFoot");
  assert.ok(at('class="side-brand"') < open, "the brand is above the scroller");
  for (const c of ["<SessionList", "<SidebarNav", 'data-testid="space-row"', "<SidebarTeam"]) assert.ok(at(c) > open && at(c) < close, `${c} scrolls`);
  assert.match(side, /<\/div>\s*<SidebarFoot /, "the foot is after the scroller, not inside it");
  const plain = css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, "");
  const scrollers = [...plain.matchAll(/([^{}\n][^{}]*)\{[^}]*overflow(?:-y)?:\s*(?:auto|scroll)/g)].map((m) => m[1]!.trim()).filter((s) => /side/.test(s));
  assert.deepEqual(scrollers, [".side-scroll"]);
  assert.match(plain, /\.sidebar \{[^}]*overflow: hidden;/);
  assert.match(plain, /\.side-scroll \{[^}]*flex: 1 1 0; min-height: 0;/);
  assert.match(css, /@media \(max-height: 599px\) \{\s*\.sidebar \{ overflow-y: auto; \}\s*\.side-scroll \{ flex: none; overflow: visible; \}/);
  assert.match(css, /\.is-rail #side-sessions-list\[hidden\] \{ display: block; \}/, "the rail has no header to unfold with");
});
