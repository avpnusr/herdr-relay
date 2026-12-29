// E2E for the workspace UI.
// DRAFTS: red until the UI of Tasks 5-8 lands. They use the data-testids of the plan: session-row (data-session, data-state), space-row,
// tab (data-tab, aria-selected), top-bar, drawer-toggle, and data-pane on `.cell`. [lc67] the sidebar has no agent rows any more: the zoom is in the pane's menu
// and the phone's pane switcher has the chips. Everything else is
// matched by accessible names (zoom, "Take control", "Go live", "back to tab layout") or the classes of the plan (.grid, .cell, .cell-head, .pane-switcher).
// Only throwaway herdr sessions are used; openPage() drops any term.open for another session (the app also lists the user's real ones).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { closePaneMenu, noFill, openPage, openPaneMenu, PREFIX, sleep, startHarness, tabUrl, termChildren, trackWs, waitTabKnown, waitUntil, typeIn, type Fixture, type Harness, type Throwaway, type WsLog } from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const WIDE = { width: 1920, height: 1080 };
const PHONE = { width: 390, height: 800 };

async function open(size = WIDE) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000); // red drafts must fail fast, not after 30 s per selector
  const log = trackWs(p.page);
  return { ...p, log };
}

const main = (page: Page) => page.locator(".main");
const cells = (page: Page) => main(page).locator(".cell[data-pane]");
const paneEl = (page: Page, pane: string) => main(page).locator(`[data-pane="${pane}"]`).first();
const hashOf = (page: Page) => page.evaluate(() => location.hash);
const rectOf = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });

/** Panes the page asked the server to open (term.open) and the sids it closed, from the recorded WebSocket traffic. */
const opened = (log: WsLog) => log.sent.filter((m) => m.t === "term.open") as unknown as { sid: number; pane: string }[];
const closedSids = (log: WsLog) => new Set(log.sent.filter((m) => m.t === "term.close").map((m) => m.sid as number));
const openPaneIds = (log: WsLog) => {
  const closed = closedSids(log);
  return opened(log).filter((o) => !closed.has(o.sid)).map((o) => o.pane);
};

const fixtureTab = async (page: Page, t: Throwaway, f: Fixture, expectCells = f.panes.length, opts: { fill?: "off" } = {}) => {
  await waitTabKnown(h, t.name, f.tab);
  const url = tabUrl(h, t, f.tab);
  await page.goto(opts.fill === "off" ? noFill(url) : url);
  await page.getByTestId("session-row").first().waitFor();
  try {
    await waitUntil(`${expectCells} cells`, async () => (await cells(page).count()) === expectCells, 15_000);
  } catch (err) {
    // diagnosis for a flaky "tab not there yet" (the tree may not know the new tab for a moment): what did the page resolve to?
    const info = { hash: decodeURIComponent(await hashOf(page)), cells: await cells(page).count(), tabs: await page.getByTestId("tab").allInnerTexts(), top: await page.getByTestId("top-bar").innerText().catch(() => "") };
    throw new Error(`${(err as Error).message}: ${JSON.stringify(info)} (expected tab ${f.tab} of ${t.name})`);
  }
};
const reportAgent = (t: Throwaway, pane: string, agent: string, state: string) =>
  t.herdr("pane", "report-agent", pane, "--source", "e2e-ui", "--agent", agent, "--state", state);

test("2x2 tab mirrors four cells positioned like the layout", async () => {
  const f = await h.session.splitFixture();
  const { page } = await open();
  await fixtureTab(page, h.session, f);
  const grid = await rectOf(page.locator(".grid").first());
  const r = await Promise.all(f.panes.map(async (p) => rectOf(cells(page).and(page.locator(`[data-pane="${p}"]`)))));
  const [tl, tr, bl, br] = r;
  for (const [i, c] of r.entries()) {
    assert.ok(Math.abs(c.w / grid.w - 0.5) < 0.08, `cell ${i + 1} width is ${(100 * c.w / grid.w).toFixed(0)}% of the grid, expected ~50%`);
    assert.ok(Math.abs(c.h / grid.h - 0.5) < 0.08, `cell ${i + 1} height is ${(100 * c.h / grid.h).toFixed(0)}% of the grid, expected ~50%`);
  }
  assert.ok(tl.x < tr.x && bl.x < br.x, "left column is left of the right column");
  assert.ok(tl.y < bl.y && tr.y < br.y, "top row is above the bottom row");
  assert.ok(Math.abs(tl.x - bl.x) < 4 && Math.abs(tr.x - br.x) < 4 && Math.abs(tl.y - tr.y) < 4 && Math.abs(bl.y - br.y) < 4, "cells are aligned in a 2x2 grid");
});

test("single-pane tab shows one full-size framed cell with ONE title bar (size chip, no Zoom)", async () => {
  const { page } = await open();
  await page.goto(tabUrl(h, h.session, h.session.tab));
  await page.getByTestId("session-row").first().waitFor();
  await waitUntil("one cell", async () => (await cells(page).count()) === 1, 15_000);
  // the frames spec overrides the redesign: every pane has a title bar, the single pane's carries the size chip and has no Zoom button
  assert.equal(await cells(page).locator(".cell-head").count(), 1, "a single-pane tab has exactly one title bar");
  await openPaneMenu(cells(page)); // the size chip lives in the "⋯" pane menu [lc46]
  await cells(page).locator(".cell-head .chip-size").waitFor();
  assert.match(await cells(page).locator(".cell-head .chip-size").innerText(), /^\d+ rows$/);
  assert.equal(await cells(page).locator('[data-testid="pane-zoom"]').count(), 0, "a single pane has no Zoom button");
  const area = await rectOf(main(page));
  const cell = await rectOf(cells(page).first());
  assert.ok(cell.w / area.w > 0.9 && cell.h / area.h > 0.8, `the cell is ${(100 * cell.w / area.w).toFixed(0)}% x ${(100 * cell.h / area.h).toFixed(0)}% of the main area`);
});

test("the pane menu's zoom shows that exact pane and back restores the grid", async () => {
  const f = await h.session.splitFixture();
  reportAgent(h.session, f.panes[1], "claude", "working");
  reportAgent(h.session, f.panes[2], "pi", "blocked");
  const { page } = await open();
  await fixtureTab(page, h.session, f);
  // [lc67] the sidebar has no agent rows any more: the zoom is in the pane's own menu
  const target = f.panes[2];
  const cell = paneEl(page, target);
  await openPaneMenu(cell);
  await cell.getByRole("button", { name: /zoom/i }).click();
  await waitUntil("the zoom route", async () => decodeURIComponent(await hashOf(page)).endsWith(`/t/${f.tab}/p/${target}`), 10_000);
  await waitUntil("only the zoomed pane", async () => (await main(page).locator("[data-pane]").count()) === 1, 10_000);
  assert.equal(await main(page).locator(`[data-pane="${target}"]`).count(), 1, "the zoomed pane is exactly the zoomed agent's pane");
  await openPaneMenu(main(page).locator("[data-pane]").first());
  await page.getByRole("button", { name: /back to tab layout/i }).click();
  await waitUntil("the grid again", async () => (await cells(page).count()) === 4, 10_000);
  assert.ok(!decodeURIComponent(await hashOf(page)).includes("/p/"), "back leaves the zoom route");
});

test("zoom keeps control: take control, press zoom, type echo z-$((6*7)), see z-42", async () => {
  const f = await h.session.splitFixture();
  const { page, log } = await open();
  await fixtureTab(page, h.session, f);
  const target = f.panes[3];
  const cell = paneEl(page, target);
  await cell.getByRole("button", { name: "Take control" }).click();
  await cell.getByText("Controlling").first().waitFor();
  const before = opened(log).filter((o) => o.pane === target);
  assert.equal(before.length, 1, "one stream for the pane before zoom");

  await openPaneMenu(cell);
  await cell.getByRole("button", { name: /zoom/i }).click();
  await waitUntil("zoom route", async () => decodeURIComponent(await hashOf(page)).endsWith(`/p/${target}`), 10_000);
  const zoomed = paneEl(page, target);
  await zoomed.getByText("Controlling").first().waitFor();
  assert.deepEqual(opened(log).filter((o) => o.pane === target), before, "zoom must not open a second stream for the pane (same sid)");
  assert.ok(!closedSids(log).has(before[0].sid), "zoom must not close the controlled pane's stream");

  await zoomed.locator(".xterm").first().click();
  await page.keyboard.type("echo z-$((6*7))");
  await page.keyboard.press("Enter");
  await waitUntil("z-42 in the real pane", () => /^z-42\s*$/m.test(h.session.read(target)), 15_000);
  assert.equal(opened(log).filter((o) => o.pane === target).length, 1, "still one stream after typing");
});

test("a 5-pane tab shows 4 live cells and a placeholder; Go live works and never evicts the controlled pane", async () => {
  const f = await h.session.splitFixture5();
  const { page, log, problems } = await open();
  try {
  await fixtureTab(page, h.session, f, 5);
  await waitUntil("four live streams", () => new Set(openPaneIds(log)).size === 4, 15_000);
  // [lc67] DELETED: the status bar's "streams 4/4" counter. The bottom status bar is gone and the top bar has no stream count; the wait above (the ws log) proves the same thing.
  const goLive = main(page).getByRole("button", { name: "Go live" });
  await waitUntil("exactly one placeholder with a Go live button", async () => (await goLive.count()) === 1, 10_000);

  const live = [...new Set(openPaneIds(log))];
  const controlled = live[0];
  await paneEl(page, controlled).getByRole("button", { name: "Take control" }).click();
  await paneEl(page, controlled).getByText("Controlling").first().waitFor();
  // make the controlled pane the least recently focused one: click the title of each other live cell (never a header button) and wait until the focus really moved
  for (const other of live.slice(1)) {
    await paneEl(page, other).locator(".cell-title").first().click();
    await waitUntil(`${other} to be the focused cell`, async () => (await main(page).locator(".cell.focused").first().getAttribute("data-pane")) === other, 10_000);
  }
  await paneEl(page, controlled).locator('[data-testid="pane"][data-mode="control"]').waitFor({ timeout: 10_000 });
  const sidOf = new Map(opened(log).map((o) => [o.sid, o.pane]));

  await goLive.click();
  await waitUntil("a fifth stream", () => new Set(opened(log).map((o) => o.pane)).size === 5, 10_000);
  await waitUntil("the swapped-out pane's stream to be closed", () => closedSids(log).size >= 1, 10_000); // do not rely on close/open message order
  const evicted = [...closedSids(log)].map((sid) => sidOf.get(sid)).filter(Boolean);
  assert.ok(evicted.length >= 1, "one live pane was swapped out");
  assert.ok(!evicted.includes(controlled), `the controlled pane ${controlled} must never be evicted (evicted: ${evicted.join(",")})`);
  await paneEl(page, controlled).getByText("Controlling").first().waitFor();
  await waitUntil("the swapped-out pane to be the one new placeholder", async () => (await main(page).getByRole("button", { name: "Go live" }).count()) === 1, 10_000);
  await waitUntil("four live streams again", () => new Set(openPaneIds(log)).size === 4, 10_000);
  assert.ok(!evicted.includes(controlled), "the controlled pane was never evicted (final check)");
  } catch (err) {
    const ctl = await page.locator('.main [data-testid="pane"][data-mode="control"]').evaluateAll((els) => els.map((e) => e.closest("[data-pane]")?.getAttribute("data-pane"))).catch(() => []);
    console.log("DIAG", JSON.stringify({
      message: (err as Error).message.split("\n")[0],
      cells: await cells(page).count().catch(() => -1), placeholders: await main(page).getByRole("button", { name: "Go live" }).count().catch(() => -1),
      top: await page.getByTestId("top-bar").innerText().catch(() => ""), controlledCells: ctl,
      sent: log.sent.filter((m) => String(m.t).startsWith("term.")).map((m) => `${m.t}:${m.sid}${m.pane ? `:${m.pane}` : ""}`),
      errors: log.received.filter((m) => m.t === "error"), children: termChildren(h.session.name).length,
      problems,
    }));
    throw err;
  }
});

test("a text cell in a 2x2 grid has font >= 8px and the 150-char line is visible", async () => {
  const f = await h.session.splitFixture();
  const wide = f.panes[0];
  await h.session.widen(wide, 200); // herdr's split gave this pty 57 columns; the line must fit on one row to be a fair test
  h.session.run("printf 'S%0148dE\\n' 0", wide);
  await waitUntil("the line on the real pane", () => /S0{148}E/.test(h.session.read(wide)));
  const { page } = await open();
  await fixtureTab(page, h.session, f, 4, { fill: "off" }); // fill mode OFF: this test is about the tail view's own fit
  const cell = paneEl(page, wide);
  await waitUntil("the line in the cell", async () => /S0{148}E/.test(await cell.locator(".xterm-rows").innerText().catch(() => "")), 15_000);
  const m = await cell.evaluate((el) => {
    const rows = el.querySelector(".xterm-rows") as HTMLElement;
    const row = Array.from(rows.children).find((r) => /S0{148}E/.test(r.textContent ?? "")) as HTMLElement;
    // rect of the visible characters S..E only (the row also holds trailing blanks up to the frame width)
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    const full = nodes.map((n) => n.data).join("");
    const start = full.search(/S0{148}E/);
    const charRect = (index: number) => {
      let at = 0;
      for (const n of nodes) {
        if (index < at + n.data.length) { const r = document.createRange(); r.setStart(n, index - at); r.setEnd(n, index - at + 1); return r.getBoundingClientRect(); }
        at += n.data.length;
      }
      throw new Error("character not found");
    };
    const text = { left: charRect(start).left, right: charRect(start + 149).right };
    const box = el.getBoundingClientRect();
    return { font: parseFloat(getComputedStyle(rows).fontSize), text, box: { left: box.left, right: box.right } };
  });
  assert.ok(m.font >= 8, `font is ${m.font}px, expected >= 8px`);
  assert.ok(m.text.left >= m.box.left - 1, "text starts inside the cell");
  assert.ok(m.text.right <= m.box.right + 1, `the 150-character line is clipped: its text ends at ${m.text.right.toFixed(0)}px, the cell at ${m.box.right.toFixed(0)}px`);
});

test("switching the tab in herdr (herdr tab focus) does not move the browser view", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  t.herdr("tab", "focus", t.tab); // herdr's own focus is on the first tab; the browser views the fixture tab
  const { page, log } = await open();
  await fixtureTab(page, t, f);
  await waitUntil("four live streams", () => new Set(openPaneIds(log)).size === 4, 15_000);
  const hash = await hashOf(page);
  const streams = opened(log).length;
  const treeSeen = () => log.received.filter((m) => m.t === "tree").length;
  for (const target of [f.tab, t.tab]) {
    const n = treeSeen();
    t.herdr("tab", "focus", target);
    await waitUntil(`a tree push after focusing ${target}`, () => log.received.some((m, i) => i >= n && m.t === "tree" && (m as { tree?: { focusedTabId?: string } }).tree?.focusedTabId === target), 20_000);
    await sleep(500);
    assert.equal(await hashOf(page), hash, `the URL changed after herdr focused ${target}`);
    assert.equal(await cells(page).count(), 4, "the grid stayed");
    assert.equal(opened(log).length, streams, "no stream was opened or reshuffled by a focus change elsewhere");
    assert.equal(closedSids(log).size, 0, "no stream was closed by a focus change elsewhere");
  }
});

test("phone width (390x800) shows one pane and a pane switcher", async () => {
  const f = await h.session.splitFixture();
  const { page } = await open(PHONE);
  await waitTabKnown(h, h.session.name, f.tab);
  await page.goto(tabUrl(h, h.session, f.tab));
  await page.getByTestId("drawer-toggle").waitFor();
  await waitUntil("one pane", async () => (await main(page).locator("[data-pane]:visible").count()) === 1, 15_000);
  const switcher = page.locator(".pane-switcher");
  await switcher.waitFor();
  // the chips arrive with the tree: wait for them instead of counting them once
  await waitUntil("a chip per pane", async () => (await switcher.getByRole("button").count()) + (await switcher.getByRole("link").count()) >= 4, 15_000);
  assert.equal(await page.getByTestId("session-row").first().isVisible(), false, "the sidebar is a closed drawer on a phone");
  const shown = await main(page).locator("[data-pane]:visible").first().getAttribute("data-pane");
  await switcher.getByText(/.+/).nth(1).click();
  await waitUntil("another pane", async () => (await main(page).locator("[data-pane]:visible").first().getAttribute("data-pane")) !== shown, 10_000);
  const box = await rectOf(main(page).locator("[data-pane]:visible").first());
  assert.ok(box.w <= PHONE.width + 1, "the pane fits the phone width");
  await page.getByTestId("drawer-toggle").click();
  await page.getByTestId("session-row").first().waitFor({ state: "visible" });
});

test("#/s/<s>/terminals redirects once to the focused tab", async () => {
  const t = await h.newSession();
  const { page } = await open();
  await page.goto("about:blank");
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.name)}/terminals`);
  await waitUntil("the tab route", async () => decodeURIComponent(await hashOf(page)) === `#/s/${t.name}/t/${t.tab}`, 15_000);
  assert.equal(await page.evaluate(() => history.length), 2, "location.replace: the redirect added no history entry");
  await sleep(6000); // a later tree push (5 s re-read) must not redirect again
  assert.equal(decodeURIComponent(await hashOf(page)), `#/s/${t.name}/t/${t.tab}`);
  assert.equal(await page.evaluate(() => history.length), 2);

  // the root route is Home: it stays at #/ and opens no terminal stream (maybe the user's: openPage blocks streams on it)
  const other = await open();
  await other.page.goto(`${h.url}/#/`);
  await other.page.getByTestId("home-page").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(decodeURIComponent(await hashOf(other.page)), "#/", "the root route stays on Home");
  assert.equal(await other.page.getByTestId("room-page").count(), 0, "Home does not redirect to a room");
  assert.deepEqual(opened(other.log).filter((o) => o.pane !== undefined), [], "Home opens no terminal stream");
  assert.deepEqual(other.blocked.filter((s) => s.startsWith(PREFIX)), [], "no throwaway stream was blocked");
});

// Architect finding I1: herdr's own pane focus (TUI user, `herdr pane focus`) arrives with the next tree re-read. It only seeds the FIRST choice;
// a later push must not move the browser's shown/focused pane, close or reopen its stream, or break a controlled pane.
const MOVE_AWAY: Record<number, "left" | "right"> = { 0: "right", 1: "left", 2: "right", 3: "left" }; // neighbour of each 2x2 pane (reading order)
const layoutFocus = (m: Record<string, unknown>, tab: string) => {
  const tree = (m as { tree?: { workspaces?: { tabs?: { tabId: string; layout?: { focusedPane?: string } }[] }[] } }).tree;
  return tree?.workspaces?.flatMap((w) => w.tabs ?? []).find((x) => x.tabId === tab)?.layout?.focusedPane;
};

/** Moves herdr's pane focus (not the browser's) to a neighbour of `from` and waits until the browser received a tree that says so. */
async function moveHerdrFocus(t: Throwaway, f: Fixture, log: WsLog, from: number): Promise<string> {
  const target = f.panes[from === 0 || from === 2 ? from + 1 : from - 1];
  const n = log.received.length;
  t.herdr("pane", "focus", "--direction", MOVE_AWAY[from], "--pane", f.panes[from]);
  await waitUntil(`a tree push with herdr's focus on ${target}`, () => log.received.some((m, i) => i >= n && m.t === "tree" && layoutFocus(m, f.tab) === target), 20_000);
  await sleep(1000);
  return target;
}

test("phone: herdr moving its pane focus does not change the shown pane, its stream, its chip or typing in a controlled pane (I1)", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  t.herdr("tab", "focus", f.tab);
  const { page, log } = await open(PHONE);
  await waitTabKnown(h, t.name, f.tab);
  await page.goto(tabUrl(h, t, f.tab));
  await page.getByTestId("drawer-toggle").waitFor();
  const visible = main(page).locator("[data-pane]:visible");
  await waitUntil("one pane", async () => (await visible.count()) === 1, 15_000);
  const shown = (await visible.first().getAttribute("data-pane"))!;
  const from = f.panes.indexOf(shown);
  assert.ok(from >= 0, "the shown pane belongs to the fixture");
  await waitUntil("its stream", () => opened(log).some((o) => o.pane === shown), 15_000);
  const chip = page.locator(`[data-testid="pane-chip"][data-pane="${shown}"]`);
  await chip.waitFor();
  const chips = await page.getByTestId("pane-chip").count();
  assert.ok(chips >= 4, "a chip per pane");

  await paneEl(page, shown).getByRole("button", { name: "Take control" }).click();
  await paneEl(page, shown).getByText("Controlling").first().waitFor();
  const before = opened(log).filter((o) => o.pane === shown);
  assert.equal(before.length, 1);
  const total = opened(log).length;

  const target = await moveHerdrFocus(t, f, log, from);
  assert.notEqual(target, shown);
  assert.equal(await visible.count(), 1, "still one pane");
  assert.equal(await visible.first().getAttribute("data-pane"), shown, "herdr moved its focus: the browser's shown pane must stay");
  assert.equal(await chip.getAttribute("aria-pressed"), "true", "the shown pane's chip stays the active one");
  assert.equal(await page.getByTestId("pane-chip").count(), chips, "the pane switcher keeps every chip");
  assert.deepEqual(opened(log).filter((o) => o.pane === shown), before, "no second stream for the shown pane");
  assert.ok(!closedSids(log).has(before[0].sid), "the shown pane's stream was not closed");
  assert.equal(opened(log).length, total, "no stream was opened for another pane");
  await paneEl(page, shown).getByText("Controlling").first().waitFor();

  await paneEl(page, shown).locator(".term-wrap").first().click();
  await page.keyboard.type("echo i1-$((6*7))");
  await page.keyboard.press("Enter");
  await waitUntil("i1-42 in the controlled pane", () => /^i1-42\s*$/m.test(t.read(shown)), 15_000);
});

test("desktop: herdr moving its pane focus does not change the focused cell or the live set (I1)", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  t.herdr("tab", "focus", f.tab);
  const { page, log } = await open({ width: 1400, height: 850 });
  await fixtureTab(page, t, f);
  await waitUntil("four live streams", () => new Set(openPaneIds(log)).size === 4, 15_000);
  const focusedCell = main(page).locator(".cell.focused[data-pane]");
  await focusedCell.first().waitFor();
  const focusedBefore = await focusedCell.evaluateAll((els) => els.map((e) => e.getAttribute("data-pane")));
  assert.equal(focusedBefore.length, 1, "exactly one focused cell");
  const from = f.panes.indexOf(focusedBefore[0]!);
  assert.ok(from >= 0);
  const liveBefore = [...new Set(openPaneIds(log))].sort();
  const total = opened(log).length;

  const target = await moveHerdrFocus(t, f, log, from);
  assert.notEqual(target, focusedBefore[0]);
  assert.deepEqual(await focusedCell.evaluateAll((els) => els.map((e) => e.getAttribute("data-pane"))), focusedBefore, "the focused cell must not follow herdr's focus");
  assert.deepEqual([...new Set(openPaneIds(log))].sort(), liveBefore, "the live set did not change");
  assert.equal(opened(log).length, total, "no stream opened or reopened");
  assert.equal(closedSids(log).size, 0, "no stream closed");
  assert.equal(await cells(page).count(), 4);
});

test("phone: the pane switcher shows another pane of the current tab", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  t.herdr("tab", "focus", f.tab);
  reportAgent(t, f.panes[1], "claude", "working");
  reportAgent(t, f.panes[2], "pi", "blocked");
  const { page, log } = await open(PHONE);
  await waitTabKnown(h, t.name, f.tab);
  await page.goto(tabUrl(h, t, f.tab));
  const visible = main(page).locator("[data-pane]:visible");
  await waitUntil("one pane", async () => (await visible.count()) === 1, 15_000);
  const first = (await visible.first().getAttribute("data-pane"))!;
  const wanted = f.panes[2];
  assert.notEqual(first, wanted, "the test needs another pane than the one shown first");
  // [lc67] the sidebar has no agent rows any more: the phone's switcher has the chips
  await page.locator(`[data-testid="pane-chip"][data-pane="${wanted}"]`).waitFor({ timeout: 20_000 });
  await page.locator(`[data-testid="pane-chip"][data-pane="${wanted}"]`).click();
  await waitUntil(`the shown pane to become ${wanted}`, async () => (await visible.count()) === 1 && (await visible.first().getAttribute("data-pane")) === wanted, 10_000);
  await waitUntil("its stream", () => opened(log).some((o) => o.pane === wanted), 10_000);
  assert.equal(await page.locator(`[data-testid="pane-chip"][data-pane="${wanted}"]`).getAttribute("aria-pressed"), "true", "its chip is the active one");
});

test("phone: closing the shown pane in herdr re-pins the view to a remaining pane without an error", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  t.herdr("tab", "focus", f.tab);
  const { page, log, problems } = await open(PHONE);
  await waitTabKnown(h, t.name, f.tab);
  await page.goto(tabUrl(h, t, f.tab));
  await page.getByTestId("drawer-toggle").waitFor();
  const visible = main(page).locator("[data-pane]:visible");
  await waitUntil("one pane", async () => (await visible.count()) === 1, 15_000);
  const shown = (await visible.first().getAttribute("data-pane"))!;
  await waitUntil("its stream", () => opened(log).some((o) => o.pane === shown), 15_000);
  const remaining = f.panes.filter((p) => p !== shown);

  const n = log.received.length;
  t.herdr("pane", "close", shown);
  await waitUntil("a tree push without the closed pane", () => log.received.some((m, i) => i >= n && m.t === "tree" && !JSON.stringify(m).includes(`"${shown}"`)), 20_000);
  await waitUntil("the view to re-pin", async () => (await visible.count()) === 1 && remaining.includes((await visible.first().getAttribute("data-pane")) ?? ""), 15_000);
  const now = (await visible.first().getAttribute("data-pane"))!;
  await waitUntil("a stream for the new pane", () => opened(log).some((o) => o.pane === now), 15_000);
  assert.equal(await page.locator(`[data-testid="pane-chip"][data-pane="${shown}"]`).count(), 0, "the closed pane's chip is gone");
  assert.equal(await page.getByTestId("pane-chip").count(), 3, "the other three chips stay");
  assert.equal(await page.locator('[role="alert"]').count(), 0, "no alert");
  const text = await main(page).innerText();
  assert.ok(!/no longer exists|Request failed|Stream closed/i.test(text), `an error is shown: ${text.slice(0, 200)}`);
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- grid cells fill their cell (frontend 671eb5f: independent fit per cell, no hysteresis, 4 px edge) -----------------------------------------------
// The user's case: 1715x660 window, a 2x2 grid of worker terminals with ~105 columns x 23 rows. Cells were small framed windows floating in their cells (fonts at the 8 px floor).
const GRID_VIEW = { width: 1715, height: 660 };
type CellMetrics = {
  font: number; rowH: number; cell: { x: number; y: number; r: number; b: number };
  desk: { w: number; h: number }; frame: { w: number; h: number };
  buttons: Record<string, { x: number; y: number; r: number; b: number } | null>;
};
const cellMetrics = async (cell: Locator): Promise<CellMetrics> => { await openPaneMenu(cell); const m = await cellMetricsNow(cell); await closePaneMenu(cell); return m; }; // pane-zoom lives in the "⋯" menu [lc46]
const cellMetricsNow = (cell: Locator): Promise<CellMetrics> => cell.evaluate((el) => {
  const box = (e: Element | null) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const rows = el.querySelector(".xterm-rows") as HTMLElement;
  const c = box(el)!, d = box(el.querySelector(".desk"))!, f = box(el.querySelector(".term-frame"))!;
  return {
    font: parseFloat(getComputedStyle(rows).fontSize), rowH: rows.firstElementChild!.getBoundingClientRect().height,
    cell: { x: c.x, y: c.y, r: c.r, b: c.b }, desk: { w: d.w, h: d.h }, frame: { w: f.w, h: f.h },
    buttons: Object.fromEntries(["take-control", "pane-history", "pane-zoom"].map((id) => [id, box(el.querySelector(`[data-testid="${id}"]`))])),
  };
});

/** The pty size herdr reports for a pane (the app's terminal rows come from it). */
const paneRows = (t: Throwaway, pane: string): number =>
  (JSON.parse(t.herdr("pane", "get", pane)) as { result: { pane: { scroll: { viewport_rows: number } } } }).result.pane.scroll.viewport_rows;

/**
 * `widen` until the pty really keeps the size: herdr sometimes restores the pane's layout size when the controller releases, and then the
 * fixture is not the one the test thinks (a 38-row pane instead of 23).
 */
async function widenUntil(t: Throwaway, pane: string, cols: number, rows: number, tries = 4): Promise<void> {
  for (let i = 0; i < tries; i++) {
    await t.widen(pane, cols, rows);
    if (paneRows(t, pane) === rows) return;
  }
  throw new Error(`herdr did not keep the pty size of ${pane} at ${cols}x${rows} (it reports ${paneRows(t, pane)} rows)`);
}

/**
 * The app sizes every terminal from its tree, which it re-reads every few seconds; a pane event makes it re-read at once. Without this the
 * app can still show the pane's old size (38 rows instead of 23) when the cells are opened.
 */
function refreshAppTree(t: Throwaway, pane: string): void {
  t.herdr("pane", "report-agent", pane, "--source", "e2e-tail", "--agent", "claude", "--state", "working");
}

/** The frame's height variable: the app writes it on the first refit (before that the frame has no size yet). */
const frameHeightVar = (cell: Locator): Promise<string> =>
  cell.evaluate((el) => getComputedStyle(el.querySelector(".term-frame")!).getPropertyValue("--fh").trim());

/** The row count the app shows in a cell's size chip. */
const cellRows = async (page: Page, pane: string): Promise<number> => {
  const cell = main(page).locator(`.cell[data-pane="${pane}"]`);
  if (!(await openPaneMenu(cell).then(() => true, () => false))) return 0; // the size chip lives in the "⋯" pane menu [lc46]
  const rows = chipRows((await cell.locator(".chip-size").innerText().catch(() => "")).trim())?.rows ?? 0;
  await closePaneMenu(cell);
  return rows;
};

/** Waits until the cells really show the fixture's row count (the app's tree is the source of the pane's size). */
const waitCellRows = async (page: Page, panes: string[], rows: number, tries = 5): Promise<void> => {
  for (let i = 0; i < tries; i++) {
    const got: number[] = []; for (const p of panes) got.push(await cellRows(page, p)); // one menu at a time
    if (got.every((r) => r === rows)) return;
    await sleep(3000);
    await page.reload(); // a reload respawns the streams with the app's current tree
    await page.getByTestId("session-row").first().waitFor();
    await waitUntil("the cells", async () => (await cells(page).count()) === panes.length, 20_000);
  }
  throw new Error(`the cells do not show ${rows} rows`);
};

/** A 2x2 fixture whose panes are about 105 columns x 23 rows (the user's case) with output; the last pane is 150 columns wide with a 148-column line (width-limited). */
async function userGrid(t: Throwaway) {
  const f = await t.splitFixture();
  const cols = [105, 105, 105, 150];
  for (const [i, p] of f.panes.entries()) await widenUntil(t, p, cols[i], 23);
  refreshAppTree(t, f.panes[0]!);
  const line = (n: number) => `head -c ${n} /dev/zero | tr '\\0' x`;
  t.run(`clear; for i in $(seq 1 16); do ${line(96)}; echo; done`, f.panes[0]); // used width ~97
  t.run("clear; echo short; seq 1 12", f.panes[1]); // used width ~ 20: fits in the 80-column minimum
  t.run(`clear; for i in $(seq 1 16); do ${line(100)}; echo; done`, f.panes[2]);
  t.run(`clear; for i in $(seq 1 16); do ${line(148)}; echo; done`, f.panes[3]);
  await waitUntil("output in all four panes", () => /x{96}/.test(t.read(f.panes[0])) && /seq|^12$/m.test(t.read(f.panes[1])) && /x{100}/.test(t.read(f.panes[2])) && /x{148}/.test(t.read(f.panes[3])), 20_000);
  return f;
}

test("2x2 grid at 1715x660 with ~105x23 panes: every cell's frame fills its stage in the limiting dimension, font >= 10 px, controls inside the cell, independent fits", async () => {
  const t = await h.newSession();
  const f = await userGrid(t);
  const { page } = await open(GRID_VIEW);
  await fixtureTab(page, t, f, 4, { fill: "off" }); // fill mode OFF: this test is about the tail view's own fit
  const cell = (p: string) => main(page).locator(`.cell[data-pane="${p}"]`);
  for (const p of f.panes) await cell(p).locator(".xterm-rows").waitFor();
  await waitUntil("the lines in the cells", async () => /x{96}/.test(await cell(f.panes[0]).locator(".xterm-rows").innerText()) && /x{100}/.test(await cell(f.panes[2]).locator(".xterm-rows").innerText()), 20_000);
  // the fit settles: two samples 700 ms apart agree
  let m: CellMetrics[] = [];
  for (let i = 0; i < 20; i++) {
    const a: CellMetrics[] = []; for (const p of f.panes) a.push(await cellMetrics(cell(p))); // one menu at a time: a press outside closes the other
    await sleep(700);
    m = []; for (const p of f.panes) m.push(await cellMetrics(cell(p)));
    if (a.every((x, j) => x.font === m[j].font && Math.abs(x.frame.w - m[j].frame.w) < 1 && Math.abs(x.frame.h - m[j].frame.h) < 1)) break;
  }
  const report = m.map((x, i) => `${f.panes[i]}: font ${x.font}px rowH ${x.rowH.toFixed(1)} frame ${x.frame.w.toFixed(0)}x${x.frame.h.toFixed(0)} desk ${x.desk.w.toFixed(0)}x${x.desk.h.toFixed(0)}`).join(" | ");
  console.log("GRID-FILL", report);

  for (const [i, x] of m.entries()) {
    const label = `cell ${i + 1} (${f.panes[i]}): ${report}`;
    const rw = x.frame.w / x.desk.w, rh = x.frame.h / x.desk.h;
    const [ratio, margin] = rw >= rh ? [rw, (x.desk.w - x.frame.w) / 2] : [rh, (x.desk.h - x.frame.h) / 2]; // the limiting dimension is the one that is (nearly) full
    assert.ok(ratio >= 0.85, `${label}: the frame fills only ${(100 * ratio).toFixed(0)}% of the stage in its limiting dimension`);
    assert.ok(margin <= 16, `${label}: the edge margin in the limiting dimension is ${margin.toFixed(1)}px (> 16)`);
    if (i < 3) {
      assert.ok(x.font >= 10, `${label}: font ${x.font}px is below 10px`);
      assert.ok(x.rowH >= 10, `${label}: rows are only ${x.rowH.toFixed(1)}px high`);
    } else {
      assert.ok(x.font >= 8, `${label}: font ${x.font}px is below the 8px floor`);
    }
    for (const [id, b] of Object.entries(x.buttons)) {
      assert.ok(b, `${label}: no ${id} button`);
      assert.ok(b.x >= x.cell.x - 1 && b.r <= x.cell.r + 1 && b.y >= x.cell.y - 1 && b.b <= x.cell.b + 1, `${label}: ${id} ${JSON.stringify(b)} lies outside its cell ${JSON.stringify(x.cell)}`);
    }
  }
  // independent fits: the 148-column pane is width-limited and smaller, the others do not shrink with it
  assert.ok(m[3].font < m[0].font, `the wide pane (${m[3].font}px) is fitted on its own: smaller than the 97-column pane (${m[0].font}px)`);
  assert.ok(m[0].font >= 10 && m[2].font >= 10, "the narrower panes keep their larger font while another cell needs a smaller one");
  assert.ok(m[1].font >= m[0].font, "a pane with little output is not smaller than one with 97 columns");
});

test("single and zoomed views keep their frame (no fill-the-cell change): frame inside the stage, font >= 8, title bar visible", async () => {
  const t = await h.newSession();
  const f = await userGrid(t);
  const { page } = await open(GRID_VIEW);
  await page.goto(tabUrl(h, t, t.tab));
  const single = main(page).locator(".cell[data-pane]").first();
  await single.locator(".xterm-rows").waitFor();
  await waitTabKnown(h, t.name, f.tab);
  await page.goto(tabUrl(h, t, f.tab, f.panes[0]));
  const zoom = main(page).locator(`[data-pane="${f.panes[0]}"]`).first();
  await zoom.locator(".xterm-rows").waitFor();
  await waitUntil("the line in the zoomed pane", async () => /x{96}/.test(await zoom.locator(".xterm-rows").innerText().catch(() => "")), 20_000);
  await sleep(1500);
  const mz = await cellMetrics(zoom);
  assert.ok(mz.font >= 8 && mz.font <= 22, `zoom font ${mz.font}px is within the zoom range`);
  assert.ok(mz.frame.w <= mz.desk.w + 1 && mz.frame.h <= mz.desk.h + 1, "the zoomed frame lies inside its stage");
  assert.ok(mz.buttons["pane-zoom"] && mz.buttons["pane-zoom"].r <= mz.cell.r + 1 && mz.buttons["pane-zoom"].b <= mz.cell.b + 1, "the back button is inside the view");
  // the grid's fit is independent of the zoomed one: back in the grid the 97-column cell is not larger than what its stage allows
  await page.goto(tabUrl(h, t, t.tab));
  await main(page).locator(".cell[data-pane] .xterm-rows").first().waitFor();
  await sleep(1500);
  const ms = await cellMetrics(main(page).locator(".cell[data-pane]").first());
  assert.ok(ms.font >= 8 && ms.font <= 18, `single font ${ms.font}px is within the normal range`);
  assert.ok(ms.frame.w <= ms.desk.w + 1 && ms.frame.h <= ms.desk.h + 1, "the single frame lies inside its stage");
  assert.equal(await main(page).locator(".cell[data-pane] .cell-head").count(), 1, "one title bar in the single view");
  await openPaneMenu(main(page).locator(".cell[data-pane]").first());
  assert.equal(await main(page).locator('[data-testid="pane-zoom"]').count(), 0, "a single pane has no Zoom button");
});

// ---- the grid tail view (option D): the bottom of the pane, the cut as chrome, the chip as a toggle ---------------------------------------------------------
// The DOM contract:
//   * a grid cell's .term-wrap ALWAYS carries data-cut (an integer string; "0" = nothing is cut),
//   * the size chip is a button (data-testid="pane-size") while rows are cut or the pane is in whole mode
//     (text "V of N rows" while cut, "N rows" in whole mode, aria-pressed="true" in whole mode),
//   * a controlled pane whose cursor row lies in the cut shows the chip "cursor hidden above" (data-testid="cursor-hidden"),
//   * single and zoom have none of it: no data-cut, a plain "N rows" span.
// Everything here is measured in the DOM (never from app state): the cut is counted from the .xterm-rows children outside the clip.
type TailCell = {
  font: number; rowH: number; cw: number; cwNext: number; chNext: number;
  wrap: { w: number; h: number; top: number; bottom: number; right: number };
  frame: { w: number; h: number }; desk: { w: number; h: number }; stage: { w: number; h: number };
  cutAttr: number | null; hiddenAbove: number; residual: number; rowCount: number; insideRows: number;
  maxTextRight: number; cursorRow: number; lastRow: { top: number; bottom: number; inside: boolean };
  chip: { tag: string; text: string; pressed: string | null } | null;
};

/** Everything the tail view claims, measured in the DOM of one grid cell. */
const tailCell = async (cell: Locator): Promise<TailCell> => { await openPaneMenu(cell); const m = await tailCellNow(cell); await closePaneMenu(cell); return m; }; // reads, then closes: a menu left open swallows the next header click (a press outside closes it) // the size chip lives in the "⋯" pane menu [lc46]
const tailCellNow = (cell: Locator): Promise<TailCell> => cell.evaluate((el): TailCell => {
  const q = <T extends Element>(s: string) => el.querySelector(s) as T | null;
  const wrap = q<HTMLElement>(".term-wrap")!;
  const rows = q<HTMLElement>(".xterm-rows")!;
  const frame = q<HTMLElement>(".term-frame")!;
  const desk = q<HTMLElement>(".desk")!;
  const body = q<HTMLElement>(".cell-body")!;
  const head = q<HTMLElement>(".cell-head")!;
  const host = q<HTMLElement>(".xterm")!;
  const chipEl = q<HTMLElement>('[data-testid="pane-size"]') ?? q<HTMLElement>(".chip-size");
  const cs = getComputedStyle(rows);
  const font = parseFloat(cs.fontSize);
  // the same measurement xterm itself does (a span of 32 "W" in the terminal's font): the cell width and the row height at a font size
  const probe = (size: number) => {
    const span = document.createElement("span");
    span.className = "xterm-char-measure-element";
    span.textContent = "W".repeat(32);
    span.setAttribute("aria-hidden", "true");
    span.style.fontFamily = cs.fontFamily;
    span.style.fontWeight = cs.fontWeight;
    span.style.fontStyle = cs.fontStyle;
    span.style.fontSize = `${size}px`;
    span.style.whiteSpace = "pre";
    span.style.fontKerning = "none";
    host.appendChild(span);
    const w = span.offsetWidth / 32, h = span.offsetHeight;
    span.remove();
    return { w, h };
  };
  const now = probe(font), next = probe(font + 1);
  const wb = wrap.getBoundingClientRect();
  const rowEls = Array.from(rows.children) as HTMLElement[];
  const rects = rowEls.map((r) => r.getBoundingClientRect());
  const rowH = rects.length ? rects[0].height : 0;
  let hiddenAbove = 0, insideRows = 0, maxTextRight = 0;
  for (const r of rowEls) {
    const b = r.getBoundingClientRect();
    if (b.bottom <= wb.top + 1) hiddenAbove++;
    else if (b.top >= wb.top - 1 && b.bottom <= wb.bottom + 1) insideRows++;
    // the rightmost character of the row: nothing may stick out of the clip horizontally
    const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    const full = nodes.map((n) => n.data).join("");
    const idx = full.trimEnd().length - 1;
    if (idx >= 0) {
      let at = 0;
      for (const n of nodes) {
        if (idx < at + n.data.length) {
          const rg = document.createRange();
          rg.setStart(n, idx - at);
          rg.setEnd(n, idx - at + 1);
          maxTextRight = Math.max(maxTextRight, rg.getBoundingClientRect().right);
          break;
        }
        at += n.data.length;
      }
    }
  }
  const cursor = rows.querySelector(".xterm-cursor");
  const cutRaw = wrap.getAttribute("data-cut");
  return {
    font, rowH, cw: now.w, cwNext: next.w, chNext: next.h,
    wrap: { w: wb.width, h: wb.height, top: wb.top, bottom: wb.bottom, right: wb.right },
    frame: { w: frame.getBoundingClientRect().width, h: frame.getBoundingClientRect().height },
    desk: { w: desk.getBoundingClientRect().width, h: desk.getBoundingClientRect().height },
    stage: { w: body.clientWidth - 10, h: body.clientHeight - 10 - head.getBoundingClientRect().height },
    cutAttr: cutRaw === null ? null : Number(cutRaw),
    hiddenAbove,
    residual: Math.abs((wb.top - (rects.length ? rects[0].top : wb.top)) - hiddenAbove * rowH),
    rowCount: rowEls.length,
    insideRows,
    maxTextRight,
    cursorRow: cursor ? rowEls.findIndex((r) => r.contains(cursor)) : -1,
    lastRow: {
      top: rects.length ? rects[rects.length - 1].top : 0,
      bottom: rects.length ? rects[rects.length - 1].bottom : 0,
      inside: rects.length ? rects[rects.length - 1].bottom <= wb.bottom + 1 && rects[rects.length - 1].top >= wb.top - 1 : false,
    },
    chip: chipEl ? { tag: chipEl.tagName.toLowerCase(), text: (chipEl.textContent ?? "").trim(), pressed: chipEl.getAttribute("aria-pressed") } : null,
  };
});

/** "V of N rows" (cut) or "N rows" (whole or nothing cut) -> the visible and the total row count. */
const chipRows = (text: string): { vis: number; rows: number } | null => {
  const cut = /^(\d+) of (\d+) rows$/.exec(text);
  if (cut) return { vis: Number(cut[1]), rows: Number(cut[2]) };
  const whole = /^(\d+) rows$/.exec(text);
  return whole ? { vis: Number(whole[1]), rows: Number(whole[1]) } : null;
};

/** Marks the size chip so a later check can tell whether the element is the same node. */
const markChipNode = (page: Page) => page.evaluate(() => {
  const el = document.querySelector('.main [data-testid="pane-size"]');
  if (el) el.setAttribute("data-e2e-node", "same");
});

/** Records the size chip's tag and aria-pressed on every frame (the chip must never become a span while it is toggled). */
const startChipWatch = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __chip: string[] };
  w.__chip = [];
  let n = 0;
  const tick = () => {
    const el = document.querySelector('.main [data-testid="pane-size"]');
    w.__chip.push(el ? `${el.tagName}:${el.getAttribute("aria-pressed")}` : "none");
    if (n++ < 240) requestAnimationFrame(tick); // about 4 s
  };
  requestAnimationFrame(tick);
});
const readChipWatch = (page: Page) => page.evaluate(() => (window as unknown as { __chip: string[] }).__chip);

/** Waits until the cell's font and clip stop changing (the fit rests). */
const settleTail = async (cell: Locator, tries = 20): Promise<TailCell> => {
  let m = await tailCell(cell);
  for (let i = 0; i < tries; i++) {
    await sleep(700);
    const n = await tailCell(cell);
    if (n.font === m.font && Math.abs(n.wrap.h - m.wrap.h) < 1 && Math.abs(n.wrap.w - m.wrap.w) < 1) return n;
    m = n;
  }
  return m;
};

/** The acceptance of the tail view for one grid cell, measured in the DOM. */
const assertTailCell = (m: TailCell, label: string) => {
  assert.ok(m.cutAttr !== null, `${label}: the cell has no data-cut on .term-wrap`);
  const cut = m.cutAttr!;
  assert.ok(Number.isInteger(cut) && cut >= 0, `${label}: data-cut is "${m.cutAttr}"`);
  assert.equal(m.hiddenAbove, cut, `${label}: ${m.hiddenAbove} rows lie above the clip, data-cut says ${cut}`);
  assert.ok(m.residual <= 1.5, `${label}: the clip edge is not a whole row (${m.residual.toFixed(2)}px off)`);
  assert.ok(m.chip, `${label}: no size chip`);
  const parsed = chipRows(m.chip!.text);
  assert.ok(parsed, `${label}: the size chip reads "${m.chip!.text}"`);
  const { vis, rows } = parsed!;
  assert.equal(rows, m.rowCount, `${label}: the chip says ${rows} rows, the terminal renders ${m.rowCount}`);
  assert.equal(vis, rows - cut, `${label}: the chip says ${vis} of ${rows} visible, the cut is ${cut}`);
  assert.equal(m.insideRows, vis, `${label}: ${m.insideRows} rows lie inside the clip, the chip says ${vis}`);
  if (cut > 0) {
    assert.equal(m.chip!.tag, "button", `${label}: the size chip must be a button while rows are cut`);
    assert.equal(m.chip!.pressed, "false", `${label}: the chip is not in whole mode`);
  } else {
    assert.equal(m.chip!.tag, "span", `${label}: nothing is cut: the chip is a plain span`);
  }
  assert.ok(m.lastRow.inside, `${label}: the last row (the prompt) is not fully inside the clip`);
  if (cut > 0) assert.ok(m.frame.h >= 0.9 * m.desk.h, `${label}: the frame is only ${m.frame.h.toFixed(0)}px of the ${m.desk.h.toFixed(0)}px stage`);
  assert.ok(cut <= 0.25 * rows + 0.001 || m.font <= 8, `${label}: ${cut} of ${rows} rows are cut (more than 25 %) at font ${m.font}px`);
  // the font is maximal: one step up would overflow the stage (the width) or break the 25 % rule (the height).
  // The cell size at the next font size is measured the way xterm measures it: a hidden span of 32 "W" in the terminal's own font.
  const usedCols = Math.round(m.wrap.w / m.cw);
  assert.ok(Math.abs(m.wrap.w - usedCols * m.cw) <= 1.5, `${label}: the clip is ${m.wrap.w.toFixed(1)}px wide, not ${usedCols} columns of ${m.cw.toFixed(2)}px`);
  const tail = Math.ceil(0.75 * rows);
  const chNow = Math.ceil(m.rowH), chNext = Math.ceil(m.chNext);
  if (m.font > 8) { // at the 8 px floor the frame may be wider than the stage: that is the floor case
    assert.ok(usedCols * m.cw <= m.stage.w + 1, `${label}: the frame (${(usedCols * m.cw).toFixed(0)}px) does not fit the stage width (${m.stage.w}px)`);
    assert.ok(tail * chNow <= m.stage.h + 1, `${label}: the tail rows (${tail * chNow}px) do not fit the stage height (${m.stage.h}px)`);
  }
  const widthNext = usedCols * m.cwNext, heightNext = tail * chNext;
  assert.ok(
    widthNext > m.stage.w + 1 || heightNext > m.stage.h + 1,
    `${label}: font ${m.font + 1}px would still fit (width ${widthNext.toFixed(0)}px vs stage ${m.stage.w}px, height ${heightNext.toFixed(0)}px vs ${m.stage.h}px;` +
      ` cw ${m.cw.toFixed(2)}->${m.cwNext.toFixed(2)}px, ch ${chNow}->${chNext}px, ${usedCols} used columns, font ${m.font}px)`,
  );
  assert.ok(m.maxTextRight <= m.wrap.right + 1, `${label}: a line is clipped horizontally (text ends at ${m.maxTextRight.toFixed(0)}px, the clip at ${m.wrap.right.toFixed(0)}px)`);
};

test("grid cells show the bottom of the pane: the cut is whole rows, the chip agrees with the DOM, the prompt stays visible, the font is maximal", async () => {
  const t = await h.newSession();
  const f = await userGrid(t);
  const { page } = await open(GRID_VIEW);
  await fixtureTab(page, t, f, 4, { fill: "off" }); // fill mode OFF: the tail view is the fallback of the grid
  const cell = (p: string) => main(page).locator(`.cell[data-pane="${p}"]`);
  for (const p of f.panes) await cell(p).locator(".xterm-rows").waitFor();
  await waitUntil("the lines in the cells", async () => /x{96}/.test(await cell(f.panes[0]).locator(".xterm-rows").innerText()) && /x{100}/.test(await cell(f.panes[2]).locator(".xterm-rows").innerText()), 20_000);
  await waitCellRows(page, f.panes, 23);
  const measured: TailCell[] = [];
  for (const p of f.panes) measured.push(await settleTail(cell(p)));
  const report = measured.map((m, i) => `${f.panes[i]}: font ${m.font}px rowH ${m.rowH.toFixed(1)} cut ${m.cutAttr} chip "${m.chip?.text}" wrap ${m.wrap.w.toFixed(0)}x${m.wrap.h.toFixed(0)} frame ${m.frame.w.toFixed(0)}x${m.frame.h.toFixed(0)} desk ${m.desk.w.toFixed(0)}x${m.desk.h.toFixed(0)} stage ${m.stage.w}x${m.stage.h} hidden ${m.hiddenAbove} inside ${m.insideRows}`);
  console.log("GRID-TAIL", report.join(" | "));
  for (const [i, m] of measured.entries()) assertTailCell(m, `cell ${f.panes[i]}`);
  // the two 105-column panes cut rows, the width-limited 150-column pane has nothing to cut
  const cuts: number[] = []; for (const p of f.panes) cuts.push((await tailCell(cell(p))).cutAttr ?? 0); // one pane menu at a time
  assert.ok(cuts[0]! > 0 && cuts[2]! > 0, `the 105-column panes cut rows above (${cuts.join(",")})`);
  assert.ok(cuts[0]! <= 6 && cuts[2]! <= 6, `the cut stays inside the 25 % rule (${cuts.join(",")} of 23 rows)`);
});

test("the size chip toggles the whole pane and back, the choice survives zoom and lives in memory only", async () => {
  const t = await h.newSession();
  const f = await userGrid(t);
  const { page } = await open(GRID_VIEW);
  await fixtureTab(page, t, f, 4, { fill: "off" }); // fill mode OFF: the size chip belongs to the tail view
  const target = f.panes[0];
  const cell = main(page).locator(`.cell[data-pane="${target}"]`);
  await cell.locator(".xterm-rows").waitFor();
  await waitUntil("the line in the cell", async () => /x{96}/.test(await cell.locator(".xterm-rows").innerText().catch(() => "")), 20_000);
  const chip = cell.locator('[data-testid="pane-size"]');
  await openPaneMenu(cell); // the size chip lives in the "⋯" pane menu [lc46]
  await chip.waitFor();
  const tail = await settleTail(cell);
  await openPaneMenu(cell); // the measuring helpers close the menu again
  const cut = tail.cutAttr ?? 0;
  assert.ok(cut > 0, "the cell cuts rows at the top (tail mode)");
  const parsed = chipRows(tail.chip!.text);
  assert.ok(parsed, `the size chip reads "${tail.chip!.text}"`);
  const rows = parsed!.rows;
  assert.equal(tail.chip!.tag, "button", "the size chip is a button while rows are cut");
  assert.equal(await chip.getAttribute("aria-label"), null, "the accessible name is the visible text");
  assert.match((await chip.getAttribute("title")) ?? "", /whole/i, "the title names the action");

  // whole: the whole pane fits, the chip says so, the font rests
  await chip.click();
  await waitUntil("the whole pane", async () => (await chip.getAttribute("aria-pressed")) === "true", 10_000);
  await waitUntil("the whole chip", async () => /^\d+ rows$/.test((await chip.innerText()).trim()), 10_000);
  const whole = await settleTail(cell);
  await openPaneMenu(cell);
  assert.equal(whole.cutAttr ?? 0, 0, "nothing is cut in whole mode");
  assert.equal(whole.chip!.tag, "button", "the chip stays a button in whole mode");
  assert.equal(whole.chip!.pressed, "true", "the chip is pressed in whole mode");
  assert.match((await chip.getAttribute("title")) ?? "", /bottom/i, "the title names the other action");
  // the whole pane shows every row in the same box: more rows, a smaller font
  assert.equal(whole.insideRows, rows, `the whole pane shows all ${rows} rows (${whole.insideRows})`);
  assert.ok(whole.font <= tail.font, `the whole pane needs a smaller font (${whole.font}px vs ${tail.font}px)`);
  assert.ok(Math.abs(whole.wrap.h - tail.wrap.h) < tail.rowH, `the whole pane should fill the stage like the cut one (${whole.wrap.h.toFixed(0)} vs ${tail.wrap.h.toFixed(0)})`);
  const again = await tailCell(cell);
  assert.equal(again.font, whole.font, "the font rests in whole mode");
  assert.ok(Math.abs(again.wrap.h - whole.wrap.h) < 1, "the clip rests in whole mode");
  await openPaneMenu(cell);

  // zoom and back: the choice survives (it lives in memory, keyed by the pane)
  await cell.getByRole("button", { name: /zoom/i }).click();
  await waitUntil("the zoom route", async () => decodeURIComponent(await hashOf(page)).endsWith(`/p/${target}`), 10_000);
  const zoomed = main(page).locator(`[data-pane="${target}"]`).first();
  await zoomed.locator(".xterm-rows").waitFor();
  await sleep(1200);
  assert.equal(await zoomed.locator(".term-wrap").getAttribute("data-cut"), null, "the zoomed pane has no cut");
  assert.equal(await zoomed.locator('button[data-testid="pane-size"]').count(), 0, "the zoomed pane has no toggle button");
  await openPaneMenu(zoomed);
  await page.getByRole("button", { name: /back to tab layout/i }).click();
  await waitUntil("the grid again", async () => (await cells(page).count()) === 4, 10_000);
  await openPaneMenu(cell);
  await waitUntil("the choice is still whole", async () => (await chip.getAttribute("aria-pressed")) === "true", 10_000);
  assert.match((await chip.innerText()).trim(), /^\d+ rows$/, "the cell is still in whole mode after the zoom round trip");

  // back to tail
  await chip.click();
  await waitUntil("the tail view again", async () => (await chip.innerText()).trim() === `${rows - cut} of ${rows} rows`, 10_000);
  const back = await settleTail(cell);
  await openPaneMenu(cell);
  assert.equal(back.cutAttr, cut, "the same rows are cut again");
  assert.equal(back.chip!.pressed, "false", "the chip is not pressed in tail mode");

  // the keyboard toggle in both directions: the button keeps the focus, stays the same node and is never a span
  await markChipNode(page);
  await startChipWatch(page);
  await chip.focus();
  await page.keyboard.press("Enter");
  await waitUntil("the whole pane by keyboard", async () => (await chip.getAttribute("aria-pressed")) === "true", 10_000);
  await sleep(400);
  let samples = await readChipWatch(page);
  assert.ok(!samples.some((x) => x.startsWith("SPAN")), `the chip was a span during the toggle (${[...new Set(samples)].join(",")})`);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), "pane-size", "the chip keeps the focus after the keyboard toggle");
  assert.equal(await page.evaluate(() => document.querySelector('.main [data-testid="pane-size"]')?.getAttribute("data-e2e-node")), "same", "the chip is the same node after the toggle");
  await page.keyboard.press("Enter");
  await waitUntil("the tail view by keyboard", async () => (await chip.getAttribute("aria-pressed")) === "false", 10_000);
  await sleep(400);
  samples = await readChipWatch(page);
  assert.ok(!samples.some((x) => x.startsWith("SPAN")), `the chip was a span during the toggle (${[...new Set(samples)].join(",")})`);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), "pane-size", "the chip keeps the focus after the keyboard toggle");
  assert.equal(await page.evaluate(() => document.querySelector('.main [data-testid="pane-size"]')?.getAttribute("data-e2e-node")), "same", "the chip is the same node after the toggle");
  assert.equal(await chip.getAttribute("aria-pressed"), "false", "the cell is back in the tail view");

  // in memory only: no new localStorage key
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => !["hw.sidebar", "hw.uitext", "hw.termtext"].includes(k))), [], "no new localStorage key");
});

test("a controlled pane whose cursor is in the cut rows shows the cursor-hidden marker", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  await widenUntil(t, f.panes[0], 105, 40); // a tall pane: many rows are cut above
  await widenUntil(t, f.panes[1], 105, 40);
  t.run("clear; seq 1 30", f.panes[1]); // this pane's cursor ends at the bottom
  await waitUntil("the output in the second pane", () => /^30$/m.test(t.read(f.panes[1])), 20_000);
  refreshAppTree(t, f.panes[0]!);
  const { page } = await open(GRID_VIEW);
  await fixtureTab(page, t, f, 4, { fill: "off" }); // fill mode OFF: the marker belongs to the tail view
  const cell = (p: string) => main(page).locator(`.cell[data-pane="${p}"]`);
  for (const p of f.panes) await cell(p).locator(".xterm-rows").waitFor();
  await waitCellRows(page, [f.panes[0], f.panes[1]], 40);
  const top = await settleTail(cell(f.panes[0]));
  const cut = top.cutAttr ?? 0;
  assert.ok(cut >= 2, `the tall pane cuts ${cut} rows (the marker needs a cursor above the clip)`);
  assert.equal(await cell(f.panes[0]).locator('[data-testid="cursor-hidden"]').count(), 0, "no marker while the pane is only observed");

  await cell(f.panes[0]).getByRole("button", { name: /take control/i }).click();
  await cell(f.panes[0]).getByText("Controlling").first().waitFor({ timeout: 15_000 });
  const marker = cell(f.panes[0]).locator('[data-testid="cursor-hidden"]');
  await marker.waitFor({ timeout: 10_000 });
  assert.equal((await marker.innerText()).trim(), "cursor hidden above", "the marker names the hidden cursor");
  await waitUntil("the cursor to be rendered", async () => (await tailCell(cell(f.panes[0]))).cursorRow >= 0, 10_000);
  const controlled = await tailCell(cell(f.panes[0]));
  assert.ok(controlled.cursorRow >= 0, "the cursor is rendered");
  assert.ok(controlled.cursorRow < cut, `the cursor is at row ${controlled.cursorRow}, the cut is ${cut} rows`);

  // the pane whose cursor is at the bottom has no marker
  await cell(f.panes[0]).getByRole("button", { name: /^release$/i }).click();
  await waitUntil("the release", async () => (await cell(f.panes[0]).locator('[data-testid="pane"][data-mode="control"]').count()) === 0, 10_000);
  await cell(f.panes[1]).getByRole("button", { name: /take control/i }).click();
  await cell(f.panes[1]).getByText("Controlling").first().waitFor({ timeout: 15_000 });
  await sleep(1000);
  await waitUntil("the cursor to be rendered", async () => (await tailCell(cell(f.panes[1]))).cursorRow >= 0, 10_000);
  const bottom = await tailCell(cell(f.panes[1]));
  assert.ok(bottom.cursorRow >= 0, "the cursor is rendered");
  assert.ok(bottom.cursorRow >= (bottom.cutAttr ?? 0), `the cursor is at row ${bottom.cursorRow}, the cut is ${bottom.cutAttr}`);
  assert.equal(await cell(f.panes[1]).locator('[data-testid="cursor-hidden"]').count(), 0, "no marker when the cursor is visible");
});

test("single and zoom have no cut and no toggle chip (the tail view belongs to the grid cells)", async () => {
  const t = await h.newSession();
  const f = await userGrid(t);
  const { page } = await open(GRID_VIEW);
  await page.goto(tabUrl(h, t, t.tab));
  const single = main(page).locator(".cell[data-pane]").first();
  await single.locator(".xterm-rows").waitFor();
  await waitUntil("the single frame to be sized", async () => (await frameHeightVar(single)) !== "", 15_000);
  assert.equal(await single.locator(".term-wrap").getAttribute("data-cut"), null, "the single pane has no cut");
  await openPaneMenu(single);
  assert.equal(await single.locator('button[data-testid="pane-size"]').count(), 0, "the single pane has no toggle button");
  assert.equal(await single.locator(".chip-size").evaluate((el) => el.tagName.toLowerCase()), "span", "the single pane's chip is a plain span");
  assert.match((await single.locator(".chip-size").innerText()).trim(), /^\d+ rows$/, "the single pane's chip is a plain row count");

  await waitTabKnown(h, t.name, f.tab);
  await page.goto(tabUrl(h, t, f.tab, f.panes[0]));
  const zoom = main(page).locator(`[data-pane="${f.panes[0]}"]`).first();
  await zoom.locator(".xterm-rows").waitFor();
  await waitUntil("the zoomed frame to be sized", async () => (await frameHeightVar(zoom)) !== "", 15_000);
  assert.equal(await zoom.locator(".term-wrap").getAttribute("data-cut"), null, "the zoomed pane has no cut");
  await openPaneMenu(zoom);
  assert.equal(await zoom.locator('button[data-testid="pane-size"]').count(), 0, "the zoomed pane has no toggle button");
  assert.equal(await zoom.locator(".chip-size").evaluate((el) => el.tagName.toLowerCase()), "span", "the zoomed pane's chip is a plain span");
  assert.match((await zoom.locator(".chip-size").innerText()).trim(), /^\d+ rows$/, "the zoomed pane's chip is a plain row count");
});
