// E2E of the BEHAVIOUR of the agent drawer [lc74 T4b]: the behaviour cases of the design (part 5 C).
// The drawer is still being built (T1 the shell, then T5 the conversation, T8 the header, T9a the foot, T9b the phone): most cases are RED today and each one
// fails with a message that NAMES what is missing (never with a timeout in the dark).
// The fixture (tests/e2e/drawerfixture.ts): our own browser, the pages, the planted agents with their conversations (tests/e2e/convlines.ts) and the helpers of the drawer.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Browser, Locator, Page } from "playwright-core";
import { rawClient, sleep, startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { asstLine } from "./convlines.ts";
import { openTechnicalDetails } from "./drawertabs.ts";
import { askLine, assignLine, card, doneLine, laneFile, openRoom, plantQueue, team, writeState } from "./roomteamfixture.ts";
import {
  appendConversation,
  bodyMax,
  bodyScrollTo,
  bodyTop,
  bubbleTexts,
  closePages,
  drawerTeam,
  expand,
  firstVisibleRow,
  marker,
  offsetOfText,
  openDrawer,
  openDrawerPage,
  promptFrames,
  startDrawerBrowser,
  switchTab,
  waitConversation,
  type DrawerTeam,
  type DrawerViewport,
} from "./drawerfixture.ts";

let h: Harness;
let fx: PiFixture;
let browser: Browser;
let t: DrawerTeam;
/** the team with the pending asks: the IDLE lead (the lead of the feed) and a worker that finished its task */
let askTeam1: Awaited<ReturnType<typeof team>>;

const DESKTOP: DrawerViewport = { width: 1440, height: 900 };
const PHONE: DrawerViewport = { width: 390, height: 844 };

before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  browser = await startDrawerBrowser();
  t = await drawerTeam(h, fx);
  // ONE team for the asks and the done handoff: two teams would write the SAME session file (the fixture's name) and the last one would win
  askTeam1 = await team(h, fx, { leadState: "idle", workerState: "done", workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  writeState(askTeam1);
  plantQueue(h, askTeam1, [assignLine(askTeam1, "dr-done", "Write the report", Date.now() - 600_000), doneLine(askTeam1, "dr-done", "The report is in the repo", Date.now() - 120_000), askLine(askTeam1, "Which database should the release use?", ["Use Postgres", "Use SQLite"], "p5-db", Date.now())]);
});
after(async () => {
  await browser?.close().catch(() => {});
  await h?.stop();
});
afterEach(async () => {
  await closePages();
});

// ---- the helpers of the cases ------------------------------------------------------------------------------------------------

/** Waits for the element and fails with a message that names what is missing. */
const needIt = async (page: Page, testId: string, what: string, timeout = 8000): Promise<Locator> => {
  const l = page.getByTestId(testId);
  try {
    await l.waitFor({ state: "visible", timeout });
  } catch {
    throw new Error(`${what} (data-testid="${testId}") is missing`);
  }
  return l;
};

/** Waits for the FIRST element and fails with a message that names what is missing (for the ids that come more than once). */
const needOne = async (page: Page, testId: string, what: string, timeout = 8000): Promise<Locator> => {
  const l = page.getByTestId(testId).first();
  try {
    await l.waitFor({ state: "visible", timeout });
  } catch {
    throw new Error(`${what} (data-testid="${testId}") is missing`);
  }
  return l;
};

/** A bubble with the marker of the message. */
const bubbleWith = (page: Page, m: string): Locator => page.locator('[data-testid^="conv-bubble-"]', { hasText: m });

/** Waits until the message with the marker is on the page. */
const waitMessage = async (page: Page, m: string): Promise<void> => {
  await waitUntil(`the message "${m}"`, async () => (await bubbleWith(page, m).count()) > 0, 20_000);
};

/** The markers of the conversation, in the order of the page. */
const markersOf = async (page: Page): Promise<string[]> => (await bubbleTexts(page)).map((t) => /msg \d{4}/.exec(t)?.[0] ?? "").filter((m) => m !== "");

/** The quick replies: behind the button of the new drawer, directly on the foot of the old one. */const firstQuickReply = async (page: Page): Promise<{ item: Locator; text: string }> => {
  const open = page.getByTestId("room-drawer-quick-open");
  if ((await open.count()) > 0) {
    await open.first().click();
    const item = page.getByTestId("room-drawer-quick").first();
    await item.waitFor({ state: "visible", timeout: 8000 });
    return { item, text: (await item.innerText()).trim() };
  }
  const item = page.getByTestId("room-drawer-quick").first();
  await item.waitFor({ state: "visible", timeout: 8000 });
  return { item, text: (await item.innerText()).trim() };
};

/** The wide drawer: the button that widens it (it must be there, else the case names what is missing). */
const expandWide = async (page: Page): Promise<void> => {
  await needIt(page, "room-drawer-expand", "the button that widens the drawer", 8000);
  await expand(page);
};

/** The drawer of the lead of an ask team, open on the Conversation (the name of the card: its centre can be the task block, and a click there opens the Overview). */
const openAskDrawer = async (page: Page, team: typeof askTeam1): Promise<void> => {
  await openRoom(page, h, team.s);
  const c = card(page, team.lead.pane);
  await c.waitFor({ state: "visible", timeout: 30_000 });
  await c.locator(".r-card-name").click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 8000 }).catch(() => {
    throw new Error("the drawer of the agent (data-testid=\"room-drawer\") did not open");
  });
};

// ---- 1: a new message at the bottom --------------------------------------------------------------------------------------------

test("drawer behaviour (1): at the bottom a new message keeps the bottom and shows no pill", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await waitConversation(page, 10);
  await bodyScrollTo(page, await bodyMax(page)); // at the bottom
  appendConversation(t.longFile, asstLine(`${marker(100)} appended at the bottom`, Date.now()));
  await waitMessage(page, marker(100));
  await sleep(300); // the client has read the new entry
  const max = await bodyMax(page);
  assert.ok((await bodyTop(page)) >= max - 2, `the body is no longer at the bottom (${await bodyTop(page)} of ${max})`);
  assert.equal(await page.getByTestId("conv-new").count(), 0, "a pill is shown at the bottom");
});

// ---- 2: new messages while the reader is scrolled up -------------------------------------------------------------------------

test("drawer behaviour (2): scrolled up, three new messages move the first visible row by less than 2 px, the pill says 3 and it jumps to the bottom", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await waitConversation(page, 10);
  await bodyScrollTo(page, Math.floor((await bodyMax(page)) / 2)); // scrolled up
  const before = await firstVisibleRow(page);
  assert.ok(before !== null, "there is a visible row");
  appendConversation(t.longFile, [marker(110), marker(111), marker(112)].map((m, i) => asstLine(`${m} appended while scrolled up`, Date.now() + i)).join(""));
  await waitMessage(page, marker(112));
  await sleep(300);
  const after = await firstVisibleRow(page);
  assert.ok(after !== null, "there is a visible row");
  assert.ok(Math.abs(after.offset - before.offset) < 2, `the first visible row moved ${(after.offset - before.offset).toFixed(1)} px (it must stay under 2 px)`);
  const pill = await needIt(page, "conv-new", "the pill of the new messages", 8000);
  assert.match((await pill.innerText()).trim(), /3/, `the pill does not say 3: ${JSON.stringify(await pill.innerText())}`);
  await pill.click();
  await waitUntil("the body at the bottom", async () => (await bodyTop(page)) >= (await bodyMax(page)) - 2, 5000);
});

// ---- 3: the window slides -----------------------------------------------------------------------------------------------------

test("drawer behaviour (3): scrolled up in a full window, three new messages move the first visible row by less than 2 px and an opened tool group stays open", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await waitConversation(page, 10);
  const tools = page.locator('[data-testid^="conv-tools-"]').first();
  await tools.waitFor({ state: "visible", timeout: 20_000 });
  await tools.click();
  await waitUntil("the tool group to be open", async () => (await tools.getAttribute("aria-expanded")) === "true", 5000);
  await bodyScrollTo(page, Math.floor((await bodyMax(page)) / 2)); // scrolled up
  const before = await firstVisibleRow(page);
  assert.ok(before !== null, "there is a visible row");
  appendConversation(t.longFile, [marker(120), marker(121), marker(122)].map((m, i) => asstLine(`${m} appended in a full window`, Date.now() + i)).join(""));
  await waitMessage(page, marker(122));
  await sleep(300);
  const after = await firstVisibleRow(page);
  assert.ok(after !== null, "there is a visible row");
  assert.ok(Math.abs(after.offset - before.offset) < 2, `the first visible row moved ${(after.offset - before.offset).toFixed(1)} px (it must stay under 2 px)`);
  const pill = await needIt(page, "conv-new", "the pill of the new messages", 8000);
  assert.match((await pill.innerText()).trim(), /3/, `the pill does not say 3: ${JSON.stringify(await pill.innerText())}`);
  assert.equal(await page.locator('[data-testid^="conv-tools-"]').first().getAttribute("aria-expanded"), "true", "the opened tool group closed when the window slid");
});

// ---- 4: the older messages -----------------------------------------------------------------------------------------------------

test("drawer behaviour (4): 'Load earlier' keeps the first visible row, and no message is lost or doubled across the seam", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.history.pane);
  await waitConversation(page, 10);
  await bodyScrollTo(page, 0); // at the top
  const before = await firstVisibleRow(page);
  assert.ok(before !== null, "there is a visible row");
  // the row that is first visible BEFORE the prepend: after the prepend the first visible row is an OLDER message, so the same message must be measured
  const m = /msg \d{4}/.exec(before.text)?.[0];
  assert.ok(m !== undefined, `the first visible row carries no marker: ${JSON.stringify(before.text.slice(0, 80))}`);
  const button = await needIt(page, "conv-older", "the button 'Load earlier messages'", 8000);
  await button.click();
  await waitUntil("the older messages", async () => (await bubbleTexts(page)).length > 60, 20_000);
  await sleep(300);
  const after = await offsetOfText(page, m);
  assert.ok(after !== null, `the message ${m} is gone after the older messages were loaded`);
  assert.ok(Math.abs(after - before.offset) < 2, `the message ${m} moved ${(after - before.offset).toFixed(1)} px (it must stay under 2 px)`);
  const seen = await markersOf(page);
  assert.equal(new Set(seen).size, seen.length, `a message is doubled: ${seen.length} rows, ${new Set(seen).size} different`);
  const expected = Array.from({ length: 120 }, (_, i) => marker(i));
  assert.deepEqual(seen, expected, "the messages across the seam are not the ones of the file");
});

// ---- 5: the reading position per tab --------------------------------------------------------------------------------------------

test("drawer behaviour (5): the reading position survives the tab switches, the wide drawer and the restore", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await waitConversation(page, 10);
  await bodyScrollTo(page, Math.floor((await bodyMax(page)) / 2));
  const before = await firstVisibleRow(page);
  const top = await bodyTop(page);
  assert.ok(before !== null, "there is a visible row");
  for (const tab of ["overview", "activity", "conversation"]) {
    await switchTab(page, tab);
  }
  const after = await firstVisibleRow(page);
  assert.ok(after !== null, "there is a visible row");
  assert.ok(Math.abs(after.offset - before.offset) < 2, `the first visible row moved ${(after.offset - before.offset).toFixed(1)} px over the tab switches (it must stay under 2 px)`);
  assert.ok(Math.abs((await bodyTop(page)) - top) < 2, `the body is at ${await bodyTop(page)} instead of ${top} after the tab switches`);
  // the wide drawer and the restore
  await expandWide(page);
  await bodyScrollTo(page, Math.floor((await bodyMax(page)) / 2));
  const wide = await firstVisibleRow(page);
  assert.ok(wide !== null, "there is a visible row");
  for (const tab of ["overview", "conversation"]) await switchTab(page, tab);
  const back = await firstVisibleRow(page);
  assert.ok(back !== null, "there is a visible row");
  assert.ok(Math.abs(back.offset - wide.offset) < 2, `the first visible row moved ${(back.offset - wide.offset).toFixed(1)} px in the wide drawer`);
});

// ---- 6: the drafts -------------------------------------------------------------------------------------------------------------

test("drawer behaviour (6): the draft survives the tab switch, the close and the reopen, and every agent has its own draft", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  const field = await needIt(page, "room-hero-reply", "the composer of the drawer", 20_000);
  await field.fill("my own draft");
  // a tab switch
  await switchTab(page, "overview");
  await switchTab(page, "conversation");
  assert.equal(await page.getByTestId("room-hero-reply").inputValue(), "my own draft", "the draft is lost over the tab switch");
  // close and reopen
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("room-drawer").waitFor({ state: "detached", timeout: 20_000 });
  await openDrawer(page, h, t, t.long.pane);
  assert.equal(await page.getByTestId("room-hero-reply").inputValue(), "my own draft", "the draft is lost after the drawer was closed and opened again");
  // another agent has its own draft
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("room-drawer").waitFor({ state: "detached", timeout: 20_000 });
  await openDrawer(page, h, t, t.report.pane);
  const other = await needIt(page, "room-hero-reply", "the composer of the drawer", 20_000);
  assert.equal(await other.inputValue(), "", "the draft of another agent is in this field");
  await other.fill("the other draft");
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("room-drawer").waitFor({ state: "detached", timeout: 20_000 });
  await openDrawer(page, h, t, t.long.pane);
  assert.equal(await page.getByTestId("room-hero-reply").inputValue(), "my own draft", "the draft of the first agent is not its own");
  // the wide drawer
  await expandWide(page);
  assert.equal(await page.getByTestId("room-hero-reply").inputValue(), "my own draft", "the draft is lost in the wide drawer");
});

// ---- 7: the quick replies ------------------------------------------------------------------------------------------------------

test("drawer behaviour (7): a quick reply only fills the field, the Send button sends exactly one prompt", async () => {
  const { page, log } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await needIt(page, "room-hero-reply", "the composer of the drawer", 20_000);
  const { item, text } = await firstQuickReply(page);
  const before = promptFrames(log).length;
  await item.click();
  await sleep(700);
  assert.equal(promptFrames(log).length, before, `choosing the quick reply "${text}" sent a prompt frame (it must only fill the field)`);
  const value = await page.getByTestId("room-hero-reply").inputValue();
  assert.ok(value.includes(text), `the quick reply "${text}" is not in the field (the field holds ${JSON.stringify(value)})`);
  await fx.pace();
  await page.getByTestId("room-hero-send").click();
  await waitUntil("the prompt frame", async () => promptFrames(log).length > before, 10_000);
  assert.equal(promptFrames(log).length, before + 1, `the Send button sent ${promptFrames(log).length - before} prompt frames (it must send exactly one)`);
});

// ---- 8: the Escape and the popover ----------------------------------------------------------------------------------------------

test("drawer behaviour (8): the Escape closes a popover first and leaves the drawer open", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  const menu = await needIt(page, "room-drawer-menu", "the menu of the header (the ⋯ button)", 8000);
  await menu.click();
  await page.getByTestId("room-drawer-menu-details").waitFor({ state: "visible", timeout: 8000 }).catch(() => {
    throw new Error("the menu of the header does not open (room-drawer-menu-details is missing)");
  });
  await page.keyboard.press("Escape");
  await waitUntil("the menu to close", async () => (await page.getByTestId("room-drawer-menu-details").count()) === 0, 5000);
  assert.equal(await page.getByTestId("room-drawer").count(), 1, "the Escape closed the drawer instead of the popover");
});

// ---- 9: the Escape and the drawer -----------------------------------------------------------------------------------------------

test("drawer behaviour (9): the Escape closes the drawer and the focus is back on the opener", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await page.keyboard.press("Escape");
  await page.getByTestId("room-drawer").waitFor({ state: "detached", timeout: 20_000 });
  const focus = await page.evaluate((p) => document.activeElement?.getAttribute("data-testid") ?? "", t.long.pane);
  assert.equal(focus, `room-card-${t.long.pane}`, `the focus is not on the card that opened the drawer (it is on ${JSON.stringify(focus)})`);
});

// ---- 10: the phone and the Back ------------------------------------------------------------------------------------------------

test("drawer behaviour (10): on the phone the Back closes the drawer and stays in the room, and the terminal and Back reopens the drawer", async () => {
  const { page } = await openDrawerPage(browser, h, PHONE);
  await openDrawer(page, h, t, t.long.pane);
  await page.goBack();
  await waitUntil("the drawer to close", async () => (await page.getByTestId("room-drawer").count()) === 0, 8000);
  assert.equal(await page.getByTestId("room-page").count(), 1, "the Back left the room");
  // the terminal and Back reopens the drawer
  await openDrawer(page, h, t, t.long.pane);
  await switchTab(page, "overview");
  await openTechnicalDetails(page);
  const link = await needIt(page, "room-drawer-terminal", "the link to the live terminal", 8000);
  await link.click();
  await waitUntil("the terminal", async () => page.url().includes("/t/"), 10_000);
  await page.goBack();
  await waitUntil("the drawer to open again", async () => (await page.getByTestId("room-drawer").count()) === 1, 8000);
  assert.equal(await page.getByTestId("room-drawer").count(), 1, "the Back did not reopen the drawer");
});

// ---- 11: the terminal from the Overview -----------------------------------------------------------------------------------------

test("drawer behaviour (11): the terminal of the Overview opens the pane read-only", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  await switchTab(page, "overview");
  await openTechnicalDetails(page);
  const link = await needIt(page, "room-drawer-terminal", "the link to the live terminal", 8000);
  await link.click();
  await waitUntil("the terminal", async () => page.url().includes("/t/"), 10_000);
  await page.locator('.main [data-testid="pane"][data-mode="observe"]').first().waitFor({ state: "visible", timeout: 20_000 });
});

// ---- 12: the terminal from the menu ---------------------------------------------------------------------------------------------

test("drawer behaviour (12): the terminal of the menu of the header opens the pane read-only", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  const menu = await needIt(page, "room-drawer-menu", "the menu of the header (the ⋯ button)", 8000);
  await menu.click();
  const item = await needIt(page, "room-drawer-menu-terminal", "the entry 'Open live terminal' of the menu", 8000);
  await item.click();
  await waitUntil("the terminal", async () => page.url().includes("/t/"), 10_000);
  await page.locator('.main [data-testid="pane"][data-mode="observe"]').first().waitFor({ state: "visible", timeout: 20_000 });
});

// ---- 13: an agent without a conversation -----------------------------------------------------------------------------------------

test("drawer behaviour (13): an agent without a conversation says so, and an agent with an empty one says that there is nothing yet", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.none.pane);
  await page.waitForSelector('[data-testid="conv-none"], [data-testid="conv-empty"]', { timeout: 20_000 });
  assert.equal(await page.locator('[data-testid^="conv-bubble-"]').count(), 0, "there are messages of an agent without a conversation");
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("room-drawer").waitFor({ state: "detached", timeout: 20_000 });
  await openDrawer(page, h, t, t.empty.pane);
  await page.waitForSelector('[data-testid="conv-none"], [data-testid="conv-empty"]', { timeout: 20_000 });
  assert.equal(await page.locator('[data-testid^="conv-bubble-"]').count(), 0, "there are messages of an agent with an empty conversation");
});

// ---- 14: no flash of the last message -------------------------------------------------------------------------------------------

test("drawer behaviour (14): the drawer does not flash the last message while the conversation loads", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  // a watcher: it remembers whether the fallback was EVER on the page
  await page.addInitScript(() => {
    const w = window as unknown as { __sawLast?: boolean };
    w.__sawLast = false;
    const obs = new MutationObserver(() => {
      if (document.querySelector('[data-testid="room-drawer-last"]') !== null) w.__sawLast = true;
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  });
  await openDrawer(page, h, t, t.long.pane);
  await waitConversation(page, 10);
  const saw = await page.evaluate(() => (window as unknown as { __sawLast?: boolean }).__sawLast === true);
  assert.equal(saw, false, "the last message was shown while the conversation was loading (the drawer jumps)");
});

// ---- 15: a pending ask in the drawer -------------------------------------------------------------------------------------------

test("drawer behaviour (15): a tap on an ask option sends exactly ONE prompt and the ask goes", async () => {
  const { page, log } = await openDrawerPage(browser, h, DESKTOP);
  await openAskDrawer(page, askTeam1);
  const ask = await needIt(page, "room-drawer-ask", "the pending ask in the drawer", 30_000);
  assert.match(await ask.innerText(), /Which database/, `the ask in the drawer is the planted one: ${JSON.stringify(await ask.innerText())}`);
  await sleep(700); // [lc74 fx6] the first 600 ms after the ask appears ignore a tap
  const before = promptFrames(log).length;
  const option = page.getByTestId("room-drawer-ask-option").first();
  assert.equal(await option.innerText(), "Use Postgres", "the first option of the ask");
  await option.click();
  await waitUntil("the prompt frame", async () => promptFrames(log).length > before, 10_000);
  await sleep(1000); // a second frame would come late
  assert.equal(promptFrames(log).length, before + 1, `the tap on the ask option sent ${promptFrames(log).length - before} prompt frames (it must send exactly one)`);
  assert.match(String(promptFrames(log).at(-1)?.text ?? ""), /Use Postgres/, `the answer that went: ${JSON.stringify(promptFrames(log).at(-1))}`);
  // the ask goes (the answer was confirmed, so the ask is hidden)
  await waitUntil("the ask to be gone", async () => (await page.getByTestId("room-drawer-ask").count()) === 0, 15_000);
});

// ---- 16: the Send button -------------------------------------------------------------------------------------------------------

test("drawer behaviour (16): the Send button says that the message went and the drawer stays open", async () => {
  const { page, log } = await openDrawerPage(browser, h, DESKTOP);
  await openDrawer(page, h, t, t.long.pane);
  const field = await needIt(page, "room-hero-reply", "the composer of the drawer", 20_000);
  await field.fill("a message for the agent");
  await fx.pace();
  const before = promptFrames(log).length;
  await page.getByTestId("room-hero-send").click();
  await waitUntil("the prompt frame", async () => promptFrames(log).length > before, 10_000);
  assert.equal(promptFrames(log).length, before + 1, `the Send button sent ${promptFrames(log).length - before} prompt frames (it must send exactly one)`);
  const status = await needIt(page, "reply-sent", "the status that the message went", 10_000);
  assert.match(await status.innerText(), /sent/i, `the status of the sent message: ${JSON.stringify(await status.innerText())}`);
  assert.equal(await page.getByTestId("room-drawer").count(), 1, "the drawer closed after the send");
});

// ---- 17: two pending asks and a double click ------------------------------------------------------------------------------------

test("drawer behaviour (17): with two pending asks a double click on an option sends exactly ONE prompt, closes only the answered question and the other stays", async () => {
  // a second ask, newer than the first: the drawer shows the newest one
  const now = Date.now();
  // fresh texts (new ids): test 15 already answered the ask planted in before() and its decision stays in the work log
  const otherLine = askLine(askTeam1, "Which cache should the release use?", ["Redis", "Files"], "p5-cache", now - 1000);
  const backupLine = askLine(askTeam1, "And the backup?", ["Yes", "No"], "p5-backup", now);
  const backupId = (JSON.parse(backupLine) as { id: string }).id;
  plantQueue(h, askTeam1, [assignLine(askTeam1, "dr-done", "Write the report", now - 600_000), doneLine(askTeam1, "dr-done", "The report is in the repo", now - 120_000), otherLine, backupLine]);
  const { page, log } = await openDrawerPage(browser, h, DESKTOP);
  await openAskDrawer(page, askTeam1);
  await needIt(page, "room-drawer-ask", "the pending ask in the drawer", 30_000);
  await needOne(page, "room-drawer-ask-option", "the options of the ask", 30_000);
  await sleep(700); // [lc74 fx6] the first 600 ms after the ask appears ignore a tap
  const before = promptFrames(log).length;
  const confirmed = log.received.filter((m) => m.t === "prompt.result").length;
  await page.getByTestId("room-drawer-ask-option").first().dblclick();
  await sleep(2000); // a second frame would come late
  assert.equal(promptFrames(log).length, before + 1, `the double click sent ${promptFrames(log).length - before} prompt frames (it must send exactly one)`);
  assert.equal(String(promptFrames(log).at(-1)?.text ?? ""), `Answer to p5-backup (${backupId}): Yes`, "the answer names the question it answers");
  await waitUntil("the confirmed prompt", () => log.received.filter((m) => m.t === "prompt.result").length > confirmed, 10_000);
  const c = await rawClient(h);
  try {
    c.send({ t: "queue.get", session: askTeam1.s.name });
    await waitUntil("the queue answer after the tap", () => c.msgs.some((m) => m.t === "queue"), 20_000);
    const q = c.msgs.filter((m) => m.t === "queue").at(-1) as { asks?: { task?: string }[] };
    assert.deepEqual((q.asks ?? []).map((a) => a.task), ["p5-cache"], "the server closed only the question that was answered");
  } finally {
    c.close();
  }
  // the OTHER ask is still waiting: the answer named only the one question
  const ask = await needIt(page, "room-drawer-ask", "the other pending ask in the drawer", 10_000);
  assert.match(await ask.innerText(), /cache/i, `the ask that is left is the other one: ${JSON.stringify(await ask.innerText())}`);
});

// ---- 18: the room with a done handoff -------------------------------------------------------------------------------------------

test("drawer behaviour (18): a room with a done handoff fits the window: the page does not scroll", async () => {
  const { page } = await openDrawerPage(browser, h, DESKTOP);
  await openRoom(page, h, askTeam1.s);
  // the room has the done handoff: the card of the worker that finished its task
  const el = card(page, askTeam1.worker.pane);
  await el.waitFor({ state: "visible", timeout: 30_000 });
  // [lc76] the finished worker is a roster tile without task text; the done handoff is loaded once its row is there
  await page.locator('li[data-testid^="room-collab-"]').first().waitFor({ state: "visible", timeout: 30_000 });
  // the room fits the window: the page behind does not scroll
  const box = await page.evaluate(() => ({ height: document.scrollingElement?.scrollHeight ?? 0, inner: window.innerHeight }));
  assert.ok(box.height <= box.inner, `the room scrolls with a done handoff: scrollHeight ${box.height} > innerHeight ${box.inner}`);
});

// ---- 19: the way back to the latest message -----------------------------------------------------------------------------------

test("drawer behaviour (19): at the top of the conversation the 'Latest' button shows and it brings the reader to the bottom", async () => {
  for (const vp of [DESKTOP, PHONE]) {
    const { page } = await openDrawerPage(browser, h, vp);
    await openDrawer(page, h, t, t.huge.pane);
    await waitConversation(page, 1);
    await bodyScrollTo(page, 0); // the top of the conversation
    const latest = await needOne(page, "conv-latest", "the way back to the latest message", 15_000);
    assert.match((await latest.innerText()).trim(), /Latest/, "the button says that it goes to the latest message");
    assert.ok((await bodyTop(page)) < (await bodyMax(page)), `the reader is away from the bottom (${await bodyTop(page)} of ${await bodyMax(page)})`);
    await latest.click();
    await waitUntil("the body to be at the bottom", async () => (await bodyTop(page)) >= (await bodyMax(page)) - 2, 10_000);
    await waitUntil("the button to be gone", async () => (await page.getByTestId("conv-latest").count()) === 0, 10_000);
  }
});
