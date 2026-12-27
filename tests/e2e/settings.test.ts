// E2E for the settings panel and the color palettes.
// The DOM contract: the entry data-testid="settings-open" (sidebar footer), the panel
// data-testid="settings-panel" (role=dialog, aria-modal, outside .shell; .shell is inert while it is open), data-testid="settings-close",
// data-testid="settings-status" ("" / "Saved" / an error) and the radio cards palette-auto|palette-light|palette-dark|palette-contrast, each with a
// preview element that carries its own data-palette.
//
// Rules of this file: only throwaway herdr sessions (the harness), and EVERY palette change is undone in a finally block: the harness
// config dir (and with it settings.json) is shared by the tests of one file, so the next test must start in dark.
//
// The palette assertions are SERVER facts only (the data-palette attribute, the theme-color meta count, the stored id): the colours of
// the frontend are still moving, so no pixel or colour is asserted here.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright-core";
import { PALETTE_IDS, type PaletteId } from "../../src/shared/settings.ts";
import {
  cspViolations, guardStreams, guardStreamsDroppable, openPage, openPane, openSettingsTab, ptySize, rawClient, screenText, sleep, startHarness, tabUrl,
  takeControl, trackWs, waitTabKnown, waitUntil, type Harness, type Throwaway, type WsLog,
} from "./harness.ts";
import { asstLine, userLine } from "./convlines.ts";
import { waitConversation } from "./drawerfixture.ts";
import { createPiFixture } from "./pifixture.ts";
import { card, openRoom } from "./roomteamfixture.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const DESKTOP = { width: 1100, height: 800 };
const PHONE = { width: 390, height: 800 };

/** A page with the websocket traffic and the socket count recorded (a reconnect opens a new socket). */
async function open(size = DESKTOP) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000); // a broken feature must fail fast, not after 30 s per selector
  const log = trackWs(p.page);
  let sockets = 0;
  p.page.on("websocket", () => { sockets++; });
  return { ...p, log, sockets: () => sockets };
}

const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const panel = (page: Page) => page.getByTestId("settings-panel");

/** The palette the page shows: the attribute the server rendered and the client keeps. */
const htmlPalette = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-palette"));
/** The theme-color metas of the page: how many and with which media (auto has two, one per scheme). */
const themeColor = (page: Page) => page.evaluate(() => {
  const metas = [...document.querySelectorAll('meta[name="theme-color"]')];
  return { count: metas.length, media: metas.map((m) => m.getAttribute("media")) };
});

/** The open terminal: its wrap and its rows are in the DOM (no colours: the frontend's colours are still moving). */
const terminalMounted = (page: Page) => page.evaluate(() => {
  const wrap = document.querySelector(".main .term-wrap");
  const rows = wrap?.querySelector(".xterm-rows");
  return { wrap: wrap !== null, rows: rows !== null, cells: rows?.querySelectorAll(".xterm-rows > div").length ?? 0 };
});

/** The palette the server stored on disk (settings.json next to config.json). */
const storedPalette = (): string | undefined => {
  const file = join(h.configDir, "settings.json");
  if (!existsSync(file)) return undefined;
  try { return (JSON.parse(readFileSync(file, "utf8")) as { palette?: string }).palette; } catch { return "corrupt"; }
};

const openSettings = async (page: Page, tab?: "look" | "alerts" | "quota" | "replies"): Promise<void> => {
  await page.getByTestId("settings-open").click();
  await panel(page).waitFor({ state: "visible" });
  if (tab !== undefined) await openSettingsTab(page, tab); // the panel opens on Look [lc46]
};
/** The focus moves into the panel (the entry button stays inside the inert .shell until the panel takes the focus). */
const waitFocusInPanel = (page: Page) => waitUntil("the focus to be in the panel", async () =>
  panel(page).evaluate((el) => el.contains(document.activeElement)), 10_000);
const closeSettings = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-close").click();
  await panel(page).waitFor({ state: "detached" });
};
/** Picks a palette in the panel and waits until the page shows it. */
const choosePalette = async (page: Page, id: PaletteId): Promise<void> => {
  await page.getByTestId(`palette-${id}`).click();
  await waitUntil(`the page to show the palette ${id}`, async () => (await htmlPalette(page)) === id, 15_000);
};
/** The status line of the panel says "Saved" once the server answered our own set. */
const waitSaved = (page: Page) => waitUntil('the status line to say "Saved"', async () =>
  (await page.getByTestId("settings-status").innerText().catch(() => "")).includes("Saved"), 15_000);

/** Waits until the websocket traffic is quiet: no new term.resize in two consecutive checks (the fill mode resizes with a debounce). */
const settleResizes = async (page: Page, log: WsLog): Promise<void> => {
  let last = sent(log, "term.resize").length;
  let quiet = 0;
  for (let i = 0; i < 40 && quiet < 2; i++) {
    await page.waitForTimeout(250);
    const now = sent(log, "term.resize").length;
    quiet = now === last ? quiet + 1 : 0;
    last = now;
  }
};

/** Waits until the real pty size of the pane stops moving (the fill mode resizes the real pane with a debounce). */
const settlePtySize = async (t: Throwaway, pane: string): Promise<{ rows: number; cols: number }> => {
  let last = ptySize(t, pane);
  let quiet = 0;
  for (let i = 0; i < 40 && quiet < 2; i++) {
    await sleep(250);
    const now = ptySize(t, pane);
    quiet = now.cols === last.cols && now.rows === last.rows ? quiet + 1 : 0;
    last = now;
  }
  return last;
};

/** Puts the shared config back into the DEFAULT (auto [lc63 T6]): the page if it is alive, the server over the websocket otherwise. */
const restoreDefault = async (page: Page | undefined): Promise<void> => {
  try {
    if (page) {
      if ((await panel(page).count()) === 0) await openSettings(page);
      await choosePalette(page, "auto");
    }
  } catch { /* the page is broken: the server-side reset below still applies */ }
  const c = await rawClient(h);
  try { c.send({ t: "settings.set", key: "palette", value: "auto" }); } finally { c.close(); }
  await waitUntil("the server to store auto", () => storedPalette() === "auto", 15_000).catch(() => { /* reported by its own test */ });
};

test("a: the panel opens over a controlled pane and nothing behind it is reached", async () => {
  const { page, log } = await open();
  try {
    await openPane(h, page);
    // a fresh config starts auto (the default [lc63 T6], no settings.json yet): TWO theme-color metas, one per scheme
    assert.equal(await htmlPalette(page), "auto", "a fresh config starts auto");
    assert.equal(storedPalette(), undefined, "a fresh config has no settings.json");
    const freshMeta = await themeColor(page);
    assert.equal(freshMeta.count, 2, "auto has two theme-color metas");
    assert.deepEqual(freshMeta.media.map((m) => (m ?? "").replace(/\s/g, "")), ["(prefers-color-scheme:light)", "(prefers-color-scheme:dark)"], "the two metas carry the two schemes");

    await takeControl(page);
    const size = await settlePtySize(h.session, h.session.pane); // the size must not move later either
    const inputs = sent(log, "term.input").length;
    const opens = sent(log, "term.open").length;
    const resizes = sent(log, "term.resize").length;
    const hash = await page.evaluate(() => location.hash);

    await openSettings(page);

    // a modal dialog outside the shell, with the shell inert behind it
    assert.equal(await panel(page).getAttribute("role"), "dialog", "the panel is a dialog");
    assert.equal(await panel(page).getAttribute("aria-modal"), "true", "the panel is modal");
    assert.equal(await panel(page).getAttribute("aria-label"), "Settings", "the panel is labelled");
    assert.equal(await panel(page).evaluate((el) => el.closest('[data-testid="shell"]') !== null), false, "the panel is not inside .shell");
    assert.equal(await page.locator('[data-testid="shell"]').evaluate((el) => el.hasAttribute("inert")), true, ".shell is inert while the panel is open");
    await waitFocusInPanel(page);
    const status = await page.getByTestId("settings-status").evaluate((el) => ({ text: el.textContent ?? "", display: getComputedStyle(el).display, height: el.getBoundingClientRect().height }));
    assert.equal(status.text, "", "the status line starts empty");
    assert.equal(status.display, "none", "an empty status line is not drawn [lc76 p2]");
    assert.equal(status.height, 0, "an empty status line takes no height [lc76 p2]");

    // the terminal keeps its mount, its lease and its size
    assert.equal(sent(log, "term.open").length, opens, "the terminal was not opened again");
    assert.equal(sent(log, "term.close").length, 0, "the terminal was not closed");
    assert.equal(sent(log, "term.resize").length, resizes, "no resize was sent");
    assert.equal(await page.locator('.main [data-testid="pane"][data-mode="control"]').count(), 1, "the pane keeps the control lease");

    // typing behind the panel sends nothing
    await page.keyboard.type("echo BEHIND");
    await page.keyboard.press("Enter");
    assert.equal(sent(log, "term.input").length, inputs, "no keystroke reached the pane");
    assert.ok(!(await screenText(page)).includes("BEHIND"), "the pane did not receive the text");

    // a click on the terminal behind the panel reaches nothing either
    const box = await page.locator(".main .term-wrap").first().boundingBox();
    assert.ok(box !== null, "the terminal is on screen");
    await page.mouse.click(box!.x + 8, box!.y + 8);
    assert.equal(sent(log, "term.input").length, inputs, "the click behind the panel sent nothing");
    assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-testid="shell"]') !== null), false, "the focus stayed out of the inert shell");

    // "z" does not zoom the pane behind the panel
    await page.keyboard.press("z");
    assert.equal(await page.evaluate(() => location.hash), hash, "z did not zoom the pane");

    // the real pty of the pane did not move
    assert.deepEqual(ptySize(h.session, h.session.pane), size, "the pane was not resized");
  } finally {
    await restoreDefault(page);
  }
});

test("b: a palette changes the page, the status bar and the radio group, without a resize or a reconnect", async () => {
  const { page, log, sockets } = await open();
  try {
    // the fill mode off: with it on, the app resizes the real pane to the stage and its own resizes would blur "no resize"
    await openPane(h, page, { fill: "off" });
    await takeControl(page); // in control mode the app tells the server the terminal size: a resize would show up in the log
    await settleResizes(page, log);
    const before = await terminalMounted(page);
    const opens = sent(log, "term.open").length;
    const resizes = sent(log, "term.resize").length;
    const socketsBefore = sockets();

    for (const id of ["light", "contrast"] as const) {
      await openSettings(page);
      await choosePalette(page, id);

      // the page itself
      assert.equal(await htmlPalette(page), id, `the page shows ${id}`);
      const meta = await themeColor(page);
      assert.equal(meta.count, 1, "the page has exactly one theme-color meta");
      assert.deepEqual(meta.media, [null], "the single meta has no media query");

      // the radio group: the picker shows the four palettes
      assert.equal(await page.getByTestId("palette-auto").count(), 1, "the picker has the auto palette");
      for (const other of PALETTE_IDS.filter((o) => o !== id)) {
        assert.equal(await page.getByTestId(`palette-${other}`).getAttribute("aria-checked"), "false", `${other} is not checked`);
      }
      assert.equal(await page.getByTestId(`palette-${id}`).getAttribute("aria-checked"), "true", `${id} is checked`);
      // the card carries a preview of its own palette
      assert.equal(await page.getByTestId(`palette-${id}`).locator("[data-palette]").first().getAttribute("data-palette"), id, "the card previews its palette");

      // the open terminal stayed open, without a resize and without a new socket
      assert.deepEqual(await terminalMounted(page), before, "the terminal is still mounted");
      assert.equal(sent(log, "term.open").length, opens, "the terminal was not opened again");
      assert.equal(sent(log, "term.resize").length, resizes, "no resize was sent");
      assert.equal(sockets(), socketsBefore, "the websocket did not reconnect");

      // the server confirmed the change
      await waitSaved(page);
      await closeSettings(page);
    }

    // auto: TWO theme-color metas, one per scheme
    await openSettings(page);
    await choosePalette(page, "auto");
    assert.equal(await htmlPalette(page), "auto", "the page shows auto");
    const autoMeta = await themeColor(page);
    assert.equal(autoMeta.count, 2, "auto has two theme-color metas");
    assert.deepEqual(autoMeta.media.map((m) => (m ?? "").replace(/\s/g, "")), ["(prefers-color-scheme:light)", "(prefers-color-scheme:dark)"], "the two metas carry the two schemes");
    assert.deepEqual(await cspViolations(page), [], "the palettes need no inline style");
  } finally {
    await restoreDefault(page);
  }
});

test("c: the palette survives a reload and is in the served page (no flash)", async () => {
  const { page } = await open();
  try {
    await h.openWorkspace(page);
    await openSettings(page);
    await choosePalette(page, "light");
    await waitSaved(page);
    // the server kept it
    await waitUntil("settings.json to hold light", () => storedPalette() === "light", 15_000);

    // the served page carries it: the first bytes, not a later fetch
    const root = await (await fetch(`${h.url}/`)).text();
    assert.match(root, /<html[^>]*data-palette="light"/, "GET / carries the saved palette");
    const unknown = await (await fetch(`${h.url}/some-unknown-path`)).text();
    assert.match(unknown, /<html[^>]*data-palette="light"/, "an unknown path carries the saved palette");
    assert.equal((root.match(/<meta name="theme-color"/g) ?? []).length, 1, "the served page has exactly one theme-color meta");

    // a reload keeps the palette and starts with the panel closed
    await page.reload();
    await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    assert.equal(await htmlPalette(page), "light", "the reload keeps the palette");
    assert.equal(await page.getByTestId("settings-panel").count(), 0, "the panel is closed after a reload");

    // auto: the served page carries TWO theme-color metas, one per scheme
    await openSettings(page);
    await choosePalette(page, "auto");
    await waitSaved(page);
    const autoRoot = await (await fetch(`${h.url}/`)).text();
    assert.match(autoRoot, /<html[^>]*data-palette="auto"/, "GET / carries the auto palette");
    assert.equal((autoRoot.match(/<meta name="theme-color"/g) ?? []).length, 2, "the served page has two theme-color metas for auto");
    assert.equal((autoRoot.match(/prefers-color-scheme: light/g) ?? []).length, 1, "the light meta is there");
    assert.equal((autoRoot.match(/prefers-color-scheme: dark/g) ?? []).length, 1, "the dark meta is there");
  } finally {
    await restoreDefault(page);
  }
});

test("c2: the alert delay (Notifications > Wait before alerting) persists across a reload and a second page follows it live", async () => {
  const stored = (): string | undefined => {
    try { return (JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) as { alertDelay?: string }).alertDelay; } catch { return undefined; }
  };
  const checked = (page: Page, id: string) => page.getByTestId(`delay-${id}`).getAttribute("aria-checked");
  const a = await open();
  const b = await open();
  try {
    await h.openWorkspace(a.page);
    await h.openWorkspace(b.page);
    await openSettings(a.page, "alerts");
    await openSettings(b.page, "alerts");
    assert.equal(await checked(a.page, "2"), "true", "the default is 2 min");
    await a.page.getByTestId("delay-5").click();
    await waitSaved(a.page);
    await waitUntil("settings.json to hold 5", () => stored() === "5", 15_000);
    assert.equal(await checked(a.page, "5"), "true");
    await waitUntil("the second page to show 5 min", async () => (await checked(b.page, "5")) === "true", 15_000);
    assert.equal(await checked(b.page, "2"), "false");
    assert.equal(sent(b.log, "settings.set").length, 0, "the second page only followed");

    // keyboard: ArrowRight selects the next chip and saves it
    await a.page.getByTestId("delay-5").focus();
    await a.page.keyboard.press("ArrowRight");
    await waitUntil("10 min to be chosen", async () => (await checked(a.page, "10")) === "true", 15_000);
    await waitUntil("settings.json to hold 10", () => stored() === "10", 15_000);
    await a.page.getByTestId("delay-5").click();
    await waitUntil("settings.json to hold 5 again", () => stored() === "5", 15_000);

    // a reload keeps it
    await a.page.reload();
    await a.page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    await openSettings(a.page, "alerts");
    await waitUntil("the reloaded page to show 5 min", async () => (await checked(a.page, "5")) === "true", 15_000);
    assert.deepEqual(await cspViolations(a.page), [], "the row needs no inline style");
  } finally {
    const c = await rawClient(h);
    try { c.send({ t: "settings.set", key: "alertDelay", value: "2" }); } finally { c.close(); }
    await waitUntil("the server to store 2", () => stored() === "2", 15_000).catch(() => { /* reported by its own assertions */ });
  }
});

test("d: Esc and Back close the panel, a redirect closes it, and the route never changes", async () => {
  const { page } = await open();
  try {
    await h.openWorkspace(page);
    // the app redirects the entry route to the focused tab: wait for the route to settle before watching it
    await waitUntil("the route to settle", async () => (await page.evaluate(() => location.hash)).startsWith("#/s/"), 20_000);
    const hash = await page.evaluate(() => location.hash);

    // Esc closes the panel
    await openSettings(page);
    await waitFocusInPanel(page);
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => location.hash), hash, "Esc did not change the route");

    // the browser back closes it too
    await openSettings(page);
    await page.goBack();
    await panel(page).waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => location.hash), hash, "Back did not change the route");

    // a navigation while the panel is open closes it
    await openSettings(page);
    await page.evaluate((s) => { location.hash = `#/s/${s}`; }, h.session.name);
    await panel(page).waitFor({ state: "detached" });

    // a vanishing tab closes it too: the app redirects when the tab of the route is gone
    const f = await h.session.splitFixture();
    await waitTabKnown(h, h.session.name, f.tab);
    await page.goto(tabUrl(h, h.session, f.tab));
    await page.getByTestId("cell").first().waitFor({ timeout: 20_000 });
    await openSettings(page);
    h.session.herdr("tab", "close", f.tab);
    await panel(page).waitFor({ state: "detached" });

    // a reload with the panel open leaves one extra history entry with the same URL (without the marker): the panel is
    // closed after the reload and that Back press is a no-op - the app stays where it was (known limitation)
    await openSettings(page);
    await page.reload();
    await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    assert.equal(await page.getByTestId("settings-panel").count(), 0, "the panel is closed after the reload");
    const after = await page.evaluate(() => location.hash);
    await page.goBack();
    // the app settles again (the Back is a same-URL entry: a no-op)
    await waitUntil("the app to settle after Back", async () =>
      (await page.getByTestId("settings-panel").count()) === 0 && (await page.getByTestId("session-row").count()) > 0, 10_000);
    assert.equal(await page.evaluate(() => location.hash), after, "Back did not leave the app");
    assert.ok(await page.getByTestId("session-row").count() > 0, "the app is still there after Back");
  } finally {
    await restoreDefault(page);
  }
});

test("e: a second device follows the change live, also after a reconnect", async () => {
  const a = await open();
  // the second device gets its own context with a droppable socket (the browser's offline mode does not close an open websocket)
  const ctxB = await h.browser.newContext({ viewport: DESKTOP, storageState: await h.storageState() });
  contexts.push(ctxB);
  const guard = await guardStreamsDroppable(ctxB);
  const b = await ctxB.newPage();
  b.setDefaultTimeout(15_000);
  try {
    await h.openWorkspace(a.page);
    await h.openWorkspace(b);

    // the change reaches the other device over the websocket
    await openSettings(a.page);
    await choosePalette(a.page, "light");
    await waitUntil("the second device to follow", async () => (await htmlPalette(b)) === "light", 15_000);

    // its socket drops and comes back
    guard.drop();
    await waitUntil("the second device to notice the drop", async () =>
      (await b.getByText("Disconnected").count()) > 0, 20_000);
    await waitUntil("the second device to reconnect", async () =>
      (await b.getByText("Disconnected").count()) === 0, 30_000);

    // and the next change still arrives (the subscription is replayed after a reconnect)
    await choosePalette(a.page, "contrast");
    await waitUntil("the reconnected device to follow", async () => (await htmlPalette(b)) === "contrast", 20_000);
  } finally {
    await restoreDefault(a.page);
  }
});

test("f: on a phone the entry is in the More sheet, the sheet is full screen and the focus returns", async () => {
  const ctx = await h.browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, storageState: await h.storageState() });
  contexts.push(ctx);
  await guardStreams(ctx); // the app lists the real sessions of the host: never open a stream to one of them
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  try {
    await page.goto(`${h.url}/#/`); // a touch viewport: the sidebar is a drawer
    await page.getByTestId("drawer-toggle").waitFor({ timeout: 20_000 });
    assert.equal(await page.getByTestId("settings-open").isVisible(), false, "the sidebar's entry is hidden on a phone");

    assert.equal(await page.getByTestId("more-settings").count(), 0, "More starts closed");
    await page.getByTestId("drawer-toggle").click();
    await page.getByTestId("more-settings").click();
    await panel(page).waitFor({ state: "visible" });

    // the sheet covers the screen
    const box = await panel(page).boundingBox();
    assert.ok(box !== null, "the panel is on screen");
    assert.ok(box!.width >= PHONE.width - 2 && box!.height >= PHONE.height - 2, `the sheet is not full screen (${box!.width}x${box!.height})`);

    // the cards are big enough for a finger
    const card = await page.getByTestId("palette-light").boundingBox();
    assert.ok(card !== null, "the card is on screen");
    assert.ok(card!.height >= 44, `the radio card is ${card!.height}px tall`);

    // closing gives the focus back to the drawer toggle
    await page.getByTestId("settings-close").click();
    await panel(page).waitFor({ state: "detached" });
    await waitUntil("the focus to return to the drawer toggle", async () =>
      (await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "drawer-toggle", 10_000);
  } finally {
    await ctx.close().catch(() => {});
  }
});

test("g: the panel works with the keyboard and stores nothing in the browser", async () => {
  const { page } = await open();
  try {
    await h.openWorkspace(page);
    await openSettings(page);

    // the arrow keys move AND select
    await page.getByTestId("palette-dark").click(); // focus the selected card
    await page.keyboard.press("ArrowRight");
    await waitUntil("the arrow key to select contrast", async () => (await htmlPalette(page)) === "contrast", 15_000);
    assert.equal(await page.getByTestId("palette-contrast").getAttribute("aria-checked"), "true", "contrast is checked");

    // Enter and Space keep the selection (they select the focused card)
    await page.keyboard.press("Enter");
    await waitSaved(page);
    assert.equal(await htmlPalette(page), "contrast", "Enter kept the selection");
    await page.keyboard.press("ArrowRight");
    await waitUntil("the arrow key to wrap to auto", async () => (await htmlPalette(page)) === "auto", 15_000);
    await page.keyboard.press(" ");
    await waitSaved(page);
    assert.equal(await htmlPalette(page), "auto", "Space kept the selection");

    // nothing new is stored in the browser
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => !["hw.sidebar", "hw.uitext", "hw.termtext"].includes(k))), [], "no new localStorage key");
  } finally {
    await restoreDefault(page);
  }
});

test("i: Robot animation and Long messages survive a reload, and Alerts shows What happens next", async () => {
  const { page } = await open();
  await h.openWorkspace(page);
  await openSettings(page);
  const checked = (id: string) => page.getByTestId(id).getAttribute("aria-checked");
  assert.equal(await checked("pref-anim-full"), "true", "Robot animation starts Full");
  assert.equal(await checked("pref-long-folded"), "true", "Long messages starts Folded");
  await page.getByTestId("pref-anim-calm").click();
  await page.getByTestId("pref-long-open").click();
  await waitUntil("both preferences to be chosen", async () => (await checked("pref-anim-calm")) === "true" && (await checked("pref-long-open")) === "true", 10_000);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.anim), "calm", "the chosen animation level is applied");
  const stored = await page.evaluate(() => ({ anim: localStorage.getItem("hw.anim"), long: localStorage.getItem("hw.longmessages") }));
  assert.deepEqual(stored, { anim: "calm", long: "open" }, "the choices are stored on this device");

  await page.reload();
  await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
  await openSettings(page);
  assert.equal(await checked("pref-anim-calm"), "true", "Robot animation is still Calm after the reload");
  assert.equal(await checked("pref-anim-full"), "false", "Full is not checked after the reload");
  assert.equal(await checked("pref-long-open"), "true", "Long messages is still Expanded after the reload");
  assert.equal(await checked("pref-long-folded"), "false", "Folded is not checked after the reload");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.anim), "calm", "the reloaded page applies the stored animation level");

  await openSettingsTab(page, "alerts");
  const preview = page.getByTestId("alert-preview");
  await preview.waitFor({ state: "visible" });
  assert.equal(await page.locator(".settings-row-title", { hasText: "What happens next" }).isVisible(), true, "the What happens next row is shown");
  const lines = await preview.locator(".alert-preview li").allInnerTexts();
  assert.equal(lines.length, 2, `two preview lines: ${JSON.stringify(lines)}`);
  assert.match(lines[0]!, /^Lead is blocked on an approval now: an alert right away\.$/);
  assert.match(lines[1]!, /^Lead finishes now and no worker is working: an alert after 2 min\.$/);
});

test("h: a corrupt settings.json falls back to the default (auto) and the server stays alive", async () => {
  const bad = await startHarness({ settingsFile: "{ this is not json" });
  try {
    const ctx = await bad.browser.newContext({ viewport: DESKTOP, storageState: await bad.storageState() });
    await guardStreams(ctx);
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(`${bad.url}/#/`);
    await page.getByTestId("session-row").first().waitFor({ timeout: 20_000 });
    assert.equal(await htmlPalette(page), "auto", "a corrupt settings.json falls back to the default (auto)");
    assert.ok(await page.getByTestId("session-row").count() > 0, "the server is alive and lists the sessions");
    // one warning, without the content of the file
    const log = bad.serverLog();
    assert.ok(log.includes("settings_file_default"), "the server logged the ignored file");
    assert.ok(!log.includes("this is not json"), "the warning does not contain the content of the file");
    await ctx.close().catch(() => {});
  } finally {
    await bad.stop();
  }
});

// --- [lc90 t7/t10b] the owner's name and picture -------------------------------------------------------------
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
function png(w: number, hgt: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(hgt, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(hgt * (1 + w * 3));
  for (let y = 0; y < hgt; y++) {
    const off = y * (1 + w * 3);
    for (let x = 0; x < w; x++) {
      raw[off + 1 + x * 3] = Math.round((x * 255) / w);
      raw[off + 2 + x * 3] = Math.round((y * 255) / hgt);
      raw[off + 3 + x * 3] = 180;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("j: the owner name and picture show on the owner's bubble, the default picture restores the art, an SVG is refused", async () => {
  const fx = createPiFixture(h);
  const s = await h.newSession();
  const file = fx.sessionFile("owner-bubble.jsonl", userLine("the owner asks") + asstLine("the agent answers"));
  const pane = await fx.plantedPane("frontend", "idle", file, s);
  const storedOwner = (): { name?: string; avatar?: string } | undefined => {
    try { return (JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) as { owner?: { name?: string; avatar?: string } }).owner; } catch { return undefined; }
  };
  const { page } = await open();
  await openRoom(page, h, s);
  await card(page, pane.pane).locator(".r-card-name").click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible" });
  await waitConversation(page, 2);
  const ownerBubble = () => page.locator('[data-testid^="conv-bubble-"].is-you');
  assert.equal(await ownerBubble().count(), 1, "one owner bubble in the conversation");
  assert.equal((await ownerBubble().locator(".r-conv-who").innerText()).trim(), "You", "the owner is You by default");
  const defaultSrc = await ownerBubble().locator("img.owner-av").getAttribute("src");
  assert.match(defaultSrc ?? "", /avatars\/owner\.webp$/, `the default owner art shows: ${defaultSrc}`);
  assert.equal(await ownerBubble().locator("img.owner-av.is-custom").count(), 0, "no custom picture yet");
  await page.getByTestId("room-drawer-close").click();
  await page.getByTestId("room-drawer").waitFor({ state: "detached" });

  await openSettings(page);
  const you = page.locator('.settings-section[data-section="you"]');
  await you.waitFor({ state: "visible" });
  assert.equal(((await you.locator(".section-head").textContent()) ?? "").trim(), "Your profile", "Settings shows the Your profile section");
  assert.equal((await you.locator(".settings-row-title").innerText()).trim(), "Name and picture", "Your profile shows Name and picture");
  const previewImg = you.locator('[data-testid="owner-avatar"] img.owner-av');
  assert.match((await previewImg.getAttribute("src")) ?? "", /avatars\/owner\.webp$/, "the preview starts with the default art");
  assert.equal(await previewImg.getAttribute("class"), "owner-av is-96", "the profile card shows the default art at its size");
  assert.equal(await page.getByTestId("owner-default").count(), 0, "no Use the default picture without a custom picture");

  try {
    // set the name: Enter/blur saves it and the server confirms
    const nameInput = page.getByTestId("owner-name");
    await nameInput.fill("Sam");
    await nameInput.evaluate((el) => (el as HTMLInputElement).blur());
    await waitUntil("the owner name to be stored", () => storedOwner()?.name === "Sam", 10_000);
    await waitUntil("the owner status to be Saved", async () => (await page.getByTestId("owner-status").getAttribute("data-kind")) === "saved", 10_000);
    assert.equal(await nameInput.inputValue(), "Sam", "the field shows the chosen name");

    // set the picture: choose, crop, Save; the browser re-encodes it, the server stores it, the push confirms it
    await page.getByTestId("owner-file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png(600, 600) });
    await page.getByTestId("owner-crop").waitFor({ state: "visible" });
    assert.equal(storedOwner()?.avatar ?? "", "", "nothing is uploaded before Save");
    await page.getByTestId("owner-crop-save").click();
    await waitUntil("the owner picture to be stored", () => /^[0-9a-f]{16}$/.test(storedOwner()?.avatar ?? ""), 20_000);
    const avatar = storedOwner()!.avatar!;
    await page.getByTestId("owner-crop").waitFor({ state: "detached" });
    await waitUntil("the preview to show the custom picture", async () => (await previewImg.getAttribute("src")) === `/api/bg?v=${avatar}`, 10_000);
    assert.equal(await previewImg.getAttribute("class"), "owner-av is-96 is-custom", "the preview shows the custom picture");
    await waitUntil("the owner status to be Saved after the picture", async () => (await page.getByTestId("owner-status").getAttribute("data-kind")) === "saved", 10_000);
    assert.equal(await page.getByTestId("owner-default").count(), 1, "Use the default picture is offered");

    // the owner's bubble shows both the name and the custom picture
    await closeSettings(page);
    await card(page, pane.pane).locator(".r-card-name").click();
    await page.getByTestId("room-drawer").waitFor({ state: "visible" });
    await waitConversation(page, 2);
    assert.equal((await ownerBubble().locator(".r-conv-who").innerText()).trim(), "Sam", "the owner bubble shows the chosen name");
    const bubbleImg = ownerBubble().locator("img.owner-av");
    assert.equal(await bubbleImg.getAttribute("src"), `/api/bg?v=${avatar}`, "the owner bubble shows the custom picture");
    assert.equal(await bubbleImg.getAttribute("class"), "owner-av is-28 is-custom", "the bubble picture is marked custom");
    await page.getByTestId("room-drawer-close").click();
    await page.getByTestId("room-drawer").waitFor({ state: "detached" });

    // Use the default picture restores the default art; the name stays
    await openSettings(page);
    await you.waitFor({ state: "visible" });
    await page.getByTestId("owner-default").click();
    await waitUntil("the default picture to be stored", () => storedOwner()?.avatar === "", 10_000);
    await waitUntil("the preview to show the default art again", async () => /avatars\/owner\.webp$/.test((await previewImg.getAttribute("src")) ?? ""), 10_000);
    assert.equal(await previewImg.getAttribute("class"), "owner-av is-96", "the preview is back to the default art");
    assert.equal(await nameInput.inputValue(), "Sam", "Use the default picture keeps the name");
    await closeSettings(page);
    await card(page, pane.pane).locator(".r-card-name").click();
    await page.getByTestId("room-drawer").waitFor({ state: "visible" });
    await waitConversation(page, 2);
    const restoredImg = ownerBubble().locator("img.owner-av");
    assert.match((await restoredImg.getAttribute("src")) ?? "", /avatars\/owner\.webp$/, "the owner bubble is back to the default art");
    assert.equal(await ownerBubble().locator("img.owner-av.is-custom").count(), 0, "the bubble picture is no longer custom");
    await page.getByTestId("room-drawer-close").click();
    await page.getByTestId("room-drawer").waitFor({ state: "detached" });

    // an SVG is refused: fixed text, nothing stored, the default art stays
    await openSettings(page);
    await you.waitFor({ state: "visible" });
    await page.getByTestId("owner-file").setInputFiles({ name: "bad.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>') });
    await waitUntil("the SVG refusal text", async () => (await page.getByTestId("owner-status").innerText()).trim() === "This browser cannot read that picture. Try a JPEG or PNG.", 10_000);
    assert.equal(await page.getByTestId("owner-status").getAttribute("data-kind"), "error", "the refusal is shown as an error");
    assert.equal(storedOwner()?.avatar, "", "the refused SVG stores nothing");
    assert.equal(await page.getByTestId("owner-crop").count(), 0, "the profile card stays after the refused SVG");
    assert.match((await previewImg.getAttribute("src")) ?? "", /avatars\/owner\.webp$/, "the default art stays after the refused SVG");
    assert.equal(await previewImg.getAttribute("class"), "owner-av is-96", "the preview is still the default art");
  } finally {
    // leave the shared harness's settings at the default owner for any later test
    const nameInput = page.getByTestId("owner-name");
    if (await nameInput.count() > 0) {
      await nameInput.fill("");
      await nameInput.evaluate((el) => (el as HTMLInputElement).blur());
      await waitUntil("the owner name to be reset", () => storedOwner()?.name === "", 10_000).catch(() => {});
    }
  }
});
