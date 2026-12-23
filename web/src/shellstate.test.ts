import { test } from "node:test";
import assert from "node:assert/strict";
import { blockedBadge, emptyMessage, navSession, sessionDot, RedirectGate, selectionOf, shouldApplyRedirect, spaceRows, tabRows } from "./shellstate.ts";
import { resolveRoute } from "./nav.ts";
import { parseRoute } from "./route.ts";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";

const counts = { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 };
const sum = (name: string, state: SessionState = "running", blocked = 0): SessionSummary => ({ name, state, directory: "/x", counts: { ...counts, blocked } });
const pane = (id: string, tabId: string, status?: AgentStatus): PaneNode => ({ paneId: id, tabId, workspaceId: id.split(":")[0], cwd: "/x", title: "", ...(status ? { status, agent: "pi" } : {}) });
function tree(name: string, over: Partial<SessionTree> = {}): SessionTree {
  return {
    name, instance: "i1",
    panes: {
      "w1:p1": pane("w1:p1", "w1:t1", "idle"), "w1:p2": pane("w1:p2", "w1:t1", "blocked"), "w1:p3": pane("w1:p3", "w1:t2", "working"),
      "w2:p1": pane("w2:p1", "w2:t1"), // a shell
    },
    workspaces: [
      { workspaceId: "w1", label: "main", tabs: [{ tabId: "w1:t1", label: "one", paneIds: ["w1:p1", "w1:p2"] }, { tabId: "w1:t2", label: "two", paneIds: ["w1:p3"] }] },
      { workspaceId: "w2", label: "notes", tabs: [{ tabId: "w2:t1", label: "shell", paneIds: ["w2:p1"] }] },
    ],
    ...over,
  };
}
const trees = (...t: SessionTree[]) => new Map(t.map((x) => [x.name, x]));
const sel = (hash: string, t: ReadonlyMap<string, SessionTree>, s: SessionSummary[]) => {
  const route = parseRoute(hash);
  return selectionOf(route, resolveRoute(route, t, s, []), t);
};

test("selected session/space/tab derive from the resolved route", () => {
  const t = trees(tree("a"));
  assert.deepEqual(sel("#/s/a/t/w1:t2", t, [sum("a")]), { session: "a", workspaceId: "w1", tab: "w1:t2" });
  assert.deepEqual(sel("#/s/a/t/w2:t1/p/w2:p1", t, [sum("a")]), { session: "a", workspaceId: "w2", tab: "w2:t1", pane: "w2:p1" });
  // while the route is only an entry point the session is already highlighted, but no tab yet
  assert.deepEqual(sel("#/s/a", t, [sum("a")]), { session: "a" });
  assert.deepEqual(sel("#/", trees(), [sum("a")]), {});
  assert.deepEqual(sel("#/s/a/t/w1:t1", trees(), [sum("a")]), { session: "a" }); // tree not here yet
});

test("the sidebar lists the spaces of the selected session only", () => {
  const t = tree("a");
  assert.deepEqual(spaceRows(t, { session: "a", workspaceId: "w2", tab: "w2:t1" }).map((r) => [r.label, r.selected]), [["main", false], ["notes", true]]);
  assert.deepEqual(spaceRows(undefined, { session: "b" }), []);
  assert.deepEqual(spaceRows(tree("b", { instance: "", workspaces: [], panes: {} }), { session: "b" }), []); // the server's "no tree"
});

test("spaces and tabs get a rolled-up dot (shells never count)", () => {
  const t = tree("a");
  const spaces = spaceRows(t, { session: "a", workspaceId: "w1", tab: "w1:t1" });
  assert.deepEqual(spaces.map((r) => [r.label, r.tabCount, r.dot]), [["main", 2, "blocked"], ["notes", 1, undefined]]);
  assert.equal(spaces[0].firstTab, "w1:t1");
  assert.deepEqual(tabRows(t, { session: "a", workspaceId: "w1", tab: "w1:t2" }).map((r) => [r.label, r.dot, r.selected]), [["one", "blocked", false], ["two", "working", true]]);
  assert.deepEqual(tabRows(t, { session: "a" }), []); // no selected space, no strip
});

test("the session dot shows the worst agent state: blocked, then working, else green; other session states keep their own dot", () => {
  const at = (state: SessionState, over: Partial<SessionSummary["counts"]>): SessionSummary => ({ name: "a", state, directory: "/x", counts: { ...counts, ...over } });
  assert.equal(sessionDot(at("running", { idle: 3 })), "running"); // every agent idle = the green filled dot
  assert.equal(sessionDot(at("running", { idle: 2, done: 1, unknown: 1 })), "running"); // done and unknown are not work
  assert.equal(sessionDot(at("running", {})), "running"); // no agents (shells only): as before
  assert.equal(sessionDot(at("running", { idle: 2, working: 1 })), "working");
  assert.equal(sessionDot(at("running", { working: 2, blocked: 1 })), "blocked"); // blocked wins over working
  assert.equal(sessionDot(at("stopped", { blocked: 1, working: 1 })), "stopped"); // positive control: a stopped session keeps its icon whatever the counts say
  assert.equal(sessionDot(at("disconnected", { blocked: 1 })), "disconnected"); // the counts of a lost link are stale
});

test("the session row draws its dot with sessionDot (source pin: the session list wiring)", () => {
  const src = readFileSync(new URL("./SessionList.tsx", import.meta.url), "utf8");
  assert.match(src, /<Dot state=\{sessionDot\(s\)\} \/>/);
});

test("blocked badge counts come from the session summary", () => {
  assert.equal(blockedBadge(sum("a", "running", 3)), 3);
  assert.equal(blockedBadge(sum("a", "stopped", 0)), 0);
});

test("a tree push does not change the selected tab", () => {
  const s = [sum("a")];
  const before = sel("#/s/a/t/w1:t1", trees(tree("a", { focusedTabId: "w1:t1" })), s);
  const after = sel("#/s/a/t/w1:t1", trees(tree("a", { focusedTabId: "w2:t1" })), s);
  assert.deepEqual(after, before);
  assert.equal(after.tab, "w1:t1");
});

test("a redirect is applied once per hash", () => {
  const r = { kind: "redirect" as const, hash: "#/s/a/t/w1%3At1" };
  assert.equal(shouldApplyRedirect(undefined, "#/s/a", r), "#/s/a/t/w1%3At1");
  assert.equal(shouldApplyRedirect("#/s/a", "#/s/a", r), undefined); // already replaced for this hash
  assert.equal(shouldApplyRedirect("#/s/a", "#/s/b", r), "#/s/a/t/w1%3At1"); // a new route change is a new redirect
  assert.equal(shouldApplyRedirect(undefined, "#/s/a", { kind: "wait" }), undefined);
  assert.equal(shouldApplyRedirect(undefined, "#/s/a", { kind: "view", session: "a", tab: "w1:t1" }), undefined);
  assert.equal(shouldApplyRedirect(undefined, "#/s/a/t/w1%3At1", { kind: "redirect", hash: "#/s/a/t/w1%3At1" }), undefined); // never to itself
});

test("re-clicking the current session redirects again (the gate is cleared by every hashchange)", () => {
  const g = new RedirectGate();
  const r = { kind: "redirect" as const, hash: "#/s/a/t/w1%3At1" };
  assert.equal(g.next("#/s/a", r), "#/s/a/t/w1%3At1"); // entry hash: redirect
  assert.equal(g.next("#/s/a", r), undefined); // a re-render before the hashchange arrives must not redirect twice
  g.onHashChange(); // location.replace fired hashchange: the tab is now the route
  assert.equal(g.next("#/s/a/t/w1%3At1", { kind: "view", session: "a", tab: "w1:t1" }), undefined);
  g.onHashChange(); // the user clicks the same session row again: #/s/a
  assert.equal(g.next("#/s/a", r), "#/s/a/t/w1%3At1"); // redirects AGAIN instead of "Loading session..." forever
  g.onHashChange();
  assert.equal(g.next("#/", { kind: "redirect", hash: "#/s/a/t/w1%3At1" }), "#/s/a/t/w1%3At1"); // same for #/
});

test("the empty state says what is wrong in each case", () => {
  const s = [sum("a", "stopped"), sum("b", "running")];
  assert.match(emptyMessage(parseRoute("#/s/a"), s), /a.*stopped/i); // a stopped session in the URL while another one runs
  assert.match(emptyMessage(parseRoute("#/s/a/t/w1:t1"), s), /stopped/i);
  assert.match(emptyMessage(parseRoute("#/s/gone"), s), /not found/i);
  assert.match(emptyMessage(parseRoute("#/s/a/terminals"), s), /a.*stopped/i);
  assert.match(emptyMessage(parseRoute("#/s/b/terminals"), s), /no tabs/i);
  assert.match(emptyMessage(parseRoute("#/s/gone/terminals"), s), /not found/i);
  assert.match(emptyMessage(parseRoute("#/s/b"), [sum("b", "incompatible")]), /incompatible/i);
  assert.match(emptyMessage(parseRoute("#/"), [sum("a", "stopped")]), /no herdr session is running/i);
  assert.match(emptyMessage(parseRoute("#/"), []), /no herdr sessions/i);
  assert.match(emptyMessage(parseRoute("#/s/b"), [sum("b")]), /no tabs/i); // running, but nothing to show
  assert.equal(emptyMessage(parseRoute("#/s/a\u202e"), s).includes("\u202e"), false);
});

test("a pending row for a name not in the list never becomes a route", () => {
  // the pending row is a plain div and the progress map is not an input of resolveRoute: an unknown name resolves to empty, never to a view
  const r = resolveRoute(parseRoute("#/s/pending-one"), new Map(), [sum("b")], []);
  assert.equal(r.kind, "empty");
  assert.match(emptyMessage(parseRoute("#/s/pending-one"), [sum("b")]), /not found/i);
});

test("a stopped session can be started from the empty state (text says so)", () => {
  assert.doesNotMatch(emptyMessage(parseRoute("#/"), [sum("a", "stopped")]), /cannot be started/i);
  assert.match(emptyMessage(parseRoute("#/s/a"), [sum("a", "stopped")]), /start/i);
});

test("ideas selection: the remembered workspace, else the first one; no tab, so tabRows highlights nothing", () => {
  const t = trees(tree("a"));
  const s = [sum("a")];
  const route = parseRoute("#/s/a/ideas");
  const resolved = resolveRoute(route, t, s, []);
  assert.deepEqual(selectionOf(route, resolved, t), { session: "a", ideas: true, workspaceId: "w1" });
  assert.deepEqual(selectionOf(route, resolved, t, new Map([["a", "w2"]])), { session: "a", ideas: true, workspaceId: "w2" });
  assert.deepEqual(selectionOf(route, resolved, t, new Map([["a", "w9"]])), { session: "a", ideas: true, workspaceId: "w1" }, "a remembered space that is gone");
  assert.deepEqual(selectionOf(route, resolved, t, new Map([["other", "w2"]])), { session: "a", ideas: true, workspaceId: "w1" });
  assert.deepEqual(selectionOf(route, resolved, new Map()), { session: "a", ideas: true }, "no tree yet: no space");
  const picked = selectionOf(route, resolved, t, new Map([["a", "w1"]]));
  assert.ok(tabRows(t.get("a"), picked).every((r) => !r.selected));
  assert.equal(tabRows(t.get("a"), picked).length, 2, "the tabs of the space are still listed");
  assert.deepEqual(sel("#/s/a/t/w1:t2", t, s), { session: "a", workspaceId: "w1", tab: "w1:t2" }, "a tab selection is unchanged and has no ideas flag");
});

test("emptyMessage for an ideas route of a stopped, unknown or tab-less session", () => {
  const s = [sum("a", "stopped"), sum("b", "running")];
  assert.match(emptyMessage(parseRoute("#/s/a/ideas"), s), /a.*stopped/i);
  assert.match(emptyMessage(parseRoute("#/s/gone/ideas"), s), /not found/i);
  assert.match(emptyMessage(parseRoute("#/s/x/ideas"), [sum("x", "incompatible")]), /incompatible/i);
});

test("Shell: the ideas resolution renders IdeasView instead of MainArea and remembers the last space per session", () => {
  const src = readFileSync(new URL("./Shell.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{ IdeasView \} from "\.\/IdeasView\.tsx"/);
  assert.match(src, /resolved\.kind === "ideas"[^\n]*<IdeasView session=\{resolved\.session\} \/>/);
  assert.match(src, /selectionOf\(route, resolved, all, lastSpace\.current\)/);
  assert.match(src, /useEffect\(\(\) => followIdeas\(ideaSession\), \[ideaSession\]\)/);
  assert.match(src, /const ideaSession = showable\(list, navName\) \? navName : undefined/);
  assert.match(src, /lastSpace = useRef\(new Map<string, string>\(\)\)/);
  const stub = readFileSync(new URL("./IdeasView.tsx", import.meta.url), "utf8");
  assert.match(stub, /Ideas/);
  assert.doesNotMatch(stub, /\sstyle=|innerHTML|localStorage/);
});

test("timeline: the selection highlights no session (only the timeline flag)", () => {
  const t = tree("a");
  const route = parseRoute("#/timeline");
  const resolved = resolveRoute(route, trees(t), [sum("a")], []);
  assert.deepEqual(selectionOf(route, resolved, trees(t)), { timeline: true });
});

test("usage: the selection highlights no session (only the usage flag) [lc67 C2-T1a]", () => {
  const t = tree("a");
  const route = parseRoute("#/usage");
  const resolved = resolveRoute(route, trees(t), [sum("a")], []);
  assert.deepEqual(selectionOf(route, resolved, trees(t)), { usage: true });
});

test("the Classic queue page is gone [lc63 T6]: a queue bookmark is only a redirect (it selects its session), Selection has no `queue` flag and the status bar no \"Queue\" part", () => {
  const t = trees(tree("a"));
  const route = parseRoute("#/s/a/queue");
  const resolved = resolveRoute(route, t, [sum("a")], []);
  assert.deepEqual(resolved, { kind: "redirect", hash: "#/s/a/room/queue" });
  assert.deepEqual(selectionOf(route, resolved, t), { session: "a" });
  const src = readFileSync(new URL("./shellstate.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\bqueue\?: true|queue: true|"Queue"/);
  assert.match(emptyMessage(parseRoute("#/s/gone/queue"), [sum("a")]), /^Session gone was not found\.$/);
  assert.match(emptyMessage(parseRoute("#/s/a/queue"), [sum("a", "stopped")]), /a.*stopped/i);
});

test("room selection: the session only, no tab, no space, no pane", () => {
  const t = trees(tree("a"));
  const route = parseRoute("#/s/a/room");
  const resolved = resolveRoute(route, t, [sum("a")], []);
  assert.deepEqual(selectionOf(route, resolved, t), { session: "a", room: true });
  assert.deepEqual(selectionOf(route, resolved, new Map()), { session: "a", room: true }, "no tree needed");
  assert.ok(tabRows(t.get("a"), { session: "a", room: true }).every((r) => !r.selected));
  assert.deepEqual(spaceRows(t.get("a"), { session: "a", room: true }).filter((r) => r.selected), []);
});

test("room selection: the queue view of the room is told apart (the sidebar marks Worker queue, not Team room)", () => {
  const t = trees(tree("a"));
  const route = parseRoute("#/s/a/room/queue");
  assert.deepEqual(selectionOf(route, resolveRoute(route, t, [sum("a")], []), t), { session: "a", room: true, roomQueue: true });
});

test("navSession [lc76-p3]: the selected session; on a page without one the remembered session, never a stopped or deleted one; else the first running (the home route's rule)", () => {
  const list = [sum("a", "stopped"), sum("b"), sum("c"), sum("d", "disconnected")];
  assert.equal(navSession("a", "c", list, []), "a", "a selected session wins, whatever its state");
  assert.equal(navSession(undefined, "c", list, []), "c");
  assert.equal(navSession(undefined, "d", list, []), "d", "disconnected is showable");
  assert.equal(navSession(undefined, "c", list, undefined), "c", "the remembered one needs no order");
  for (const gone of ["a", "deleted", undefined]) assert.equal(navSession(undefined, gone, list, []), "b", String(gone));
  assert.equal(navSession(undefined, undefined, list, ["c", "b"]), "c", "the owner's order");
  assert.equal(navSession(undefined, undefined, list, undefined), undefined, "the order has not arrived: no jump later");
  assert.equal(navSession(undefined, "a", [sum("a", "stopped")], []), undefined);
});

test("[lc76-p3] the Shell points the navigation (sidebar, My team, Terminals, phone bar) at navSession and keeps the selection for what is marked current", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const shell = read("./Shell.tsx");
  const side = read("./Sidebar.tsx");
  assert.match(shell, /navSession\(sel\.session, lastShown\.current, list, orderKnown \? order : undefined\)/);
  assert.match(shell, /const tree = navName !== undefined \? all\.get\(navName\) : undefined;/);
  assert.match(shell, /navSession: navName,[\s\S]*?<Sidebar \{\.\.\.side\}/);
  assert.match(side, /const session = p\.navSession;/);
  assert.match(side, /navInputOf\(\{ sessions: p\.sessions, sel: \{ \.\.\.p\.sel, session \}/);
  assert.match(side, /selected=\{p\.sel\.session\}/, "no session row is marked current for a remembered session");
});
