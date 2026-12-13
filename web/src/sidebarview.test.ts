// The sidebar declutter rules [lc46 U3].
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentLine, groupHeadShown, showSpaces } from "./sidebarview.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("showSpaces: hidden for no space, or one space named like the session; shown otherwise", () => {
  assert.equal(showSpaces([], "a"), false);
  assert.equal(showSpaces([{ label: "a" }], "a"), false);
  assert.equal(showSpaces([{ label: "main" }], "a"), true);
  assert.equal(showSpaces([{ label: "a" }, { label: "b" }], "a"), true);
  assert.equal(showSpaces([{ label: "a" }], undefined), true);
});

test("groupHeadShown: only grouped mode, and not for the single group named like the session", () => {
  assert.equal(groupHeadShown(false, 1, "x", "a"), false);
  assert.equal(groupHeadShown(true, 1, "a", "a"), false);
  assert.equal(groupHeadShown(true, 1, "main", "a"), true);
  assert.equal(groupHeadShown(true, 2, "a", "a"), true);
  assert.equal(groupHeadShown(true, 1, "a", undefined), true);
});

test("agentLine: grouped dims the tab, flat dims 'space · tab'", () => {
  const r = { space: "s", tab: "t", label: "claude" };
  assert.deepEqual(agentLine(r, true), { dim: "t", main: "claude" });
  assert.deepEqual(agentLine(r, false), { dim: "s · t", main: "claude" });
});

test("Sidebar.tsx: one line per agent, spaces and group heading gated, the session menu stays", () => {
  const src = read("Sidebar.tsx");
  assert.match(src, /<span class="row-dim">\{line\.dim\}<\/span> <span class="row-title">\{line\.main\}<\/span>/);
  assert.doesNotMatch(src, /<span class="row-sub">\{r\.label\}/);
  assert.match(src, /showSpaces\(spaces, sname\)/);
  assert.match(src, /groupHeadShown\(grouped, groups\.length, g.space, sname\)/);
  for (const id of ["agent-row", "space-row", "session-menu", "session-stop", "session-start", "session-delete", "order-edit"]) assert.ok(src.includes(`data-testid="${id}"`), id);
  assert.doesNotMatch(src, /\sstyle=/);
});

test("app.css: pinned foot, one-line agent row, the session menu is an absolute popover", () => {
  const css = read("app.css");
  assert.match(css, /\.sidebar-foot\s*{[^}]*position:\s*sticky[^}]*bottom:\s*0[^}]*z-index:\s*\d[^}]*background:\s*var\(--bg\)/);
  assert.match(css, /\.sidebar-foot\s*{[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.row-wrap\s*{[^}]*position:\s*relative/);
  assert.match(css, /\.row-menu-body\s*{[^}]*position:\s*absolute[^}]*right:\s*var\(--space-2\)[^}]*z-index:\s*\d/);
  assert.match(css, /\.row-dim\s*{[^}]*color:\s*var\(--muted\)/);
  assert.doesNotMatch(css.match(/\.row-dim[^{]*{[^}]*}/)?.[0] ?? "", /#[0-9a-fA-F]{3,8}\b/);
});
