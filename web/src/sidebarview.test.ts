// The sidebar declutter rules [lc46 U3].
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FILTER_FROM, SESSIONS_KEY, navEntries, sessionGroups, showSpaces } from "./sidebarview.ts";
import { TEAM_KEY, commitTeamOpen, readTeamOpen } from "./sidebarteam.ts";
import type { SessionState, SessionSummary } from "../../src/shared/protocol.ts";
import { ideasHref, roomHref, roomMessagesHref, roomQueueHref, sessionHref, terminalsHref, deliverablesHref, missionsHref } from "./route.ts";
import { cssSource } from "./csssource.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("showSpaces: hidden for no space, or one space named like the session; shown otherwise", () => {
  assert.equal(showSpaces([], "a"), false);
  assert.equal(showSpaces([{ label: "a" }], "a"), false);
  assert.equal(showSpaces([{ label: "main" }], "a"), true);
  assert.equal(showSpaces([{ label: "a" }, { label: "b" }], "a"), true);
  assert.equal(showSpaces([{ label: "a" }], undefined), true);
});

test("Sidebar.tsx: spaces gated, the session rows and their menu stay; no agent rows or grouped toggle any more [lc67 T4b]", () => {
  const src = read("Sidebar.tsx");
  assert.match(src, /showSpaces\(spaces, /);
  assert.ok(src.includes('data-testid="space-row"'));
  const list = read("SessionList.tsx"); // the session rows and their menu [lc63 T1a-1]
  for (const id of ["session-menu", "session-stop", "session-start", "session-delete", "order-edit", "session-new"]) assert.ok(list.includes(`data-testid="${id}"`), id);
  assert.doesNotMatch(src, /agent-row|agents-toggle|groupHeadShown|agentLine/);
  assert.doesNotMatch(src, /\sstyle=/);
  assert.doesNotMatch(list, /\sstyle=/);
});

test("the app CSS: the session menu is an absolute popover, the row wrapper is its anchor", () => {
  const css = cssSource();
  assert.match(css, /\.row-wrap\s*{[^}]*position:\s*relative/);
  assert.match(css, /\.row-menu-body\s*{[^}]*position:\s*absolute[^}]*right:\s*var\(--space-2\)[^}]*z-index:\s*\d/);
});

// The session navigation of the sidebar [lc63 T1a-2a]: plain links, one list, pure.
test("navEntries: Team room, Terminals, Worker queue, Messages, Missions, Deliverables, Ideas for a running or disconnected selected session, in that order, as the route links (never the entry point)", () => {
  for (const up of ["running", "disconnected"] as const) {
    const e = navEntries({ session: "a b", state: up, sel: {} });
    assert.deepEqual(e.map((x) => x.testid), ["open-room", "nav-terminals", "nav-queue", "nav-messages", "nav-missions", "nav-deliverables", "nav-ideas"]);
    assert.deepEqual(e.map((x) => x.href), [roomHref("a b"), terminalsHref("a b"), roomQueueHref("a b"), roomMessagesHref("a b"), missionsHref("a b"), deliverablesHref("a b"), ideasHref("a b")]);
    assert.deepEqual(e.map((x) => x.label), ["Team room", "Terminals", "Worker queue", "Messages", "Missions", "Deliverables", "Ideas"]);
    assert.ok(!e.some((x) => x.href === sessionHref("a b")), "no entry-point link: T6 flips what it means");
  }
  assert.deepEqual(navEntries({ session: undefined, state: undefined, sel: {} }), [], "no session, no entries (the timeline page)");
  for (const state of ["stopped", "incompatible", undefined] as const) assert.deepEqual(navEntries({ session: "a", state, sel: {} }), [], String(state));
});

test("navEntries: the current page follows the selection (room, a tab, Ideas); the Ideas count is shown only when given", () => {
  const cur = (sel: Parameters<typeof navEntries>[0]["sel"]) => navEntries({ session: "a", state: "running", sel }).filter((x) => x.current).map((x) => x.testid);
  assert.deepEqual(cur({ session: "a", tab: "w1:t1" }), ["nav-terminals"]);
  assert.deepEqual(cur({ session: "a", tab: "w1:t1", pane: "w1:p1" }), ["nav-terminals"], "a zoomed pane is still the terminals");
  assert.deepEqual(cur({ session: "a", room: true }), ["open-room"]);
  assert.deepEqual(cur({ session: "a", room: true, roomDecisions: true }), [], "the decision inbox is not the team view: a click on an agent has to navigate");
  assert.deepEqual(cur({ session: "a", ideas: true }), ["nav-ideas"]);
  assert.deepEqual(cur({ session: "a" }), []);
  const withCount = navEntries({ session: "a", state: "running", sel: {}, ideasCount: "7 ▶2" });
  assert.equal(withCount.find((x) => x.testid === "nav-ideas")?.count, "7 ▶2");
  assert.equal(withCount.filter((x) => x.count !== undefined).length, 1);
  assert.equal(navEntries({ session: "a", state: "running", sel: {} }).find((x) => x.testid === "nav-ideas")?.count, undefined);
});

test("navEntries: the queue badge is the open count above zero (like the phone bar); the Worker queue entry is current on the room's queue view only", () => {
  const q = (n: number | undefined) => navEntries({ session: "a", state: "running", sel: {}, queueCount: n }).find((x) => x.testid === "nav-queue")?.count;
  assert.equal(q(3), "3");
  for (const n of [undefined, 0]) assert.equal(q(n), undefined, String(n));
  const cur = (sel: Parameters<typeof navEntries>[0]["sel"]) => navEntries({ session: "a", state: "running", sel }).filter((x) => x.current).map((x) => x.testid);
  assert.deepEqual(cur({ session: "a", room: true, roomQueue: true }), ["nav-queue"], "the queue view of the room: not Team room");
});

test("SidebarNav.tsx: plain links only (no handler but the drawer closing), text nodes, no style; Sidebar renders it, Shell passes the Ideas count", () => {
  const nav = read("SidebarNav.tsx");
  assert.match(nav, /<a\b/);
  assert.doesNotMatch(nav, /<button|setUiMode|location\.hash|dangerouslySetInnerHTML|\sstyle=/);
  assert.match(nav, /onClick=\{onNavigate\}/);
  assert.match(nav, /aria-current=\{e\.current \? "page" : undefined\}/);
  const side = read("Sidebar.tsx");
  assert.match(side, /import \{ SidebarNav \} from "\.\/SidebarNav\.tsx";/);
  assert.match(side, /<SidebarNav\b[\s\S]*?onNavigate=\{p\.onNavigate\}/);
  assert.match(read("Shell.tsx"), /ideasCount: chipCount\(/);
  assert.match(nav, /data-testid=\{`\$\{e\.testid\}-count`\}/);
  assert.match(side, /navInputOf\(\{ sessions: p\.sessions, sel: \{ \.\.\.p\.sel, session \}, ideasCount: p\.ideasCount, queue \}\)/);
});

// [lc76-2b] the Sessions list: Running / Stopped, the Stopped fold, the filter from 8 sessions on.
const sess = (name: string, state: SessionState): SessionSummary => ({ name, state, directory: "/x", counts: { working: 0, blocked: 0, done: 0, idle: 0 } as SessionSummary["counts"] });
const names = (l: SessionSummary[]) => l.map((s) => s.name);
const LIST = [sess("api", "running"), sess("old-a", "stopped"), sess("web", "disconnected"), sess("old-b", "stopped"), sess("odd", "incompatible")];

test("sessionGroups: only `stopped` is Stopped, the given order is kept, the fold leaves out every stopped session but the selected one", () => {
  const g = sessionGroups(LIST, { query: "", selected: undefined, stoppedOpen: false });
  assert.deepEqual(names(g.running), ["api", "web", "odd"]);
  assert.deepEqual(names(g.stopped), []);
  assert.equal(g.stoppedTotal, 2, "the count says what the fold holds");
  assert.deepEqual(names(sessionGroups(LIST, { query: "", selected: "old-b", stoppedOpen: false }).stopped), ["old-b"], "the selected one is always shown");
  assert.deepEqual(names(sessionGroups(LIST, { query: "", selected: "api", stoppedOpen: true }).stopped), ["old-a", "old-b"]);
});

test("sessionGroups: the filter matches the shown name, ignores case and blanks, reaches into the folded Stopped group, keeps the selected one; nothing is called temporary", () => {
  const g = sessionGroups(LIST, { query: "  OLD ", selected: "api", stoppedOpen: false });
  assert.deepEqual(names(g.running), ["api"]);
  assert.deepEqual(names(g.stopped), ["old-a", "old-b"]);
  const none = sessionGroups(LIST, { query: "zzz", selected: undefined, stoppedOpen: true });
  assert.deepEqual([...names(none.running), ...names(none.stopped)], []);
  const tmp = sessionGroups([sess("webui-test-1", "running"), sess("tmp", "running")], { query: "", selected: undefined, stoppedOpen: false });
  assert.deepEqual(names(tmp.running), ["webui-test-1", "tmp"]);
  assert.equal(FILTER_FROM, 8);
});

test("the Sessions fold: open by default, its own key, per device", () => {
  assert.equal(SESSIONS_KEY, "hw.sidebar.sessions");
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  assert.equal(readTeamOpen(store, SESSIONS_KEY), true);
  commitTeamOpen(store, false, SESSIONS_KEY);
  assert.equal(mem.get(SESSIONS_KEY), "0");
  assert.equal(mem.has(TEAM_KEY), false, "My team keeps its own");
  assert.equal(readTeamOpen(store), true);
  assert.equal(readTeamOpen(store, SESSIONS_KEY), false);
  commitTeamOpen(store, true, SESSIONS_KEY);
  assert.equal(mem.has(SESSIONS_KEY), false);
});

test("SessionList.tsx: a fold with aria-expanded/controls, the filter from FILTER_FROM sessions, the Stopped toggle with its count; edit-order mode stays flat and open", () => {
  const list = read("SessionList.tsx");
  assert.match(list, /data-testid="side-sessions-toggle" aria-expanded=\{shown\} aria-controls="side-sessions-list"/);
  assert.match(list, /id="side-sessions-list" hidden=\{!shown\}/);
  assert.match(list, /const shown = open \|\| editing;/);
  assert.match(list, /readTeamOpen\(browserStore\(\), SESSIONS_KEY\)/);
  assert.match(list, /commitTeamOpen\(browserStore\(\), !open, SESSIONS_KEY\)/);
  assert.match(list, /sessions\.length >= FILTER_FROM/);
  assert.match(list, /type="search"[^>]*data-testid="session-filter"[^>]*aria-label="Filter sessions"/);
  assert.match(list, /data-testid="side-stopped-toggle" aria-expanded=\{stoppedOpen\}/);
  assert.match(list, /sessionGroups\(sortSessions\(sessions, order\)/);
  assert.match(list, /editing \? editRows\.map/, "reorder: every session, no groups");
});
