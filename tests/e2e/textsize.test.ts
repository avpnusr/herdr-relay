// E2E for the text size (spec docs/superpowers/specs/2026-12-05-text-size-design.md).
// Real app, real chromium, THROWAWAY herdr sessions (webui-test-<run id>-*). A client-only feature: localStorage keys hw.uitext / hw.termtext, written ONLY on a
// user choice. The chips are found by test id (ui-text-<id>, term-text-<id>), never by their visible text. The fill single view resizes the REAL pane of the throwaway,
// measured from /proc with ptySize (never from the app).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { TEXT_NOTES } from "../../web/src/textview.ts";
import { guardStreams, openPage, openPane, ptySize, sleep, startHarness, tabUrl, takeControl, trackWs, waitUntil, type Harness, type Throwaway } from "./harness.ts";

let h: Harness;
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 800 };

interface Problems { console: string[]; pageErrors: string[] }
/** A page; `store` seeds localStorage BEFORE the app loads (an init script: it runs on every load of this context). */
async function open(opts: { size?: { width: number; height: number }; touch?: boolean; store?: Record<string, string> } = {}) {
  let context: BrowserContext;
  let page: Page;
  const problems: Problems = { console: [], pageErrors: [] };
  if (opts.touch) {
    context = await h.browser.newContext({ viewport: opts.size ?? PHONE, hasTouch: true, isMobile: true, storageState: await h.storageState() });
    await guardStreams(context); // the app lists the owner's sessions: never open a stream to one of them
    page = await context.newPage();
  } else {
    ({ context, page } = await openPage(h, true, opts.size ?? DESKTOP));
  }
  contexts.push(context);
  if (opts.store) await context.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, opts.store);
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  page.setDefaultTimeout(15_000);
  return { page, context, problems, log: trackWs(page) };
}

const htmlUi = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-ui-text"));
/** The text-size keys of the storage (no other key is written by the app). */
const storage = (page: Page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)] as [string, string | null]).filter(([k]) => ["hw.uitext", "hw.termtext"].includes(k))));
const panel = (page: Page) => page.getByTestId("settings-panel");
const openSettings = async (page: Page): Promise<void> => { await page.getByTestId("settings-open").click(); await panel(page).waitFor({ state: "visible" }); };
const closeSettings = async (page: Page): Promise<void> => { await page.getByTestId("settings-close").click(); await panel(page).waitFor({ state: "detached" }); };
const chip = (page: Page, group: "ui" | "term", id: string) => page.getByTestId(`${group}-text-${id}`);

/** Waits until the real pty size has stopped moving (the fill mode resizes with a debounce). */
async function settlePty(t: Throwaway, pane: string): Promise<{ rows: number; cols: number }> {
  let last = ptySize(t, pane);
  let quiet = 0;
  for (let i = 0; i < 40 && quiet < 3; i++) {
    await sleep(350);
    const now = ptySize(t, pane);
    quiet = now.cols === last.cols && now.rows === last.rows ? quiet + 1 : 0;
    last = now;
  }
  return last;
}

// ---- a: the interface size, persistence and isolation ---------------------------------------------------------------------------

test("text size (a): Large is applied, kept across a reload, local to the browser and written only on the choice", async () => {
  const { page } = await open();
  await h.openWorkspace(page, h.session);
  assert.deepEqual(await storage(page), {}, "nothing is stored before the first choice");
  assert.equal(await htmlUi(page), "default");
  await openSettings(page);
  assert.equal(await chip(page, "ui", "default").getAttribute("aria-checked"), "true");
  await chip(page, "ui", "large").click();
  await waitUntil("data-ui-text=large", async () => (await htmlUi(page)) === "large", 5000);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim()), "1.15");
  assert.deepEqual(await storage(page), { "hw.uitext": "large" }, "exactly the one key, written by the choice");
  await page.reload();
  await h.openWorkspace(page, h.session);
  assert.equal(await htmlUi(page), "large", "a reload keeps it");

  const other = await open(); // a second browser context of the same login: its own storage
  await h.openWorkspace(other.page, h.session);
  assert.equal(await htmlUi(other.page), "default", "another browser stays Default");
  assert.deepEqual(await storage(other.page), {}, "and stores nothing");
});

// ---- b: the terminal size in the fill single view ----------------------------------------------------------------------------------

test("text size (b): terminal 18 in the fill single view resizes the real pane (never under 80 columns); Auto restores it", async () => {
  const t = await h.newSession();
  const { page } = await open();
  await openPane(h, page, { session: t });
  const base = await settlePty(t, t.pane);
  assert.ok(base.cols >= 100, `a desktop fill pane starts wide (${base.cols} columns)`);
  await openSettings(page);
  await chip(page, "term", "18").click();
  assert.equal(await page.evaluate(() => localStorage.getItem("hw.termtext")), "18");
  await closeSettings(page);
  await waitUntil("the real pane to change its size", async () => { const s = ptySize(t, t.pane); return s.cols !== base.cols || s.rows !== base.rows; }, 15_000);
  const big = await settlePty(t, t.pane);
  assert.ok(big.cols < base.cols, `a bigger font gives fewer columns (${base.cols} -> ${big.cols})`);
  assert.ok(big.cols >= 80, `never below 80 columns (${big.cols})`);
  await openSettings(page);
  await chip(page, "term", "auto").click();
  await closeSettings(page);
  await waitUntil("Auto to restore the size", () => { const s = ptySize(t, t.pane); return s.cols === base.cols && s.rows === base.rows; }, 15_000);
});

// ---- c: the interface size in fill mode ---------------------------------------------------------------------------------------------

test("text size (c): an interface change in fill mode resizes the pane, and the panel says so", async () => {
  const t = await h.newSession();
  const { page } = await open();
  await openPane(h, page, { session: t });
  const base = await settlePty(t, t.pane);
  await openSettings(page);
  assert.ok((await panel(page).innerText()).includes(TEXT_NOTES.fill), "the panel line about resizing is shown");
  await chip(page, "ui", "xlarge").click();
  await closeSettings(page);
  await waitUntil("the real pane to change its size", async () => { const s = ptySize(t, t.pane); return s.cols !== base.cols || s.rows !== base.rows; }, 15_000);
  const after = await settlePty(t, t.pane);
  assert.ok(after.cols < base.cols || after.rows < base.rows, `a bigger interface leaves a smaller stage (${base.cols}x${base.rows} -> ${after.cols}x${after.rows})`);
  await openSettings(page);
  await chip(page, "ui", "default").click();
  await closeSettings(page);
  await waitUntil("Default to restore the size", () => { const s = ptySize(t, t.pane); return s.cols === base.cols && s.rows === base.rows; }, 15_000);
});

// ---- d: a phone with a fixed terminal size -------------------------------------------------------------------------------------------

test("text size (d): terminal 16 on a 390 px touch phone resizes the real pane at 16 px and does not scroll sideways", async () => {
  const t = await h.newSession();
  await t.widen(t.pane, 150, 30);
  t.run("seq 1 40", t.pane);
  await sleep(800);
  const { page, log } = await open({ touch: true, store: { "hw.termtext": "16" } });
  await page.goto(tabUrl(h, t, t.tab));
  await page.locator(".main .term-wrap").first().waitFor({ timeout: 20_000 });
  await waitUntil("the phone fill at 16 px", () => {
    const r = log.sent.filter((m) => m.t === "term.resize").at(-1);
    if (r === undefined) return false;
    const real = ptySize(t, t.pane);
    return real.cols === Number(r.cols) && real.rows === Number(r.rows);
  }, 30_000);
  await sleep(1200); // the refits settle
  const resize = log.sent.filter((m) => m.t === "term.resize").at(-1) as { cols?: number; rows?: number } | undefined;
  assert.ok(resize !== undefined && resize.cols !== undefined && resize.rows !== undefined, "the phone sent no term.resize");
  assert.deepEqual(ptySize(t, t.pane), { cols: Number(resize.cols), rows: Number(resize.rows) }, "the real pane is not at the phone's fill size");
  assert.ok(Number(resize.cols) >= 32 && Number(resize.cols) <= 50, `the real pane has ${resize.cols} columns (expected 32..50)`);
  assert.ok(Number(resize.rows) >= 12, `the real pane has ${resize.rows} rows`);
  const m = await page.evaluate(() => {
    const scroll = document.querySelector(".main .term-scroll") as HTMLElement;
    const desk = document.querySelector(".main .desk") as HTMLElement;
    const frame = document.querySelector(".main .term-frame") as HTMLElement;
    const rows = [...document.querySelectorAll(".main .xterm-rows > div")];
    const d = desk.getBoundingClientRect();
    return {
      sw: scroll.scrollWidth, cw: scroll.clientWidth,
      deskSw: desk.scrollWidth, deskCw: desk.clientWidth,
      rootSw: document.documentElement.scrollWidth, rootCw: document.documentElement.clientWidth,
      font: parseFloat(getComputedStyle(document.querySelector(".main .xterm-rows") as HTMLElement).fontSize),
      frameW: frame.getBoundingClientRect().width,
      deskW: d.width,
      rows: rows.length,
      mode: document.querySelector('.main [data-testid="pane"]')?.getAttribute("data-mode") ?? null,
    };
  });
  assert.ok(m.sw <= m.cw + 1 && m.deskSw <= m.deskCw + 1, `the terminal scrolls sideways (scroll ${m.sw}/${m.cw}, desk ${m.deskSw}/${m.deskCw})`);
  assert.ok(m.rootSw <= m.rootCw + 1, `the page scrolls sideways (${m.rootSw} > ${m.rootCw})`);
  assert.ok(m.frameW <= m.deskW + 1, `the filled frame (${m.frameW}px) is wider than the desk (${m.deskW}px)`);
  assert.ok(m.font >= 15.5 && m.font <= 16.5, `the font is the chosen 16 px (${m.font})`);
  assert.equal(m.mode, "observe", "the phone UI stays read-only under the fill lease");
  assert.ok(m.rows >= 12, `only ${m.rows} rows are rendered`);
  // the extra keys stay usable: they render only while the pane is under control [lc46], so take control first
  assert.equal(await page.locator(".extra-keys").count(), 0, "no extra keys while the pane is only observed");
  await takeControl(page);
  await page.locator(".extra-keys").waitFor({ timeout: 10_000 });
  const keys = await page.evaluate(() => [...document.querySelectorAll(".extra-keys button")].map((b) => b.getBoundingClientRect().width));
  assert.equal(keys.length, 7, `six keys and Ctrl are shown (${keys.length})`);
  assert.ok(keys.every((w) => w >= 44), `every extra key is at least 44 px wide (${keys.map((w) => Math.round(w)).join(",")})`);
});

// ---- e: Extra large never breaks the layout ---------------------------------------------------------------------------------------------

async function layoutAt(page: Page, drawer: boolean) {
  if (drawer) { await page.getByTestId("drawer-toggle").click(); await page.getByTestId("sidebar").waitFor({ state: "visible" }); await sleep(400); }
  return page.evaluate(() => {
    const out: Record<string, unknown> = {};
    const root = document.documentElement;
    out.pageOverflow = root.scrollWidth - root.clientWidth;
    const bar = document.querySelector('[data-testid="top-bar"]') as HTMLElement | null;
    const bb = bar?.getBoundingClientRect();
    out.barOver = bar && bb ? [...bar.children].map((c) => c.getBoundingClientRect().right - bb.right).filter((d) => d > 1) : ["no top bar"];
    const strip = document.querySelector(".tabstrip") as HTMLElement | null;
    const sb = strip?.getBoundingClientRect();
    out.stripOver = strip && sb ? [...strip.children].map((c) => c.getBoundingClientRect().right - sb.right).filter((d) => d > 1) : ["no tab strip"];
    const side = document.querySelector('[data-testid="sidebar"]') as HTMLElement | null;
    const sr = side?.getBoundingClientRect();
    out.sideBox = sr ? { left: sr.left, right: sr.right, vw: innerWidth } : undefined;
    out.sideOver = side && sr ? [...side.querySelectorAll(".row, .section-head, .brand-row")].map((c) => c.getBoundingClientRect().right - sr.right).filter((d) => d > 1) : ["no sidebar"];
    // --tap is a calc(): resolve it through a probe element's min-height
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;min-height:var(--tap)";
    document.body.append(probe);
    out.tap = probe.getBoundingClientRect().height;
    probe.remove();
    return out;
  });
}

for (const [label, size, touch] of [["390 px touch phone", PHONE, true], ["1100 px desktop", { width: 1100, height: 800 }, false]] as const) {
  test(`text size (e): Extra large at ${label}: no horizontal overflow, bars inside their boxes${touch ? ", --tap at least 44 px" : ""}`, async () => {
    const { page, problems } = await open({ size, touch, store: { "hw.uitext": "xlarge" } });
    await page.goto(tabUrl(h, h.session, h.session.tab));
    await page.locator('[data-testid="top-bar"]').waitFor({ timeout: 20_000 }); // [lc67] the status bar is gone: the top bar is the bar now
    await page.locator('[data-testid="tab"].active').waitFor({ timeout: 20_000 });
    assert.equal(await htmlUi(page), "xlarge");
    await sleep(800);
    const l = await layoutAt(page, touch);
    assert.ok((l.pageOverflow as number) <= 1, `no page horizontal overflow (${l.pageOverflow})`);
    assert.deepEqual(l.barOver, [], "every top-bar child ends inside the top bar");
    assert.deepEqual(l.stripOver, [], "the tab strip's children end inside the strip");
    assert.deepEqual(l.sideOver, [], "the sidebar's rows end inside the sidebar");
    const sbx = l.sideBox as { left: number; right: number; vw: number };
    assert.ok(sbx.left >= -1 && sbx.right <= sbx.vw + 1, `the sidebar is inside the viewport (${sbx.left}..${sbx.right} of ${sbx.vw})`);
    if (touch) assert.ok((l.tap as number) >= 44, `--tap on a touch context is ${l.tap}px`);
    assert.deepEqual(problems, { console: [], pageErrors: [] });
  });
}

// ---- f: garbage in storage -----------------------------------------------------------------------------------------------------------

test("text size (f): a garbage stored value is Default and raises no error", async () => {
  const { page, problems } = await open({ store: { "hw.uitext": "nope", "hw.termtext": "__proto__" } });
  await h.openWorkspace(page, h.session);
  assert.equal(await htmlUi(page), "default");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim() || "1"), "1");
  await openSettings(page);
  assert.equal(await chip(page, "ui", "default").getAttribute("aria-checked"), "true");
  assert.equal(await chip(page, "term", "auto").getAttribute("aria-checked"), "true");
  assert.deepEqual(problems, { console: [], pageErrors: [] });
});

// ---- g: no context stores a UI preference ---------------------------------------------------------------------------------------

test("text size (g): no context stores a UI preference (hw.ui is ignored and has no writer): a logged-in page and an anonymous login page", async () => {
  const { page } = await open();
  await h.openWorkspace(page, h.session);
  assert.equal(await page.evaluate(() => localStorage.getItem("hw.ui")), null, "a logged-in page stores no UI preference");
  const anon = await openPage(h, false, DESKTOP); // no cookie: the login page
  contexts.push(anon.context);
  await anon.page.goto(h.url);
  assert.equal(await anon.page.evaluate(() => localStorage.getItem("hw.ui")), null, "an anonymous login page stores no UI preference");
});
