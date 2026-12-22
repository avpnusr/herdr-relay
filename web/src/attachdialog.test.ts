import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clampSel } from "./attach.ts";
import { colorLiterals, stripComments } from "./colortest.ts";
import { cssSource } from "./csssource.ts";

const dialog = readFileSync(new URL("ReplyDialog.tsx", import.meta.url), "utf8");
const rawCss = cssSource();
const block = stripComments(rawCss.slice(rawCss.indexOf("/* attach picture"), rawCss.indexOf("/* end attach picture */")));

test("clampSel: a valid caret is unchanged; one past the text is clamped to its length; undefined stays undefined; end is never below start", () => {
  assert.deepEqual(clampSel({ start: 3, end: 3 }, 10), { start: 3, end: 3 });
  assert.deepEqual(clampSel({ start: 2, end: 7 }, 10), { start: 2, end: 7 });
  assert.deepEqual(clampSel({ start: 50, end: 60 }, 10), { start: 10, end: 10 });
  assert.deepEqual(clampSel({ start: 5, end: 60 }, 10), { start: 5, end: 10 });
  assert.equal(clampSel(undefined, 10), undefined);
  assert.deepEqual(clampSel({ start: -4, end: -1 }, 10), { start: 0, end: 0 });
  const c = clampSel({ start: 9, end: 2 }, 10)!;
  assert.ok(c.end >= c.start);
});

test("source: the label wraps the file input, accepts image/*, the input is disabled from the view and cleared after every pick; no style=, no innerHTML", () => {
  assert.match(dialog, /<label class="attach-pick" data-testid="attach-pick" aria-disabled=\{att\.pickDisabled \? "true" : undefined\}>\s*<span>Attach picture<\/span>\s*<input\s+type="file" accept="image\/\*" class="attach-input" data-testid="attach-input" disabled=\{att\.pickDisabled\}/);
  assert.match(dialog, /input\.value = ""; if \(f !== undefined\) startAttach\(session, pane, f\);/);
  assert.doesNotMatch(dialog, /<input[^>]*tabindex/i, "the input stays reachable by Tab"); // the last-message scroll regions [lc61] are focusable on purpose, the file input must not carry a tabindex
  assert.doesNotMatch(dialog, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
});

test("source: the status line is role=status with the text from view.status only; Send is untouched: reply-send's disabled is exactly v.sendDisabled (GUARD: Send stays usable while uploading)", () => {
  assert.match(dialog, /\{!inContainer && att\.status !== undefined && <p class="hint attach-status" role="status" data-testid="attach-status" data-kind=\{att\.statusKind\}>\{att\.status\}<\/p>\}/);
  assert.match(dialog, /data-testid="reply-send" disabled=\{v\.sendDisabled\}/);
  assert.doesNotMatch(dialog, /sendDisabled[^\n]*att\./, "the attach state never feeds Send");
});

test("source: the caret is read in the RENDER that sees the attachAppended bump (no onSelect / onKeyUp / onPointerUp event tracking) and restored in the layout effect only while the textarea has the focus", () => {
  assert.match(dialog, /if \(appended !== seenAppended\.current\) \{[\s\S]*?caret\.current = t !== null && document\.activeElement === t \? \{ start: t\.selectionStart, end: t\.selectionEnd \} : undefined;/);
  assert.match(dialog, /useLayoutEffect\(\(\) => \{\s*const t = text\.current;\s*const c = clampSel\(caret\.current, t\?\.value\.length \?\? 0\);[\s\S]*?document\.activeElement === t\) t\.setSelectionRange\(c\.start, c\.end\);\s*\}, \[appended\]\);/);
  assert.doesNotMatch(dialog, /onSelect=|onKeyUp=|onPointerUp=/);
  assert.match(dialog, /onInput=\{\(e\) => setDraft\(/, "the textarea's own handler is unchanged");
});

test("source: the quick-reply row, the textarea and reply-meta are unchanged around the new row (the attach row sits between the textarea and reply-meta)", () => {
  const t = dialog.indexOf('data-testid="reply-text"');
  const a = dialog.indexOf('class="attach-pick"');
  const m = dialog.indexOf('<div class="reply-meta">');
  assert.ok(t > 0 && a > t && m > a);
  assert.match(dialog, /data-testid="quick-reply-row"/);
});

test("CSS: the attach block uses only .attach-* / .reply-dialog .attach-* selectors, tokens only, a tap-size pick, a visually hidden but focusable input, a focus ring on the label", () => {
  assert.ok(block.length > 0);
  const sels = [...block.matchAll(/(?:^|\n)([^{}\n]+)\s*{/g)].map((m) => m[1].trim());
  assert.ok(sels.length >= 5);
  for (const s of sels) assert.match(s, /^(?:\.attach-|\.reply-dialog \.attach-)/, s);
  assert.deepEqual(colorLiterals(block), []);
  assert.match(block, /\.attach-pick\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(block, /\.attach-input\s*{[^}]*position:\s*absolute[^}]*opacity:\s*0/);
  assert.doesNotMatch(block, /\.attach-input\s*{[^}]*(?:display:\s*none|visibility:\s*hidden)/, "display:none / visibility:hidden would take the input out of the tab order");
  assert.match(block, /\.attach-pick:focus-within\s*{[^}]*outline:[^}]*var\(--accent\)/);
  assert.match(block, /\.attach-pick\s*{[^}]*position:\s*relative/, "the absolutely placed 1px input stays inside its label");
  assert.doesNotMatch(block, /backdrop-filter|background-attachment/);
});

test("CSS: the block comes after every existing block (it restyles nothing that exists)", () => {
  assert.ok(rawCss.indexOf("/* attach picture") > rawCss.indexOf("/* end timeline entry */"));
});

test("source: the limits note sits beside the pick in one row, is always rendered (not tied to the status), is linked with aria-describedby and is a text node", () => {
  assert.match(dialog, /<div class="attach-row">\s*<label class="attach-pick"[\s\S]*?<\/label>\s*<span class="hint attach-note" id="attach-note" data-testid="attach-note">\{attachNote\(\)\}<\/span>\s*<\/div>/);
  assert.match(dialog, /disabled=\{att\.pickDisabled\} aria-describedby="attach-note"/);
  assert.match(dialog, /import \{ attachNote \} from "\.\/attachment\.ts";/);
  assert.equal((dialog.match(/\sid="attach-note"/g) ?? []).length, 1);
  const row = dialog.slice(dialog.indexOf('<div class="attach-row">'), dialog.indexOf("</div>", dialog.indexOf('<div class="attach-row">')));
  assert.doesNotMatch(row, /att\.status|att\.pickDisabled \?[^"]*attach-note/, "the note does not depend on the status");
  assert.match(dialog, /data-testid="attach-status"/, "the status line is still there");
});

test("CSS: the note row wraps (flex-wrap) so the note falls below the button on a narrow phone; tokens only, inside the attach block", () => {
  assert.match(block, /\.attach-row\s*{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/);
  assert.match(block, /\.attach-note\s*{[^}]*margin:\s*0[^}]*min-width:\s*0/);
  assert.deepEqual(colorLiterals(block), []);
  assert.doesNotMatch(block, /\.attach-note\s*{[^}]*(?:color|background)\s*:/, "the muted colour comes from .hint: no new colour");
});
