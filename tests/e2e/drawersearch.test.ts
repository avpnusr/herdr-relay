// E2E of the drawer's three-dot menu and conversation search [lc91-b]: nothing covers the menu, the search toolbar stands outside the one scroller, and the Escape chain.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askLine, assignLine, card, laneFile, openRoom, plantQueue, team, writeState } from "./roomteamfixture.ts";
import {
  bodyMax, bodyScrollTo, bodyTop, closePages, drawerTeam, expand, openDrawer, openDrawerPage, startDrawerBrowser, waitConversation,
  type DrawerTeam, type DrawerViewport,
} from "./drawerfixture.ts";

let h: Harness;
let fx: PiFixture;
let browser: Browser;
let t: DrawerTeam;

const DESKTOP: DrawerViewport = { width: 1440, height: 900 };
const PHONE: DrawerViewport = { width: 390, height: 844 };

before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  browser = await startDrawerBrowser();
  t = await drawerTeam(h, fx);
});
after(async () => {
  await browser?.close().catch(() => {});
  await h?.stop();
});
afterEach(async () => {
  await closePages();
});

const open = async (vp: DrawerViewport) => {
  const r = await openDrawerPage(browser, h, vp);
  await openDrawer(r.page, h, t, t.long.pane);
  await waitConversation(r.page, 10);
  return r;
};

const active = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName ?? "");
const has = async (page: Page, id: string): Promise<boolean> => (await page.getByTestId(id).count()) > 0;

/** The model label of the header: how many px of height answer to it, whether it answers beside itself, which buttons it lies over, and the header's height. */
const labelHit = (page: Page): Promise<{ high: number; beside: boolean; covered: (string | undefined)[]; head: number }> => page.evaluate(() => {
  const btn = document.querySelector<HTMLElement>(".r-dh-mrow .ui-pop-btn")!;
  const r = btn.getBoundingClientRect();
  const column = (x: number): number => {
    let n = 0;
    for (let y = Math.floor(r.top) - 40; y < r.bottom + 40; y++) if (btn.contains(document.elementFromPoint(x, y + 0.5))) n++;
    return n;
  };
  const high = Math.min(column(r.left + 4), column(r.left + Math.min(r.width, 128) - 4));
  const beside = [r.top - 12, r.top + 12].some((y) => [r.left - 6, r.right + 6].some((px) => btn.contains(document.elementFromPoint(px, y))));
  const covered = [...document.querySelectorAll<HTMLElement>(".r-dh button.r-dx, .r-dt button")].flatMap((b) => {
    const q = b.getBoundingClientRect();
    const bad = [q.top + 2, q.bottom - 2].some((y) => [q.left + 14, q.left + q.width / 2, q.right - 14].some((px) => !b.contains(document.elementFromPoint(px, y)))); // clear of the rounded corners
    return bad ? [b.dataset.testid] : [];
  });
  return { high, beside, covered, head: document.querySelector(".r-dh")!.getBoundingClientRect().height };
});

async function openSearch(page: Page): Promise<void> {
  await page.getByTestId("room-drawer-search").click();
  await page.getByTestId("conv-find").waitFor({ state: "visible", timeout: 10_000 });
}

/** Every entry of the open menu, asked at its centre: the element on top there must be the entry. */
async function covered(page: Page): Promise<{ items: (string | undefined)[]; bad: string[] }> {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"]')];
    const bad = items.flatMap((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top !== null && el.contains(top) ? [] : [`${el.dataset.testid} is under <${top?.tagName.toLowerCase()} class="${top?.getAttribute("class")}">`];
    });
    return { items: items.map((el) => el.dataset.testid), bad };
  });
}

for (const [name, vp, wide] of [["1440x900", DESKTOP, false], ["1440x900 expanded", DESKTOP, true], ["390x844", PHONE, false]] as const) {
  test(`search menu (1) ${name}: with the search open nothing lies over an entry of the menu, also with the filters and the reading modes open`, async () => {
    const { page, problems } = await open(vp);
    if (wide) await expand(page);
    await openSearch(page);
    for (const filters of [false, true]) {
      if (filters) await page.getByTestId("conv-find-filter").click();
      await page.getByTestId("room-drawer-menu").click();
      await page.getByTestId("room-drawer-menu-reading").click();
      const got = await covered(page);
      assert.deepEqual(got.items, ["room-drawer-menu-reading", "conv-mode-clean", "conv-mode-detailed", "conv-mode-technical",
        "member-menu-message", "room-drawer-menu-details", "room-drawer-menu-diagnostics", "room-drawer-menu-terminal"]);
      assert.deepEqual(got.bad, [], `filters ${filters ? "open" : "closed"}`);
      await page.keyboard.press("Escape");
    }
    assert.deepEqual([problems.pageErrors, problems.csp], [[], []]);
  });
}

test("search menu (2): opening and closing the search keeps the reader's place, and a follower stays at the latest message", async () => {
  const { page } = await open(DESKTOP);
  const max = await bodyMax(page);
  await waitUntil("the latest message", async () => (await bodyTop(page)) >= (await bodyMax(page)) - 2, 8000);
  await openSearch(page);
  await waitUntil("still at the latest with the toolbar open", async () => (await bodyTop(page)) >= (await bodyMax(page)) - 2, 8000);
  await page.getByTestId("conv-find-close").click();
  await bodyScrollTo(page, Math.round(max / 2));
  const at = await bodyTop(page);
  await openSearch(page);
  await page.getByTestId("conv-find-close").click();
  await page.getByTestId("conv-find").waitFor({ state: "detached", timeout: 8000 });
  assert.ok(Math.abs((await bodyTop(page)) - at) <= 1, `scrollTop ${await bodyTop(page)}, was ${at}`);
  assert.equal(await active(page), "room-drawer-search", "the focus is back on the search button");
});

test("search menu (3): the query survives the menu and the Escape chain goes menu, filters, search, drawer", async () => {
  const { page } = await open(DESKTOP);
  await openSearch(page);
  const input = page.getByTestId("conv-find-input");
  assert.equal(await active(page), "conv-find-input");
  await input.fill("question");
  await page.getByTestId("conv-find-count").waitFor({ state: "visible" });
  const first = await page.getByTestId("conv-find-count").innerText();
  assert.match(first, /(\d+)\/\1/, "the newest match is the current one");
  await input.press("Enter");
  await waitUntil("an older match", async () => (await page.getByTestId("conv-find-count").innerText()) !== first, 5000);
  const shown = await page.locator(".r-conv .is-hit").evaluate((row) => {
    const box = row.closest(".r-body")!.getBoundingClientRect(), r = row.getBoundingClientRect();
    return r.top >= box.top - 1 && r.top < box.bottom;
  });
  assert.ok(shown, "the current match is in view");
  await page.getByTestId("conv-find-filter").click();
  await page.getByTestId("room-drawer-menu").click();
  await page.getByTestId("room-drawer-menu-reading").waitFor({ state: "visible" });
  assert.equal(await input.inputValue(), "question", "opening the menu keeps the query");
  await page.keyboard.press("Escape");
  await waitUntil("the menu to close", async () => !(await has(page, "room-drawer-menu-reading")), 5000);
  assert.deepEqual([await has(page, "conv-find"), await has(page, "conv-find-filters"), await active(page)], [true, true, "room-drawer-menu"]);
  await input.focus();
  await page.keyboard.press("Escape");
  await waitUntil("the filters to close", async () => !(await has(page, "conv-find-filters")), 5000);
  assert.deepEqual([await has(page, "conv-find"), await active(page), await input.inputValue()], [true, "conv-find-filter", "question"]);
  await input.focus();
  await page.keyboard.press("Escape");
  await page.getByTestId("conv-find").waitFor({ state: "detached" });
  assert.equal(await active(page), "room-drawer-search", "not the menu button");
  await openSearch(page);
  assert.equal(await input.inputValue(), "question", "the query is kept for this drawer (the browser's Escape did not clear it)");
  await page.keyboard.press("Escape");
  await page.getByTestId("conv-find").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.getByTestId("room-drawer").waitFor({ state: "detached" });
});

test("search menu (4): the reading mode is chosen in the menu, by pointer and by keys, and is kept", async () => {
  const { page } = await open(DESKTOP);
  const tools = page.locator('[data-testid^="conv-tools-"]').first();
  await tools.waitFor({ state: "attached" });
  assert.doesNotMatch(await tools.innerText(), /bash/, "Clean only counts");
  await page.getByTestId("room-drawer-menu").click();
  await page.getByTestId("room-drawer-menu-reading").click();
  assert.equal(await page.getByTestId("conv-mode-clean").getAttribute("aria-checked"), "true");
  await page.getByTestId("conv-mode-detailed").click();
  await waitUntil("the detailed tool line", async () => /bash/.test(await tools.innerText()), 5000);
  assert.deepEqual([await has(page, "room-drawer-menu-reading"), await active(page), await page.evaluate(() => localStorage.getItem("hw.readmode"))], [false, "room-drawer-menu", "detailed"]);
  // keys: the arrow opens the menu at its first entry, Right opens the group and goes in, Left comes back
  await page.keyboard.press("ArrowDown");
  await waitUntil("the focus on Reading mode", async () => (await active(page)) === "room-drawer-menu-reading", 5000);
  await page.keyboard.press("ArrowRight");
  await waitUntil("the focus on the first mode", async () => (await active(page)) === "conv-mode-clean", 5000);
  await page.keyboard.press("ArrowLeft");
  await waitUntil("the focus back on the row", async () => (await active(page)) === "room-drawer-menu-reading" && !(await has(page, "conv-mode-clean")), 5000);
  await page.keyboard.press("ArrowRight");
  await waitUntil("the focus on the first mode", async () => (await active(page)) === "conv-mode-clean", 5000);
  await page.keyboard.press("Enter");
  await waitUntil("the clean tool line", async () => !/bash/.test(await tools.innerText()), 5000);
  assert.equal(await active(page), "room-drawer-menu");
});

test("search menu (5): on a phone the toolbar and the menu have 44 px targets, the filters name a kept sender, and a low view (keyboard up) keeps room for the messages", async () => {
  const { page } = await open(PHONE);
  await openSearch(page);
  await page.getByTestId("conv-find-filter").click();
  const low = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".r-find button, .r-find input, .r-find select, .r-dh-acts button")]
    .flatMap((el) => { const r = el.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 ? [] : [`${el.dataset.testid} ${Math.round(r.width)}x${Math.round(r.height)}`]; }));
  assert.deepEqual(low, []);
  await page.getByTestId("conv-find-sender").selectOption("you");
  assert.equal(await page.getByTestId("conv-find-filter").getAttribute("aria-label"), "Filters, 1 active");
  await page.getByTestId("conv-jump").selectOption({ label: "Latest message" });
  assert.match(await page.getByTestId("conv-find-scope").innerText(), /messages are searched/);
  const wide = await page.getByTestId("room-drawer").evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(wide <= 0, `the drawer is ${wide} px too wide`);
  await page.setViewportSize({ width: 390, height: 380 });
  await page.getByTestId("conv-find-input").focus();
  await waitUntil("the foot to give way", async () => !(await page.locator(".r-dfoot").isVisible()), 5000);
  const body = await page.getByTestId("room-drawer-body").evaluate((el) => el.clientHeight);
  assert.ok(body > 60, `only ${body} px of messages`);
  const label = await labelHit(page);
  console.log("phone model label", JSON.stringify(label));
  assert.ok(label.high >= 44, `the label answers over ${label.high} px`);
  assert.deepEqual([label.beside, label.covered], [false, []]);
  await page.getByTestId("conv-find-close").click();
  await page.locator(".r-dfoot").waitFor({ state: "visible" });
});

/** The count as the reader sees it: [current, matches]. */
const count = async (page: Page): Promise<[number, number]> => {
  const m = /(\d+)\/(\d+)/.exec(await page.getByTestId("conv-find-count").innerText());
  return m === null ? [0, 0] : [Number(m[1]), Number(m[2])];
};
const reaches = (page: Page, at: number): Promise<unknown> => waitUntil(`match ${at}`, async () => (await count(page))[0] === at, 5000);

test("search menu (6): the step buttons and Shift+Enter, a press outside closes the menu only, and ten quick rounds leave one toolbar and no menu", async () => {
  const { page, problems } = await open(DESKTOP);
  await openSearch(page);
  await page.getByTestId("conv-find-input").fill("question");
  await page.getByTestId("conv-find-count").waitFor({ state: "visible" });
  const [newest] = await count(page);
  const hit = page.locator(".r-conv .is-hit");
  const first = await hit.innerText();
  await page.getByTestId("conv-find-prev").click();
  await reaches(page, newest - 1);
  assert.notEqual(await hit.innerText(), first, "the older match is marked");
  await page.getByTestId("conv-find-prev").click();
  await reaches(page, newest - 2);
  await page.getByTestId("conv-find-next").click();
  await reaches(page, newest - 1);
  await page.getByTestId("conv-find-input").press("Shift+Enter");
  await reaches(page, newest);
  assert.equal(await hit.innerText(), first);

  await page.getByTestId("room-drawer-menu").click();
  await page.getByTestId("room-drawer-menu-reading").waitFor({ state: "visible" });
  await page.locator("#r-drawer-title").click();
  await page.getByTestId("room-drawer-menu-reading").waitFor({ state: "detached" });
  assert.deepEqual([await has(page, "room-drawer"), await has(page, "conv-find"), await page.getByTestId("conv-find-input").inputValue()], [true, true, "question"]);

  await page.getByTestId("conv-find-close").click();
  for (let i = 0; i < 10; i++) {
    await page.getByTestId("room-drawer-search").click();
    await page.getByTestId("room-drawer-menu").click();
    await page.getByTestId("room-drawer-menu").click();
    await waitUntil(`the second press to close the menu (round ${i})`, async () => (await page.locator('[role="menu"]').count()) === 0, 5000);
    await page.getByTestId("room-drawer-search").click();
  }
  await page.getByTestId("room-drawer-search").click();
  await page.getByTestId("conv-find").waitFor({ state: "visible" });
  assert.deepEqual([await page.getByTestId("conv-find").count(), await page.locator('[role="menu"]').count(), await has(page, "room-drawer")], [1, 0, true]);
  assert.deepEqual([problems.pageErrors, problems.csp], [[], []]);
});

test("search menu (7): with older messages the scope says so, and Load earlier keeps the query and the place and finds more", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.history.pane);
  await waitConversation(page, 10);
  await openSearch(page);
  const input = page.getByTestId("conv-find-input");
  await input.fill("question");
  await page.getByTestId("conv-find-count").waitFor({ state: "visible" });
  const [newest, matches] = await count(page);
  await input.press("Enter");
  await input.press("Enter");
  await reaches(page, newest - 2);
  const scope = page.getByTestId("conv-find-scope");
  const loaded = Number(/Only the (\d+) loaded messages are searched\./.exec(await scope.innerText())?.[1]);
  assert.ok(loaded > 0, await scope.innerText());
  // against the scroller, not the window: the scope line loses its button here, so the scroller itself grows upward
  const place = (): Promise<{ text: string; top: number }> => page.locator(".r-conv .is-hit").evaluate((row) => ({ text: row.textContent!.slice(0, 40), top: row.getBoundingClientRect().top - row.closest(".r-body")!.getBoundingClientRect().top }));
  const before = await place();
  await page.getByTestId("conv-find-older").click();
  await waitUntil("the whole conversation", async () => /All \d+ messages are searched\./.test(await scope.innerText()), 20_000);
  const all = Number(/All (\d+)/.exec(await scope.innerText())![1]);
  assert.ok(all > loaded, `${all} searched, ${loaded} before`);
  const [at, total] = await count(page);
  assert.ok(total > matches, `${total} matches, ${matches} before`);
  assert.equal(total - at, matches - (newest - 2), "the same match is current: two older than the newest");
  assert.equal(await input.inputValue(), "question");
  const after = await place();
  assert.equal(after.text, before.text);
  assert.ok(Math.abs(after.top - before.top) < 2, `the match moved ${(after.top - before.top).toFixed(1)} px`);
});

test("search menu (8): a low window wider than a phone (740x360) keeps the message box, its status line and a readable conversation", async () => {
  const { page } = await open({ width: 740, height: 360 });
  const boxes = (ids: string[]) => page.evaluate((sels) => sels.map((sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return r === undefined || r.height === 0 ? `${sel} is not shown` : r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth ? "" : `${sel} leaves the viewport: ${r.top}-${r.bottom}`;
  }).filter((s) => s !== ""), ids);
  const height = () => page.getByTestId("room-drawer-body").evaluate((el) => el.clientHeight);
  const scrollers = () => page.getByTestId("room-drawer").evaluate((d) => [...d.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.tagName !== "TEXTAREA").map((e) => e.className));
  const head = ['[data-testid="room-drawer-search"]', '[data-testid="room-drawer-menu"]', '[data-testid="room-drawer-close"]', '[data-testid="room-drawer-tab-conversation"]', '[data-testid="room-drawer-tab-activity"]'];

  assert.deepEqual(await boxes([...head, ".r-reply-text", ".r-composer", ".r-working"]), []);
  assert.ok((await height()) >= 100, `the conversation is ${await height()} px high`);
  assert.deepEqual(await scrollers(), ["r-body"]);
  await page.locator(".r-reply-text").fill("a draft to keep");
  await openSearch(page);
  await page.getByTestId("conv-find-input").fill("msg 005");
  assert.deepEqual(await boxes([...head, ".r-find", '[data-testid="conv-find-input"]']), []);
  assert.ok((await height()) >= 100, `searching, the conversation is ${await height()} px high`);
  assert.deepEqual(await scrollers(), ["r-body"]);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur()); // as a press in the list does: it must not move under the pointer
  assert.equal(await page.locator(".r-dfoot").isVisible(), false, "the message box stays away while the toolbar is open");
  await page.getByTestId("conv-find-close").click();
  await page.locator(".r-reply-text").waitFor({ state: "visible" });
  assert.equal(await page.locator(".r-reply-text").inputValue(), "a draft to keep");
  assert.deepEqual(await boxes([".r-reply-text", ".r-composer"]), []);
});

test("search menu (9): sideways with a recorded task and with a pending question the conversation and the box stay, the model label is a 44 px target, and Escape of the picker leaves a focus", async () => {
  const long = "claude-sonnet-5-5-extended-thinking-preview-with-a-very-long-name";
  const s = await team(h, fx, { leadState: "working", workerFile: (x) => laneFile(x, "backend", long) });
  writeState(s);
  plantQueue(h, s, [assignLine(s, "sw-task", "Take the wallet button of the checkout page to the new order flow", Date.now() - 600_000), askLine(s, "Which database should the release use? The migration is ready for both.", ["Use Postgres", "Use SQLite"], "sw-ask", Date.now())]);
  const { page } = await openDrawerPage(browser, h, { width: 740, height: 360 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }); // a real phone sideways: pointer: coarse
  const openCard = async (pane: string): Promise<void> => {
    await page.goto("about:blank"); // a fresh load: a hash change would leave the drawer open over the inert room
    await openRoom(page, h, s.s);
    await card(page, pane).locator(".r-card-name").click();
    await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".r-working").waitFor({ state: "attached", timeout: 30_000 });
    await page.getByTestId("room-drawer").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // it slides in: measure it at rest
  };
  const state = () => page.evaluate(() => {
    const d = document.querySelector(".r-drawer")!;
    const box = (sel: string) => d.querySelector(sel)?.getBoundingClientRect();
    const inside = [".r-reply-text", ".r-dask-opts"].every((sel) => { const r = box(sel); return r === undefined || (r.height > 0 && r.bottom <= innerHeight); });
    return { body: d.querySelector(".r-body")!.clientHeight, strip: box(".r-ds")?.height ?? 0, working: box(".r-working")?.height ?? 0, head: box(".r-dh")!.height, inside };
  });

  await openCard(s.worker.pane);
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
  await waitUntil("the recorded task", async () => (await page.getByTestId("room-drawer-strip").count()) === 1, 30_000);
  await waitUntil("the long model name", async () => (await page.getByTestId("room-drawer").getByTestId("card-model").innerText()).includes("sonnet-5-5-extend"), 30_000);
  const task = await state();
  console.log("task", JSON.stringify(task));
  assert.deepEqual([task.strip, task.inside], [0, true]);
  assert.ok(task.body >= 100 && task.working > 0, JSON.stringify(task));

  // the label: 44 px of it answer, the header is no higher and no header button is covered
  const hit = await labelHit(page);
  console.log("model label", JSON.stringify(hit));
  assert.ok(hit.high >= 44, `the label answers over ${hit.high} px`);
  assert.deepEqual([hit.beside, hit.covered], [false, []]);
  assert.equal(hit.head, task.head);

  await page.locator(".r-dh-mrow .ui-pop-btn").click();
  await page.getByTestId("drawer-model-panel").waitFor({ state: "visible", timeout: 10_000 });
  await page.keyboard.press("Escape");
  await page.getByTestId("drawer-model-panel").waitFor({ state: "detached" });
  assert.equal(await active(page), "room-drawer-tab-conversation");

  await openCard(s.lead.pane);
  await page.getByTestId("room-drawer-ask").waitFor({ state: "visible", timeout: 30_000 });
  const ask = await state();
  console.log("question", JSON.stringify(ask));
  assert.deepEqual([ask.strip, ask.working, ask.inside], [0, 0, true]);
  assert.ok(ask.body >= 40, JSON.stringify(ask));

  // a phone, keyboard up, a known provider: the label is its mark alone, and its target stays on it
  await page.setViewportSize({ width: 390, height: 380 });
  await openCard(s.worker.pane);
  await waitUntil("the provider mark alone", async () => !(await page.locator(".r-dh-mrow .r-mdl-nm").isVisible()) && (await page.locator(".r-dh-mdl .ui-mark:not(.ui-mark-letter)").count()) === 1, 30_000);
  const phone = await labelHit(page);
  console.log("phone model label, known provider", JSON.stringify(phone));
  assert.ok(phone.high >= 44, `the label answers over ${phone.high} px`);
  assert.deepEqual([phone.beside, phone.covered], [false, []]);
});
