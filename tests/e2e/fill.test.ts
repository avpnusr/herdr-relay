// E2E for the fill mode (default ON): a grid cell, and the single view on a desktop, hold the control lease UNDERNEATH (the UI stays
// observe) and resize the REAL pane to exactly what their stage shows at a fixed font (14 px, `?fillfont` / `?singlefont` override it).
//
// Real app, real chromium, a THROWAWAY herdr session (webui-test-<run id>-*). The pane's pty size is measured from /proc (the pane shell's
// controlling terminal), never from the app: the app must not be able to mark its own homework. The app's audit (fit_resize) is the second witness.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Locator, Page } from "playwright-core";
import {
  guardStreams, noFill, openPage, ptySize, sleep, startHarness, tabUrl, trackWs, waitTabKnown, waitUntil,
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

test("a pane held by another browser stays observe with the note; the fill retries with a backoff (no storm) and takes it when the holder lets go", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const held = f.panes[1]!;

  // another browser holds the pane (fill off: a manual lease)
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

  // the retries: a backoff, not a storm (counted for the held pane only: the other panes are filled, not asked for)
  const sids = paneOfSid(log);
  const asksFor = (pane: string) => log.sent.filter((x) => x.t === "term.control" && sids.get(Number(x.sid)) === pane).length;
  await sleep(12_000);
  const tries = asksFor(held);
  assert.ok(tries >= 2, `the filling browser asked only ${tries} times for the held pane (it must retry)`);
  assert.ok(tries <= 6, `the filling browser asked ${tries} times in 12 s for the held pane (a storm, not a backoff)`);
  for (const p of others) {
    const n = asksFor(p);
    assert.ok(n >= 1 && n <= 2, `the filled pane ${p} was asked for ${n} times (once, then it keeps the lease)`);
  }

  // the holder lets go: the filling browser takes it and fits it (the next backoff step)
  await x.page.locator(`.main .cell[data-pane="${held}"] [data-testid="release"]`).click();
  await waitUntil("the held pane is taken and fitted", async () => {
    const r = lastResize(log, held);
    return r !== undefined && ptyIs(t, held, r);
  }, 45_000);
});

test("the single view fills on a desktop; a coarse pointer (phone) and a narrow viewport never resize the pane", async () => {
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

  // phone (touch, narrow): nothing is resized, no lease is taken
  const phone = await h.newSession();
  await phone.widen(phone.pane, 100, 30);
  const before = ptySize(phone, phone.pane);
  const ctx = await h.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await h.storageState() });
  contexts.push(ctx);
  await guardStreams(ctx);
  const p2 = await ctx.newPage();
  const log2 = trackWs(p2);
  await p2.goto(tabUrl(h, phone, phone.tab));
  await p2.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await sleep(4000);
  assert.equal(log2.sent.filter((x) => x.t === "term.control").length, 0, "the phone took a lease");
  assert.equal(log2.sent.filter((x) => x.t === "term.resize").length, 0, "the phone resized a pane");
  assert.deepEqual(ptySize(phone, phone.pane), before, "the phone changed the pty size");

  // a narrow desktop viewport (fine pointer, < 900 px): also never
  const narrow = await h.newSession();
  await narrow.widen(narrow.pane, 100, 30);
  const before2 = ptySize(narrow, narrow.pane);
  const { log: log3 } = await open({ width: 800, height: 600 });
  const p3 = contexts[contexts.length - 1]!.pages()[0]!;
  await p3.goto(tabUrl(h, narrow, narrow.tab));
  await p3.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await sleep(4000);
  assert.equal(log3.sent.filter((x) => x.t === "term.control").length, 0, "a narrow viewport took a lease");
  assert.equal(log3.sent.filter((x) => x.t === "term.resize").length, 0, "a narrow viewport resized a pane");
  assert.deepEqual(ptySize(narrow, narrow.pane), before2, "a narrow viewport changed the pty size");
});

test("a touch context (coarse pointer) at 1400 px: the grid cells do NOT fill - no lease, no resize, the real panes stay", async () => {
  const t = h.session;
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  for (const p of f.panes) await t.widen(p, 105, 23);
  const before = f.panes.map((p) => ptySize(t, p));

  // a touch device at a desktop width: the grid is shown, but fill is off (a coarse pointer)
  const ctx = await h.browser.newContext({ viewport: { width: 1400, height: 850 }, hasTouch: true, storageState: await h.storageState() });
  contexts.push(ctx);
  await guardStreams(ctx);
  const page = await ctx.newPage();
  const log = trackWs(page);
  await page.goto(tabUrl(h, t, f.tab));
  await waitUntil("4 cells", async () => (await page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "the context is not a coarse pointer: the test would prove nothing");
  await sleep(4000);
  assert.equal(log.sent.filter((x) => x.t === "term.control").length, 0, "the touch context took a lease");
  assert.equal(log.sent.filter((x) => x.t === "term.resize").length, 0, "the touch context resized a pane");
  assert.deepEqual(f.panes.map((p) => ptySize(t, p)), before, "the real panes changed on a touch device");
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
