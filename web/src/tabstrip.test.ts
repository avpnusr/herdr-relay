// The inline tab rename form: source checks of TabStrip.tsx (node --test cannot load .tsx), like css.test.ts reads the CSS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("TabStrip.tsx", import.meta.url), "utf8");
const form = src.slice(src.indexOf("function RenameForm"), src.indexOf("export function TabStrip"));
const strip = src.slice(src.indexOf("export function TabStrip"));

test("the test ids exist", () => {
  for (const id of ["tab-rename", "tab-rename-form", "tab-rename-input", "tab-rename-save", "tab-rename-cancel"]) assert.match(src, new RegExp(`data-testid="${id}"`), id);
  assert.match(src, /aria-label=\{`Rename tab \$\{t\.label\}`\}/);
});

test("the form is not inside an <a>: the link is swapped for the form", () => {
  assert.doesNotMatch(form, /<a[ >]/);
  assert.match(strip, /open !== undefined && open\.tab === t\.tabId\s*\? <RenameForm/);
  const a = strip.indexOf("<a\n");
  const aEnd = strip.indexOf("</a>");
  assert.ok(a > 0 && aEnd > a);
  assert.doesNotMatch(strip.slice(a, aEnd), /<input|<form|RenameForm/, "no input inside the link");
});

test("input attributes: iOS-friendly, no autocomplete, no history", () => {
  for (const re of [/enterkeyhint="done"/, /autocomplete="off"/, /autocorrect="off"/, /autocapitalize="off"/, /spellcheck=\{false\}/, /maxLength=\{80\}/]) assert.match(form, re, String(re));
});

test("no style attribute, no raw HTML, no browser storage", () => {
  assert.doesNotMatch(src, /\bstyle=/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/);
  assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie|indexedDB/);
});

test("the input value is the draft, never a tab label of the tree", () => {
  assert.match(form, /value=\{field\.draft\}/);
  assert.doesNotMatch(form, /value=\{[^}]*label/i);
});

test("both form buttons prevent the focus move on pointer down (iOS blur would cancel before the click)", () => {
  for (const id of ["tab-rename-save", "tab-rename-cancel"]) {
    const line = form.split("\n").find((l) => l.includes(`data-testid="${id}"`)) ?? "";
    assert.match(line, /onPointerDown=\{keep\}/, id);
  }
  assert.match(src, /const keep = \(e: Event\) => e\.preventDefault\(\)/);
  const pencil = strip.split("\n").find((l) => l.includes('data-testid="tab-rename"')) ?? "";
  assert.match(pencil, /onPointerDown=\{keep\}/);
});

test("Esc stops propagation and cancels; submit prevents the default and saves; focus-out cancels but never while saving", () => {
  assert.match(form, /e\.key === "Escape"\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); cancelRename\(\); \}/);
  assert.match(form, /onSubmit=\{\(e\) => \{ e\.preventDefault\(\); submitRename\(\); \}\}/);
  assert.match(form, /onFocusOut=\{\(e\) => \{ if \(field\.status !== "saving" && !form\.current\?\.contains\(e\.relatedTarget as Node \| null\)\) cancelRename\(\); \}/);
});

test("the field is focused and selected in a layout effect on mount (inside the opening tap)", () => {
  assert.match(form, /useLayoutEffect\(\(\) => \{ input\.current\?\.focus\(\); input\.current\?\.select\(\); \}, \[\]\)/);
});

test("double click opens the field only on the ACTIVE tab; an inactive tab still only navigates", () => {
  assert.match(strip, /onDblClick=\{t\.selected \? \(e\) => \{ e\.preventDefault\(\); openRename\(session, t\.tabId\); \} : undefined\}/);
  assert.match(strip, /\{t\.selected && \(\s*<button type="button" class="tab-pencil"/);
});

test("the hint line and the reason are text nodes", () => {
  assert.match(src, /Scripts that find tabs by name use this name\./);
  assert.match(src, /role="alert" data-testid="tab-rename-reason">\{reason\}</);
});
