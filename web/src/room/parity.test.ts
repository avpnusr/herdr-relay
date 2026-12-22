// Classic -> room parity [lc63 T5 / P1]: with the room in the shell, everything the Classic page had around the terminals is shared: lifecycle (Start/Stop/Delete + confirm) from the sidebar rows,
// the banners over the page slot (disconnected, request error, offline start, failed progress), Settings (inert + focus return), and an empty-state text that points at the SIDEBAR.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const shell = read("../Shell.tsx");
const room = read("./RoomPage.tsx");

test("banners: disconnected, request error, offline start and failed progress all sit inside .work BEFORE the page slot, so they show over the room like over the terminals", () => {
  const work = shell.indexOf('<div class="work">');
  const slot = shell.indexOf('resolved.kind === "room" ? <RoomPage');
  assert.ok(work > 0 && slot > work);
  for (const marker of ['conn === "down"', "{err && (", "{offline && (", 'data-testid="progress-failed"', 'data-testid="start-offline"']) {
    const at = shell.indexOf(marker, work);
    assert.ok(at > work && at < slot, `${marker} is between .work and the page slot`);
  }
  assert.match(shell, /Disconnected, reconnecting…/);
  assert.doesNotMatch(room, /role="alert"|Disconnected, reconnecting|progress-failed|start-offline/, "the room page has no banner of its own");
});

test("lifecycle: the sidebar's rows call Shell's one Stop/Delete confirm and Start; the confirm and new-session dialogs belong to Shell, not to a page, so they open over the room", () => {
  assert.match(shell, /onStop=\{\(n\) => ask\("stop", n\)\} onDelete=\{\(n\) => ask\("delete", n\)\}/);
  assert.match(shell, /onStart=\{start\} onNew=\{\(\) => setNewOpen\(true\)\}/);
  assert.match(shell, /\{confirm !== undefined && \(\s*<ConfirmDialog/);
  assert.match(shell, /const newDialog = newOpen && /);
  assert.doesNotMatch(room, /ConfirmDialog|sendStartSession|sendDeleteSession|session\.stop/);
  const sb = read("../SessionList.tsx");
  for (const id of ["session-start", "session-stop", "session-delete"]) assert.match(sb, new RegExp(`data-testid="${id}"`));
});

test("Settings over the room: the panel is a sibling of .shell (the shell is inert while it is open), Escape/Close returns focus (pinned in shellpage.test.ts)", () => {
  assert.match(shell, /\n    <\/div>\n    \{open && <SettingsPanel \/>\}\n    \{cmd && <CommandPalette /);
  assert.match(shell, /inert=\{open \|\| cmd \? true : undefined\}/);
});

test("the room's empty states speak of the sidebar, not of a session list that is no longer on the page", () => {
  assert.doesNotMatch(room, /session list/);
  assert.match(room, /\? "The relay cannot reach it right now\./);
  const stopped = room.match(/: "(Start it[^"]*)"/)?.[1] ?? "";
  assert.match(stopped, /sidebar/);
  assert.match(stopped, /More/, "a phone reaches the sidebar through the More button");
  assert.match(stopped, /⋯/);
});

test("the stopped-session text on the empty page does not point at a list that is gone", () => {
  assert.doesNotMatch(read("../shellstate.ts"), /sessions list/);
  assert.match(read("../shellstate.ts"), /is stopped\. Start it below or from the sidebar\./);
});

test("skip link: it moves focus to the room's main region (tabindex -1), and queue/team have their own label", () => {
  assert.match(room, /id="room-main"[^>]*tabIndex=\{-1\}|tabIndex=\{-1\}[^>]*id="room-main"/);
  assert.match(room, /main\.current\?\.focus\(\)/);
  assert.match(room, /"Skip to the queue" : view === "messages" \? "Skip to the messages" : "Skip to team"/);
});
