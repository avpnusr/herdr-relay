// Static checks: the strict CSP (style-src 'self') forbids inline styles, so neither the app CSS nor any component may need them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { colorLiterals, stripComments } from "./colortest.ts";
import { AXIS_H, GROUP_H, ROW_H } from "./timelinelayout.ts";
import { cssSource } from "./csssource.ts";

const dir = new URL("./", import.meta.url);
const css = cssSource().replace(/\/\*[\s\S]*?\*\//g, "");

// the Team Room [lc62] lives in ./room/: its stylesheets and components obey the same house rules
const roomDir = new URL("./room/", import.meta.url);
const roomFiles = (ext: string): string[] => (existsSync(roomDir) ? readdirSync(roomDir).filter((n) => n.endsWith(ext)).map((n) => `room/${n}`) : []);

test("CSP: no external @import, no webfonts, no remote urls", () => {
  for (const [name, text] of [["the app stylesheets", css], ...roomFiles(".css").map((f) => [f, readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")])]) {
    assert.doesNotMatch(text, /@import/, name);
    assert.doesNotMatch(text, /@font-face/, name);
    assert.doesNotMatch(text, /url\(\s*["']?(https?:|data:|\/\/)/i, name);
  }
});

test("CSP: no component sets a style attribute or innerHTML (the room's components too)", () => {
  for (const f of [...readdirSync(dir).filter((n) => n.endsWith(".tsx")), ...roomFiles(".tsx")]) {
    assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /\sstyle=/, `${f} must not set style attributes`);
    assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /innerHTML/, `${f} must not use innerHTML`);
  }
});

test("color-scheme comes from the palettes (palette.test.ts holds the values), no light-only media query, reduced motion respected", () => {
  assert.match(css, /:root, \[data-palette="light"\], \[data-palette="auto"\]\s*{[^}]*color-scheme:\s*light/);
  assert.match(css, /\[data-palette="dark"\]\s*{[^}]*color-scheme:\s*dark/);
  assert.doesNotMatch(css, /prefers-color-scheme:\s*light/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

const rootBlock = /(?:^|\n):root\s*{([^}]*)}/.exec(css)?.[1] ?? ""; // the plain :root: non-colour tokens only
const lightBlock = /(?:^|\n):root, \[data-palette="light"\], \[data-palette="auto"\]\s*{([^}]*)}/.exec(css)?.[1] ?? ""; // the base palette (the page's colour tokens; the terminal tokens are in the plain :root)

test("tokens defined: --term-bg, --sel, --accent (and the rest the workspace uses)", () => {
  for (const t of ["--bg", "--surface", "--line", "--fg", "--muted", "--accent", "--sel", "--st-wait", "--st-run", "--st-idle", "--st-done", "--st-end", "--backdrop"]) {
    assert.match(lightBlock, new RegExp(`${t}\\s*:`), t);
  }
  for (const t of ["--sidebar-w", "--font-ui", "--font-mono", "--tap", "--term-bg", "--term-cursor", "--ansi-0", "--ansi-15"]) assert.match(rootBlock, new RegExp(`${t}\\s*:`), t);
});

test("css defines --sidebar-w with the clamp and the 16.75rem fallback", () => {
  assert.match(rootBlock, /--sidebar-w:\s*clamp\(180px,\s*var\(--sidebar-user,\s*16\.75rem\),\s*min\(520px,\s*50vw\)\)/);
  assert.match(css, /\.sidebar-handle\s*{[^}]*cursor:\s*col-resize/);
  assert.match(css, /@media \(max-width:\s*719px\)[\s\S]*\.sidebar-handle\s*{\s*display:\s*none/);
});

test("the terminal background is the token, not a hard-coded colour; the chrome is sans (--font-ui), terminals and code are mono", () => {
  assert.match(css, /\.cell-body\s*{[^}]*background:\s*var\(--term-bg\)/);
  assert.match(css, /body\s*{[^}]*font:[^;}]*var\(--font-ui\)/);
  assert.match(css, /code\s*{[^}]*font-family:\s*var\(--font-mono\)/);
});

test("the workspace classes later tasks rely on exist", () => {
  for (const c of [".shell", ".sidebar", ".sidebar-section", ".section-head", ".row", ".row.selected", ".dot", ".tabstrip", ".tab", ".tab.active", ".main", ".grid", ".cell", ".cell.focused", ".cell-head", ".top-bar", ".drawer", ".pane-switcher", ".empty"]) {
    const esc = c.replace(/\./g, "\\.");
    assert.match(css, new RegExp(`(^|[\\s,}])${esc}([\\s,:{.\\[>]|$)`, "m"), c);
  }
  for (const st of ["blocked", "working", "idle", "done", "unknown", "running", "stopped"]) assert.match(css, new RegExp(`\\.dot\\[data-st="${st}"\\]`), `dot ${st}`);
});

test("a pane cell is positioned by the --x --y --w --h variables (set through a ref, never a style attribute)", () => {
  const cell = /(?:^|\n)\.cell\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(cell, /position:\s*absolute/);
  for (const [prop, v] of [["left", "--x"], ["top", "--y"], ["width", "--w"], ["height", "--h"]]) assert.match(cell, new RegExp(`${prop}:[^;]*var\\(${v}`), `${prop} from ${v}`);
});

test("the dots of agent states and of a running session are FILLED; idle, unknown, stopped stay rings", () => {
  const filled = /([^{}]*)\{\s*background:\s*var\(--st\);?\s*\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ""))?.[1] ?? "";
  for (const st of ["blocked", "working", "done", "running"]) assert.ok(filled.includes(`.dot[data-st="${st}"]`), `filled: ${st}`);
  for (const st of ["idle", "unknown", "stopped", "disconnected", "incompatible"]) assert.ok(!filled.includes(`.dot[data-st="${st}"]`), `ring: ${st}`);
});

test("the blocked pulse is disabled under prefers-reduced-motion", () => {
  assert.match(css, /@keyframes pulse/);
  assert.match(css, /\.dot\[data-st="blocked"\][^{]*{[^}]*animation:[^;}]*pulse/);
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)}\s*(?:\n|$)/.exec(css)?.[1] ?? "";
  assert.match(rm, /animation:\s*none/);
});

test("the sidebar becomes a drawer on narrow screens (720px breakpoint)", () => {
  assert.match(css, /@media \(max-width:\s*719px\)[\s\S]*\.drawer/);
});

test("every agent and session state has a pill colour", () => {
  for (const s of ["blocked", "working", "idle", "done", "unknown", "running", "stopped", "incompatible", "disconnected"]) assert.match(css, new RegExp(`\\.pill-${s}\\b`), s);
});

test("a closed drawer is not focusable (visibility hidden) and becomes visible when open, after the slide", () => {
  const rules = (sel: string) => [...css.matchAll(/@media \(max-width:\s*719px\)\s*{([\s\S]*?)\n}\n/g)].map((m) => m[1]).join("\n").split("}").filter((r) => r.includes(sel));
  const closed = rules(".sidebar.drawer, .drawer {").join("");
  assert.match(closed, /visibility:\s*hidden/);
  assert.match(closed, /transition:[^;]*visibility[^;]*\.18s/); // hidden only after the slide-out finishes
  const open = rules(".sidebar.drawer.open").join("");
  assert.match(open, /visibility:\s*visible/);
});

test("the focused pane has a strong 2px accent focus ring", () => {
  assert.match(css, /\.cell\.focused > \.pane[^{]*{[^}]*outline:\s*2px solid var\(--accent\)/);
});

test("no bare main rule caps the workspace width", () => {
  assert.doesNotMatch(css, /(^|\n)main\s*{/);
});

test(".cell has the 4px padding (8px visible gap) and .cell-body keeps background var(--term-bg) under the dotted desk", () => {
  assert.match(/(?:^|\n)\.cell\s*{([^}]*)}/.exec(css)?.[1] ?? "", /padding:\s*4px/);
  const body = /(?:^|\n)\.cell-body\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(body, /background:\s*var\(--term-bg\)/);
  assert.ok(body.indexOf("background:") < body.indexOf("background-image:"), "the shorthand comes first, the dots (background-image) after it");
});

test("the frame carries the state in its border and every state animation is switched off under prefers-reduced-motion", () => {
  for (const st of ["blocked", "working", "done"]) assert.match(css, new RegExp(`\\.term-frame\\[data-st="${st}"\\]`), st);
  assert.match(css, /\.term-frame\s*{[^}]*border:\s*1px solid var\(--frame-c\)/);
  const animated = [...css.matchAll(/\.term-frame\[data-st="\w+"\][^{]*{[^}]*animation:\s*([\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual(animated.sort(), ["frame-breathe", "frame-pulse"]);
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)}\s*(?:\n|$)/.exec(css)?.[1] ?? "";
  assert.match(rm, /\*\s*{[^}]*animation:\s*none\s*!important/); // the blanket rule covers the frame animations
});

test("every pane variant renders the title bar (single no longer has a bare toolbar) and the stage never uses FitAddon", () => {
  const head = readFileSync(new URL("PaneHeader.tsx", dir), "utf8");
  assert.doesNotMatch(head, /pane-toolbar|toolbar-title/);
  assert.match(head, /cell-head cell-head-\$\{p\.variant\}/);
  assert.doesNotMatch(css, /pane-toolbar|toolbar-title/);
  assert.doesNotMatch(readFileSync(new URL("PaneTerminal.tsx", dir), "utf8"), /FitAddon|proposeDimensions/); // the fit comes from the stage's pixels, never a font-dependent parent
});

test("grid cells show the state pill like single and zoom (the directory moved into the pane menu); the Controlling pill is untouched", () => {
  assert.doesNotMatch(css, /\.chip-dir/); // [lc46 U1] the directory is a line of the pane menu now, not a header chip
  const wide = css.replace(/@container \(max-width:\s*28\.75rem\)\s*{[\s\S]*?}\s*}/g, ""); // a frame under 460 px (28.75rem: it follows the interface text size) has no room for the badge: the dot carries the state again
  assert.doesNotMatch(wide, /\.cell-head-cell[^{]*\.pill[^{]*{[^}]*display:\s*none/, "nothing hides a pill in a cell on a desktop window");
  assert.match(css, /@container \(max-width:\s*28\.75rem\)\s*{[^}]*\.cell-head-cell \.pill:not\(\.pill-control\)\s*{\s*display:\s*none/);
  assert.match(css, /\.pane-cell \.term-frame\s*{[^}]*container-type:\s*inline-size/);
  assert.doesNotMatch(css.replace(/\.has-switcher \.cell-head-single[^{]*{[^}]*}/g, ""), /\.cell-head-single[^{]*\.pill[^{]*{[^}]*display:\s*none/); // [lc46 U2] only a phone with a pane switcher hides it (the chip shows the state)
  assert.match(css, /\.cell-head-cell \.pill\s*{[^}]*flex:\s*none[^}]*white-space:\s*nowrap/); // one line: the pill never wraps
  const head = readFileSync(new URL("PaneHeader.tsx", dir), "utf8");
  assert.match(head, /p\.status !== undefined && <StatusPill state=\{p\.status\} \/>/); // rendered for every variant
  assert.match(head, /pill pill-blocked pill-control/);
});

test("a grid cell header is ONE line whatever the frame width (a wrapped first frame would make holdTitle keep a taller header and the font ratchet down)", () => {
  assert.match(css, /\.cell-head-cell\s*{[^}]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.cell-head-cell \.cell-actions\s*{[^}]*flex-wrap:\s*nowrap/);
  // [lc46 fix2] where the actions may wrap they must also be able to SHRINK (flex: none kept one 464 px row and pushed the "⋯" menu and Release out of a 400 px frame)
  assert.match(css, /\.cell-head-cell:has\(\.cell-actions > :nth-child\(5\)\) \.cell-actions\s*{[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0[^}]*max-width:\s*100%[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.term-frame\[data-mode="control"\] > \.cell-head-cell \.cell-actions\s*{[^}]*flex:\s*0 1 auto[^}]*min-width:\s*0[^}]*max-width:\s*100%[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.term-frame\[data-mode="control"\] > \.cell-head-cell\s*{[^}]*flex-wrap:\s*wrap/);
  // extra buttons (Take over while another browser holds the pane, Copy) may wrap the header instead of clipping Zoom/History
  assert.match(css, /\.cell-head-cell:has\(\.cell-actions > :nth-child\(5\)\)\s*{[^}]*flex-wrap:\s*wrap[^}]*overflow:\s*visible/); // the always-present Take control, History, Reply and menu button are four: a 5th triggers it
  assert.match(css, /\.cell-head-cell:has\(\.cell-actions > :nth-child\(5\)\) \.cell-actions\s*{[^}]*flex-wrap:\s*wrap/); // controlling adds buttons: they may wrap (the title hold key includes the mode)
  assert.match(css, /\.cell-head-cell \.cell-title\s*{[^}]*flex-basis:\s*0[^}]*min-width:\s*3ch/); // the title gives way first (ellipsis)
});

test("the frame shows control itself (data-mode), in a way pane text cannot imitate, and is capped to its cell", () => {
  assert.match(css, /\.term-frame\[data-mode="control"\]\s*{[^}]*--frame-c:\s*var\(--ctl\)/);
  assert.match(css, /\.term-frame\[data-mode="control"\]::before[^{]*{[^}]*background:\s*var\(--ctl\)/);
  assert.match(readFileSync(new URL("PaneTerminal.tsx", dir), "utf8"), /data-mode=\{mode\}/);
  assert.match(/(?:^|\n)\.term-frame\s*{([^}]*)}/.exec(css)?.[1] ?? "", /max-width:\s*100%/); // the title bar can never leave the cell
  assert.match(css, /\.term-scroll\s*{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.pane-zoom \.term-scroll, \.pane-single \.term-scroll\s*{[^}]*overflow-x:\s*auto/); // zoom/single scroll the terminal inside the frame
});

test("a grid cell's stage has a small edge (4px desk padding); single and zoom keep 6px", () => {
  assert.match(/(?:^|\n)\.desk\s*{([^}]*)}/.exec(css)?.[1] ?? "", /padding:\s*6px/);
  assert.match(/(?:^|\n)\.pane-cell \.desk\s*{([^}]*)}/.exec(css)?.[1] ?? "", /padding:\s*4px/);
});

test("tail view: a cut cell clips (overflow: clip) and bottom-anchors the terminal; the edge is a pseudo-element, no overlay element", () => {
  const rule = /\.term-wrap\[data-cut\]:not\(\[data-cut="0"\]\)\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(rule, /overflow:\s*clip/);
  assert.match(rule, /display:\s*flex/);
  assert.match(rule, /flex-direction:\s*column/);
  assert.match(rule, /justify-content:\s*flex-end/);
  assert.match(css, /\.term-wrap\[data-cut\]:not\(\[data-cut="0"\]\) \.xterm\s*{[^}]*flex:\s*none/);
  const edge = /\.term-wrap\[data-cut\]:not\(\[data-cut="0"\]\)::after\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(edge, /pointer-events:\s*none/);
  assert.match(edge, /content:/);
  assert.doesNotMatch(css, /\.(tail|cut)-[\w-]+/, "no overlay element class for the cut");
});

test("settings panel: a fixed overlay above the dialogs' scrim, a right-hand panel on desktop and a full-screen sheet below 720px; cards keep the tap size", () => {
  const panel = /(?:^|\n)\.settings-panel\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(panel, /position:\s*fixed/);
  assert.match(panel, /width:\s*min\(420px,\s*90vw\)/);
  assert.match(panel, /z-index:\s*40/);
  const narrow = [...css.matchAll(/@media \(max-width:\s*719px\)\s*{([\s\S]*?)\n}\n/g)].map((m) => m[1]).join("\n");
  assert.match(/\.settings-panel\s*{([^}]*)}/.exec(narrow)?.[1] ?? "", /left:\s*0[^}]*width:\s*100%|width:\s*100%[^}]*left:\s*0/);
  assert.ok(css.lastIndexOf("@media (max-width: 719px) {\n  .settings-panel") > css.indexOf("\n.settings-panel {"), "the sheet rule comes after the base rule (equal specificity: the later one wins)");
  assert.match(/(?:^|\n)\.palette-card\s*{([^}]*)}/.exec(css)?.[1] ?? "", /min-height:\s*var\(--tap\)/);
  assert.match(css, /\.palette-preview\s*{[^}]*background:\s*var\(--bg\)/); // a preview shows the colours of the palette it carries
});

test("an engine without `inert` (Safari before 15.5) still cannot click the background behind the panel; aria-hidden is not added (inert hides it where supported)", () => {
  assert.match(css, /\.shell\[inert\]\s*{[^}]*pointer-events:\s*none[^}]*user-select:\s*none/);
  assert.doesNotMatch(readFileSync(new URL("Shell.tsx", dir), "utf8"), /aria-hidden=\{open/);
});

test("settings panel wiring: outside .shell, .shell inert while open, entry in the sidebar footer, zoom key ignored, history rules registered", () => {
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const shell = read("Shell.tsx");
  assert.match(shell, /<div class=\{`shell\$\{rail \? " is-rail" : ""\}`\} data-testid="shell" inert=\{open \|\| cmd \? true : undefined\}>/);
  assert.match(shell, /<\/div>\s*\n\s*(?:\)\}\s*\n\s*)?\{open && <SettingsPanel \/>\}\s*\n\s*\{cmd && <CommandPalette [^\n]*\n\s*<\/>/, "the panel is rendered next to .shell (and the room), not inside it"); // [lc62] the `)}` closes the room/classic ternary
  assert.match(shell, /import "\.\/settingsstore\.ts"/);
  assert.match(shell, /initPanel\(window\)/);
  assert.match(read("SidebarFoot.tsx"), /data-testid="settings-open"/); // the foot of the 2.0 sidebar [lc67 T4b]
  assert.match(read("MainArea.tsx"), /panelOpen\.get\(\)/);
  assert.doesNotMatch(read("SettingsPanel.tsx"), /\buseEffect\b/, "layout effects: focus and the Escape handler must exist the moment the panel shows");
  assert.match(read("SettingsPanel.tsx"), /role="dialog" aria-modal="true" aria-label="Settings" data-testid="settings-panel"/);
});

test("usage meters: rings in the top bar, a read-only Usage section, bars are <progress> elements coloured by level classes (no style attributes) [lc76-1c]", () => {
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const rings = read("UsageRings.tsx");
  assert.match(rings, /data-testid=\{`usage-\$\{r\.id\}`\}/);
  assert.match(rings, /!alert && items\.length === 0 && !spend/);
  assert.match(read("SettingsPanel.tsx"), /data-section=\{s\.id\}/);
  assert.match(read("UsageBar.tsx"), /<progress class=\{`usage-progress level-/);
  assert.match(css, /\.level-warn\s*{[^}]*--lv:\s*var\(--st-wait\)/);
  assert.match(css, /\.level-crit\s*{[^}]*--lv:\s*var\(--danger\)/);
  assert.match(css, /\.usage-progress::-webkit-progress-value\s*{[^}]*background:\s*var\(--lv\)/);
  assert.match(css, /\.usage-progress::-moz-progress-bar\s*{[^}]*background:\s*var\(--lv\)/);
  // the full sentence is the ring's accessible name; the popover draws the SAME bar as the page (with its pace tick, no style attribute)
  assert.match(rings, /<Popover label=\{r\.aria\}/);
  assert.match(rings, /<UsageBar key=\{row\.label\} row=\{row\} \/>/);
  assert.doesNotMatch(rings, /style=/);
  assert.match(read("UsageBar.tsx"), /<progress class="usage-tick" max=\{1\} value=\{row\.tick\} aria-hidden="true" \/>/);
  assert.match(css, /\.usage-tick::-webkit-progress-value\s*{[^}]*background:\s*transparent;[^}]*border-right:/);
});

test("lc52 usage page [lc67 C2-T1c: moved out of Settings]: one heading per meter, the readouts in one block order, the Settings panel has no meter markup left", () => {
  const panel = readFileSync(new URL("SettingsPanel.tsx", dir), "utf8");
  assert.doesNotMatch(panel, /usage-meter-title|usage-panel-|MetersControl|tick = time elapsed|meterRows|metersOf/);
  const page = readFileSync(new URL("UsagePage.tsx", dir), "utf8");
  const at = (needle: string) => page.indexOf(needle);
  const order = ["c.rows.map(", "c.lines.map(", "<QuotaSummaryLine", "usage-note", "tick = time elapsed"].map(at);
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1]!)), `block order: rows, lines, summary, note, then the details with the tick help [lc85 d1] (${order})`);
});

test("usage rings on a phone [lc76-1c]: the texts and the spending leave the bar, rings that do not fit become one ring with a bottom sheet, the snooze chip stays", () => {
  assert.match(readFileSync(new URL("UsageRings.tsx", dir), "utf8"), /<span class="top-usage" data-testid="top-usage" data-n=\{items\.length\}>/);
  assert.match(/(?:^|\n)\.top-usage\s*{([^}]*)}/.exec(css)?.[1] ?? "", /flex-wrap:\s*wrap/);
  const narrow = [...css.matchAll(/@media \(max-width:\s*719px\)\s*{([\s\S]*?)\n}\n/g)].map((m) => m[1]).join("\n");
  assert.match(/\.ring-txt, \.top-spend\s*{([^}]*)}/.exec(narrow)?.[1] ?? "", /display:\s*none/);
  // all rings while they fit (measured in Chromium): four become one below 430 px, three below 360 px
  for (const [n, max] of [[4, 429], [3, 359]] as const) assert.match(css, new RegExp(`@media \\(max-width: ${max}px\\) \\{ \\.top-usage\\[data-n="${n}"\\] \\.rings \\{ display: none; \\} \\.top-usage\\[data-n="${n}"\\] \\.ring-one \\{ display: inline-flex; \\} \\}`));
  assert.doesNotMatch(narrow, /\.top-usage \.alert-chip\s*{[^}]*display:\s*none/);
});

test("top bar [lc52, lc76-1c]: the rings come from the meters (one metersOf), the alert chip stands before them, the reset timer is armed", () => {
  const bar = readFileSync(new URL("UsageRings.tsx", dir), "utf8");
  assert.equal(bar.match(/metersOf\(/g)?.length, 1);
  assert.doesNotMatch(bar, /(?:claude|ollama|radius)Chip/, "no per-source code");
  assert.match(bar, /refreshAtNextReset\(u\.claude, nowMs\(\), refreshNow\)/);
  assert.match(bar, /\{alert && <button type="button" class="alert-chip"[^\n]*<\/button>\}\s*\n\s*<span class="rings">/);
});

test("settings Notifications row: tap-size buttons, no style attributes, no colour literals in its classes", () => {
  for (const sel of [".push-toggle, .push-test"]) assert.match(css, new RegExp(`(?:^|\\n)${sel.replace(/[.,]/g, "\\$&")}\\s*{[^}]*min-height:\\s*var\\(--tap\\)`), sel);
  const rules = [...css.matchAll(/(?:^|\n)(\.push-[\w-]+[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  const src = readFileSync(new URL("SettingsPanel.tsx", dir), "utf8");
  assert.doesNotMatch(src, /\bstyle=/);
  assert.match(src, /data-testid="push-status" role="status"/);
  assert.match(src, /data-testid="push-toggle" aria-pressed=/);
  assert.match(src, /data-testid="push-test"/);
});

test("settings alert delay row: a radio group of tap-size chips, the checked one in the accent, tokens only, no style attributes", () => {
  assert.match(css, /(?:^|\n)\.delay-chip\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(css, /\.delay-chip\[aria-checked="true"\]\s*{[^}]*background:\s*var\(--accent\)[^}]*color:\s*var\(--on-accent\)/);
  const rules = [...css.matchAll(/(?:^|\n)(\.delay-[\w-]+[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  const src = readFileSync(new URL("SettingsPanel.tsx", dir), "utf8");
  assert.doesNotMatch(src, /\bstyle=/);
  assert.match(src, /role="radiogroup" aria-label="Wait before alerting"/);
  assert.match(src, /data-testid=\{`delay-\$\{id\}`\}/);
});

test("[lc76 p2] dialogs look like the settings panel: hero radius, space-5 padding, title in --fg at --fs-xl (tokens only)", () => {
  const body = /(?:^|\n)\.dialog\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(body, /border-radius:\s*var\(--radius-hero\)/);
  assert.match(body, /padding:\s*var\(--space-5\)/);
  const title = /(?:^|\n)\.dialog h2\s*{([^}]*)}/.exec(css)?.[1] ?? "";
  assert.match(title, /font-size:\s*var\(--fs-xl\)/);
  assert.match(title, /color:\s*var\(--fg\)/);
  assert.doesNotMatch(title, /var\(--accent\)/);
});

test("reply dialog: iOS-safe textarea (16px), tap-size buttons, the existing .dialog sheet, tokens only, no style attributes", () => {
  assert.match(css, /(?:^|\n)\.reply-text\s*{[^}]*font-size:\s*max\(16px/);
  assert.match(css, /\.reply-dialog \.dialog-actions button\s*{[^}]*min-height:\s*var\(--tap\)/);
  const rules = [...css.matchAll(/(?:^|\n)(\.reply-[\w-]+[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  assert.doesNotMatch(rules, /position:\s*fixed/, "no new fixed positioning: the dialog is the existing .backdrop/.dialog");
  assert.match(css, /@media \(min-width: 700px\) { \.backdrop { align-items: center; } \.dialog { border-radius: var\(--radius-hero\); } }/);
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const dlg = read("ReplyDialog.tsx");
  assert.match(dlg, /class="backdrop"/);
  assert.match(dlg, /class="dialog reply-dialog" role="dialog" aria-modal="true"/);
  assert.match(read("PaneTerminal.tsx"), /<ReplyDialog /);
});

test("sidebar edit-order mode: tap-size move buttons, tokens only, nothing fixed or inline", () => {
  assert.match(css, /(?:^|\n)\.order-btn\s*{[^}]*min-height:\s*var\(--tap\)[^}]*min-width:\s*var\(--tap\)/);
  assert.match(css, /(?:^|\n)\.order-ctl\s*{[^}]*min-height:\s*var\(--tap\)/);
  const rules = [...css.matchAll(/(?:^|\n)(\.order-[\w-]+[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  assert.doesNotMatch(rules, /position:\s*fixed/);
  for (const f of ["Sidebar.tsx", "SessionList.tsx"]) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /\bstyle=/, f);
});

test("inline tab rename: iOS-safe input (16px), tap-size pencil and buttons, tokens only, the strip's horizontal scroll untouched", () => {
  assert.match(css, /(?:^|\n)\.tab-rename-input\s*{[^}]*font-size:\s*max\(16px/);
  for (const sel of [".tab-pencil", ".tab-rename-btn", ".tab-rename-input"]) assert.match(css, new RegExp(`(?:^|\\n)${sel.replace(".", "\\.")}\\s*{[^}]*min-height:\\s*var\\(--tap\\)`), sel);
  for (const sel of [".tab-pencil", ".tab-rename-btn"]) assert.match(css, new RegExp(`(?:^|\\n)${sel.replace(".", "\\.")}\\s*{[^}]*min-width:\\s*var\\(--tap\\)`), sel);
  const rules = [...css.matchAll(/(?:^|\n)(\.tab-(?:item|pencil|rename)[\w-]*[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  assert.match(css, /\.tablist\s*{[^}]*overflow-x:\s*auto/, "the tabs still scroll horizontally, inside the tab list");
});

test("text size: every interface step but default has a scale rule equal to uiScale(); :root defines --ui-scale: 1; html follows the scale", async () => {
  const { UI_TEXT_IDS, uiScale } = await import("./textsize.ts");
  assert.match(rootBlock, /--ui-scale:\s*1\s*;/);
  for (const id of UI_TEXT_IDS.filter((x) => x !== "default")) {
    const body = new RegExp(`(?:^|\\n)\\[data-ui-text="${id}"\\]\\s*{([^}]*)}`).exec(css)?.[1] ?? "";
    assert.equal(Number(/--ui-scale:\s*([\d.]+)\s*;/.exec(body)?.[1]), uiScale(id), id);
  }
  assert.match(css, /(?:^|\n)html\s*{[^}]*font-size:\s*calc\(100% \* var\(--ui-scale\)\)/);
  assert.ok(css.indexOf('[data-ui-text="large"]') > css.indexOf(":root {"), "the scale rules come after :root (equal specificity: the later wins)");
});

test("text size: --tap and --row-h follow the scale in the fine AND the coarse rule, and the coarse --tap is at least 44px at scale 1", () => {
  assert.match(rootBlock, /--tap:\s*calc\(30px \* var\(--ui-scale\)\)/);
  assert.match(rootBlock, /--row-h:\s*calc\(24px \* var\(--ui-scale\)\)/);
  const coarse = /@media \(pointer: coarse\) \{ :root \{([^}]*)\} \}/.exec(css)?.[1] ?? "";
  const tap = /--tap:\s*calc\((\d+)px \* var\(--ui-scale\)\)/.exec(coarse);
  assert.ok(tap && Number(tap[1]) >= 44, "touch target stays at least 44px at scale 1");
  assert.match(coarse, /--row-h:\s*calc\(40px \* var\(--ui-scale\)\)/);
});

test("text size: the cell-header container queries are in rem (they shift with the bigger header); no inline style, no raw colour in the new rules", () => {
  assert.match(css, /@container \(max-width: 28\.75rem\) \{ \.cell-head-cell \.pill:not\(\.pill-control\)/);
  assert.doesNotMatch(css, /@container \(max-width: \d+px\)/);
  const rules = [...css.matchAll(/(?:^|\n)(\[data-ui-text[^{\n]*|html)\s*{([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test("settings Text size chips: the delay chips' markup (tap-size, accent when checked), no inline style, no raw colour", () => {
  const src = readFileSync(new URL("ChipGroup.tsx", dir), "utf8"); // the chips' markup moved out of SettingsPanel into the shared ChipGroup
  assert.match(src, /class="delay-chip" data-testid=\{`\$\{testPrefix\}-\$\{id\}`\}/);
  assert.match(css, /(?:^|\n)\.delay-chip\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(css, /\.delay-chip\[aria-checked="true"\]\s*{[^}]*background:\s*var\(--accent\)/);
  assert.doesNotMatch(src, /\bstyle=/);
});

test("text size: the seven extra keys may shrink (min-width: 0) so the row fits a phone at Extra large (7 x the scaled --tap would overflow)", () => {
  assert.match(css, /\.extra-keys button\s*{[^}]*flex:\s*1;[^}]*min-width:\s*0/);
});

test("text size: a hovered chosen chip keeps its accent background (the generic button hover is darker than the chip's dark text allows), and settings rows are spaced", () => {
  assert.match(css, /\.delay-chip\[aria-checked="true"\]:hover:not\(:disabled\)\s*{[^}]*background:\s*var\(--accent\)/);
  assert.match(css, /\.settings-row \+ \.settings-row\s*{[^}]*margin-top:\s*var\(--space-3\)/);
});

test("usage alert switch: its own status line, tap-size button, exact hint, tokens only, no inline style", () => {
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const src = read("UsageAlertControl.tsx");
  assert.match(src, /One alert per window at 90 %\. Stale readings never alert\./);
  assert.match(src, /data-testid="usage-alert-switch" aria-pressed=/);
  assert.match(src, /role="status" data-testid="usage-alert-status"/);
  assert.doesNotMatch(src, /\bstyle=|dangerouslySetInnerHTML|settingsStatus/);
  assert.match(css, /(?:^|\n)\.usage-alert-switch\s*{[^}]*min-height:\s*var\(--tap\)/);
  const rules = [...css.matchAll(/(?:^|\n)(\.usage-alert-[\w-]+[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  assert.match(cssSource(), /\/\* usage alert \*\//, "its own CSS block (the banner comment)");
  assert.match(read("SettingsPanel.tsx"), /id: "usage-alert", title: "Alert when a usage limit is nearly used up", Control: UsageAlertControl/);
});

test("quota guard row: switch and chip testids, status line, summary lines in the row and in Usage, tap-size, tokens only, text nodes, no inline style", () => {
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const src = read("QuotaGuardControl.tsx");
  assert.match(src, /data-testid="quota-guard-switch" aria-pressed=/);
  assert.match(src, /data-testid=\{`quota-guard-\$\{p\}`\}/);
  assert.match(src, /role="status" data-testid="quota-guard-status"/);
  assert.match(src, /Off: agents run on and may fail at the limit/);
  assert.match(src, /<p id="quota-guard-note" class="quota-guard-note">Agents wait instead of failing when a quota window is nearly used up, and carry on by themselves after the reset\. The Claude 7-day window pauses at 99 % at the earliest\.<\/p>/);
  assert.match(src, /aria-describedby="quota-guard-note"/);
  assert.match(src, /quota-guard-summary-\$\{/);
  const panel = read("SettingsPanel.tsx");
  assert.match(panel, /id: "quota-guard", title: "Pause agents near the quota limit", Control: QuotaGuardControl/);
  assert.match(src, /data-testid=\{`quota-summary-\$\{source\}`\}/);
  assert.match(read("UsagePage.tsx"), /\{c\.summary !== undefined && <QuotaSummaryLine source=\{c\.summary\} \/>\}/);
  assert.match(read("usagepage.ts"), /export const LEGACY = \["claude", "ollama", "radius"\] as const;/);
  assert.match(src, /role="radiogroup" aria-label="When a quota is used up" aria-describedby="quota-failover-note"/);
  assert.match(src, /data-testid=\{`quota-failover-\$\{m\}`\}/);
  assert.match(src, /role="status" data-testid="quota-failover-status"/);
  assert.match(read("UsagePage.tsx"), /data-testid=\{`usage-panel-\$\{c\.id\}`\}/);
  assert.doesNotMatch(panel, /ClaudeUsageControl|OllamaUsageControl|RadiusUsageControl/);
  for (const f of ["QuotaGuardControl.tsx", "quotaguard.ts"]) assert.doesNotMatch(read(f), /\bstyle=|dangerouslySetInnerHTML/, f);
  for (const sel of [".quota-guard-switch", ".quota-guard-chip"]) assert.match(css, new RegExp(`(?:^|\\n)\\${sel}\\s*{[^}]*min-height:\\s*var\\(--tap\\)`), sel);
  const rules = [...css.matchAll(/(?:^|\n)(\.quota-guard-[\w-]+[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "colours only through the tokens");
  assert.match(cssSource(), /\/\* quota guard \*\//, "its own CSS block (the banner comment)");
});

test("quick replies editor: iOS-safe input (16px), tap-size buttons, tokens only, no inline style", () => {
  assert.match(css, /(?:^|\n)\.quick-input\s*{[^}]*font-size:\s*max\(16px/);
  for (const sel of [".quick-input", ".quick-btn", ".quick-add"]) assert.match(css, new RegExp(`(?:^|\\n)\\${sel}\\s*{[^}]*min-height:\\s*var\\(--tap\\)`), sel);
  assert.match(css, /(?:^|\n)\.quick-btn\s*{[^}]*min-width:\s*var\(--tap\)/);
  const rules = [...css.matchAll(/(?:^|\n)(\.quick-(?:editor|edit|input|btn|add|problem|status|note|count)[\w-]*[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(readFileSync(new URL("QuickRepliesEditor.tsx", dir), "utf8"), /\bstyle=/);
});

test("snooze and quiet hours: tap-size buttons and chip, an iOS-safe time input (16px), tokens only, no inline style", () => {
  assert.match(css, /(?:^|\n)\.snooze-btn, \.quiet-switch\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(css, /(?:^|\n)\.quiet-input\s*{[^}]*min-height:\s*var\(--tap\)[^}]*font-size:\s*max\(16px/);
  assert.match(css, /@media \(pointer: coarse\) { \.alert-chip { min-height: var\(--tap\); } }/);
  const rules = [...css.matchAll(/(?:^|\n)(\.(?:snooze|quiet|alert-chip)[\w-]*[^{\n]*){([^}]*)}/g)].map((m) => m[0]).join("\n");
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(readFileSync(new URL("SnoozeControls.tsx", dir), "utf8"), /\bstyle=/);
});

// --- terminal backgrounds (spec rev 2, T5): ONE `/* backgrounds` block at the END of the app CSS; nothing outside `.main[data-bg]` / `[data-bgp=` may match without a background ---
const rawCss = cssSource();
const bgAt = rawCss.indexOf("/* backgrounds");
const bgEnd = rawCss.indexOf("/* end backgrounds */");
const bgBlock = stripComments(rawCss.slice(bgAt, bgEnd)); // between the markers: a later block (T7's settings swatches) is not part of it
const beforeBg = stripComments(rawCss.slice(0, bgAt));
const rulesOf = (text: string): { sel: string; body: string; at: number }[] => [...text.matchAll(/([^{}]+){([^{}]*)}/g)].map((m) => ({ sel: m[1].trim(), body: m[2].trim(), at: m.index }));
const BG_RULES = rulesOf(bgBlock);
/** Splits a selector list at the commas outside parentheses. */
function topLevel(sel: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < sel.length; i++) {
    if (sel[i] === "(") depth++;
    else if (sel[i] === ")") depth--;
    else if (sel[i] === "," && depth === 0) { out.push(sel.slice(from, i).trim()); from = i + 1; }
  }
  return [...out, sel.slice(from).trim()];
}

test("backgrounds: one block between the /* backgrounds and /* end backgrounds */ markers, and every rule in it is `.main[data-bg]...` or `[data-bgp=...]`", () => {
  assert.ok(bgAt > 0 && bgEnd > bgAt && rawCss.indexOf("/* backgrounds", bgAt + 1) === -1, "one block");
  assert.ok(BG_RULES.length >= 8, `${BG_RULES.length} rules`);
  for (const { sel } of BG_RULES) for (const part of topLevel(sel)) assert.match(part, /^(?:\.main\[data-bg\]|\[data-bgp="[1-4]"\])/, part);
});

test("backgrounds: nothing before the block mentions data-bg (an owner with no background gets today's CSS)", () => {
  assert.doesNotMatch(beforeBg, /data-bg|--bg-veil|--bg-image/);
});

test("backgrounds: the [data-bgp] rules declare ONLY --bg-image, --bg-size and --bg-repeat, from palette tokens (color-mix over var(--...)), four presets", () => {
  const presets = BG_RULES.filter((r) => r.sel.startsWith("[data-bgp="));
  assert.deepEqual(presets.map((r) => r.sel), [1, 2, 3, 4].map((n) => `[data-bgp="${n}"]`));
  for (const { sel, body } of presets) {
    const props = body.split(";").map((d) => d.slice(0, d.indexOf(":")).trim()).filter(Boolean);
    assert.deepEqual(props, ["--bg-image", "--bg-size", "--bg-repeat"], sel);
    assert.match(body, /var\(--/, sel);
    assert.deepEqual(colorLiterals(body), [], sel);
  }
});

test("backgrounds: the veil shorthand is one picture layer under ONE translucent veil over --term-bg", () => {
  const main = BG_RULES.find((r) => r.sel === ".main[data-bg]");
  assert.ok(main, ".main[data-bg] exists");
  assert.match(main.body, /--bg-veil:\s*color-mix\(in srgb, var\(--term-bg\) \d+%, transparent\)/);
  assert.match(main.body, /background:\s*linear-gradient\(var\(--bg-veil\), var\(--bg-veil\)\), var\(--bg-image, none\) center \/ var\(--bg-size, cover\) var\(--bg-repeat, no-repeat\), var\(--term-bg\)/);
});

test("backgrounds: every terminal layer is transparent !important (xterm 6 writes an inline background); headers, placeholders and the History overlay are NOT in the list", () => {
  const t = BG_RULES.find((r) => r.sel.startsWith(".main[data-bg] :is("));
  assert.ok(t, "the transparent rule exists");
  for (const s of [".pane:not(.pane-placeholder)", ".cell-body:not(.cell-placeholder)", ".term-frame", ".term-wrap", ".term-wrap .xterm", ".term-wrap .xterm-viewport", ".term-wrap .xterm-scrollable-element"]) assert.ok(t.sel.includes(s), s);
  assert.match(t.body, /^background:\s*transparent !important;?$/);
  for (const never of ["cell-head", "scroll-overlay", "pane-switcher", "tabstrip"]) assert.ok(!bgBlock.includes(`.${never}`), never);
  assert.match(css, /(?:^|\n)\.pane-placeholder\s*{\s*background:\s*var\(--surface\)/, "a placeholder keeps --surface");
  assert.match(css, /(?:^|\n)\.scroll-overlay\s*{[^}]*background:\s*var\(--term-bg\)/);
});

test("backgrounds: only the hint TEXT boxes get an opaque --term-bg (the frame hint's span, a shrink-wrapped pane hint), never a full-width stripe", () => {
  assert.ok(BG_RULES.some((r) => r.sel === ".main[data-bg] .frame-hint > span, .main[data-bg] .pane-hint" && /background:\s*var\(--term-bg\)/.test(r.body)));
  assert.ok(BG_RULES.some((r) => r.sel === ".main[data-bg] .pane-hint" && /width:\s*fit-content/.test(r.body)));
  assert.ok(!BG_RULES.some((r) => /\.frame-hint(?!\s*>)/.test(r.sel)), "no rule paints the full-width .frame-hint itself");
});

test("backgrounds: inside the block only `.main[data-bg]` itself carries a background other than `transparent !important` and the hints' var(--term-bg)", () => {
  for (const { sel, body } of BG_RULES) {
    for (const d of body.split(";").map((x) => x.trim()).filter((x) => /^background(?:-\w+)?\s*:/.test(x))) {
      const ok = sel === ".main[data-bg]"
        || (sel.startsWith(".main[data-bg] :is(") && d === "background: transparent !important")
        || ((sel === ".main[data-bg] .frame-hint > span, .main[data-bg] .pane-hint") && d === "background: var(--term-bg)");
      assert.ok(ok, `${sel} { ${d} }`);
    }
  }
});

test("backgrounds: the veil rules come AFTER the opaque terminal rules they override (cascade order)", () => {
  for (const sel of [".pane", ".cell-body", ".term-frame", ".term-wrap", ".term-wrap .xterm, .term-wrap .xterm-viewport"]) {
    const at = css.search(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{`));
    assert.ok(at >= 0 && at < css.indexOf(".main[data-bg]"), sel);
  }
});

test("GUARD backgrounds: the existing opaque terminal rules are untouched", () => {
  assert.match(css, /(?:^|\n)\.term-wrap\s*{[^}]*overflow: hidden; width: var\(--fw, 640px\); height: var\(--fh, 384px\); background: var\(--term-bg\);/);
  assert.match(css, /(?:^|\n)\.term-wrap \.xterm, \.term-wrap \.xterm-viewport\s*{\s*background-color:\s*var\(--term-bg\) !important;/);
  assert.match(css, /(?:^|\n)\.term-frame\s*{[^}]*border-radius: var\(--radius\); background: var\(--term-bg\);/);
  assert.match(css, /(?:^|\n)\.pane\s*{[^}]*border: 1px solid var\(--line\); background: var\(--term-bg\);/);
  assert.match(css, /(?:^|\n)\.main\s*{ flex: 1; min-height: 0; position: relative; background: var\(--term-bg\); }/);
});

test("GUARD backgrounds: no backdrop-filter and no background-attachment anywhere in the app CSS", () => {
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.doesNotMatch(css, /background-attachment/);
});

// --- Settings > Background (T7): the swatches and the controls ---
const swatchBlock = stripComments(rawCss.slice(rawCss.indexOf("/* background settings"), rawCss.indexOf("/* end background settings */")));
const SWATCH_RULES = rulesOf(swatchBlock);

test("background settings: its own block after the backgrounds block, every selector is a .bg- class (swatches only inside .settings-panel), tokens only, tap size on the controls", () => {
  assert.ok(rawCss.indexOf("/* background settings") > bgEnd, "after the end marker: it refers to the --bg-* properties the first block defines");
  assert.ok(SWATCH_RULES.length >= 6);
  for (const { sel, body } of SWATCH_RULES) {
    for (const part of topLevel(sel)) assert.match(part, /^(?:\.bg-|\.settings-panel \.bg-swatch)/, part);
    assert.deepEqual(colorLiterals(body), [], sel);
  }
  assert.match(swatchBlock, /\.settings-panel \.bg-swatch,[^{]*{[^}]*min-height:\s*var\(--tap\)/);
  assert.match(swatchBlock, /\.bg-pick, \.bg-remove, \.bg-switch\s*{\s*min-height:\s*var\(--tap\)/);
  assert.doesNotMatch(swatchBlock, /backdrop-filter|background-attachment|--bg-veil/);
});

test("background settings: the swatch paints the preset layer under the SAME veil percentage as the subtle level (it must not promise more than the terminal shows), also on hover", () => {
  const subtle = /\.main\[data-bg\]\[data-dim="subtle"\]\s*{[^}]*--bg-veil:\s*color-mix\(in srgb, var\(--term-bg\) (\d+)%/.exec(css)?.[1];
  assert.ok(subtle);
  const sw = SWATCH_RULES.find((r) => r.sel.startsWith(".settings-panel .bg-swatch,"));
  assert.ok(sw, "the swatch rule exists");
  assert.match(sw.sel, /:hover:not\(:disabled\)/, "the generic button hover would flatten the preset");
  assert.equal([...sw.body.matchAll(/color-mix\(in srgb, var\(--term-bg\) (\d+)%, transparent\)/g)].map((m) => m[1]).join(","), `${subtle},${subtle}`);
  assert.match(sw.body, /var\(--bg-image, none\) center \/ var\(--bg-size, cover\) var\(--bg-repeat, no-repeat\)/);
});

test("background settings: the pressed swatch is an inset ring (the outline stays the keyboard focus ring); the picture label is focusable through its hidden input", () => {
  assert.match(swatchBlock, /\.bg-swatch\[aria-pressed="true"\][^{]*{[^}]*box-shadow:\s*inset 0 0 0 2px var\(--accent\)/);
  assert.doesNotMatch(swatchBlock, /\.bg-swatch\[aria-pressed="true"\][^{]*{[^}]*outline/);
  assert.match(swatchBlock, /\.bg-pick:focus-within\s*{[^}]*outline:/);
  assert.match(swatchBlock, /\.bg-file\s*{[^}]*position:\s*absolute/);
  assert.doesNotMatch(swatchBlock, /\.bg-file\s*{[^}]*display:\s*none/, "display:none would take the input out of the tab order");
});

test("background settings: the picture label is positioned, so its absolutely placed 1px input stays inside it (no panel scroll on focus)", () => {
  assert.match(swatchBlock, /(?:^|\n)\.bg-pick\s*{[^}]*position:\s*relative/);
});

// --- timeline view and entry [lc54] (the activity feed screen and its unread count are gone) ---
const tlStart = rawCss.indexOf("/* timeline view");
const tlBlock = stripComments(rawCss.slice(tlStart, rawCss.indexOf("/* end timeline view */")));
const entStart = rawCss.indexOf("/* timeline entry");
const entBlock = stripComments(rawCss.slice(entStart, rawCss.indexOf("/* end timeline entry */")));
test("timeline view CSS: its own block, only .timeline-view / .tl-* selectors, tokens only", () => {
  assert.ok(tlStart > rawCss.indexOf("/* end background settings */"));
  const rules = rulesOf(tlBlock);
  assert.ok(rules.length >= 2);
  for (const { sel, body } of rules) {
    for (const part of topLevel(sel)) assert.match(part, /^\.(?:timeline-view|tl-)/, part);
    assert.deepEqual(colorLiterals(body), [], sel);
  }
  assert.doesNotMatch(tlBlock, /backdrop-filter|background-attachment/);
  assert.doesNotMatch(rawCss, /\.activity-(?:view|head|row|list|day|time|text|session|tag|divider|clear|status|empty|entry)|\.drawer-dot/, "the feed screen's CSS is gone");
});

test("timeline chart: the HTML label rows are as high as the SVG rows (ROW_H, GROUP_H, AXIS_H), nothing in the view sets a style attribute or innerHTML", () => {
  const h = (cls: string): { height: number; line: number } => {
    const m = new RegExp(`(?:^|\\n)\\.${cls}\\s*{([^}]*)}`).exec(tlBlock);
    assert.ok(m, `.${cls} rule exists`);
    const px = (prop: string): number => Number(new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+)px`).exec(m[1]!)?.[1]);
    return { height: px("height"), line: px("line-height") };
  };
  assert.equal(h("tl-label-lane").height, ROW_H);
  assert.equal(h("tl-label").line, ROW_H, "a lane label is one line of ROW_H");
  assert.equal(h("tl-label-group").height, GROUP_H);
  assert.equal(h("tl-label-group").line, GROUP_H);
  assert.equal(h("tl-label-axis").height, AXIS_H);
  const view = readFileSync(new URL("TimelineView.tsx", dir), "utf8");
  assert.doesNotMatch(view, /\sstyle=|innerHTML|dangerouslySetInnerHTML/);
  assert.match(view, /startTimeline\(\)/);
});

test("timeline bars: SVG attributes are case-sensitive, so the bar uses lowercase tabindex (tabIndex leaves rect.tabIndex at -1) and a focus selects it", () => {
  const view = readFileSync(new URL("TimelineView.tsx", dir), "utf8");
  assert.match(view, /tabindex=\{0\}/);
  assert.doesNotMatch(view, /tabIndex=/);
  assert.match(view, /onFocus=\{\(\) => pick\(lane, b\.s\)\}/);
});

test("timeline entry: the sidebar row is ALWAYS present, before settings, a plain link without a count; the drawer toggle keeps its test id and its fixed label and has no dot; Shell passes no count", () => {
  const side = readFileSync(new URL("Sidebar.tsx", dir), "utf8");
  const view = readFileSync(new URL("sidebarview.ts", dir), "utf8");
  assert.match(view, /testid: "timeline-open", label: "Activity", icon: "activity", href: timelineHref, current: o\.sel\.timeline === true/, "the entry is a plain link without a count, always listed"); // [lc67 T4a] a workspace entry now
  assert.ok(side.indexOf("<SidebarNav") > 0 && side.indexOf("<SidebarNav") < side.indexOf("<SidebarFoot"), "the workspace nav (with the timeline) comes before the foot, which holds settings");
  const strip = readFileSync(new URL("TabStrip.tsx", dir), "utf8");
  assert.match(strip, /data-testid="drawer-toggle" aria-label="Sessions and agents" aria-expanded=\{drawerOpen\}/);
  const shell = readFileSync(new URL("Shell.tsx", dir), "utf8");
  const gone = new RegExp(["activity" + "Count", "feed" + "Unread", "drawer-dot", "activity-open", "activity" + "Label", "drawer" + "Label"].join("|")); // joined so the removed names stay out of a repo-wide grep
  for (const f of [side, strip, shell]) assert.doesNotMatch(f, gone);
  for (const f of [side, strip]) assert.doesNotMatch(f, /\sstyle=/);
  assert.match(css, /data-testid="settings-open"|settings-entry/, "GUARD: the settings entry is still there");
  const tview = readFileSync(new URL("TimelineView.tsx", dir), "utf8");
  assert.match(tview, /<div class="timeline-view" data-testid="timeline-view" data-zoom=\{zoom\}>/);
  const page = readFileSync(new URL("work/ActivityPage.tsx", dir), "utf8");
  assert.match(page, /title="Activity"/, "the page title is the sidebar's word [lc76 p2]");
  assert.doesNotMatch(tview, /<h2>/, "the page holds the title");
  assert.doesNotMatch(tview, /\sstyle=|dangerouslySetInnerHTML/);
  assert.match(shell, /resolved\.kind === "timeline" \? <ActivityPage /, "the route renders the page");
});

test("timeline entry CSS: its own block, a tap-size row, no colour literal", () => {
  assert.ok(entStart > tlStart);
  const rules = rulesOf(entBlock);
  assert.ok(rules.length >= 1);
  for (const { sel, body } of rules) {
    assert.match(sel, /^\.timeline-entry$/, sel);
    assert.deepEqual(colorLiterals(body), [], sel);
  }
  assert.match(entBlock, /\.timeline-entry\s*{[^}]*min-height:\s*var\(--tap\)/);
});

test("agent row age [lc47]: one rule, tokens only, never wraps or shrinks (the title ellipsizes first), the selected row keeps its contrast colour", () => {
  const css = cssSource();
  const rule = css.match(/^\.row-age\s*{[^}]*}/m)?.[0] ?? "";
  assert.match(rule, /flex:\s*none/);
  assert.match(rule, /white-space:\s*nowrap/);
  assert.match(rule, /margin-left:\s*var\(--space-1\)/);
  assert.match(rule, /color:\s*var\(--muted\)/);
  assert.deepEqual(rule.match(/#[0-9a-fA-F]{3,8}\b/g), null, "no colour literal");
  assert.match(css, /\.row\.selected \.row-age\s*{[^}]*color:\s*var\(--on-sel\)/);
  assert.equal((css.match(/^\.row-age\s*{/gm) ?? []).length, 1);
});

test("reply dialog last message [lc61]: the block sits above the chips, an accessible toggle, text only, no inline style, old test ids stay", () => {
  const src = readFileSync(new URL("ReplyDialog.tsx", dir), "utf8");
  const block = src.indexOf('<section class="reply-last"');
  assert.ok(block > 0, "the reply-last section exists");
  assert.ok(block < src.indexOf('class="quick-row"'), "above the chips");
  assert.match(src, /data-testid="reply-last"/);
  assert.match(src, /<button[^>]*data-testid="reply-last-toggle"[^>]*aria-expanded=[^>]*aria-controls="reply-last-text"|<button[^>]*aria-expanded=[^>]*aria-controls="reply-last-text"[^>]*data-testid="reply-last-toggle"/);
  assert.match(src, /id="reply-last-text"/);
  assert.match(src, /dir="auto" tabindex=\{0\} role="region" aria-label="Last message, scrollable"/, "the collapsed block is a focusable scroll region");
  assert.doesNotMatch(src, /\bstyle=/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|innerHTML/);
  assert.doesNotMatch(src, /aria-live/);
  for (const id of ["reply-dialog", "reply-text", "reply-send", "reply-cancel", "quick-reply-row"]) assert.match(src, new RegExp(`data-testid="${id}"`), id);
});

test("reply dialog last message [lc61]: the text keeps its line breaks, wraps anywhere, and the expanded block scrolls inside a cap", () => {
  const rule = (sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/\./g, "\\.")}\\s*{([^}]*)}`).exec(css)?.[1] ?? "";
  const text = rule(".reply-last-text");
  assert.match(text, /white-space:\s*pre-wrap/);
  assert.match(text, /overflow-wrap:\s*anywhere/);
  assert.match(text, /max-height:/);
  assert.match(text, /overflow-y:\s*auto/, "the collapsed block scrolls: its end must never be cut off unreachably");
  assert.match(text, /display:\s*flex;\s*flex-direction:\s*column-reverse/, "the collapsed block opens at the END of the text");
  const open = rule(".reply-last-text.expanded");
  assert.match(open, /max-height:/);
  assert.match(open, /overflow-y:\s*auto/);
  assert.match(open, /display:\s*block/, "the expanded block reads from the top");
  assert.match(rule(".reply-last-toggle"), /min-height:\s*var\(--tap\)/);
});

// Type [lc63 T0b]: the interface is sans (--font-ui, system stack, no webfont); monospace is for terminals, code and ids. Sizes are rem/em/tokens. The px that remain are listed here and nowhere else:
// the iOS no-zoom guard max(16px, ...) on inputs, the timeline's SVG tick labels, the ?inputdiag overlay and the 9px preview in a palette card (a fixed 56 x 40 box).
const PX_FONT_ALLOWED = [".inputdiag", ".tl-tick-label", ".palette-preview"];
test("no font size in px outside the 16px iOS guard and the short allow-list; the room obeys the same rule", () => {
  const found: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    for (const d of m[2].split(";")) {
      const t = d.trim();
      if (!/^font(?:-size)?\s*:/.test(t) || !/\d\s*px\b/.test(t) || /max\(16px/.test(t)) continue;
      found.push(m[1].trim());
    }
  }
  assert.deepEqual([...new Set(found)].sort(), [...PX_FONT_ALLOWED].sort());
});

test("--font-ui is a sans stack with no webfont and is what the chrome inherits; --font-mono stays in the places that show terminals, code and ids", () => {
  const root = rootBlock;
  assert.match(root, /--font-ui:[^;]*system-ui[^;]*sans-serif/);
  assert.doesNotMatch(css, /--font-sans/, "the old alias of the mono stack is gone");
  const users = [...css.matchAll(/([^{}]+)\{[^}]*(?:font-family|font):[^;}]*var\(--font-mono\)/g)].map((m) => m[1].trim()).sort();
  assert.deepEqual(users, [".inputdiag", ".mono", ".pp-line", ".tl-tick-label", "code"].sort());
});
