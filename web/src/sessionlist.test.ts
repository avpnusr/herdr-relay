// [lc63 T1a-1] The session section of the sidebar is its own component (SessionList.tsx), and the phone breakpoint has ONE source (breakpoint.ts). No visible change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PHONE_MAX, PHONE_QUERY } from "./breakpoint.ts";
import { cssFile } from "./csssource.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("SessionList.tsx owns the rows, the order mode and its focus handling; Sidebar.tsx only places it", () => {
  const list = read("SessionList.tsx");
  const side = read("Sidebar.tsx");
  assert.match(list, /export function SessionList\(/);
  for (const name of ["SessionRow", "OrderRow"]) {
    assert.match(list, new RegExp(`function ${name}\\(`), name);
    assert.doesNotMatch(side, new RegExp(`function ${name}\\(`), `${name} left Sidebar.tsx`);
  }
  for (const id of ["session-row", "session-menu", "session-new", "session-pending", "order-edit", "order-done", "order-reset", "order-up", "order-down", "order-live", "order-status", "container-tag"]) {
    assert.ok(list.includes(`data-testid="${id}"`), `${id} is in SessionList.tsx`);
    assert.ok(!side.includes(`data-testid="${id}"`), `${id} is no longer in Sidebar.tsx`);
  }
  assert.match(side, /import \{ SessionList \} from "\.\/SessionList\.tsx";/);
  assert.match(side, /<SessionList\b/);
  for (const cb of ["onNavigate", "onStop", "onStart", "onDelete", "onNew"]) assert.ok(side.includes(`${cb}={p.${cb}}`), `${cb} is passed through`);
  assert.ok(side.includes("selected={p.sel.session}") && side.includes("progress={p.progress}") && side.includes("order={p.order}") && side.includes("loaded={p.loaded}"), "the selection, progress, order and loaded flag are passed");
  assert.match(list, /selected=\{s\.name === selected\}/, "the selected row follows the prop");
  assert.match(list, /<section ref=\{section\} class="sidebar-section" aria-label="sessions">/, "the section keeps its markup");
  for (const dead of ["useDismiss", "orderview", "sessionorder", "containersStatus", "pendingRows", "stepText"]) assert.doesNotMatch(side, new RegExp(dead), `${dead} left Sidebar.tsx`);
  assert.doesNotMatch(list, /dangerouslySetInnerHTML|\sstyle=/);
});

test("the focus of a moved row is looked up in the session section (not in the aside): the list needs no ancestor", () => {
  const list = read("SessionList.tsx");
  assert.match(list, /section\.current\?\.querySelectorAll<HTMLElement>\(`\[data-testid="order-\$\{moved\.which\}"\]`\)/);
  assert.doesNotMatch(list, /aside/);
});

test("the phone breakpoint has one source: breakpoint.ts; chrome.css (the drawer) says the same number; no other source file spells it", () => {
  assert.equal(PHONE_MAX, 719);
  assert.equal(PHONE_QUERY, "(max-width: 719px)");
  assert.match(cssFile("chrome.css"), /@media \(max-width: 719px\) {\n  \.shell {/, "the drawer block of chrome.css");
  for (const f of readdirSync(new URL(".", import.meta.url), { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(f) || /\.test\.ts$/.test(f) || f === "breakpoint.ts") continue;
    assert.doesNotMatch(read(f), /(?<!\d)719(?!\d)/, `${f} must import breakpoint.ts instead of repeating the number`);
  }
  for (const f of ["MainArea.tsx", "TimelineView.tsx", "Shell.tsx", "sidebarwidth.ts"]) assert.match(read(f), /from "\.\/breakpoint\.ts"/, f);
});
