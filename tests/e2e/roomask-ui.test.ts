// E2E of the owner's ask on the phone and with the shell [lc67 p5 T9]: a hostile line is refused, the allowed charset is plain text,
// the options are reachable on a phone (44 px), the shell shows the count (tab title, sidebar badge, phone nav) and a blocked agent lives next to an ask.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, rawClient, startHarness, waitUntil, type Harness, type Problems } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askLine, clean, contexts, open, openRoom, plantQueue, waitTreeStatus } from "./roomteamfixture.ts";
import { askTeam, hero, options } from "./roomaskfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => {
  await h?.stop();
});
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

/** No horizontal overflow: the document is not wider than the viewport. */
const noOverflow = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** The real rect of an element (innerText ignores CSS clipping). */
const rectOf = (page: Page, testid: string): Promise<{ width: number; height: number }> =>
  page.getByTestId(testid).evaluate((el) => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height }; });

// ---- 1c: the client and a NAMED lead (a known gap) -------------------------------------------------------------------------------

test("roomask-ui (1c): the client shows the ask of a NAMED lead too", { todo: "the client's lead rule is the conversation name (an unnamed pane is the lead): a named lead has no lead pane in the feed, so the Room shows no ask" }, async () => {
  const t = await askTeam(h, fx, { leadName: "chief" });
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page } = await open(h);
  await openRoom(page, h, t.s);
  await page.waitForTimeout(6000);
  assert.equal(await page.getByTestId("room-hero").count(), 1, "the hero shows the ask of the named lead");
});

// ---- 5: the hostile line -------------------------------------------------------------------------------------------------------

test("roomask-ui (5): a forged line with a tag is refused: nothing is shown and the line is counted as skipped", async () => {
  const t = await askTeam(h, fx);
  const hostile = JSON.stringify({ t: "ask", id: "0badbad0", text: "<img src=x onerror=alert(1)>", dir: t.proj, ts: Date.now() });
  plantQueue(h, t, [hostile]);
  const c = await rawClient(h);
  try {
    c.send({ t: "queue.get", session: t.s.name });
    await waitUntil("the queue answer", () => c.msgs.some((m) => m.t === "queue"), 20_000);
    const q = c.msgs.filter((m) => m.t === "queue").at(-1) as { skipped?: number; asks?: unknown[] };
    assert.ok((q.skipped ?? 0) >= 1, `the refused line is counted as skipped: ${JSON.stringify(q)}`);
    assert.deepEqual(q.asks ?? [], [], "no ask came out of the hostile line");
  } finally {
    c.close();
  }
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitUntil("the room to settle", async () => (await page.getByTestId("room-hero").count()) === 0, 20_000);
  assert.equal(await page.getByTestId("room-hero").count(), 0, "no hero: the hostile ask was refused");
  assert.equal(await page.locator(".r-hero img").count(), 0, "nothing was injected into the hero");
  assert.equal(await page.locator(".r-hero-head h2").count(), 0, "no headline of a refused ask");
  assert.deepEqual(problems.console, [], "no console errors");
});

test("roomask-ui (5b): the allowed charset is plain text: no horizontal scroll, no element in the question", async () => {
  const t = await askTeam(h, fx);
  const long = "a".repeat(190); // one unbroken word, the summary stays within its 200 chars
  const text = `مرحبا ${long}`;
  plantQueue(h, t, [askLine(t, text, ["نعم", "لا"], "p5-uni", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitUntil("the ask to be shown", async () => (await hero(page).count()) > 0, 30_000);
  const head = page.locator(".r-hero-head h2");
  await head.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await head.innerText(), /مرحبا/, "the letters are shown as they are");
  assert.equal(await head.evaluate((el) => el.childElementCount), 0, "the question is a text node, no element");
  assert.equal(await noOverflow(page), true, "no horizontal overflow");
  await waitUntil("the options", async () => (await options(page).count()) === 2, 20_000);
  assert.deepEqual((await options(page).allInnerTexts()).map((s) => s.trim()), ["نعم", "لا"], "the options are the lead's own texts");
  assert.deepEqual(problems.console, [], "no console errors");
});

// ---- 5c: the refused options ----------------------------------------------------------------------------------------------------

test("roomask-ui (5c): an option that starts with a slash or a bang, or has a space at the edge, is refused: the whole ask never comes", async () => {
  const t = await askTeam(h, fx);
  for (const bad of ["/clear", "!bang", " A", "A "]) {
    plantQueue(h, t, [askLine(t, "Which database should the release use?", [bad], "p5-bad", Date.now())]);
    const c = await rawClient(h);
    try {
      c.send({ t: "queue.get", session: t.s.name });
      await waitUntil("the queue answer", () => c.msgs.some((m) => m.t === "queue"), 20_000);
      const q = c.msgs.filter((m) => m.t === "queue").at(-1) as { skipped?: number; asks?: unknown[] };
      assert.ok((q.skipped ?? 0) >= 1, `the line with the option ${JSON.stringify(bad)} is refused and counted: ${JSON.stringify(q)}`);
      assert.deepEqual(q.asks ?? [], [], `no ask came out of the option ${JSON.stringify(bad)}`);
    } finally {
      c.close();
    }
  }
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitUntil("the room to settle", async () => (await page.getByTestId("room-hero").count()) === 0, 20_000);
  assert.equal(await page.getByTestId("room-hero").count(), 0, "no hero: every ask with a refused option never came");
  await clean(page, problems, log);
});

// ---- 8: the phone -----------------------------------------------------------------------------------------------------------------

test("roomask-ui (8): on a phone the options are reachable, 44 px big, and nothing overflows", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres", "Use SQLite"], "p5-db", Date.now())]);
  const state = await h.storageState();
  const context: BrowserContext = await h.browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, storageState: state });
  contexts.push(context);
  const blocked = await guardStreams(context);
  const page = await context.newPage();
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  page.on("console", (m) => { if (m.type() === "error") problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.s.name)}/room`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the ask to be shown", async () => (await options(page).count()) === 2, 40_000);
  for (const o of await options(page).all()) {
    const r = await o.evaluate((el) => { const b = el.getBoundingClientRect(); return { width: b.width, height: b.height }; });
    assert.ok(r.width >= 44 && r.height >= 44, `the option is a 44 px target (${r.width}x${r.height})`);
  }
  assert.equal(await noOverflow(page), true, "no horizontal overflow");
  // the DRAWER of the lead carries the same options [lc74 T9b: the phone shows the drawer, the chat sheet is gone]
  await page.getByTestId("room-hero-open-chat").click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("room-drawer-ask").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-drawer-ask-option").count(), 2, "the drawer carries the options too");
  assert.equal(await noOverflow(page), true, "no horizontal overflow in the drawer");
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(blocked, [], "no blocked requests");
});

// ---- 9: the shell shows the count -----------------------------------------------------------------------------------------------

test("roomask-ui (9): the shell shows the count: the tab title, the sidebar badge and the phone nav", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page } = await open(h);
  await openRoom(page, h, t.s);
  await waitUntil("the ask to be shown", async () => (await options(page).count()) === 1, 40_000);
  await waitUntil("the tab title to carry the count", async () => /^\(1\)\s/.test(await page.title()), 20_000);
  assert.match(await page.title(), /^\(1\)\s/, `the tab title carries the count: ${JSON.stringify(await page.title())}`);
  const badge = page.locator('.badge-wait[title="1 waiting for you"]');
  await badge.waitFor({ state: "visible", timeout: 20_000 });
  assert.match((await badge.innerText()).replace(/\s+/g, " "), /^1 waiting for you$/, "the sidebar row of the session carries the count");
  // the phone nav carries it too (the same count, another surface)
  await page.setViewportSize({ width: 390, height: 800 });
  const count = page.getByTestId("room-pnav-team-count");
  await count.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await count.innerText()).trim(), "1", "the phone nav carries the count");
});

// ---- 10: a blocked agent and an ask live side by side ---------------------------------------------------------------------------

test("roomask-ui (10): a blocked agent and an ask live side by side: the pager walks both", async () => {
  const t = await askTeam(h, fx);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  await waitUntil("the ask to be shown", async () => (await options(page).count()) === 1, 40_000);
  fx.markWithSession(t.s, t.worker.pane, "blocked", t.workerFile); // the worker waits for the owner's approval
  await fx.treeOf(t.worker.pane, "blocked", t.s); // the app's tree really shows the worker as blocked
  const pager = page.getByTestId("room-hero-pager");
  await pager.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await pager.innerText(), /1 of 2/, `the ask is the first of two: ${JSON.stringify(await pager.innerText())}`);
  await pager.getByLabel("Next request").click();
  await waitUntil("the blocked agent", async () => (await page.getByTestId("room-hero").innerText()).includes("Needs your approval"), 20_000);
  assert.match(await page.getByTestId("room-hero").innerText(), /Needs your approval/, "the second item is the blocked agent");
  await pager.getByLabel("Previous request").click();
  await waitUntil("the ask again", async () => (await options(page).count()) === 1, 20_000);
  await clean(page, problems, log);
});

// ---- 10: a finished lead that asked [lc76] -------------------------------------------------------------------------------------

test("roomask-ui (10): after a page load a finished lead that asked never shows the owner's saved replies first", async () => {
  const t = await askTeam(h, fx);
  await waitUntil("the finished lead", async () => { // herdr marks an agent "done" when it goes working -> idle unseen
    fx.markWithSession(t.s, t.lead.pane, "working", t.leadFile);
    await waitTreeStatus(h, t.s, t.lead.pane, ["working"], 10_000).catch(() => {});
    fx.markWithSession(t.s, t.lead.pane, "idle", t.leadFile);
    return await waitTreeStatus(h, t.s, t.lead.pane, ["done"], 10_000).then(() => true).catch(() => false);
  }, 60_000);
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now())]);
  const { page, problems } = await open(h);
  await openRoom(page, h, t.s);
  await page.addInitScript(() => { // from the first paint on: was a saved reply ever in the page?
    new MutationObserver(() => { if (document.querySelector('[data-testid="room-hero-quick"]') !== null) (window as unknown as { sawSaved?: boolean }).sawSaved = true; })
      .observe(document, { subtree: true, childList: true });
  });
  await page.reload();
  await waitUntil("the lead's own answer", async () => (await options(page).count()) === 1, 30_000);
  assert.equal(await page.evaluate(() => (window as unknown as { sawSaved?: boolean }).sawSaved === true), false, "no saved reply before the lead's own answers");
  assert.deepEqual(problems.console, [], "no console errors");
});
