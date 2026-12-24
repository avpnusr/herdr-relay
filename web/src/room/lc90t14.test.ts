// lc90 t14: layout faults seen in the real run. No layout engine here: these pin the rules; the pictures were looked at by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roomCssSource } from "../csssource.ts";

const css = roomCssSource().replace(/\/\*[\s\S]*?\*\//g, "");
const src = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const body = (sel: string): string => {
  const at = css.indexOf(`${sel} {`);
  assert.ok(at >= 0, sel);
  return css.slice(at, css.indexOf("}", at));
};

test("1, 2: the model row has its own full-width line under the whole header; the name wraps, never cut; Change goes below if there is no room", () => {
  assert.match(css, /\.r-dh \{ flex-wrap: wrap; row-gap: [^}]*\}/);
  assert.match(body(".r-dh > .r-dh-mrow"), /flex: 0 0 100%;[^}]*flex-wrap: wrap;/);
  assert.match(body(".r-dh-mrow .r-mdl"), /height: auto;[^}]*white-space: normal;/);
  assert.match(body(".r-dh-mrow .r-mdl-nm"), /overflow-wrap: anywhere;/);
  assert.match(src("DrawerHeader.tsx"), /\n {6}<\/div>\n(?: {6}\{done [^\n]*\n)? {6}\{\/\*[^\n]*\*\/\}\n {6}<div class="r-dh-line r-dh-mrow">/, "a child of the header, not of the name column");
});

test("1: a wrapped model name starts at the left of its chip (a button centres text by default)", () => {
  assert.match(css, /\.r-dh-mrow \.r-mdl \{[^}]*text-align: start/);
});

test("4: the confirm step keeps its note and buttons apart", () => {
  assert.match(body(".r-ms-confirm"), /display: flex; flex-direction: column; gap: \d+px/);
});

test("5: the status line does not stick to the tab underline", () => {
  assert.match(body(".r-ms-line"), /margin: 8px 22px;/);
});

test("7: the bottom button under the picker leaves it, so it is not called Back", () => {
  assert.match(src("../NewSessionDialog.tsx"), /data-testid="model-picker-close" onClick=\{closePicker\}>Cancel<\/button>/);
});

test("8: phone banner: task and age on one baseline, and room under the Decision inbox button", () => {
  assert.match(body(".r-hero-ask-meta"), /align-items: baseline;/);
  assert.match(body(".r-hdr.is-bare .r-hdr-tools"), /margin-bottom: \d+px/);
});

test("10: the pending mark on a card has a name and a title", () => {
  assert.match(src("ProviderLogo.tsx"), /data-testid="tile-pending" role="img" aria-label="Model change waiting" title="Model change waiting">…</);
});
