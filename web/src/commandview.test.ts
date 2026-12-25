// lc67 C2-T3: the command menu's pure view rules (active row, ids, headers, texts, shortcut label, what a chosen item does) and the one place its input is gathered.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionSummary, SessionTree, PaneNode } from "../../src/shared/protocol.ts";
import { commandInputOf } from "./commandinput.ts";
import { type CommandItem } from "./commanditems.ts";
import { headerAt, moveActive, optionId, resultsText, shortcutOf } from "./commandview.ts";
import { runCommand, type RunDeps } from "./commandrun.ts";
import { navInputOf, navEntries } from "./sidebarview.ts";

const it = (id: string, group: CommandItem["group"]): CommandItem => ({ id, group, label: id, icon: "plus", run: { href: "#/x" } });

test("moveActive: arrows wrap in both directions, Home and End jump, nothing to move in an empty list", () => {
  assert.equal(moveActive("down", 0, 3), 1);
  assert.equal(moveActive("down", 2, 3), 0, "wraps to the first");
  assert.equal(moveActive("up", 0, 3), 2, "wraps to the last");
  assert.equal(moveActive("up", 2, 3), 1);
  assert.equal(moveActive("home", 2, 3), 0);
  assert.equal(moveActive("end", 0, 3), 2);
  assert.equal(moveActive("down", -1, 3), 0);
  assert.equal(moveActive("up", -1, 3), 2);
  for (const k of ["down", "up", "home", "end"] as const) assert.equal(moveActive(k, 0, 0), -1, k);
  assert.equal(moveActive("run", 1, 3), undefined, "not a move");
  assert.equal(moveActive("close", 1, 3), undefined);
});

test("optionId: the ROW INDEX (item ids carry raw herdr text and are never put in the DOM)", () => {
  assert.equal(optionId(0), "cmd-opt-0");
  assert.equal(optionId(12), "cmd-opt-12");
});

test("headerAt: a header where the group changes (and above the first row), none between rows of one group", () => {
  const rows = [it("a", "Actions"), it("b", "Actions"), it("c", "Pages"), it("d", "Actions")];
  assert.deepEqual(rows.map((_, i) => headerAt(rows, i)), ["Actions", undefined, "Pages", "Actions"]);
});

test("resultsText: the live region says how many results, or that there are none", () => {
  assert.equal(resultsText(0), "No results");
  assert.equal(resultsText(1), "1 result");
  assert.equal(resultsText(7), "7 results");
});

test("shortcutOf: Cmd+K on Apple platforms, Ctrl+K elsewhere (the Shell accepts both)", () => {
  assert.deepEqual(shortcutOf("MacIntel"), { label: "Cmd+K", kbd: "⌘K" });
  assert.deepEqual(shortcutOf("iPhone"), { label: "Cmd+K", kbd: "⌘K" });
  assert.deepEqual(shortcutOf("Linux x86_64"), { label: "Ctrl+K", kbd: "Ctrl K" });
  assert.deepEqual(shortcutOf(""), { label: "Ctrl+K", kbd: "Ctrl K" });
});

function deps(): RunDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    setHash: (h) => calls.push(`hash ${h}`), newSession: () => calls.push("new"), settings: () => calls.push("settings"), panel: (s) => calls.push(`panel ${s}`),
    signOut: () => calls.push("signout"), agent: (s, p) => calls.push(`agent ${s} ${p}`),
  };
}

test("runCommand: an href sets the hash; a call goes to its dependency; an agent is a call, never a hash", () => {
  const d = deps();
  runCommand({ href: "#/timeline" }, d);
  runCommand({ call: "newSession" }, d);
  runCommand({ call: "settings" }, d);
  runCommand({ call: "panel", arg: "quota" }, d);
  runCommand({ call: "signout" }, d);
  runCommand({ call: "agent", session: "alpha", pane: "w1:p2" }, d);
  assert.deepEqual(d.calls, ["hash #/timeline", "new", "settings", "panel quota", "signout", "agent alpha w1:p2"]);
});

test("runCommand: only an in-app hash is ever assigned (an href that is not '#/...' is dropped)", () => {
  const d = deps();
  runCommand({ href: "javascript:alert(1)" }, d);
  runCommand({ href: "https://evil.example/" }, d);
  runCommand({ href: "//evil.example" }, d);
  assert.deepEqual(d.calls, []);
});

const ses = (name: string): SessionSummary => ({ name, state: "running", directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
const pane = (id: string): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle" });
const tree = (name: string, instance = "i"): SessionTree => ({ name, instance, workspaces: [], panes: { "w1:p1": pane("w1:p1") } });

test("navInputOf: the sidebar's inline input, extracted: the session's state, the selection, the counts", () => {
  const sel = { session: "alpha" };
  const n = navInputOf({ sessions: [ses("alpha")], sel, ideasCount: "3", queue: undefined });
  assert.deepEqual(n, { session: "alpha", state: "running", sel, ideasCount: "3", queueCount: undefined });
  assert.equal(navEntries(n).length, 7, "a running session has its seven pages");
  assert.equal(navInputOf({ sessions: [], sel: {}, queue: undefined }).state, undefined);
  const q = { a: { state: "ok", workers: [{ queuedCount: 2, running: {} }] }, session: "alpha" } as never;
  assert.equal(navInputOf({ sessions: [ses("alpha")], sel, queue: q }).queueCount, 3, "waiting plus running");
  assert.equal(navInputOf({ sessions: [ses("beta")], sel: { session: "beta" }, queue: q }).queueCount, undefined, "another session's answer is not this one's");
});

test("commandInputOf: pages from the sidebar's entries, agents only from the SELECTED session's own tree, ideas only with a session", () => {
  const base = { sessions: [ses("alpha")], order: [], ideasCount: undefined, queue: undefined, ideas: [], now: 1 };
  const a = commandInputOf({ ...base, sel: { session: "alpha" }, tree: tree("alpha") });
  assert.equal(a.nav.session, "alpha");
  assert.equal(a.cards.length, 1, "one agent card");
  assert.equal(commandInputOf({ ...base, sel: { session: "alpha" }, tree: tree("beta") }).cards.length, 0, "a tree of another session is not shown");
  assert.equal(commandInputOf({ ...base, sel: { session: "alpha" }, tree: tree("alpha", "") }).cards.length, 0, "a tree without an instance is not live");
  assert.equal(commandInputOf({ ...base, sel: {}, tree: tree("alpha") }).cards.length, 0, "no selected session: no agents");
  assert.deepEqual(commandInputOf({ ...base, sel: {}, tree: undefined }).ideas, []);
});
