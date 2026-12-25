// [lc85 B0] the mechanical CSS split: the briefing and away rules live in room-brief.css, the queue view gets its own file and the page's cards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { roomCssSource } from "../csssource.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("briefing and away rules are in room-brief.css, not in room-team.css; both new files are imported after room-team.css and scanned", () => {
  assert.doesNotMatch(read("room-team.css"), /\.r-(brief|away|stat)\b/);
  assert.match(read("room-brief.css"), /\.r-brief\s*{[\s\S]*\.r-away-btn\s*{/);
  assert.match(read("RoomPage.tsx"), /import "\.\/room-team\.css";\nimport "\.\/room-brief\.css";\nimport "\.\/room-queue\.css";/);
  for (const f of ["room-brief.css", "room-queue.css"]) assert.ok(roomCssSource().includes(read(f)), f);
});

test("RoomQueue gets the page's cards", () => {
  assert.match(read("RoomQueue.tsx"), /export function RoomQueue\(\{ session[^}]*\}: \{ session: string; cards\?: readonly Card\[\]; item\?: string \| undefined \}\)/);
  assert.match(read("RoomPage.tsx"), /<RoomQueue session=\{session\} cards=\{cards\} item=\{item\} \/>/);
});
