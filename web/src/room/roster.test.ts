// Source pins of the roster [lc62 A5b] (house style: roomshell.test.ts). No preact render library is in the repo, so these read the sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("Roster renders the cards it is given; Working now as cards, the rest as equal tiles or list rows [lc67 D7, lc76]", () => {
  const src = read("Roster.tsx");
  assert.doesNotMatch(src, /buildCards\(/, "[x2fix] the page builds the cards once and passes them in");
  assert.match(src, /cards: Card\[\]/);
  assert.match(src, /working\.map\(cardOf\)/);
  assert.match(src, /rest\.flatMap\(\(c, i\) => .*<RosterTile key=\{c\.paneId\}/);
  assert.match(src, /<RosterList rows=\{rest\.map\(tileOf\)\}/);
  assert.match(src, /data-testid="room-roster"/);
  assert.match(src, /data-testid="room-now"/);
  assert.doesNotMatch(src, /useNow\(|queueAnswer/, "the clock and the queue answer come from the page");
  assert.doesNotMatch(src, /startQueue/);
});
test("RosterCard: a button with the aria-label, the card test id, the avatar key, text nodes only", () => {
  const src = read("RosterCard.tsx");
  assert.match(src, /<button\s+type="button" class="r-card"/);
  assert.match(src, /data-testid=\{`room-card-\$\{/);
  assert.match(src, /data-av=\{/);
  assert.match(src, /aria-label=\{`[^`]*Open details\./);
  assert.doesNotMatch(src, /No assignment known/);
  assert.match(src, /chipText\(/);
  assert.match(src, /statusLabel\(/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML/);
});
test("Avatar: alt text of name and role, no is-fresh, no style", () => {
  const src = read("Avatar.tsx");
  assert.match(src, /alt=\{/);
  assert.match(src, /is-\$\{/);
  assert.doesNotMatch(src, /is-fresh|\sstyle=|innerHTML/);
});
test("RoomPage keeps the slot wrapper and mounts the Roster", () => {
  const src = read("RoomPage.tsx");
  assert.match(src, /data-testid="room-roster-slot"/);
  assert.match(src, /<Roster /);
});
test("room.css + room-team.css: the card and hostile-name clamps [lc67 D4]; the roster grid is pinned in rostertile.test.ts", () => {
  const strip = (f: string): string => read(f).replace(/\/\*[\s\S]*?\*\//g, "");
  const css = strip("room.css");
  const team = strip("room-team.css");
  assert.doesNotMatch(css + team, /is-dense/);
  assert.match(team, /\.r-card-name[^{]*{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(team, /\.r-card-role[^{]*{[^}]*overflow-wrap:\s*anywhere/);
});

test("dead code stays deleted [lc67 FX4 N4]: no density() (roomview), no cardExpanded (cardview): there is no compact variant", () => {
  assert.doesNotMatch(read("roomview.ts"), /export const density\b/);
  assert.doesNotMatch(read("cardview.ts"), /cardExpanded/);
});
