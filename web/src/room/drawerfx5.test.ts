// lc74 fx5 (security review of the drawer foot): a tap never answers an ask that was just swapped in, a held send key sends once, the cut question leads to its full text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ASK_SETTLE_MS, tapGuard } from "./askhide.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("tapGuard: an ask waits 600 ms from its first show on, and again after a change", () => {
  let t = 1000;
  const guard = tapGuard(() => t);
  assert.equal(ASK_SETTLE_MS, 600);
  assert.equal(guard("a:1")(), false, "first show: the second tap of a double tap may land here");
  t += 599;
  assert.equal(guard("a:1")(), false, "a re-render does not restart the wait");
  t += 1;
  assert.equal(guard("a:1")(), true);
  assert.equal(guard("b:2")(), false);
  t += 600;
  assert.equal(guard("b:2")(), true);
  assert.equal(guard(undefined)(), true, "no ask on screen: nothing to hold");
  assert.equal(guard("b:2")(), false, "back on screen (another tab before): a first show again");
});

test("tapGuard for the hero's item: not on the first show, only when it changes to another, also across a gap", () => {
  let t = 1000;
  const guard = tapGuard(() => t, false);
  assert.equal(guard("done:p1")(), true, "first show");
  assert.equal(guard("ask:a:1")(), false);
  t += 600;
  guard(undefined);
  assert.equal(guard("done:p1")(), false, "the last ask went: the saved replies appear in its place");
  t += 600;
  assert.equal(guard("done:p1")(), true);
});

test("both places that draw one ask are keyed by it and tap through the guard; the hero's saved replies too", () => {
  for (const f of ["DrawerFoot.tsx", "AttentionCard.tsx"]) {
    const src = read(f);
    assert.match(src, /const \[guard\] = useState\(tapGuard\);/, f);
    assert.match(src, /key=\{askKeyOf\(ask\)\}/, f);
    assert.match(src, /onClick=\{\(\) => \{ if \(tappable\(\)\) tapAsk\(/, f);
  }
  assert.match(read("DrawerFoot.tsx"), /const tappable = guard\(tab === "conversation" && canMsg && ask !== undefined \? askKeyOf\(ask\) : undefined\);/, "only an ask that is on screen counts as shown");
  const card = read("AttentionCard.tsx");
  assert.match(card, /const tappable = guard\(ask === undefined \? undefined : askKeyOf\(ask\)\);/);
  assert.match(card, /const \[itemGuard\] = useState\(\(\) => tapGuard\(undefined, false\)\);/);
  assert.match(card, /const itemTappable = itemGuard\(item === undefined \? undefined : itemKey\);/);
  assert.match(card, /onClick=\{\(\) => \{ if \(itemTappable\(\)\) sendQuick\(session, item\.paneId, t\); \}\}/);
});

test("a held Ctrl/Cmd+Enter sends once", () => {
  for (const f of ["RoomComposer.tsx", "../ReplyDialog.tsx"]) assert.match(read(f), /e\.preventDefault\(\); if \(!e\.repeat\) send\(\);/, f);
  assert.match(read("../IdeaDialog.tsx"), /e\.preventDefault\(\); if \(!e\.repeat\) add\(\);/);
});

test("the cut question in the foot is a button that opens the Overview at its top", () => {
  assert.match(read("DrawerFoot.tsx"), /<button type="button" class="r-dask-q" data-testid="room-drawer-ask-full" title=\{ask\.text\} onClick=\{onOverview\}><span dir="auto">\{ask\.text\}<\/span>/);
  assert.match(read("AgentDrawer.tsx"), /const toOverview = \(\): void => \{ place\.overviewTop = 0; show\("overview"\); root\.current\?\.querySelector<HTMLElement>\("#r-tab-overview"\)\?\.focus\(\); \};/);
  assert.match(read("AgentDrawer.tsx"), /onOverview=\{toOverview\}/);
  const css = read("room-drawer.css");
  assert.match(css, /\.r-dask-q span \{[^}]*-webkit-line-clamp: 3/);
  assert.match(css, /\.r-dask-q \{[^}]*min-height: 44px/);
  assert.doesNotMatch(css, /\.r-dask p\b/);
});
