// lc67 C2-T3: the command menu's UI, the trigger and the mount, pinned at source level (like topbar.test): roles and attributes, text nodes, no style attributes, outside .shell, one key listener in capture phase.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CSS_FILES, cssFile, cssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const code = (f: string): string => read(f).replace(/\/\/.*$/gm, "");
const pal = code("CommandPalette.tsx");
const shell = code("Shell.tsx");
const hook = code("useCommandMenu.ts");

test("CommandPalette.tsx: ONE modal dialog named Search, its root is a .backdrop (the `r` key guard sees it), no style attribute, no innerHTML", () => {
  assert.equal((pal.match(/role="dialog"/g) ?? []).length, 1);
  assert.match(pal, /role="dialog" aria-modal="true" aria-label="Search"/);
  assert.match(pal, /<div class="backdrop cmd-root"/);
  assert.doesNotMatch(pal, /\bstyle=|dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/);
});

test("CommandPalette.tsx: a combobox that keeps DOM focus and points at the active option; a listbox; headers are presentation; a polite live region", () => {
  assert.match(pal, /role="combobox"/);
  assert.match(pal, /aria-expanded="true"/);
  assert.match(pal, /aria-controls=\{LIST_ID\}/);
  assert.match(pal, /aria-activedescendant=\{cur < 0 \? undefined : optionId\(cur\)\}/);
  assert.match(pal, /aria-autocomplete="list"/);
  assert.match(pal, /input\.current\?\.focus\(\)/, "the input takes the focus when the dialog opens");
  assert.match(pal, /role="listbox"/);
  assert.match(pal, /id=\{LIST_ID\}/);
  assert.match(pal, /class="cmd-group" role="presentation"/);
  assert.match(pal, /id=\{optionId\(i\)\}[^>]*role="option"[^>]*aria-selected=\{i === cur\}/);
  assert.match(pal, /role="status"[^>]*>\{resultsText\(shown\.length\)\}/);
  assert.doesNotMatch(pal, /id=\{[^}]*\.id\}/, "no DOM id is made of an item id (they carry raw herdr text)");
});

test("CommandPalette.tsx: every label and hint is a text node with dir=auto; nothing is an href (an agent is a call)", () => {
  assert.match(pal, /<span class="cmd-label" dir="auto">\{it\.label\}<\/span>/);
  assert.match(pal, /<span class="cmd-hint" dir="auto">\{it\.hint\}<\/span>/);
  assert.doesNotMatch(pal, /href=/);
  assert.doesNotMatch(pal, /dangerouslySetInnerHTML/);
});

test("CommandPalette.tsx: keys go through commandKey(e, true): IME is left alone, Enter runs the active row, Escape closes, Tab stays in the input, the toggle belongs to the Shell", () => {
  assert.match(pal, /commandKey\(e, true\)/);
  assert.match(pal, /e\.isComposing/);
  assert.match(pal, /keyCode === 229/, "Safari reports the Enter that ends a composition as keyCode 229");
  assert.match(pal, /k === "toggle"/);
  assert.match(pal, /moveActive\(k, cur, shown\.length\)/);
  assert.match(pal, /k === "run"/);
  assert.match(pal, /k === "close"\) closeCommand\(\)/);
  assert.match(pal, /k === "trap"/);
  assert.match(pal, /onMouseMove=\{\(\) => \{ if \(i !== cur\) setActive\(i\); \}\}/, "the mouse sets the active row, a render only when it changes");
  assert.match(pal, /onClick=\{\(\) => run\(it\)\}/);
});

test("CommandPalette.tsx: running closes the menu FIRST, then does the action", () => {
  assert.match(pal, /const run = \(it: CommandItem\) => \{\s*closeCommand\(\);\s*runCommand\(it\.run, deps\);\s*\};/);
});

test("CommandPalette.tsx: a press on the backdrop itself closes it (a drag that ends there does not: mousedown, not click)", () => {
  assert.match(pal, /onMouseDown=\{\(e\) => \{ if \(e\.target === e\.currentTarget\) closeCommand\(\); \}\}/);
});

test("CommandPalette.tsx: the input is capped and has no autocorrect; the empty state names its limit", () => {
  assert.match(pal, /maxLength=\{200\}/);
  assert.match(pal, /autocomplete="off"/);
  assert.match(pal, /spellcheck=\{false\}/);
  assert.match(pal, /selected session only/);
});

test("useCommandMenu.ts: ONE document keydown listener in CAPTURE phase (xterm stops bubbling), ignored while the settings panel is open, the event stopped only when it was the toggle", () => {
  assert.equal((hook.match(/addEventListener\("keydown"/g) ?? []).length, 1);
  assert.match(hook, /document\.addEventListener\("keydown", on, true\)/);
  assert.match(hook, /document\.removeEventListener\("keydown", on, true\)/);
  assert.match(hook, /commandKey\(e, cmdOpen\.get\(\)\)/);
  const on = hook.slice(hook.indexOf("const on ="), hook.indexOf("document.addEventListener"));
  assert.ok(on.indexOf("panelOpen.get()") >= 0 && on.indexOf("panelOpen.get()") < on.indexOf("commandKey("), "the panel check comes first");
  assert.ok(on.indexOf('!== "toggle") return') < on.indexOf("preventDefault"), "an unhandled key is never touched");
  assert.ok(on.indexOf("preventDefault") < on.indexOf("stopPropagation") && on.indexOf("stopPropagation") < on.indexOf("toggleCommand()"));
  assert.match(on, /querySelector\("\.backdrop, \.scroll-overlay, \.ui-menu"\)/, "another dialog or an action menu (mounted only while open, in the top layer) is open: the palette does not open over it [lc91-f]");
});

test("useCommandMenu.ts: focus goes back once when the menu closes, unless the action opened another overlay", () => {
  assert.match(hook, /if \(!overlayOpen\) returnCommandFocus\(\)/);
});

test("Shell.tsx: one CommandPalette, OUTSIDE .shell (next to the settings panel); .shell is inert while it or the settings panel is open", () => {
  assert.equal((shell.match(/<CommandPalette\b/g) ?? []).length, 1);
  assert.match(shell, /inert=\{open \|\| cmd \? true : undefined\}/);
  assert.match(shell, /const cmd = useCommandMenu\(/);
  assert.ok(shell.indexOf("<CommandPalette") > shell.indexOf("{open && <SettingsPanel />}"), "after the shell div closes");
  assert.ok(shell.indexOf("<CommandPalette") > shell.indexOf("</div>\n    {open"), "not inside the shell");
  assert.match(shell, /\{cmd && <CommandPalette /);
});

test("Shell.tsx: a chosen agent goes through goToAgent (the room's drawer, never #/terminals); the drawer closes with any command", () => {
  assert.match(shell, /agent: \(s, p\) => goToAgent\(s, p, onRoomHome\(sel\)\)/);
  assert.match(shell, /setHash: \(h\) => \{ setDrawer\(false\); assignHash\(h\); \}/);
});

test("MainArea.tsx: the z key (bubble) and the r key (capture) both stay dead behind the open command menu", () => {
  const main = code("MainArea.tsx");
  assert.equal((main.match(/if \(panelOpen\.get\(\) \|\| cmdOpen\.get\(\)\) return;/g) ?? []).length, 2);
  assert.match(main, /import \{ cmdOpen \} from "\.\/commandstate\.ts";/);
});

test("CSS: command.css is the 3rd file (after ui.css), registered in main.tsx; one sheet, rows >= 44px on a phone, the contrast palette keeps its 3px ring on the active row", () => {
  assert.deepEqual([...CSS_FILES].slice(0, 3), ["base.css", "ui/ui.css", "command.css"]);
  const css = cssFile("command.css");
  assert.match(css.split("\n")[0]!, /^\/\* .*order/i);
  assert.ok(css.split("\n").length < 200);
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|})\s*([^{}@]+)\{/g)) for (const sel of m[1]!.split(",")) assert.match(sel.trim(), /^(?:\[data-palette="contrast"\] )?(?:\.backdrop)?\.cmd/, `selector ${sel.trim()}`);
  assert.doesNotMatch(css, /!important|\bstyle=|[^-\w]#[0-9a-fA-F]{3,8}\b|rgba?\(/, "tokens only: no colour literal, no !important");
  assert.doesNotMatch(css, /font-size:\s*[\d.]+px/);
  const phone = /@media \(max-width: 719px\)\s*{([\s\S]*?)\n}/.exec(css)?.[1] ?? "";
  assert.match(phone, /\.cmd-row\s*{[^}]*min-height:\s*2\.75rem/);
  assert.match(phone, /max-height:\s*min\(60dvh, 28rem\)/);
  assert.match(phone, /env\(safe-area-inset-top\)/);
  assert.match(css, /\.cmd-row\.is-on\s*{[^}]*background:/);
  assert.match(css, /\.cmd-bar:focus-within\s*{[^}]*outline:\s*3px solid var\(--accent\)/, "the input's focus ring is on the whole bar (the sheet clips an outer ring)");
  assert.match(css, /\.cmd-input:focus-visible\s*{\s*outline:\s*none;/);
  assert.match(css, /\[data-palette="contrast"\] \.cmd-row\.is-on\s*{[^}]*outline:\s*3px solid/);
  assert.match(css, /\.cmd-row\.is-on[^{]*{[^}]*outline/, "the active row is visible without a colour difference");
  assert.ok(cssSource().includes(".cmd-root"));
});

test("TopBar.tsx: one palette trigger between the switcher and the usage chips: a labelled button, Search text, a kbd hint, aria-haspopup and aria-keyshortcuts, no style attribute", () => {
  const bar = code("TopBar.tsx");
  assert.equal((bar.match(/data-testid="palette-open"/g) ?? []).length, 1);
  assert.match(bar, /<button type="button" class="top-search" data-testid="palette-open" aria-haspopup="dialog" aria-keyshortcuts="Control\+K Meta\+K" aria-label=\{`Search and jump \(\$\{short\.label\}\)`\} onClick=\{\(\) => openCommand\(\)\}>/);
  assert.match(bar, /<Icon name="search" \/>/);
  assert.match(bar, /<span class="top-search-t">Search<\/span>/);
  assert.match(bar, /<kbd class="top-search-k" aria-hidden="true">\{short\.kbd\}<\/kbd>/);
  assert.ok(bar.indexOf("<SessionSwitch") < bar.indexOf('data-testid="palette-open"') && bar.indexOf('data-testid="palette-open"') < bar.indexOf("<UsageRings"));
  assert.doesNotMatch(bar, /\bstyle=/);
});

test("shell.css: the trigger is a pill like the other top-bar chips; icon only (44px) on a phone; the kbd hint is gone on a touch screen", () => {
  const css = cssFile("shell.css");
  assert.match(css, /\.top-search\s*{[^}]*border-radius:\s*var\(--radius-pill\)/);
  assert.match(css, /\.top-search:focus-visible[^{]*{[^}]*outline:\s*3px solid var\(--accent\)/);
  assert.match(css, /@media \(pointer: coarse\)\s*{[^}]*\.top-search-k\s*{\s*display:\s*none;/);
  const phone = /@media \(max-width: 719px\)\s*{([\s\S]*?)\n}/.exec(css.slice(css.indexOf("the top bar [lc67")))?.[1] ?? "";
  assert.match(phone, /\.top-search\s*{[^}]*min-width:\s*2\.75rem;[^}]*min-height:\s*2\.75rem/);
  assert.match(phone, /\.top-search-t, \.top-search-k\s*{\s*display:\s*none;/);
});
