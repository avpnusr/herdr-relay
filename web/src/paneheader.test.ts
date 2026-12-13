// The pane header diet [lc46 U1]: which button is bright, when the pane menu exists, and the source pins of the header.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus } from "../../src/shared/protocol.ts";
import { escapeClosesMenu, menuHasContent, replyIsPrimary } from "./paneheader.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("replyIsPrimary: Reply is the bright button only when the pane is blocked or done", () => {
  assert.equal(replyIsPrimary("blocked"), true);
  assert.equal(replyIsPrimary("done"), true);
  for (const s of ["working", "idle", "unknown", undefined] as (AgentStatus | undefined)[]) assert.equal(replyIsPrimary(s), false, String(s));
});

test("menuHasContent: the menu button exists only when it would not be empty", () => {
  assert.equal(menuHasContent({ cwd: undefined, chip: false, zoomable: false }), false);
  assert.equal(menuHasContent({ cwd: "", chip: false, zoomable: false }), false);
  assert.equal(menuHasContent({ cwd: "/a", chip: false, zoomable: false }), true);
  assert.equal(menuHasContent({ chip: true, zoomable: false }), true);
  assert.equal(menuHasContent({ chip: false, zoomable: true }), true);
});

test("PaneHeader.tsx: Take control is quiet, Reply is primary by state, the menu holds dir/size/zoom, double click zooms", () => {
  const src = read("PaneHeader.tsx");
  assert.doesNotMatch(src, /class="primary" data-testid="take-control"/);
  assert.match(src, /data-testid="take-control"/);
  assert.match(src, /class=\{`reply-btn\$\{replyIsPrimary\(p\.status\) \? " primary" : ""\}`\}/);
  assert.doesNotMatch(src, /aria-haspopup|role="menu"/, "plain buttons: no false menu semantics");
  assert.match(src, /aria-expanded=\{open\}/);
  assert.match(src, /aria-label=\{`More for \$\{p\.label\}`\}/);
  assert.match(src, /<div class="pane-menu-body" data-testid="pane-menu-body">/);
  assert.match(src, /useDismiss\(open, wrap, close\)/);
  for (const id of ["pane-size", "pane-zoom"]) assert.match(src, new RegExp(`data-testid="${id}"`));
  // the directory, the size chip and Zoom are inside the menu body (after its opening tag), nowhere in the visible header
  const body = src.slice(src.indexOf('<div class="pane-menu-body"'));
  for (const marker of ['class="pane-menu-dir"', 'data-testid="pane-size"', 'data-testid="pane-zoom"']) assert.ok(body.includes(marker), marker);
  assert.doesNotMatch(src.slice(0, src.indexOf('<div class="pane-menu-body"')), /chip-dir|data-testid="pane-size"|data-testid="pane-zoom"/);
  assert.match(src, /onDblClick=\{dbl\}/);
  assert.match(src, /closest\("button, \.pane-menu-wrap, \.chip"\)/);
  assert.doesNotMatch(src, /\sstyle=/);
});

test("app.css: the pane menu is an absolute popover that is not clipped by the one-line cell header; the wrap rule counts a 5th child", () => {
  const css = read("app.css");
  assert.match(css, /\.pane-menu-wrap\s*{[^}]*position:\s*relative/);
  assert.match(css, /\.pane-menu-body\s*{[^}]*position:\s*absolute[^}]*right:\s*0[^}]*z-index:/);
  assert.match(css, /\.cell-head-cell:has\(\.pane-menu-body\)\s*{[^}]*overflow:\s*visible/);
  assert.match(css, /\.cell-head-cell:has\(\.cell-actions > :nth-child\(5\)\)\s*{[^}]*flex-wrap:\s*wrap/);
  assert.doesNotMatch(css, /\.chip-dir/);
  assert.doesNotMatch(css.match(/\.pane-menu-body\s*{[^}]*}/)?.[0] ?? "", /#[0-9a-fA-F]{3,8}\b|rgb\(/);
});

test("escapeClosesMenu: only Escape", () => {
  assert.equal(escapeClosesMenu({ key: "Escape" }), true);
  for (const k of ["Enter", "Tab", "a", "ArrowDown"]) assert.equal(escapeClosesMenu({ key: k }), false, k);
});

test("PaneHeader.tsx [fix1]: while open, Escape is taken in the CAPTURE phase and consumed; focus returns to the button only from inside; keyboard Zoom keeps the focus", () => {
  const src = read("PaneHeader.tsx");
  assert.match(src, /if \(!open\) return;[\s\S]*document\.addEventListener\("keydown", on, true\);\s*return \(\) => document\.removeEventListener\("keydown", on, true\);\s*}, \[open\]\);/);
  assert.match(src, /if \(!escapeClosesMenu\(e\)\) return;\s*e\.preventDefault\(\); e\.stopPropagation\(\);/);
  assert.match(src, /const inside = wrap\.current\?\.contains\(document\.activeElement\) === true;[\s\S]*if \(inside\) menuBtn\.current\?\.focus\(\);/);
  assert.match(src, /const kb = e\.detail === 0; close\(\); p\.onZoom\(\); if \(kb\) menuBtn\.current\?\.focus\(\);/);
});

test("app.css [fix1]: an open pane menu is not clipped by the frame and its cell paints above the neighbours; the roles fold keeps its marker", () => {
  const css = read("app.css");
  assert.match(css, /\.term-frame:has\(\.pane-menu-body\)\s*{[^}]*overflow:\s*visible/);
  assert.match(css, /\.cell:has\(\.pane-menu-body\)\s*{[^}]*z-index:\s*5/);
  assert.match(css, /\.team-roles-fold summary\s*{[^}]*display:\s*list-item/);
  assert.doesNotMatch(css.match(/\.team-roles-fold summary\s*{[^}]*}/)?.[0] ?? "", /display:\s*flex/);
});
