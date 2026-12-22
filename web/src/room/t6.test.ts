// The room is the home, the Classic shell is deleted [lc63 T6]: pins of the removal, the session row, and the PWA colours.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const web = (f: string): URL => new URL(`../../${f}`, import.meta.url);
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

function sources(dir: URL): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = new URL(n + (statSync(new URL(n, dir.href.endsWith("/") ? dir : dir.href + "/")).isDirectory() ? "/" : ""), dir.href.endsWith("/") ? dir : dir.href + "/");
    if (p.pathname.endsWith("/")) out.push(...sources(p));
    else if (/\.(ts|tsx|css)$/.test(n) && !n.endsWith(".test.ts")) out.push(join(p.pathname));
  }
  return out;
}

test("no source file of web/src knows the UI preference, hw.ui, the Classic shell or the queue page", () => {
  const files = sources(web("src/"));
  assert.ok(files.length > 50);
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /uiMode|setUiMode|\bhw\.ui\b|readUi|writeUi|UiMode|[Cc]lassic|QueuePage|room\/pref/, f);
  for (const gone of ["room/pref.ts", "room/pref.test.ts", "QueuePage.tsx"]) assert.equal(existsSync(web(`src/${gone}`)), false, gone);
});

test("a session row opens the session HOME (sessionHref = `#/s/<s>`), which resolves to the room; Terminals stays an explicit entry", () => {
  assert.match(read("../SessionList.tsx"), /data-testid="session-row"[^>]*href=\{sessionHref\(s\.name\)\}/);
  assert.match(read("../nav.ts"), /route\.name === "session"\) return live\(route\.session\) \? \{ kind: "redirect", hash: roomHref\(route\.session\)/);
  assert.match(read("../sidebarview.ts"), /nav-terminals/); // the Terminals entry is mounted by the sidebar foot [lc67 T4b]
  assert.match(read("../SidebarFoot.tsx"), /terminals\.href/);
  assert.match(read("../sidebarview.ts"), /terminalsHref\(/);
});

test("the room's header link is just Terminals: id room-open-terminals, href terminalsHref (the preference toggle is gone)", () => {
  assert.match(read("./RoomPage.tsx"), /<a class="r-sw" data-testid="room-open-terminals" href=\{terminalsHref\(session\)\}><Icon name="terminal" \/>Terminals<\/a>/);
  assert.doesNotMatch(read("./RoomPage.tsx"), /room-switch-classic/);
});

test("PWA: the manifest colours are the light page ground; the icons keep their glyph on the new dark ground #0f1218", () => {
  const m = JSON.parse(readFileSync(web("public/manifest.webmanifest"), "utf8"));
  assert.equal(m.background_color, "#fffcfa");
  assert.equal(m.theme_color, "#fffcfa");
  for (const f of ["icon.svg", "icon-maskable.svg"]) {
    const svg = readFileSync(web(`public/${f}`), "utf8");
    assert.match(svg, /<rect width="512" height="512"[^>]*fill="#0f1218"/i, f);
    assert.match(svg, /stroke="#4cc38a"/, `${f}: the glyph is kept`);
    assert.doesNotMatch(svg, /#111318/i, f);
  }
});
