// lc67 C1-T4a: "My team" in the sidebar. The rows and the stored open flag are pure (sidebarteam.ts); SidebarTeam.tsx is pinned as source text (node cannot import .tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { buildCards } from "./room/roomview.ts";
import { TEAM_KEY, badgeFor, commitTeamOpen, readTeamOpen, teamRows } from "./sidebarteam.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("SidebarTeam.tsx");
const pane = (id: string, name: string | undefined, status: AgentStatus): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, ...(name !== undefined ? { agentName: name } : {}) });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const NOW = 1_000_000;

test("teamRows: one row per agent in the room's order, with the person's name, the role, a test id of the pane and an accessible name that says the state in words", () => {
  const cards = buildCards({ tree: tree(pane("w1:p1", undefined, "idle"), pane("w1:p2", "backend", "working"), pane("w1:p3", "<b>x</b>", "done")), now: NOW });
  const rows = teamRows(cards, NOW);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.paneId).sort(), ["w1:p1", "w1:p2", "w1:p3"]);
  for (const r of rows) {
    assert.equal(r.testid, `side-team-${r.paneId}`);
    assert.match(r.name, new RegExp(`^${r.label}, [A-Z].*, .+\\. Open details\\.$`));
  }
  const w = rows.find((r) => r.paneId === "w1:p2")!;
  assert.equal(w.role, "backend", "the key stays (the command menu searches it)");
  assert.equal(w.name, `${w.label}, Backend developer, Working. Open details.`, "[lc76-2b] the friendly role name");
  assert.equal(w.status, "Working");
  assert.equal(w.word, "Working");
  assert.equal(w.badge, "work");
  assert.equal(rows.find((r) => r.paneId === "w1:p1")!.role, "lead");
  assert.ok(!rows.some((r) => /[<>]/.test(r.role)), "the role is the sanitized one of the cards");
});

test("teamRows [lc76-p3]: the row shows the tile's one word so it is not cut; the spoken name keeps the long text", () => {
  const cards = buildCards({ tree: tree(pane("w1:p1", "backend", "done"), pane("w1:p2", "tests", "blocked")), now: NOW });
  const done = { ...cards.find((c) => c.paneId === "w1:p1")!, state: "waiting" as const, waiting: { on: "backend" } };
  const [w, b] = teamRows([done as never, cards.find((c) => c.paneId === "w1:p2")!], NOW);
  assert.equal(w!.word, "Waiting");
  assert.match(w!.name, /, Waiting for .+\. Open details\.$/);
  assert.equal(b!.word, "Needs you");
  assert.match(b!.name, /, Needs your approval\. Open details\.$/);
  assert.match(src, /<span class="side-tm-st">\{r\.word\}<\/span>/);
});

test("teamRows: nothing for no agents; a shell pane is not an agent", () => {
  assert.deepEqual(teamRows([], NOW), []);
  assert.deepEqual(teamRows(buildCards({ tree: tree({ paneId: "w1:p9", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "" }), now: NOW }), NOW), []);
});

test("badgeFor: working, done, needs-somebody, paused get a badge; idle, unknown none (no new state names)", () => {
  assert.equal(badgeFor("working"), "work");
  assert.equal(badgeFor("done"), "done");
  for (const s of ["waiting", "input", "blocked"] as const) assert.equal(badgeFor(s), "attn", s);
  assert.equal(badgeFor("paused"), "pause");
  for (const s of ["idle", "unknown"] as const) assert.equal(badgeFor(s), undefined, s);
});

test("the open flag: expanded by default; only the collapsed state is stored, under its own key; storage that throws means the default", () => {
  assert.equal(TEAM_KEY, "hw.sidebar.team");
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
  assert.equal(readTeamOpen(store), true);
  commitTeamOpen(store, false);
  assert.equal(mem.get(TEAM_KEY), "0");
  assert.equal(readTeamOpen(store), false);
  commitTeamOpen(store, true);
  assert.equal(mem.has(TEAM_KEY), false);
  assert.equal(readTeamOpen(store), true);
  mem.set(TEAM_KEY, "junk");
  assert.equal(readTeamOpen(store), true, "anything but 0 is open");
  const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
  assert.equal(readTeamOpen(bad), true);
  assert.doesNotThrow(() => commitTeamOpen(bad, false));
});

test("SidebarTeam.tsx: a collapsible section with aria-expanded and aria-controls, the toggle test id, the stored flag", () => {
  assert.match(src, /data-testid="side-team-toggle"/);
  assert.match(src, /aria-expanded=\{open\}/);
  assert.match(src, /aria-controls="side-team-list"/);
  assert.match(src, /id="side-team-list"/);
  assert.match(src, /readTeamOpen\(browserStore\(\)\)/);
  assert.match(src, /commitTeamOpen\(browserStore\(\), /);
  assert.match(src, /aria-label=\{open \? "Collapse my team" : "Expand my team"\}/);
  assert.match(src, /<Icon name=\{open \? "chevron-down" : "chevron-right"\} \/>/, "an icon, not a text glyph");
  assert.doesNotMatch(src, /[▾▸]/);
  assert.ok(src.split("\n").length < 200);
});

test("SidebarTeam.tsx: rows are buttons that call openAgent and go to the room unless already on its plain page; NEVER a terminal link", () => {
  assert.doesNotMatch(src, /terminalsHref|#\/terminals|\/terminals|tabHref|<a /);
  assert.match(src, /<button type="button" class="side-tm" data-testid=\{r\.testid\}/);
  assert.match(src, /goToAgent\(session, paneId, roomHome\);/, "the request and the navigation live in room/openagent.ts");
  assert.doesNotMatch(src, /openAgent\(|location\.hash|roomHref/);
  assert.match(src, /onNavigate\(\)/);
  assert.match(src, /onClick=\{\(\) => go\(r\.paneId\)\}/);
  assert.match(src, /<Avatar card=\{r\.card\} size=\{28\} badge=\{r\.badge\} \/>/);
});

test("SidebarTeam.tsx: text only, no style attribute, no innerHTML; the role is bidi-safe", () => {
  assert.doesNotMatch(src, /\sstyle=|innerHTML|dangerouslySetInnerHTML/);
  assert.match(src, /const role = roleLine\(r\.label, r\.role\);/);
  assert.match(src, /<span class="side-tm-role" dir="auto">\{role\}<\/span>/, "[lc76-2b] the friendly name is what is shown");
});

test("SidebarTeam.tsx: mounted once by the Sidebar, with the room's cards", () => {
  assert.equal((read("Sidebar.tsx").match(/<SidebarTeam\b/g) ?? []).length, 1);
});
