// lc67 C2-T4: where the Team Room was when the user went to the terminals. Memory only.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearRoomReturn, getRoomReturn, setRoomReturn } from "./roomreturn.ts";

beforeEach(() => clearRoomReturn());

test("nothing is recorded at first", () => {
  assert.equal(getRoomReturn(), undefined);
});

test("set records the session and the open pane; a closed drawer records pane undefined", () => {
  setRoomReturn("acme", "w1:p2");
  assert.deepEqual(getRoomReturn(), { session: "acme", pane: "w1:p2" });
  setRoomReturn("acme", undefined);
  assert.deepEqual(getRoomReturn(), { session: "acme", pane: undefined });
});

test("the last set wins (another session replaces the record)", () => {
  setRoomReturn("acme", "w1:p2");
  setRoomReturn("beta", "w2:p1");
  assert.deepEqual(getRoomReturn(), { session: "beta", pane: "w2:p1" });
});

test("clear forgets it", () => {
  setRoomReturn("acme", "w1:p2");
  clearRoomReturn();
  assert.equal(getRoomReturn(), undefined);
});

test("memory only: no storage, no network, no cookie in the module", () => {
  const src = readFileSync(new URL("./roomreturn.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ""), /localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|WebSocket|sendBeacon|send\(/);
});

test("RoomPage records the drawer's pane whenever it opens or closes, and does not clear on unmount", () => {
  const src = readFileSync(new URL("./RoomPage.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*setRoomReturn[^}]*\} from "\.\/roomreturn\.ts"/);
  assert.match(src, /useEffect\(\(\) => \{ setRoomReturn\(session, open\); \}, \[session, open\]\)/);
  assert.doesNotMatch(src, /clearRoomReturn/, "leaving the room for the terminals must keep the record");
});
