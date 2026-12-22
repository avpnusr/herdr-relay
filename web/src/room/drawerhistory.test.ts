// lc74 T9b: on a phone the drawer is one history entry (same URL, a marker), so the Back closes it instead of leaving the room.
import { test } from "node:test";
import assert from "node:assert/strict";
import { drawerReturn, enterDrawer, leaveDrawer, onDrawerBack } from "./drawerhistory.ts";
import type { DrawerWin } from "./drawerhistory.ts";

// A window whose history can be driven by hand (as in panelstate.test.ts).
function fakeWin(initialState: unknown = null) {
  const entries: { state: unknown; url: string }[] = [{ state: initialState, url: "#/room" }];
  let at = 0;
  const calls: string[] = [];
  const handlers = new Map<string, Set<() => void>>();
  const fire = (t: string) => { for (const h of [...(handlers.get(t) ?? [])]) h(); };
  const w: DrawerWin = {
    location: { get href() { return entries[at]!.url; } },
    history: {
      get state() { return entries[at]!.state; },
      pushState(s) { calls.push("push"); const url = entries[at]!.url; entries.splice(at + 1); entries.push({ state: s, url }); at++; },
      replaceState(s) { calls.push("replace"); entries[at] = { state: s, url: entries[at]!.url }; },
      back() { calls.push("back"); queueMicrotask(() => { if (at > 0) { at--; fire("popstate"); } }); }, // asynchronous like a browser
    },
    addEventListener(t, fn) { (handlers.get(t) ?? handlers.set(t, new Set()).get(t)!).add(fn); },
    removeEventListener(t, fn) { handlers.get(t)?.delete(fn); },
  };
  return {
    w, calls, listeners: () => [...handlers.values()].reduce((n, s) => n + s.size, 0),
    marked: () => (w.history.state as { hwDrawer?: unknown } | null)?.hwDrawer === true,
    /** A navigation by a link (the Terminals): a new entry without a marker, and like a browser a popstate. */
    navigate: () => { entries.splice(at + 1); entries.push({ state: null, url: "#/t/w1" }); at++; fire("popstate"); },
    userBack: () => { at--; fire("popstate"); },
  };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

test("opening pushes exactly one marked entry; a second open does not push another", () => {
  const f = fakeWin();
  enterDrawer(f.w);
  enterDrawer(f.w);
  assert.deepEqual(f.calls, ["push"]);
  assert.equal(f.marked(), true);
});

test("the Back closes the drawer; a popstate that lands on the marker does not; the disposer removes the listener", () => {
  const f = fakeWin();
  let closed = 0;
  const off = onDrawerBack(f.w, () => closed++, () => true);
  enterDrawer(f.w);
  f.navigate();
  f.userBack(); // from the terminal back to the drawer's entry
  assert.equal(closed, 0);
  f.userBack(); // the Back of the drawer
  assert.equal(closed, 1);
  off();
  assert.equal(f.listeners(), 0);
});

test("a link out of the drawer is not a Back: it stays open, so a Back that arrives before the room is gone finds it", () => {
  const f = fakeWin();
  let closed = 0;
  onDrawerBack(f.w, () => closed++, () => true);
  enterDrawer(f.w);
  f.navigate(); // the Terminal link of the drawer
  f.userBack();
  assert.equal(closed, 0);
});

test("a marked entry with NO drawer open (left below after a push tap) is skipped: one Back, not a dead one", async () => {
  const f = fakeWin();
  let open = true;
  onDrawerBack(f.w, () => { open = false; }, () => open);
  enterDrawer(f.w);
  f.navigate(); // a push tap: a new entry on top of the drawer's
  open = false;
  f.userBack();
  assert.deepEqual(f.calls, ["push", "back"]);
  await tick();
  assert.equal(f.marked(), false, "on the room's own entry, below the old marked one");
});

test("diagnostics over the drawer and the phone rotates: no drawer entry on top of the panel's, closing the panel keeps the drawer", async () => {
  const f = fakeWin();
  let closed = 0;
  onDrawerBack(f.w, () => closed++, () => true);
  enterDrawer(f.w);
  leaveDrawer(f.w); // an earlier drawer of this page
  await tick();
  f.w.history.pushState({ hwSettings: true }, ""); // wide: the drawer has no entry, the panel pushes its own
  enterDrawer(f.w); // rotated to a phone
  assert.deepEqual(f.calls, ["push", "back", "push"]);
  f.userBack(); // the panel closes
  assert.equal(closed, 0);
});

test("a phone drawer with its entry, the panel over it, rotated there and back: nothing is pushed and the Back still closes the drawer", () => {
  const f = fakeWin();
  let closed = 0;
  onDrawerBack(f.w, () => closed++, () => true);
  enterDrawer(f.w);
  f.w.history.pushState({ hwSettings: true }, "");
  enterDrawer(f.w);
  assert.deepEqual(f.calls, ["push", "push"]);
  f.userBack(); // the panel closes, on the drawer's entry
  assert.equal(closed, 0);
  f.userBack();
  assert.equal(closed, 1);
});

test("closing goes back ONCE, also when asked twice before the popstate; an unmarked entry is never left", async () => {
  const f = fakeWin();
  leaveDrawer(f.w);
  assert.deepEqual(f.calls, []);
  enterDrawer(f.w);
  leaveDrawer(f.w);
  leaveDrawer(f.w);
  await tick();
  assert.deepEqual(f.calls, ["push", "back"]);
  assert.equal(f.marked(), false);
  enterDrawer(f.w);
  leaveDrawer(f.w);
  await tick();
  assert.deepEqual(f.calls, ["push", "back", "push", "back"], "the next drawer works the same");
});

test("a stale marker at load (nothing to return to) is cleared, never gone back from", () => {
  const f = fakeWin({ hwDrawer: true });
  assert.equal(drawerReturn(f.w, undefined, "acme"), undefined);
  assert.equal(f.w.history.state, null);
  assert.deepEqual(f.calls, ["replace"]);
});

test("the Back from the terminal lands on the marker and the remembered drawer reopens, without a second entry", () => {
  const f = fakeWin();
  enterDrawer(f.w);
  f.navigate();
  f.userBack();
  const pane = drawerReturn(f.w, { session: "acme", pane: "w1:p2" }, "acme");
  assert.equal(pane, "w1:p2");
  enterDrawer(f.w);
  assert.deepEqual(f.calls, ["push"]);
});

test("nothing reopens from a marker of another session, of a closed drawer, or on an unmarked entry", () => {
  for (const ret of [{ session: "other", pane: "w1:p2" }, { session: "acme", pane: undefined }]) {
    const f = fakeWin({ hwDrawer: true });
    assert.equal(drawerReturn(f.w, ret, "acme"), undefined);
    assert.equal(f.w.history.state, null);
  }
  const f = fakeWin();
  assert.equal(drawerReturn(f.w, { session: "acme", pane: "w1:p2" }, "acme"), undefined, "the Terminals' own link opens the drawer itself (openagent.ts)");
  assert.deepEqual(f.calls, []);
});
