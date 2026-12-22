// Source pins of the room's switches [lc62 A3]: the places a later edit must not lose.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("the sidebar's Team room entry is a plain link, the tab strip has no Back chip", () => {
  const side = read("SidebarNav.tsx"); // [lc63 T1a-2a] the entry moved from a button in the Sidebar footer to the session navigation
  assert.match(side, /data-testid=\{e\.testid\}/);
  assert.doesNotMatch(read("Sidebar.tsx"), /open-room/);
  const tabs = read("TabStrip.tsx");
  assert.doesNotMatch(tabs, /back-to-room|roomHref/, "the sidebar's Team room entry replaced the Back chip");
});
test("Shell resolves the route without a preference and renders the room page [lc63 T6]", () => {
  const shell = read("Shell.tsx");
  assert.doesNotMatch(shell, /uiMode|room\/pref/);
  assert.match(shell, /resolveRoute\(route, all, list, orderKnown \? order : undefined\)/);
  assert.match(shell, /<RoomPage session=\{resolved\.session\} view=\{resolved\.view\} onNewSession=/);
});
test("RoomPage: the placeholder switch back, no style attribute, no innerHTML, the stylesheet", () => {
  const page = read("room/RoomPage.tsx");
  assert.match(page, /data-testid="room-page"/);
  assert.match(page, /data-testid="room-open-terminals"/);
  assert.match(page, /import "\.\/room\.css"/);
  assert.doesNotMatch(page, /\sstyle=|innerHTML/);
});
