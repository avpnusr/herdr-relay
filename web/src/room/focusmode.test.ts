// lc85 F5: Focus Mode. The two keys (pure) and the wiring by its source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exitKey, focusKey } from "./focusmode.ts";
import { buildCards } from "./roomview.ts";
import { currentMissions } from "./workview.ts";

const ev = (over: Record<string, unknown> = {}) => ({ key: "F", code: "KeyF", altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, defaultPrevented: false, target: { tagName: "BODY", closest: () => null }, ...over });
const field = { tagName: "TEXTAREA", closest: () => null };
const term = { tagName: "DIV", closest: (s: string) => (s.includes(".xterm") ? {} : null) };

test("focusKey: Alt+Shift+F only, never from a text field, a terminal or while something is open", () => {
  assert.equal(focusKey(ev(), false), true);
  assert.equal(focusKey(ev(), true), false, "a drawer or dialog is open");
  for (const o of [{ altKey: false }, { shiftKey: false }, { ctrlKey: true }, { metaKey: true }, { code: "KeyG" }, { target: field }, { target: term }, { target: { tagName: "DIV", isContentEditable: true } }]) assert.equal(focusKey(ev(o), false), false, JSON.stringify(Object.keys(o)));
});

test("exitKey: Escape leaves only when nothing else is open (that closes first) and no field has the key", () => {
  const esc = { key: "Escape", code: "Escape", altKey: false, shiftKey: false };
  assert.equal(exitKey(ev(esc), false), true);
  assert.equal(exitKey(ev(esc), true), false);
  assert.equal(exitKey(ev({ ...esc, target: field }), false), false);
  assert.equal(exitKey(ev({ ...esc, defaultPrevented: true }), false), false);
  assert.equal(exitKey(ev(), false), false);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("wiring: a visible Exit, navigation hidden by the shell, idle agents and history by the room; the hero, the inbox link and the usage rings stay", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /data-testid="focus-toggle"[^\n]*focusOn \? "Exit focus" : "Focus"/);
  assert.match(page, /addEventListener\("keydown", on, true\)/); // capture: before a drawer's own Escape closes it
  assert.match(page, /if \(view !== undefined\) setFocused\(false\)/);
  assert.match(page, /c\.add\("is-focus"\);\s*return \(\) => c\.remove\("is-focus"\);/);
  const css = read("../shell.css");
  assert.match(css, /\.is-focus \.shell :is\([^)]*\.sidebar[^)]*\.top-switch[^)]*\.r-pnav[^)]*\)\s*\{\s*display: none/);
  assert.doesNotMatch(css, /is-focus[^{]*(top-usage|rings|banner)/);
  assert.match(css, /\.is-focus \.shell \.work \{ padding-bottom: env\(safe-area-inset-bottom\); \}/); // no empty strip where the phone bar was
  const room = read("room.css");
  assert.match(room, /\.r-main\[data-focus\] :is\(\.r-rest, \.r-away\)\s*\{\s*display: none/);
  assert.doesNotMatch(room, /is-focus[^{]*(r-hero|r-hdr|r-now\b|r-brief\b|r-dec-link)[^{]*\{\s*display: none/);
});

test("[lc89] Focus Mode names the current mission only when one was recorded with unfinished assigned work", () => {
  const a = (task: string, mission: string | undefined, state: "open" | "done") => ({ task, worker: "backend", from: "lead", by: "lead" as const, kind: "task" as const, title: task, dependsOn: [], at: 1, state, recordedFor: true, ...(mission !== undefined ? { mission } : {}), ...(state === "done" ? { doneAt: 2 } : {}) });
  const q = (...as: ReturnType<typeof a>[]) => ({ state: "ok" as const, holdAll: false, skipped: 0, workers: [], assignments: as });
  const cards = buildCards({ tree: { name: "shop", instance: "i", workspaces: [], panes: { "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", agentName: "backend", status: "working" } } }, now: 10 });
  assert.deepEqual(currentMissions(q(a("t1", "Checkout", "open"), a("t2", "Old", "done"), a("t3", undefined, "open")), cards, 10), ["Checkout"]);
  assert.deepEqual(currentMissions(q(a("t3", undefined, "open")), cards, 10), []);
  assert.deepEqual(currentMissions(undefined, cards, 10), []);
  const page = readFileSync(new URL("RoomPage.tsx", import.meta.url), "utf8");
  assert.match(page, /data-testid="focus-mission"/);
});
