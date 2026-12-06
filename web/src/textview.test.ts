import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TERM_TEXT_IDS, UI_TEXT_IDS } from "./textsize.ts";
import { TERM_TEXT_LABELS, TEXT_NOTES, UI_TEXT_LABELS } from "./textview.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("every id has a distinct, non-empty label", () => {
  assert.deepEqual(UI_TEXT_IDS.map((i) => UI_TEXT_LABELS[i]), ["Default", "Large", "Extra large"]);
  assert.deepEqual(TERM_TEXT_IDS.map((i) => TERM_TEXT_LABELS[i]), ["Auto", "12 px", "14 px", "16 px", "18 px"]);
  assert.deepEqual(Object.keys(UI_TEXT_LABELS).sort(), [...UI_TEXT_IDS].sort());
  assert.deepEqual(Object.keys(TERM_TEXT_LABELS).sort(), [...TERM_TEXT_IDS].sort()); // (integer-like keys are listed first by the engine: compare as sets)
  assert.equal(new Set(Object.values(TERM_TEXT_LABELS)).size, TERM_TEXT_IDS.length);
});

test("the three notes are non-empty, free of undefined and say what the spec says", () => {
  for (const t of Object.values(TEXT_NOTES)) { assert.ok(t.length > 20); assert.ok(!/undefined|null|\[object/.test(t), t); }
  assert.equal(TEXT_NOTES.device, "This device only. The home-screen app on an iPhone keeps its own choice.");
  assert.equal(TEXT_NOTES.fill, "On a desktop in fill mode a bigger text size makes herdr resize the panes, like resizing the window.");
  assert.equal(TEXT_NOTES.phone, "On a phone a wider pane scrolls sideways.");
});

test("SettingsPanel: the test ids exist, no style attribute, no raw HTML, and the text section never touches settingsStatus", () => {
  const src = read("SettingsPanel.tsx");
  assert.match(src, /data-testid=\{`ui-text-\$\{id\}`\}|testPrefix="ui-text"/);
  assert.match(src, /testPrefix="term-text"/);
  const chipSrc = read("ChipGroup.tsx"); // the chips' markup is the shared ChipGroup module
  assert.match(chipSrc, /data-testid=\{`\$\{testPrefix\}-\$\{id\}`\}/);
  assert.doesNotMatch(src, /\bstyle=/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
  const a = src.indexOf("function InterfaceTextControl");
  const b = src.indexOf("/** Alerts for the lead agent");
  assert.ok(a > 0 && b > a, "the text size controls sit before the notifications control");
  const text = src.slice(a, b) + chipSrc;
  assert.doesNotMatch(text, /settingsStatus|setPalette|setAlertDelay|send\(/, "local values: no 'Saved' line, nothing is sent");
  assert.match(text, /role="radiogroup"/);
  assert.match(text, /aria-checked=/);
  assert.match(text, /class="delay-chip"/, "the delay chips' markup and style");
  assert.match(src, /id: "text", title: "Text size"/);
});

test("the text size section reads and writes only through textsize.ts", () => {
  const src = read("SettingsPanel.tsx");
  assert.match(src, /import \{[^}]*setTermText[^}]*setUiText[^}]*\} from "\.\/textsize\.ts"|import \{[^}]*setUiText[^}]*setTermText[^}]*\} from "\.\/textsize\.ts"/);
  assert.doesNotMatch(src, /localStorage/);
});
