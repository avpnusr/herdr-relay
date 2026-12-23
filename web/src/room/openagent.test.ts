// lc67 C1-T4a: the "open this agent" event between the sidebar's My team and the Team Room.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PENDING_MS, onOpenAgent, openAgent, takePendingAgent } from "./openagent.ts";

beforeEach(() => { takePendingAgent(); });

test("openAgent tells every subscriber, and the unsubscribe stops it", () => {
  const seen: string[] = [];
  const off = onOpenAgent((r) => seen.push(`${r.session}/${r.pane}`));
  const off2 = onOpenAgent((r) => seen.push(`2:${r.pane}`));
  openAgent("s", "w1:p1", 1000);
  off();
  openAgent("s", "w1:p2", 1000);
  off2();
  openAgent("s", "w1:p3", 1000);
  assert.deepEqual(seen, ["s/w1:p1", "2:w1:p1", "2:w1:p2"]);
});

test("an event fired before anybody listens is not lost: one pending slot, consumed once", () => {
  openAgent("s", "w1:p1", 1000);
  assert.deepEqual(takePendingAgent(1500), { session: "s", pane: "w1:p1", at: 1000 });
  assert.equal(takePendingAgent(1500), undefined, "consumed");
});

test("the pending slot holds the LAST request only", () => {
  openAgent("s", "w1:p1", 1000);
  openAgent("s", "w1:p2", 1001);
  assert.equal(takePendingAgent(1002)?.pane, "w1:p2");
  assert.equal(takePendingAgent(1002), undefined);
});

test("a pending request older than PENDING_MS is dropped (a navigation that never finished must not open a drawer later); exactly PENDING_MS still counts", () => {
  openAgent("s", "w1:p1", 1000);
  assert.equal(takePendingAgent(1000 + PENDING_MS + 1), undefined);
  openAgent("s", "w1:p1", 1000);
  assert.equal(takePendingAgent(1000 + PENDING_MS)?.pane, "w1:p1");
});

test("a subscriber that throws does not stop the others or the pending slot", () => {
  const seen: string[] = [];
  const a = onOpenAgent(() => { throw new Error("x"); });
  const b = onOpenAgent((r) => seen.push(r.pane));
  openAgent("s", "w1:p1", 1000);
  a(); b();
  assert.deepEqual(seen, ["w1:p1"]);
  assert.equal(takePendingAgent(1000)?.pane, "w1:p1");
});

test("RoomPage.tsx: the one change: take the pending request at mount and on the event, only on the plain room view and only for its own session, after the two resets", () => {
  const src = readFileSync(new URL("RoomPage.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{ onOpenAgent, takePendingAgent \} from "\.\/openagent\.ts"/);
  const at = src.indexOf("onOpenAgent(");
  for (const reset of ["useEffect(() => { if (view !== undefined) setOpen(undefined); }, [view])", "useEffect(() => setOpen(undefined), [session])"]) {
    const i = src.indexOf(reset);
    assert.ok(i >= 0 && at > i, `declared after "${reset}", so it wins in the same commit`);
  }
  const block = src.slice(src.lastIndexOf("useEffect(", at), src.indexOf("[session, view]", at));
  assert.match(block, /view !== undefined\) return/);
  assert.match(block, /takePendingAgent\(\)/);
  assert.match(block, /r\.session === session/);
  assert.match(block, /reopen\(r\.pane\)/);
  assert.match(block, /return onOpenAgent\(/);
  assert.ok(src.indexOf("}, [session, view]);", at) > at, "re-runs when the view changes: the request that waited is taken then");
});

test("goToAgent [lc67 C2-T0]: asks first, then goes to the room page unless it is already on screen; never a terminal", async () => {
  const { goToAgent } = await import("./openagent.ts");
  const hashes: string[] = [];
  const seen: string[] = [];
  const off = onOpenAgent((r) => seen.push(`${r.session}/${r.pane}@${hashes.length}`));
  goToAgent("acme", "w1:p2", false, (h) => hashes.push(h));
  assert.deepEqual(hashes, ["#/s/acme/room"]);
  assert.deepEqual(seen, ["acme/w1:p2@0"], "the request is made BEFORE the hash changes: a mounted room takes it, a later one finds it pending");
  goToAgent("acme", "w1:p3", true, (h) => hashes.push(h));
  assert.deepEqual(hashes, ["#/s/acme/room"], "already on the room page: no navigation");
  assert.equal(seen.length, 2);
  off();
  assert.doesNotMatch(hashes.join(), /terminals|\/t\//);
});

test("[lc89] a request may name the message to show", () => {
  openAgent("shop", "w1:p2", 100, "bubble:5");
  assert.equal(takePendingAgent(101)?.key, "bubble:5");
});
