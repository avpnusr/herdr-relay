// lc89: what the command menu asks of the room (open the report list, the model overview): one memory slot, taken once, gone when stale.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PENDING_MS } from "./openagent.ts";
import { askRoom, roomAsk, takeRoomAsk } from "./roomrequest.ts";

test("askRoom: taken once, only by the asked kind and session, and not when stale", () => {
  const hashes: string[] = [];
  askRoom("reports", "shop", "#/s/shop/room/queue", (h) => hashes.push(h), 100);
  assert.deepEqual(hashes, ["#/s/shop/room/queue"]);
  assert.equal(takeRoomAsk("models", "shop", 101), false);
  assert.equal(takeRoomAsk("reports", "docs", 101), false);
  assert.equal(takeRoomAsk("reports", "shop", 101), true);
  assert.equal(takeRoomAsk("reports", "shop", 101), false);
  askRoom("models", "shop", "#/s/shop/room", () => {}, 100);
  assert.equal(takeRoomAsk("models", "shop", 100 + PENDING_MS + 1), false);
  assert.equal(roomAsk.get(), undefined);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("the queue page and the roster take their request; a bookmark opens the conversation at its row", () => {
  assert.match(read("RoomQueue.tsx"), /takeRoomAsk\("reports", session\)/);
  assert.match(read("Roster.tsx"), /takeRoomAsk\("models", session\)/);
  const page = read("RoomPage.tsx");
  assert.match(page, /anchor: \{ key: r\.key, offset: 0, scrollTop: 0 \}/);
  assert.match(page, /setOpen\(r\.pane, false, undefined, "conversation"\)/);
});

test("the drawer is mounted again only by a jump to a bookmarked row; a draft lives outside it (composer.ts)", () => {
  const page = read("RoomPage.tsx");
  assert.equal(page.match(/setJump\(/g)?.length, 1);
  assert.match(page, /if \(r\.key === undefined\) reopen\(r\.pane\);[\s\S]{0,500}else \{[\s\S]{0,500}setJump\(/);
  assert.match(read("../composer.ts"), /^const drafts = new Map</m);
});
