// [lc89 f2] Review fixes: a bookmark that is not loaded is said, the verdict leads in the palette, mission labels are isolated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lostMarkText } from "./room/readingpos.ts";

const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("a bookmarked row that is not loaded is said; earlier messages are offered only when they can be loaded", () => {
  const keys = ["bubble:5", "bubble:9"];
  assert.equal(lostMarkText("bubble:1", keys, true), "The bookmarked message is not loaded. Load earlier messages to find it.");
  assert.equal(lostMarkText("bubble:1", keys, false), "The bookmarked message is not loaded.");
  assert.equal(lostMarkText("bubble:9", keys, true), undefined);
  assert.equal(lostMarkText(undefined, keys, true), undefined, "a kept reading place is not a bookmark");
  assert.match(src("room/RoomPage.tsx"), /mark: r\.key/);
  assert.match(src("room/ConversationView.tsx"), /lostMarkText\(wanted, keys, /);
  assert.match(src("room/ConversationView.tsx"), /delete pos\.mark/, "one-shot: a later reopen says nothing");
});

test("focus mode: every mission label is isolated", () => {
  assert.match(src("room/RoomPage.tsx"), /missions\.map\(iso\)\.join\(" · "\)/);
});
