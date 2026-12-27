// E2E for the fill mode (default ON): a grid cell, and the single view on a desktop, hold the control lease UNDERNEATH (the UI stays
// observe) and resize the REAL pane to exactly what their stage shows at a fixed font (14 px, `?fillfont` / `?singlefont` override it).
//
// Real app, real chromium, a THROWAWAY herdr session (webui-test-<run id>-*). The pane's pty size is measured from /proc (the pane shell's
// controlling terminal), never from the app: the app must not be able to mark its own homework. The app's audit (fit_resize) is the second witness.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Locator, Page } from "playwright-core";
import {
  guardStreams, noFill, openPage, openPaneMenu, ptySize, sleep, startHarness, tabUrl, takeControl, trackWs, waitMode, waitTabKnown, waitUntil,
  type Harness, type Throwaway, type WsLog,
} from "./harness.ts";

const GRID = { width: 1715, height: 660 }; // the user's grid
const FILL_FONT = 14; // the default font of a filled grid cell
const SINGLE_FONT = 14; // the default font of the filled single view
const CELL_MARGIN = 8; // the app's CELL_STAGE_MARGIN
const SINGLE_MARGIN = 12; // the app's STAGE_MARGIN

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const main = (page: Page) => page.locator(".main");
const cells = (page: Page) => main(page).locator(".cell[data-pane]");
const cell = (page: Page, pane: string) => main(page).locator(`.cell[data-pane="${pane}"]`);

async function open(size = GRID): Promise<{ page: Page; log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return { page: p.page, log: trackWs(p.page) };
}

/** What a cell shows: the stage it fits into, the frame (the terminal area), the font, the cut, the scrollbars, the mode, the notes. */
interface CellInfo {
  pane: string;
  stage: { w: number; h: number };
  frame: { w: number; h: number };
  font: number;
  cut: string | null;
  scroll: { x: boolean; y: boolean };
  mode: string | null;
  controlling: boolean;
  note: string | null;
  badge: string | null;
}
const cellInfo = (c: Locator, margin: number): Promise<CellInfo> => c.evaluate((el, m) => {
  const body = el.querySelector(".cell-body") as HTMLElement;
  const desk = el.querySelector(".desk") as HTMLElement;
  const frame = el.querySelector(".term-frame") as HTMLElement;
  const rows = el.querySelector(".xterm-rows") as HTMLElement;
  const head = frame.firstElementChild as HTMLElement;
  const cs = getComputedStyle(frame);
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  return {
    pane: el.getAttribute("data-pane") ?? "",
    stage: { w: body.clientWidth - m - 2, h: body.clientHeight - m - 2 - head.getBoundingClientRect().height },
    frame: { w: parseFloat(cs.getPropertyValue("--fw")) || 0, h: parseFloat(cs.getPropertyValue("--fh")) || 0 },
    font: parseFloat(getComputedStyle(rows).fontSize),
    cut: q(".term-wrap")?.getAttribute("data-cut") ?? null,
    scroll: { x: desk.scrollWidth > desk.clientWidth + 1, y: desk.scrollHeight > desk.clientHeight + 1 },
    mode: q('[data-testid="pane"]')?.getAttribute("data-mode") ?? null,
    controlling: !!el.querySelector(".pill-control"),
    note: el.querySelector(".banner-inline")?.textContent?.trim() ?? null,
    badge: el.querySelector(".cell-head .pill .pill-text")?.textContent?.trim() ?? null,
  };
}, margin);

/** A touch context (phone by default; `mobile: false` for a tablet at desktop width). */
async function openTouch(size = { width: 390, height: 844 }, opts: { mobile?: boolean } = {}): Promise<{ page: Page; context: BrowserContext; log: WsLog }> {
  const context = await h.browser.newContext({
    viewport: size, hasTouch: true, ...(opts.mobile === false ? {} : { isMobile: true }), storageState: await h.storageState(),
  });
  contexts.push(context);
  await guardStreams(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return { page, context, log: trackWs(page) };
}

/** Waits until the real pty equals the page's last resize, then lets any debounced follow-up settle. */
async function waitFilled(t: Throwaway, pane: string, log: WsLog, timeout = 30_000): Promise<{ cols: number; rows: number }> {
  await waitUntil(`${pane} at its fill size`, () => {
    const r = lastResize(log, pane);
    return r !== undefined && ptyIs(t, pane, r);
  }, timeout);
  await sleep(800);
  const r = lastResize(log, pane);
  assert.ok(r !== undefined && ptyIs(t, pane, r), `${pane}: the pty no longer matches the last resize`);
  return r;
}

/** Audit lines of this server log for one event and pane. */
const auditEvents = (event: string, session: string, pane: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => {
    try {
      const o = JSON.parse(l) as Record<string, unknown>;
      return o.event === event && o.session === session && o.pane === pane ? [o] : [];
    } catch {
      return [];
    }
  });

/** sid -> pane, from the term.open messages the page sent. */
const paneOfSid = (log: WsLog): Map<number, string> => {
  const m = new Map<number, string>();
  for (const x of log.sent) if (x.t === "term.open") m.set(Number(x.sid), String(x.pane));
  return m;
};
/** Every term.resize the page sent, per pane. */
const resizes = (log: WsLog): Map<string, { cols: number; rows: number }[]> => {
  const sids = paneOfSid(log);
  const byPane = new Map<string, { cols: number; rows: number }[]>();
  for (const x of log.sent) {
    if (x.t !== "term.resize") continue;
    const pane = sids.get(Number(x.sid));
    if (pane === undefined) continue;
    const list = byPane.get(pane) ?? [];
    list.push({ cols: Number(x.cols), rows: Number(x.rows) });
    byPane.set(pane, list);
  }
  return byPane;
};
const lastResize = (log: WsLog, pane: string) => resizes(log).get(pane)?.at(-1);
/** The app's audit lines (JSON) about the pane resizes. */
const fitResizes = (pane: string): { cols: number; rows: number }[] =>
  h.serverLog().split("\n").map((l) => {
    try {
      return JSON.parse(l) as Record<string, string | number>;
    } catch {
      return undefined;
    }
  })
    .filter((l): l is Record<string, string | number> => l !== undefined && l.event === "fit_resize" && l.pane === pane)
    .map((l) => ({ cols: Number(l.cols), rows: Number(l.rows) }));

/** The pane's real pty size equals the size the app asked for. */
const ptyIs = (t: Throwaway, pane: string, size: { cols: number; rows: number }): boolean => {
  const real = ptySize(t, pane);
  return real.cols === size.cols && real.rows === size.rows;
};

test("grid 2x2: every cell fills its stage 1:1 - the real pty is the stage at font 14 (no cut, no scrollbar, the UI stays observe)", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const { page, log } = await open();
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);

  // every pane is resized to the cell's stage
  await waitUntil("the 4 panes at their fill size", () => f.panes.every((p) => {
    const r = lastResize(log, p);
    return r !== undefined && ptyIs(t, p, r);
  }), 30_000);

  for (const pane of f.panes) {
    const c = cell(page, pane);
    const info = await cellInfo(c, CELL_MARGIN);
    const size = lastResize(log, pane)!;
    const label = `cell ${pane}`;
    assert.equal(info.font, FILL_FONT, `${label}: the font is ${info.font}px, not ${FILL_FONT}px`);
    assert.equal(info.cut, "0", `${label}: data-cut is ${info.cut} (a filled cell shows every row)`);
    assert.equal(info.scroll.x, false, `${label}: a horizontal scrollbar appeared`);
    assert.equal(info.scroll.y, false, `${label}: a vertical scrollbar appeared`);
    assert.equal(info.mode, "observe", `${label}: the cell is ${info.mode} (the fill lease stays underneath)`);
    assert.equal(info.controlling, false, `${label}: the cell shows a Controlling pill`);
    // the frame fills the stage to within one cell
    const cw = info.frame.w / size.cols, ch = info.frame.h / size.rows;
    assert.ok(info.frame.w <= info.stage.w + 1, `${label}: the frame (${info.frame.w}px) is wider than the stage (${info.stage.w}px)`);
    assert.ok(info.stage.w - info.frame.w < cw, `${label}: the frame (${info.frame.w}px) leaves ${(info.stage.w - info.frame.w).toFixed(1)}px of the stage (${info.stage.w}px) empty`);
    assert.ok(info.frame.h <= info.stage.h + 1, `${label}: the frame (${info.frame.h}px) is taller than the stage (${info.stage.h}px)`);
    assert.ok(info.stage.h - info.frame.h < ch, `${label}: the frame (${info.frame.h}px) leaves ${(info.stage.h - info.frame.h).toFixed(1)}px of the stage (${info.stage.h}px) empty`);
    // the real pane has that size, and the app's audit says so
    assert.deepEqual(ptySize(t, pane), { cols: size.cols, rows: size.rows }, `${label}: the real pty is not the fill size`);
    const audit = fitResizes(pane);
    assert.ok(audit.length > 0, `${label}: the app logged no fit_resize`);
    assert.deepEqual(audit.at(-1), size, `${label}: the audit's last fit_resize is not the sent size`);
  }
});

test("Take control in a filled cell: no resize, typing works; Release -> the cell takes the lease again and re-fits by itself", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const { page, log } = await open();
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);
  const pane = f.panes[0]!;
  await waitUntil("the cell at its fill size", () => {
    const r = lastResize(log, pane);
    return r !== undefined && ptyIs(t, pane, r);
  }, 30_000);
  const filled = ptySize(t, pane);
  const before = resizes(log).get(pane)?.length ?? 0;

  // take control: the size stays, the typing works
  await cell(page, pane).getByTestId("take-control").click();
  await cell(page, pane).locator('[data-testid="pane"][data-mode="control"]').waitFor();
  await sleep(1500);
  assert.equal(resizes(log).get(pane)?.length ?? 0, before, "taking control resized the pane");
  assert.deepEqual(ptySize(t, pane), filled, "taking control changed the pty size");
  await cell(page, pane).locator(".term-wrap").click();
  await page.keyboard.type("echo fill-typed");
  await page.keyboard.press("Enter");
  await waitUntil("the typed text in the pane", () => /fill-typed/.test(t.read(pane)), 15_000);

  // release: the cell takes the lease again and re-fits by itself
  await cell(page, pane).getByTestId("release").click();
  await waitUntil("the cell is observe again", async () => (await cell(page, pane).locator('[data-testid="pane"][data-mode="control"]').count()) === 0, 15_000);
  await waitUntil("the re-fit", () => (resizes(log).get(pane)?.length ?? 0) > before, 20_000);
  assert.deepEqual(ptySize(t, pane), filled, "the re-fit changed the pty size");
  const info = await cellInfo(cell(page, pane), CELL_MARGIN);
  assert.equal(info.mode, "observe", "the cell is not observe after the release");
});

test("a pane held by another browser stays observe with the note; the filling browser asks once, waits, and takes it when the holder lets go", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const held = f.panes[1]!;

  // another browser holds the pane (fill off: a manual Take control, not a size lease)
  const x = await openPage(h, true, GRID);
  contexts.push(x.context);
  x.page.setDefaultTimeout(20_000);
  await x.page.goto(noFill(tabUrl(h, t, f.tab)));
  await waitUntil("the 4 cells in the other browser", async () => (await x.page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  await x.page.locator(`.main .cell[data-pane="${held}"] [data-testid="take-control"]`).click();
  await x.page.locator(`.main .cell[data-pane="${held}"] [data-testid="pane"][data-mode="control"]`).waitFor();

  // the filling browser: the held pane stays observe with the note, the others fill
  const { page, log } = await open();
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);
  const others = f.panes.filter((p) => p !== held);
  await waitUntil("the free panes at their fill size", () => others.every((p) => {
    const r = lastResize(log, p);
    return r !== undefined && ptyIs(t, p, r);
  }), 30_000);

  const busy = cell(page, held);
  await waitUntil("the note on the held pane", async () => {
    const info = await cellInfo(busy, CELL_MARGIN);
    return info.mode === "observe" && (info.note ?? "").includes("Another browser controls this pane.");
  }, 20_000);
  assert.equal((await cellInfo(busy, CELL_MARGIN)).controlling, false, "the held pane shows a Controlling pill");

  // the waiting device asks once and does not retry on a timer while Take control holds the pane
  const sids = paneOfSid(log);
  const asksFor = (pane: string) => log.sent.filter((x) => x.t === "term.control" && sids.get(Number(x.sid)) === pane).length;
  await sleep(12_000);
  const tries = asksFor(held);
  assert.equal(tries, 1, `the filling browser asked ${tries} times for the held pane (one size ask, then silence while the holder controls it)`);
  assert.equal(log.sent.filter((x) => x.t === "term.resize").map((x) => sids.get(Number(x.sid))).includes(held), false, "the waiting browser resized the pane held elsewhere");
  for (const p of others) {
    const n = asksFor(p);
    assert.ok(n >= 1 && n <= 2, `the filled pane ${p} was asked for ${n} times (once, then it keeps the lease)`);
  }

  // the holder lets go: term.fit free wakes the waiting browser, which takes the size and fits it without a click
  const beforeRelease = asksFor(held);
  await x.page.locator(`.main .cell[data-pane="${held}"] [data-testid="release"]`).click();
  await waitUntil("the held pane is taken and fitted", async () => {
    const r = lastResize(log, held);
    return r !== undefined && ptyIs(t, held, r) && (asksFor(held) > beforeRelease || (resizes(log).get(held)?.length ?? 0) > 0);
  }, 45_000);
  assert.equal(asksFor(held), beforeRelease + 1, "exactly one new size ask after the pane was freed");
});

test("the single view fills on a desktop, a touch phone and a narrow desktop window", async () => {
  const t = await h.newSession();
  const pane = t.pane;
  await t.widen(pane, 100, 30);

  // desktop: the single view takes the lease and sizes the real pane
  const { page, log } = await open();
  await page.goto(tabUrl(h, t, t.tab));
  await page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await waitUntil("the single view at its fill size", () => {
    const r = lastResize(log, pane);
    return r !== undefined && ptyIs(t, pane, r);
  }, 30_000);
  const info = await cellInfo(page.locator(".main .cell[data-pane]").first(), SINGLE_MARGIN);
  assert.equal(info.font, SINGLE_FONT, `the single view's font is ${info.font}px, not ${SINGLE_FONT}px`);
  assert.equal(info.cut, null, "the single view has no cut");
  assert.equal(info.mode, "observe", "the single view is not observe (the lease stays underneath)");
  assert.equal(info.controlling, false, "the single view shows a Controlling pill");
  const size = lastResize(log, pane)!;
  const cw = info.frame.w / size.cols, ch = info.frame.h / size.rows;
  assert.ok(info.stage.w - info.frame.w < cw, `the frame (${info.frame.w}px) leaves the stage (${info.stage.w}px) empty`);
  assert.ok(info.stage.h - info.frame.h < ch, `the frame (${info.frame.h}px) leaves the stage (${info.stage.h}px) empty`);

  // phone (touch, narrow): also fills, with a readable number of columns at 14 px
  const phone = await h.newSession();
  await phone.widen(phone.pane, 100, 30);
  const before = ptySize(phone, phone.pane);
  const p2 = await openTouch();
  await p2.page.goto(tabUrl(h, phone, phone.tab));
  await p2.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  const psize = await waitFilled(phone, phone.pane, p2.log);
  assert.notDeepEqual(ptySize(phone, phone.pane), before, "the phone did not resize the real pane");
  assert.ok(psize.cols >= 40 && psize.cols <= 50, `the phone single view has ${psize.cols} columns at 14 px (expected 40..50)`);
  const pinfo = await cellInfo(p2.page.locator(".main .cell[data-pane]").first(), SINGLE_MARGIN);
  assert.equal(pinfo.font, SINGLE_FONT, `the phone single view's font is ${pinfo.font}px, not ${SINGLE_FONT}px`);
  assert.equal(pinfo.cut, null, "the phone single view has no cut");
  assert.equal(pinfo.mode, "observe", "the phone single view is not observe (the lease stays underneath)");
  assert.equal(pinfo.controlling, false, "the phone single view shows a Controlling pill");

  // a narrow desktop viewport (fine pointer, < 900 px): also fills
  const narrow = await h.newSession();
  await narrow.widen(narrow.pane, 100, 30);
  const before2 = ptySize(narrow, narrow.pane);
  const { page: p3, log: log3 } = await open({ width: 800, height: 600 });
  await p3.goto(tabUrl(h, narrow, narrow.tab));
  await p3.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await waitUntil("the narrow viewport at its fill size", () => {
    const r = lastResize(log3, narrow.pane);
    return r !== undefined && ptyIs(narrow, narrow.pane, r);
  }, 30_000);
  assert.notDeepEqual(ptySize(narrow, narrow.pane), before2, "the narrow viewport did not resize the real pane");
});

test("a touch context (coarse pointer) at 1400 px: the grid cells fill and resize the real panes", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  for (const p of f.panes) await t.widen(p, 105, 23);

  // a touch device at a desktop width: the grid fills like a desktop window of that size
  const ctx = await h.browser.newContext({ viewport: { width: 1400, height: 850 }, hasTouch: true, storageState: await h.storageState() });
  contexts.push(ctx);
  await guardStreams(ctx);
  const page = await ctx.newPage();
  const log = trackWs(page);
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "the context is not a coarse pointer: the test would prove nothing");
  await waitUntil("the four panes at their fill size", () => f.panes.every((p) => {
    const r = lastResize(log, p);
    return r !== undefined && ptyIs(t, p, r);
  }), 30_000);
  for (const p of f.panes) {
    const r = lastResize(log, p)!;
    assert.ok(r.cols >= 1 && r.rows >= 1, `the touch grid did not resize ${p}`);
    const info = await cellInfo(cell(page, p), CELL_MARGIN);
    assert.equal(info.font, FILL_FONT, `the touch cell ${p} font is ${info.font}px, not ${FILL_FONT}px`);
    assert.equal(info.cut, "0", `the touch cell ${p} has data-cut ${info.cut} (a filled cell shows every row)`);
    assert.equal(info.mode, "observe", `the touch cell ${p} is ${info.mode} (the fill lease stays underneath)`);
    assert.equal(info.controlling, false, `the touch cell ${p} shows a Controlling pill`);
    assert.deepEqual(ptySize(t, p), { cols: r.cols, rows: r.rows }, `the real pty of ${p} is not the touch grid's fill size`);
  }
});


// ---- [lc120] every device sizes the pane: new cases (owner's decision of 2026-12-27) -------------------------------

test("phone 390x844: the single view fills the real pane to 40..50 columns at 14 px and the UI stays read-only", async () => {
  const t = await h.newSession();
  await t.widen(t.pane, 120, 30);
  const { page, log } = await openTouch();
  await page.goto(tabUrl(h, t, t.tab));
  await page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  const r = await waitFilled(t, t.pane, log);
  assert.ok(r.cols >= 40 && r.cols <= 50, `the phone real pane has ${r.cols} columns at 14 px (expected 40..50)`);
  assert.ok(r.rows >= 12, `the phone real pane has ${r.rows} rows (the floor is 12)`);
  assert.deepEqual(ptySize(t, t.pane), r, "the real pty is not the phone's fill size");
  const info = await cellInfo(page.locator(".main .cell[data-pane]").first(), SINGLE_MARGIN);
  assert.equal(info.font, SINGLE_FONT, `the phone single view's font is ${info.font}px, not ${SINGLE_FONT}px`);
  assert.equal(info.mode, "observe", "the phone UI is not observe (a fill lease stays underneath)");
  assert.equal(info.controlling, false, "the phone shows a Controlling pill");
  assert.equal(await page.locator('.main [data-testid="pane"][data-mode="control"]').count(), 0, "the phone entered control mode");
  assert.equal(log.sent.filter((m) => m.t === "term.input" || m.t === "term.takeover").length, 0, "the phone sent input or takeover");
  const take = page.locator('.main [data-testid="take-control"]').first();
  await take.waitFor({ state: "visible", timeout: 15_000 });
  await waitUntil("Take control enabled on the phone", async () => !(await take.isDisabled()), 15_000);
  assert.equal(await page.getByTestId("fit-elsewhere").count(), 0, "the phone shows a fitted-elsewhere hint while it holds the size");
});

test("two devices: the phone's tap takes the size, silence sends nothing, closing the phone returns the desktop size without a click", async () => {
  const t = await h.newSession();
  await t.widen(t.pane, 120, 30);
  const desk = await open({ width: 1440, height: 900 });
  await desk.page.goto(tabUrl(h, t, t.tab));
  await desk.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  const desktopSize = await waitFilled(t, t.pane, desk.log);

  await sleep(2200); // the desktop's own use is older than the server's 2 s hold
  const phone = await openTouch({ width: 390, height: 844 });
  await phone.page.goto(tabUrl(h, t, t.tab));
  await phone.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  const phoneSize = await waitFilled(t, t.pane, phone.log);
  assert.ok(phoneSize.cols >= 40 && phoneSize.cols <= 50, `the phone got ${phoneSize.cols} columns`);
  assert.notDeepEqual(phoneSize, desktopSize, "the phone and desktop fill to different sizes");
  await desk.page.getByTestId("fit-elsewhere").waitFor({ state: "visible", timeout: 20_000 });
  assert.match((await desk.page.getByTestId("fit-elsewhere").innerText()).trim(), /Fitted to your other device\. Tap or click to fit it here\./, "the desktop hint names the other device");

  // the desktop takes the size with a real key press (its own use), so the phone is waiting again
  await sleep(2200);
  let deskResizes = resizes(desk.log).get(t.pane)?.length ?? 0;
  await desk.page.keyboard.press("Shift");
  await waitUntil("the desktop to take the size back", () => {
    const list = resizes(desk.log).get(t.pane) ?? [];
    const r = lastResize(desk.log, t.pane);
    return list.length > deskResizes && r !== undefined && r.cols === desktopSize.cols && r.rows === desktopSize.rows && ptyIs(t, t.pane, r);
  }, 30_000);
  deskResizes = resizes(desk.log).get(t.pane)?.length ?? 0;
  await phone.page.getByTestId("fit-elsewhere").waitFor({ state: "visible", timeout: 20_000 });

  // 10 s without any input on either device sends nothing (no timer asks again)
  const sentFill = (log: WsLog) => log.sent.filter((m) => m.t === "term.control" || m.t === "term.resize" || m.t === "term.takeover").length;
  const d0 = sentFill(desk.log), p0 = sentFill(phone.log);
  await sleep(10_000);
  assert.equal(sentFill(desk.log), d0, "10 s without input sent a fill message from the desktop");
  assert.equal(sentFill(phone.log), p0, "10 s without input sent a fill message from the phone");

  // a tap on the phone gives the phone the size again
  let phoneResizes = resizes(phone.log).get(t.pane)?.length ?? 0;
  await phone.page.locator(".main .term-wrap").first().tap();
  await waitUntil("the tap on the phone to give it the size", () => {
    const list = resizes(phone.log).get(t.pane) ?? [];
    const r = lastResize(phone.log, t.pane);
    return list.length > phoneResizes && r !== undefined && r.cols === phoneSize.cols && r.rows === phoneSize.rows && ptyIs(t, t.pane, r);
  }, 30_000);
  phoneResizes = resizes(phone.log).get(t.pane)?.length ?? 0;
  await desk.page.getByTestId("fit-elsewhere").waitFor({ state: "visible", timeout: 20_000 });

  // closing the phone page gives the desktop its size back without a click or key on the desktop
  const deskFreeBefore = desk.log.received.filter((m) => m.t === "term.fit" && m.state === "free").length;
  await phone.page.close();
  await waitUntil("the desktop to get its size back after the phone closed", () => {
    const list = resizes(desk.log).get(t.pane) ?? [];
    const r = lastResize(desk.log, t.pane);
    return list.length > deskResizes && r !== undefined && r.cols === desktopSize.cols && r.rows === desktopSize.rows && ptyIs(t, t.pane, r);
  }, 30_000);
  assert.ok((desk.log.received.filter((m) => m.t === "term.fit" && m.state === "free").length) > deskFreeBefore, "the desktop was not told the pane is free");
  await waitUntil("the desktop hint to disappear", async () => (await desk.page.getByTestId("fit-elsewhere").count()) === 0, 15_000);
  assert.equal((resizes(desk.log).get(t.pane)?.length ?? 0) > deskResizes, true, "the desktop sent no resize after the phone closed");
});

test("desktop Take control: the phone changes nothing and offers Take over", async () => {
  const t = await h.newSession();
  await t.widen(t.pane, 120, 30);
  const desk = await open({ width: 1440, height: 900 });
  await desk.page.goto(tabUrl(h, t, t.tab));
  await desk.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await waitFilled(t, t.pane, desk.log);
  await takeControl(desk.page);
  const controlled = ptySize(t, t.pane);
  await sleep(500);

  const phone = await openTouch({ width: 390, height: 844 });
  await phone.page.goto(tabUrl(h, t, t.tab));
  await phone.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await phone.page.getByText("Another browser controls this pane.").waitFor({ state: "visible", timeout: 20_000 });
  const takeover = phone.page.getByTestId("take-over");
  await takeover.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await phone.page.locator('.main [data-testid="pane"]').first().getAttribute("data-mode"), "observe", "the phone is not observe under Take control");
  assert.equal(await phone.page.locator('.main [data-testid="pane"][data-mode="control"]').count(), 0, "the phone took control");
  assert.ok(phone.log.sent.some((m) => m.t === "term.control" && m.fill !== undefined), "the phone sent no size ask");
  const asks = phone.log.sent.filter((m) => m.t === "term.control").length;
  await sleep(3000);
  assert.equal(phone.log.sent.filter((m) => m.t === "term.control").length, asks, "the phone retried its size ask while Take control holds the pane");
  assert.equal(phone.log.sent.filter((m) => m.t === "term.resize").length, 0, "the phone resized the desktop-controlled pane");
  assert.equal(phone.log.sent.filter((m) => m.t === "term.takeover" || m.t === "term.input").length, 0, "the phone sent takeover or input");
  assert.deepEqual(ptySize(t, t.pane), controlled, "the phone changed the controlled pty size");
  assert.equal(await desk.page.locator('.main [data-testid="pane"]').first().getAttribute("data-mode"), "control", "the desktop lost control to the phone");
  assert.equal(await desk.page.getByTestId("take-over").count(), 0, "Take over is offered on the desktop that controls the pane");
});

test("phone keyboard: focusing a field and shrinking the viewport sends no resize, keeps the cursor row visible, and growing back sends nothing", async () => {
  const t = await h.newSession();
  await t.widen(t.pane, 120, 30);
  t.run("seq 1 40; printf 'CURSOR-MARK'", t.pane);
  await waitUntil("the cursor line in the pane", () => t.read(t.pane).includes("CURSOR-MARK"), 15_000);
  await sleep(500);
  const phone = await openTouch({ width: 390, height: 844 });
  await phone.page.goto(tabUrl(h, t, t.tab));
  await phone.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  const filled = await waitFilled(t, t.pane, phone.log);
  const before = resizes(phone.log).get(t.pane)?.length ?? 0;

  // focus a real text field (the command menu's search input) so the UI treats the on-screen keyboard as up
  await phone.page.getByTestId("palette-open").click();
  const input = phone.page.getByTestId("cmd-input");
  await input.waitFor({ state: "visible", timeout: 15_000 });
  await input.click();
  await phone.page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "cmd-input", undefined, { timeout: 15_000 });
  const active = await phone.page.evaluate(() => document.activeElement?.tagName.toLowerCase() ?? "");
  assert.equal(active, "input", "the search field is not focused");

  // the on-screen keyboard appears: the visible viewport height shrinks
  await phone.page.setViewportSize({ width: 390, height: 420 });
  await sleep(1200);
  assert.equal(resizes(phone.log).get(t.pane)?.length ?? 0, before, "opening the keyboard sent a term.resize");
  assert.deepEqual(ptySize(t, t.pane), filled, "opening the keyboard changed the pty size");
  const cur = await phone.page.evaluate(() => {
    const desk = document.querySelector(".main .desk") as HTMLElement | null;
    const rows = [...document.querySelectorAll(".main .xterm-rows > div")];
    const row = rows.find((r) => (r.textContent ?? "").includes("CURSOR-MARK")) as HTMLElement | undefined;
    if (!desk || !row) return { has: false };
    const d = desk.getBoundingClientRect(), r = row.getBoundingClientRect();
    return { has: true, top: r.top, bottom: r.bottom, deskTop: d.top, deskBottom: d.bottom };
  });
  assert.equal(cur.has, true, "the cursor line is not rendered in the terminal rows");
  assert.ok(cur.top! >= cur.deskTop! - 1 && cur.bottom! <= cur.deskBottom! + 1, `the cursor row is outside the visible desk (row ${cur.top}-${cur.bottom}, desk ${cur.deskTop}-${cur.deskBottom})`);

  // the keyboard closes: nothing is sent and the size stays
  await phone.page.setViewportSize({ width: 390, height: 844 });
  await sleep(1200);
  assert.equal(resizes(phone.log).get(t.pane)?.length ?? 0, before, "closing the keyboard sent a term.resize");
  assert.deepEqual(ptySize(t, t.pane), filled, "closing the keyboard changed the pty size");
});

test("turning a phone fills once to the new stage; zoom and back each fill once", async () => {
  const t = await h.newSession();
  await t.widen(t.pane, 120, 30);
  const phone = await openTouch({ width: 390, height: 844 });
  await phone.page.goto(tabUrl(h, t, t.tab));
  await phone.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  const portrait = await waitFilled(t, t.pane, phone.log);

  // take control (typing on a touch device) so the turning case covers the rows rule too
  await takeControl(phone.page);
  await sleep(800);
  const beforeTurn = resizes(phone.log).get(t.pane)?.length ?? 0;
  await phone.page.setViewportSize({ width: 844, height: 390 });
  await waitUntil("the turned phone at its fill size", () => {
    const list = resizes(phone.log).get(t.pane) ?? [];
    const r = lastResize(phone.log, t.pane);
    return list.length > beforeTurn && r !== undefined && ptyIs(t, t.pane, r);
  }, 30_000);
  await sleep(900);
  const turnedList = resizes(phone.log).get(t.pane) ?? [];
  assert.equal(turnedList.length - beforeTurn, 1, `turning the phone sent ${turnedList.length - beforeTurn} resizes (expected 1)`);
  const turned = turnedList.at(-1)!;
  assert.deepEqual(ptySize(t, t.pane), turned, "the turned real pty is not the turned fill size");
  assert.ok(turned.cols > portrait.cols, `turning gives more columns (${portrait.cols} -> ${turned.cols})`);
  assert.ok(turned.rows < portrait.rows, `the turned rows follow the new stage, not the portrait rows (${portrait.rows} -> ${turned.rows})`);

  // zoom and back: one resize each, with the single font in zoom
  const tz = await h.newSession();
  const f = await tz.splitFixture();
  await waitTabKnown(h, tz.name, f.tab);
  const desk = await open();
  await desk.page.goto(tabUrl(h, tz, f.tab));
  await waitUntil("4 cells", async () => (await cells(desk.page).count()) === 4, 20_000);
  await waitUntil("the grid at its fill size", () => f.panes.every((p) => {
    const r = lastResize(desk.log, p);
    return r !== undefined && ptyIs(tz, p, r);
  }), 30_000);
  const target = f.panes[0]!;
  const cellSize = lastResize(desk.log, target)!;
  const beforeZoom = resizes(desk.log).get(target)?.length ?? 0;
  const c = cell(desk.page, target);
  await openPaneMenu(c);
  await c.getByRole("button", { name: /zoom/i }).click();
  await waitUntil("the zoom route", async () => decodeURIComponent(await desk.page.evaluate(() => location.hash)).endsWith(`/p/${target}`), 15_000);
  await waitUntil("the zoomed pane at its fill size", () => {
    const list = resizes(desk.log).get(target) ?? [];
    const r = lastResize(desk.log, target);
    return list.length > beforeZoom && r !== undefined && ptyIs(tz, target, r);
  }, 30_000);
  await sleep(800);
  const zoomList = resizes(desk.log).get(target) ?? [];
  assert.equal(zoomList.length - beforeZoom, 1, `zoom sent ${zoomList.length - beforeZoom} resizes (expected 1)`);
  const zoomSize = zoomList.at(-1)!;
  assert.ok(zoomSize.cols > cellSize.cols, `zoom shows more columns than the cell (${cellSize.cols} -> ${zoomSize.cols})`);

  const beforeBack = resizes(desk.log).get(target)?.length ?? 0;
  const zoomed = desk.page.locator(`.main [data-pane="${target}"]`).first();
  await openPaneMenu(zoomed);
  await desk.page.getByRole("button", { name: /back to tab layout/i }).click();
  await waitUntil("the grid again", async () => (await cells(desk.page).count()) === 4, 15_000);
  await waitUntil("the grid pane at its fill size after zoom", () => {
    const list = resizes(desk.log).get(target) ?? [];
    const r = lastResize(desk.log, target);
    return list.length > beforeBack && r !== undefined && ptyIs(tz, target, r);
  }, 30_000);
  await sleep(800);
  const backList = resizes(desk.log).get(target) ?? [];
  assert.equal(backList.length - beforeBack, 1, `back from zoom sent ${backList.length - beforeBack} resizes (expected 1)`);
  assert.deepEqual(lastResize(desk.log, target), cellSize, "back from zoom did not restore the cell's fill size");
});

test("tablet 1024x768 with touch: the 2x2 grid cells fill at 14 px", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const { page, log } = await openTouch({ width: 1024, height: 768 }, { mobile: false });
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "the tablet context is not a coarse pointer");
  await waitUntil("the four tablet cells at their fill size", () => f.panes.every((p) => {
    const r = lastResize(log, p);
    return r !== undefined && ptyIs(t, p, r);
  }), 30_000);
  for (const p of f.panes) {
    const r = lastResize(log, p)!;
    assert.ok(r.cols >= 32 && r.cols <= 60, `tablet cell ${p} has ${r.cols} columns at 14 px (expected 32..60)`);
    assert.ok(r.rows >= 12, `tablet cell ${p} has ${r.rows} rows (the small floor is 12)`);
    assert.deepEqual(ptySize(t, p), r, `the real pty of ${p} is not the tablet cell's fill size`);
    const info = await cellInfo(cell(page, p), CELL_MARGIN);
    assert.equal(info.font, FILL_FONT, `tablet cell ${p} font is ${info.font}px, not ${FILL_FONT}px`);
    assert.equal(info.cut, "0", `tablet cell ${p} has data-cut ${info.cut}`);
    assert.equal(info.mode, "observe", `tablet cell ${p} is ${info.mode}`);
    assert.equal(info.controlling, false, `tablet cell ${p} shows a Controlling pill`);
  }
});

test("review P1: a real mouse down/up Take control from a waiting desktop is granted every time (0, 100, 200 ms) and the phone gets its size back", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const desk = await open({ width: 1100, height: 800 });
  await desk.page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(desk.page).count()) === 4, 20_000);
  await waitUntil("the desktop cells at their fill size", () => f.panes.every((p) => {
    const r = lastResize(desk.log, p);
    return r !== undefined && ptyIs(t, p, r);
  }), 30_000);
  await sleep(1000);

  await sleep(2200);
  const phone = await openTouch({ width: 390, height: 844 });
  await phone.page.goto(tabUrl(h, t, f.tab));
  await phone.page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await waitUntil("the shown phone pane", async () => (await phone.page.locator(".main .cell[data-pane]:visible").count()) === 1, 15_000);
  const pane = (await phone.page.locator(".main .cell[data-pane]:visible").first().getAttribute("data-pane"))!;
  assert.ok(f.panes.includes(pane), "the phone shows a pane of the fixture");
  await waitUntil("the phone at its fill size", () => {
    const r = lastResize(phone.log, pane);
    return r !== undefined && ptyIs(t, pane, r);
  }, 30_000);
  await sleep(1000);
  const phoneSize = lastResize(phone.log, pane)!;
  const desktopSize = lastResize(desk.log, pane)!;
  assert.notDeepEqual(phoneSize, desktopSize, "the phone and the desktop cell fill to different sizes");
  await cell(desk.page, pane).getByTestId("fit-elsewhere").waitFor({ state: "visible", timeout: 20_000 });
  let phoneResizes = resizes(phone.log).get(pane)?.length ?? 0;
  const dcell = cell(desk.page, pane);

  const holds = (log: WsLog, size: { cols: number; rows: number }, after = 0): boolean => {
    const list = resizes(log).get(pane) ?? [];
    const r = lastResize(log, pane);
    return list.length > after && r !== undefined && r.cols === size.cols && r.rows === size.rows && ptyIs(t, pane, r);
  };

  for (const delay of [0, 100, 200] as const) {
    // the phone's last use is older than the 2 s hold; the desktop's slow press only counts as use when the press ends (lc120 slow-click fix)
    await sleep(2200);
    assert.ok(holds(phone.log, phoneSize, phoneResizes - 1), `the phone does not hold its size before the ${delay} ms click`);
    const take = dcell.getByTestId("take-control");
    await take.waitFor({ state: "visible", timeout: 15_000 });
    await waitUntil(`Take control enabled before the ${delay} ms click`, async () => !(await take.isDisabled()), 15_000);
    assert.equal(await dcell.getByText("Another browser controls this pane.").count(), 0, `the ${delay} ms click starts with no busy note`);
    const auditBefore = auditEvents("take_control", t.name, pane).length;
    const refusedBefore = auditEvents("take_control_refused", t.name, pane).length;
    const box = await take.boundingBox();
    assert.ok(box !== null && box.width > 0 && box.height > 0, `Take control has no box before the ${delay} ms click`);
    await desk.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await desk.page.mouse.down();
    if (delay > 0) await sleep(delay);
    await desk.page.mouse.up();
    await dcell.locator('[data-testid="pane"][data-mode="control"]').waitFor({ state: "visible", timeout: 20_000 });
    await waitUntil(`the Take control audit line after ${delay} ms`, () => auditEvents("take_control", t.name, pane).length > auditBefore, 15_000);
    const audit = auditEvents("take_control", t.name, pane).at(-1)!;
    assert.equal(audit.fit, undefined, `after ${delay} ms mouse hold the server recorded a size lease, not Take control`);
    assert.equal(auditEvents("take_control_refused", t.name, pane).length, refusedBefore, `after ${delay} ms mouse hold Take control was refused busy`);
    assert.equal(await dcell.getByText("Another browser controls this pane.").count(), 0, `after ${delay} ms mouse hold the desktop shows Another browser`);
    assert.equal(await dcell.getByTestId("take-over").count(), 0, `after ${delay} ms mouse hold Take over is offered`);

    await dcell.locator(".term-wrap").click();
    await desk.page.keyboard.type(`echo p1-${delay}-$((6*7))`);
    await desk.page.keyboard.press("Enter");
    await waitUntil(`the typed line after the ${delay} ms hold`, () => t.read(pane).includes(`p1-${delay}-42`), 15_000);

    // release: either this in-use desktop or the waiting phone gets the pane (the deferred P2-3 race); nobody is left without a size
    const deskBeforeRelease = resizes(desk.log).get(pane)?.length ?? 0;
    await dcell.getByTestId("release").click();
    await dcell.locator('[data-testid="pane"][data-mode="observe"]').waitFor({ state: "visible", timeout: 15_000 });
    await waitUntil(`a device to hold the size after the ${delay} ms release`, () => holds(phone.log, phoneSize, phoneResizes) || holds(desk.log, desktopSize, deskBeforeRelease), 30_000);
    if (holds(phone.log, phoneSize, phoneResizes)) {
      phoneResizes = resizes(phone.log).get(pane)?.length ?? 0;
    } else {
      // the desktop cell took its own size back; the phone gets the size back from the waiting desktop without a click on it
      await sleep(2200);
      await phone.page.locator(".main .term-wrap").first().tap();
      await waitUntil(`the phone to get its size back after the ${delay} ms release`, () => holds(phone.log, phoneSize, phoneResizes), 30_000);
      phoneResizes = resizes(phone.log).get(pane)?.length ?? 0;
    }
    await dcell.getByTestId("fit-elsewhere").waitFor({ state: "visible", timeout: 20_000 });
    await waitUntil("the phone to hold its size without a hint", async () => (await phone.page.getByTestId("fit-elsewhere").count()) === 0, 15_000);
    assert.deepEqual(ptySize(t, pane), phoneSize, `the phone does not hold its size after the ${delay} ms round`);
    assert.equal(await phone.page.locator('.main [data-testid="pane"][data-mode="control"]').count(), 0, "the phone shows control");
    assert.equal(await dcell.locator('[data-testid="pane"][data-mode="control"]').count(), 0, "the desktop still shows control after release");
  }
});

test("?fill=off: the grid takes no lease and does not touch the real pane (the tail view stays)", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  for (const p of f.panes) await t.widen(p, 105, 23);
  const before = f.panes.map((p) => ptySize(t, p));
  const { page, log } = await open();
  await page.goto(noFill(tabUrl(h, t, f.tab)));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);
  await sleep(4000);
  assert.equal(log.sent.filter((x) => x.t === "term.control").length, 0, "the grid took a lease with fill off");
  assert.equal(log.sent.filter((x) => x.t === "term.resize").length, 0, "the grid resized a pane with fill off");
  assert.deepEqual(f.panes.map((p) => ptySize(t, p)), before, "the real panes changed with fill off");
  const info = await cellInfo(cell(page, f.panes[0]!), CELL_MARGIN);
  assert.match(info.cut ?? "", /^\d+$/, `the cell has no data-cut with fill off (${JSON.stringify(info.cut)})`); // the tail view is the fallback: the cell keeps its own cut
  assert.ok(Number(info.cut) >= 0, "the cut is not a number");
});

test("a window resize is one debounced resize per cell", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const { page, log } = await open();
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);
  await waitUntil("the 4 panes at their fill size", () => f.panes.every((p) => {
    const r = lastResize(log, p);
    return r !== undefined && ptyIs(t, p, r);
  }), 30_000);

  const before = new Map(f.panes.map((p) => [p, resizes(log).get(p)?.length ?? 0]));
  for (const [w, hh] of [[1600, 700], [1500, 760], [1400, 800]] as const) {
    await page.setViewportSize({ width: w, height: hh });
    await sleep(150); // a drag: several sizes in a row
  }
  await sleep(3000);
  for (const p of f.panes) {
    const sent = (resizes(log).get(p)?.length ?? 0) - (before.get(p) ?? 0);
    assert.ok(sent >= 1, `the pane ${p} was not resized after the window changed`);
    assert.ok(sent <= 2, `the pane ${p} was resized ${sent} times for one window drag (not debounced)`);
    const last = lastResize(log, p)!;
    assert.deepEqual(ptySize(t, p), { cols: last.cols, rows: last.rows }, `the real pty of ${p} does not match the last resize`);
  }
});

test("the state badge is visible in the grid cells", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  t.herdr("pane", "report-agent", f.panes[0]!, "--source", "e2e-fill", "--agent", "claude", "--state", "working");
  const { page } = await open();
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await cells(page).count()) === 4, 20_000);
  await waitUntil("the badge in the cell", async () => {
    const info = await cellInfo(cell(page, f.panes[0]!), CELL_MARGIN);
    return info.badge === "working";
  }, 20_000);
  const info = await cellInfo(cell(page, f.panes[0]!), CELL_MARGIN);
  assert.equal(info.badge, "working", `the cell's badge reads ${JSON.stringify(info.badge)}`);
  assert.equal(info.controlling, false, "the badge is not the Controlling pill");
});
