// E2E of the agent drawer [lc74 T4a]: the proof of "ONE scroller" (the design, part 5 C, checks 1 to 5).
// The drawer is being rebuilt (T1): this file speaks the NEW ids of the design (room-drawer-body, room-drawer-tab-*, room-drawer-expand).
// The shared fixture (tests/e2e/drawerfixture.ts): OUR browser (without --hide-scrollbars), the pages, the planted agents and the viewports (the largest text size included).
// The fixture (tests/e2e/roomteamfixture.ts): a throwaway session with a planted pi agent (a long conversation: the drawer body must overflow) and more agents, so the ROOM scrolls too (check 4).
// The conversation lines are the real JSONL of a pi session file (tests/e2e/convlines.ts).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { startHarness, sleep, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { card, openRoom } from "./roomteamfixture.ts";
import { DRAWER_PRIMARY, DRAWER_VIEWPORTS, HUGE_LAST_LINE, bodyMax, bodyScrollTo, bodyTop, closePages, drawerTeam, firstThere, maybeExpand, openDrawer, openDrawerPage, roomTop, startDrawerBrowser, switchTab, vpName, wheelOver, type DrawerTeam, type DrawerViewport } from "./drawerfixture.ts";
import { activeScrollers, labels, latentScrollers } from "./scrollowners.ts";
import { openTechnicalDetails } from "./drawertabs.ts";

let h: Harness;
let fx: PiFixture;
let browser: Browser;
let t: DrawerTeam;
let pane: string; // the pane of the agent with the long conversation

/** The viewports of the acceptance run: the two primary ones first, the rest in ONE list (tests/e2e/drawerfixture.ts). */
const VIEWPORTS: DrawerViewport[] = DRAWER_VIEWPORTS;
const PRIMARY: DrawerViewport[] = DRAWER_PRIMARY;
/** The two viewports of the long-reply cases: the desktop and the phone. */
const TWO: DrawerViewport[] = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
/** The tabs of the drawer (the design, part 3). */
const TABS = ["conversation", "overview", "activity"] as const;

before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  browser = await startDrawerBrowser();
  t = await drawerTeam(h, fx);
  pane = t.long.pane;
});
after(async () => {
  await browser?.close().catch(() => {});
  await h?.stop();
});
afterEach(async () => {
  await closePages();
});

// ---- 1: the one active scroller -----------------------------------------------------------------------------------------------

/** Check 1 on one tab: the only scroller is the body of the drawer (on a tab that fits, there is none at all). */
async function oneActiveScroller(page: Page, vp: DrawerViewport, tab: string): Promise<void> {
  const active = await activeScrollers(page);
  const ls = labels(active);
  if (tab === "conversation") {
    assert.deepEqual(ls, ["room-drawer-body"], `the only scroller on the ${tab} tab at ${vpName(vp)}: ${JSON.stringify(active)}`);
  } else {
    assert.ok(ls.every((l) => l === "room-drawer-body"), `no scroller outside the drawer on the ${tab} tab at ${vpName(vp)}: ${JSON.stringify(active)}`);
  }
}

test("drawer (1): the open drawer has exactly one active scroller: its body", async () => {
  for (const vp of VIEWPORTS) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, pane, "conversation");
    await page.waitForSelector('[data-testid^="conv-bubble-"]', { timeout: 30_000 });
    // the interface text size of the viewport must really be in effect (the app reads it from localStorage before the first render)
    const uiText = await page.evaluate(() => document.documentElement.dataset.uiText ?? "default");
    assert.equal(uiText, vp.uiText ?? "default", `the interface text size is not in effect at ${vpName(vp)} (data-ui-text is ${uiText})`);
    const overflowing = await page.getByTestId("room-drawer-body").evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    assert.ok(overflowing, `the body of the drawer overflows at ${vpName(vp)} (the fixture is long)`);
    for (const tab of TABS) {
      await switchTab(page, tab);
      await oneActiveScroller(page, vp, tab);
    }
    // the wide drawer (there is no expand button on a phone)
    if (await maybeExpand(page, vp)) {
      for (const tab of TABS) {
        await switchTab(page, tab);
        await oneActiveScroller(page, vp, tab);
      }
    }
  }
});

// ---- 2: the one latent scroller ------------------------------------------------------------------------------------------------

/** Check 2 on one tab: inside the drawer, only the body can scroll (even when its content fits). */
async function oneLatentScroller(page: Page, vp: DrawerViewport, tab: string): Promise<void> {
  const latent = await latentScrollers(page);
  assert.deepEqual(labels(latent), ["room-drawer-body"], `the scrollers inside the drawer on the ${tab} tab at ${vpName(vp)}: ${JSON.stringify(latent)}`);
}

test("drawer (2): the drawer holds exactly one latent scroller: its body", async () => {
  for (const vp of VIEWPORTS) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, pane, "conversation");
    await page.waitForSelector('[data-testid^="conv-bubble-"]', { timeout: 30_000 });
    for (const tab of TABS) {
      await switchTab(page, tab);
      await oneLatentScroller(page, vp, tab);
    }
    if (await maybeExpand(page, vp)) {
      for (const tab of TABS) {
        await switchTab(page, tab);
        await oneLatentScroller(page, vp, tab);
      }
    }
  }
});

// ---- 3: the wheel ---------------------------------------------------------------------------------------------------------------

test("drawer (3): the wheel over the header, the tabs and the foot scrolls the body, never the room", async () => {
  for (const vp of PRIMARY) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, pane, "conversation");
    await page.waitForSelector('[data-testid^="conv-bubble-"]', { timeout: 30_000 });
    const regions: [string, string[]][] = [
      ["header", ['[data-testid="room-drawer"] .r-dh', '[data-testid="room-drawer"] > *:first-child']],
      ["tabs", ['[data-testid="room-drawer-tab-conversation"]']],
      ["strip", ['[data-testid="room-drawer-strip"]']],
      ["foot", ['[data-testid="room-drawer-compose"] h3', '[data-testid="room-drawer"] .r-dfoot', '[data-testid="room-drawer-compose"]']],
    ];
    for (const [what, selectors] of regions) {
      const region = await firstThere(page, selectors);
      if (region === null) continue; // the strip is optional
      await bodyScrollTo(page, 0); // the body must have room to scroll
      const before = await bodyTop(page);
      const roomBefore = await roomTop(page); // the room may sit anywhere: only a CHANGE is a bug
      await wheelOver(page, region, 300);
      await waitUntil(`the body to scroll over the ${what} at ${vpName(vp)}`, async () => (await bodyTop(page)) > before, 5_000);
      assert.equal(await roomTop(page), roomBefore, `the room did not scroll over the ${what} at ${vpName(vp)}`);
    }
    // the scrim: nothing scrolls (only on a wide window: at 390 the drawer covers the whole screen and there is no scrim to hit)
    if (vp.width > 719) {
      const sb = await page.getByTestId("room-drawer-scrim").boundingBox();
      const db = await page.getByTestId("room-drawer").boundingBox();
      assert.ok(sb !== null && db !== null, "the scrim and the drawer have a box");
      const overScrim = sb!.x + 10;
      const b0 = await bodyTop(page);
      const m0 = await roomTop(page);
      await page.mouse.move(overScrim, sb!.y + sb!.height / 2); // the left edge: over the room, not over the drawer
      await page.mouse.wheel(0, 300);
      await sleep(300);
      assert.equal(await bodyTop(page), b0, `the scrim does not scroll the body at ${vpName(vp)}`);
      assert.equal(await roomTop(page), m0, `the scrim does not scroll the room at ${vpName(vp)}`);
    }
    // the body at its top and at its bottom: no chaining to the room
    await bodyScrollTo(page, 0);
    const topRoom = await roomTop(page);
    await wheelOver(page, page.getByTestId("room-drawer-body"), -300);
    await sleep(300);
    assert.equal(await roomTop(page), topRoom, `the room did not scroll at the top of the body at ${vpName(vp)}`);
    await bodyScrollTo(page, await bodyMax(page));
    const bottomRoom = await roomTop(page);
    await wheelOver(page, page.getByTestId("room-drawer-body"), 300);
    await sleep(300);
    assert.equal(await roomTop(page), bottomRoom, `the room did not scroll at the bottom of the body at ${vpName(vp)}`);
  }
});

// ---- 4: the scroll lock --------------------------------------------------------------------------------------------------------

test("drawer (4): the room keeps its scroll position and its width while the drawer is open", async () => {
  for (const vp of PRIMARY) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openRoom(page, h, t.s);
    await card(page, pane).waitFor({ state: "visible", timeout: 30_000 });
    const before = await page.evaluate(() => {
      const m = document.querySelector<HTMLElement>(".r-main");
      if (m === null) return null;
      m.scrollTop = 300;
      return { top: m.scrollTop, width: m.clientWidth };
    });
    assert.ok(before !== null, `the room has a scroller at ${vpName(vp)}`);
    assert.ok(before.top > 0, `the room can scroll at ${vpName(vp)}: ${JSON.stringify(before)}`);
    // a JS click: playwright would scroll the card into view and the room would move
    await page.evaluate((p) => { document.querySelector<HTMLElement>(`[data-testid="room-card-${CSS.escape(p)}"]`)?.click(); }, pane);
    await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
    const during = await page.evaluate(() => {
      const m = document.querySelector<HTMLElement>(".r-main");
      return m === null ? null : { top: m.scrollTop, width: m.clientWidth };
    });
    assert.equal(during?.width, before.width, `the width of the room does not change while the drawer is open at ${vpName(vp)}`);
    await page.getByTestId("room-drawer-close").click();
    await page.getByTestId("room-drawer").waitFor({ state: "detached", timeout: 20_000 });
    const after = await page.evaluate(() => {
      const m = document.querySelector<HTMLElement>(".r-main");
      return m === null ? null : { top: m.scrollTop, width: m.clientWidth };
    });
    assert.equal(after?.top, before.top, `the room is where it was before the drawer opened at ${vpName(vp)}`);
    assert.equal(after?.width, before.width, `the width of the room is the same after the drawer closed at ${vpName(vp)}`);
  }
});

// ---- 5: the frame of the drawer ------------------------------------------------------------------------------------------------

/** Check 5: the frame of the drawer stays in the viewport while the body scrolls. */
async function frameStays(page: Page, vp: DrawerViewport): Promise<void> {
  const max = await bodyMax(page);
  for (const pos of [0, Math.floor(max / 2), max]) {
    await bodyScrollTo(page, pos);
    const frame = await page.evaluate(() => {
      const sels = [
        '[data-testid="room-drawer"] .r-dh',
        '[data-testid="room-drawer"] > *:first-child',
        '[data-testid="room-drawer-tab-conversation"]',
        '[data-testid="room-drawer-tab-overview"]',
        '[data-testid="room-drawer-tab-activity"]',
        '[data-testid="room-drawer-compose"]',
      ];
      const out: { sel: string; top: number; bottom: number; left: number; right: number }[] = [];
      const seen = new Set<string>();
      for (const s of sels) {
        if (seen.has(s)) continue;
        const el = document.querySelector(s);
        if (el === null) continue;
        seen.add(s);
        const r = el.getBoundingClientRect();
        out.push({ sel: s, top: r.top, bottom: r.bottom, left: r.left, right: r.right });
      }
      return { out, height: window.innerHeight, width: window.innerWidth };
    });
    const header = frame.out.find((r) => r.sel.includes(".r-dh") || r.sel.includes("first-child"));
    assert.ok(header !== undefined, `the header of the drawer is found at ${vpName(vp)}`);
    for (const r of frame.out) {
      assert.ok(r.top >= -1 && r.bottom <= frame.height + 1, `${r.sel} is inside the viewport at ${vpName(vp)} (top ${r.top}, bottom ${r.bottom})`);
      assert.ok(r.left >= -1 && r.right <= frame.width + 1, `${r.sel} is inside the viewport sideways at ${vpName(vp)} (left ${r.left}, right ${r.right})`);
    }
    const tabs = frame.out.filter((r) => r.sel.includes("room-drawer-tab-"));
    assert.equal(tabs.length, 3, `the three tabs of the drawer are on the page at ${vpName(vp)}`);
  }
  const wide = await page.getByTestId("room-drawer").evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  assert.ok(wide.scrollWidth <= wide.clientWidth, `the drawer does not scroll sideways at ${vpName(vp)}: ${JSON.stringify(wide)}`);
}

test("drawer (5): the header, the tabs and the composer stay inside the viewport while the body scrolls", async () => {
  for (const vp of PRIMARY) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, pane, "conversation");
    await page.waitForSelector('[data-testid^="conv-bubble-"]', { timeout: 30_000 });
    await frameStays(page, vp);
    if (await maybeExpand(page, vp)) await frameStays(page, vp);
  }
});

// ---- 6: a huge reply ------------------------------------------------------------------------------------------------------------

test("drawer (6): a reply of about 20,000 characters shows complete and the body stays the only scroller", async () => {
  for (const vp of TWO) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, t.huge.pane, "conversation");
    await page.waitForSelector('[data-testid^="conv-bubble-"]', { timeout: 30_000 });
    // the reply is NOT cut: the server's cap for a bubble is 24,000 characters
    const cut = await page.locator(".r-conv-note", { hasText: "… (cut)" }).count();
    assert.equal(cut, 0, `the huge reply is not cut at ${vpName(vp)}`);
    // its last line is in the page
    const last = page.locator(".r-conv-b p", { hasText: HUGE_LAST_LINE });
    assert.ok((await last.count()) > 0, `the last line of the huge reply is in the page at ${vpName(vp)}`);
    // and it can be reached: at the bottom of the body the last line is visible
    await bodyScrollTo(page, await bodyMax(page));
    const visible = await last.first().evaluate((el) => {
      const body = document.querySelector<HTMLElement>('[data-testid="room-drawer-body"]');
      if (body === null) return false;
      const r = el.getBoundingClientRect();
      const b = body.getBoundingClientRect();
      return r.bottom <= b.bottom + 1 && r.top >= b.top - 1;
    });
    assert.ok(visible, `the last line of the huge reply is visible at the bottom of the body at ${vpName(vp)}`);
    // the body is the only vertical scroller
    await oneActiveScroller(page, vp, "conversation");
    await oneLatentScroller(page, vp, "conversation");
  }
});

// ---- 7: the opened things ------------------------------------------------------------------------------------------------------

test("drawer (7): an opened tool group, a 'Show all' and the Technical details leave exactly one scroller", async () => {
  for (const vp of TWO) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, t.huge.pane, "conversation");
    await page.waitForSelector('[data-testid^="conv-bubble-"]', { timeout: 30_000 });
    // the tool call group
    const tools = page.locator('[data-testid^="conv-tools-"]').first();
    await tools.waitFor({ state: "visible", timeout: 20_000 });
    await tools.click();
    await waitUntil(`the tool group to be open at ${vpName(vp)}`, async () => (await tools.getAttribute("aria-expanded")) === "true", 10_000);
    await oneActiveScroller(page, vp, "conversation");
    await oneLatentScroller(page, vp, "conversation");
    // the "Show all" of the long message between the agents
    const more = page.locator(".r-conv-more").first();
    await more.waitFor({ state: "visible", timeout: 20_000 });
    await more.click();
    await waitUntil(`the message to be open at ${vpName(vp)}`, async () => (await more.getAttribute("aria-expanded")) === "true", 10_000);
    await oneActiveScroller(page, vp, "conversation");
    await oneLatentScroller(page, vp, "conversation");
    // the Technical details of the Overview
    await switchTab(page, "overview");
    await openTechnicalDetails(page);
    await oneActiveScroller(page, vp, "overview");
    await oneLatentScroller(page, vp, "overview");
  }
});
