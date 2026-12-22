import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MARKER, handlePanelKey, initPanel, openPanel, closePanel, closePanelThen, panelOpen, takePanelSection, type WinLike } from "./panelstate.ts";

// A window whose history can be driven by hand: entries, the current index, and the events a browser would fire.
function fakeWin(initialState: unknown = null) {
  const entries: { state: unknown }[] = [{ state: initialState }];
  let at = 0;
  const calls: string[] = [];
  const handlers = new Map<string, Set<() => void>>();
  const fire = (t: string) => { for (const h of [...(handlers.get(t) ?? [])]) h(); };
  const w: WinLike = {
    history: {
      get state() { return entries[at].state; },
      pushState(s) { calls.push("push"); entries.splice(at + 1); entries.push({ state: s }); at++; },
      replaceState(s) { calls.push("replace"); entries[at] = { state: s }; },
      back() { calls.push("back"); queueMicrotask(() => { if (at > 0) { at--; fire("popstate"); } }); }, // asynchronous like a browser: history.state still has the marker until the traversal happens
    },
    addEventListener(t, fn) { (handlers.get(t) ?? handlers.set(t, new Set()).get(t)!).add(fn); },
    removeEventListener(t, fn) { handlers.get(t)?.delete(fn); },
  };
  return { w, calls, entries, fire, listeners: () => [...handlers.values()].reduce((n, s) => n + s.size, 0), go: (i: number) => { at = i; fire("popstate"); } };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

let off: () => void = () => {};
beforeEach(() => { off(); panelOpen.set(false); });

test("opening pushes exactly one history entry with the marker; a second open does not push another", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  assert.equal(panelOpen.get(), true);
  assert.deepEqual(f.calls, ["push"]);
  assert.deepEqual(f.entries[1].state, MARKER);
  openPanel();
  assert.deepEqual(f.calls, ["push"]);
});

test("closing with the marker goes back one entry and closes at once; the popstate only confirms", async () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  closePanel();
  assert.deepEqual(f.calls, ["push", "back"]);
  assert.equal(panelOpen.get(), false);
  await tick();
  assert.equal(panelOpen.get(), false);
});

test("closing twice before the popstate goes back exactly once (a second back() would leave the route or the site)", async () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  closePanel();
  closePanel();
  await tick();
  assert.deepEqual(f.calls, ["push", "back"]);
  assert.equal(f.entries.length, 2);
});

test("Escape then the Close button before the popstate: one back() as well", async () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  handlePanelKey({ key: "Escape", stopPropagation() {} });
  closePanel(); // the Close button
  await tick();
  assert.deepEqual(f.calls, ["push", "back"]);
});

test("closing and opening again right away pushes a fresh entry (the stale popstate does not reopen or close it wrongly)", async () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  closePanel();
  await tick(); // the popstate of the close has arrived
  openPanel();
  assert.equal(panelOpen.get(), true);
  assert.deepEqual(f.calls, ["push", "back", "push"]);
});

test("closing without the marker (the entry was replaced by a redirect) only closes and never calls back()", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  f.w.history.replaceState(null, "");
  f.calls.length = 0;
  closePanel();
  assert.equal(panelOpen.get(), false);
  assert.deepEqual(f.calls, []);
});

test("popstate: the panel is open exactly when the entry carries the marker (browser Back closes, Forward reopens)", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  f.go(0);
  assert.equal(panelOpen.get(), false);
  f.go(1);
  assert.equal(panelOpen.get(), true);
});

test("a hashchange while open closes the panel and does not call back()", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  f.calls.length = 0;
  f.fire("hashchange");
  assert.equal(panelOpen.get(), false);
  assert.deepEqual(f.calls, []);
});

test("a hashchange while closed does nothing", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  f.fire("hashchange");
  assert.equal(panelOpen.get(), false);
  assert.deepEqual(f.calls, []);
});

test("a stale marker at load (a reload with the panel open) is cleared with replaceState and the panel starts closed", () => {
  const f = fakeWin(MARKER);
  panelOpen.set(true);
  off = initPanel(f.w);
  assert.equal(panelOpen.get(), false);
  assert.deepEqual(f.calls, ["replace"]);
  assert.equal(f.w.history.state, null);
});

test("other history state is left alone at load", () => {
  const f = fakeWin({ something: 1 });
  off = initPanel(f.w);
  assert.deepEqual(f.calls, []);
});

test("the disposer removes the listeners and closes the panel", () => {
  const f = fakeWin();
  const dispose = initPanel(f.w);
  assert.equal(f.listeners(), 2);
  openPanel();
  dispose();
  assert.equal(f.listeners(), 0);
  assert.equal(panelOpen.get(), false);
});

test("Escape closes the panel; every key is kept from the document handlers", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  let stopped = 0;
  handlePanelKey({ key: "z", stopPropagation: () => { stopped++; } });
  assert.equal(panelOpen.get(), true);
  assert.equal(stopped, 1);
  handlePanelKey({ key: "Escape", stopPropagation: () => { stopped++; } });
  assert.deepEqual(f.calls, ["push", "back"]);
  assert.equal(stopped, 2);
});

test("SPIKE: openPanel(section) remembers the section to scroll to once; opening again without one forgets it", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel("usage");
  assert.equal(takePanelSection(), "usage");
  assert.equal(takePanelSection(), undefined, "taken once");
  closePanel();
  openPanel();
  assert.equal(takePanelSection(), undefined);
});

test("closePanelThen [lc67 C2-T1c]: with the marker it goes back first and runs the navigation only after the popstate (Back must not land on an empty marker)", async () => {
  const f = fakeWin();
  off = initPanel(f.w);
  openPanel();
  closePanelThen(() => f.calls.push(`hash(open=${panelOpen.get()})`));
  assert.deepEqual(f.calls, ["push", "back"], "the navigation has not run yet: back() is asynchronous");
  assert.equal(panelOpen.get(), false);
  await tick();
  assert.deepEqual(f.calls, ["push", "back", "hash(open=false)"]);
  assert.equal(f.listeners(), 2, "its own popstate listener is gone (initPanel's two stay)");
  f.fire("popstate");
  assert.equal(f.calls.length, 3, "the navigation runs once");
});

test("closePanelThen: without an open panel, or without the marker, it just runs the navigation (and goes back never)", () => {
  const f = fakeWin();
  off = initPanel(f.w);
  closePanelThen(() => f.calls.push("hash"));
  assert.deepEqual(f.calls, ["hash"], "nothing open");
  f.calls.length = 0;
  openPanel();
  f.entries[1]!.state = null; // a redirect replaced the marker entry
  f.calls.length = 0;
  closePanelThen(() => f.calls.push("hash"));
  assert.deepEqual(f.calls, ["hash"], "no marker: no back()");
  assert.equal(panelOpen.get(), false);
});
