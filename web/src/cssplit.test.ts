// The split of the old app.css [lc63 T0a; lc67 C1-T2 adds ui/ui.css as the 2nd file]: a pure move, so the cascade and every value are unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CSS_FILES, cssFile, cssSource, roomCssSource } from "./csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

// T0b changes values ON PURPOSE (tokens, palettes), so the T0a byte-for-byte hash of the old app.css is retired. What still makes sense is pinned instead: the file ORDER
// (it is the cascade) and that the palette blocks stay in the FIRST file, before every rule that reads them.
test("the cascade order is base, ui, command, popover, menu, shell, panes, chrome, settings, pages (ui before shell so the pages override the shared parts); the palettes are in base.css", () => {
  assert.deepEqual([...CSS_FILES], ["base.css", "ui/ui.css", "command.css", "ui/popover.css", "ui/menu.css", "shell.css", "panes.css", "chrome.css", "settings.css", "pages.css"]);
  assert.match(cssFile("base.css"), /\[data-palette="dark"\]\s*{/);
  for (const f of CSS_FILES.slice(1)) assert.doesNotMatch(cssFile(f), /\[data-palette="(?:light|dark|auto|contrast)"\]\s*{[^}]*--bg:/, f);
});

test("every file starts with a one-line header comment that says the order is the cascade", () => {
  for (const f of CSS_FILES) {
    const first = cssFile(f).split("\n")[0];
    assert.match(first, /^\/\* .*\*\/$/, f);
    assert.match(first, /order/i, `${f}: names the order`);
  }
});

test("every file stays under 1000 lines; no @import anywhere; the old app.css is gone", () => {
  for (const f of CSS_FILES) assert.ok(cssFile(f).split("\n").length < 1000, f);
  assert.doesNotMatch(cssSource().replace(/\/\*[\s\S]*?\*\//g, ""), /@import/); // comments may mention it
  assert.throws(() => read("app.css"), /ENOENT/);
  assert.ok(cssFile("ui/ui.css").split("\n").length < 300, "ui.css stays under 300 lines");
});

test("the backgrounds block is in the LAST file, after the .main rules (it must win the cascade)", () => {
  const last = CSS_FILES[CSS_FILES.length - 1];
  assert.equal(CSS_FILES.filter((f) => cssFile(f).includes("/* backgrounds (")).join(), last);
  const all = cssSource();
  assert.ok(all.indexOf("/* backgrounds (") > all.lastIndexOf("\n.main {"), "after the plain .main rule");
  assert.ok(all.indexOf("/* backgrounds (") > all.indexOf("/* ideas */"));
  assert.ok(all.indexOf("/* backgrounds (") > all.indexOf("/* the stage:"));
});

test("main.tsx imports the ten files in cascade order, and only room/* imports another app stylesheet", () => {
  const main = read("main.tsx");
  const imports = [...main.matchAll(/^import "\.\/([\w/-]+\.css)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, [...CSS_FILES]);
  assert.doesNotMatch(main, /app\.css/);
});

test("no app source imports csssource.ts (node only) or a stylesheet outside main.tsx and room/", () => {
  const files = ["main.tsx", "MainArea.tsx", "Shell.tsx", "PaneTerminal.tsx", "Sidebar.tsx", "SessionList.tsx", "TimelineView.tsx", "SettingsPanel.tsx", "room/RoomPage.tsx"];
  for (const f of files) assert.doesNotMatch(read(f), /csssource/, f);
  assert.match(read("room/RoomPage.tsx"), /import "\.\/room\.css";/);
});

// lc76-p0: the two stylesheets later packages fill (roster, usage rings) exist, are imported by the room and are scanned by the colour tests.
test("the room imports room-roster.css and usage-rings.css and roomCssSource reads them", () => {
  const page = read("room/RoomPage.tsx");
  for (const f of ["room-roster.css", "usage-rings.css"]) {
    assert.ok(page.includes(`import "./${f}";`), f);
    const first = read(`room/${f}`).split("\n")[0];
    assert.match(first, /^\/\* .*\*\/$/, f);
    assert.ok(roomCssSource().includes(first), `${f} is in roomCssSource`);
  }
});
