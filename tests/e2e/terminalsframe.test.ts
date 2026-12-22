// E2E of the terminals frame [lc67 C2-T4]: Team room -> agent drawer -> "Open live terminal" -> the frame's "Team room" link lands on the room with the SAME drawer open.
// Written to run with `node --test tests/e2e/terminalsframe.test.ts` (the lead builds dist/web first); NOT run by its author. Throwaway herdr sessions of the harness only.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, guardStreams, openPage, startHarness, type Harness, type Problems } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { openOverview, openTechnicalDetails } from "./drawertabs.ts";

let h: Harness;
let fx: PiFixture;
before(async () => { h = await startHarness(); fx = createPiFixture(h); });
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

async function open(size = { width: 1400, height: 900 }): Promise<{ page: Page; problems: Problems }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  return { page: p.page, problems: p.problems };
}
const hashOf = (page: Page): Promise<string> => page.evaluate(() => location.hash);

/** A phone context WITH touch: the tap targets are 44 px only under `pointer: coarse` (base.css:190), so a mouse-only context measures 30 px. */
async function openTouch(size = { width: 390, height: 844 }): Promise<{ page: Page; problems: Problems }> {
  const context = await h.browser.newContext({ viewport: size, hasTouch: true, storageState: await h.storageState() });
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await guardStreams(context);
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  contexts.push(context);
  page.setDefaultTimeout(15_000);
  return { page, problems };
}

test("terminals frame (1): drawer -> live terminal -> Team room reopens the same drawer; the back link never points at the terminals", async () => {
  const s = await h.newSession();
  const worker = await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page, problems } = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await page.getByTestId(`room-card-${worker.pane}`).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible" });
  await openOverview(page); // [lc74] the link to the terminal lives in the Overview > Technical details
  await openTechnicalDetails(page);
  await page.getByTestId("room-drawer-terminal").click();
  await page.getByTestId("terminals-frame").waitFor({ state: "visible" });
  assert.match(await hashOf(page), /\/t\//, "on the terminals page");
  const back = page.getByTestId("terminals-back");
  assert.equal(await back.getAttribute("href"), `#/s/${encodeURIComponent(s.name)}/room`);
  assert.equal(await page.getByTestId("terminals-session").innerText(), s.name);
  assert.equal(await page.getByTestId("drawer-toggle").count(), 1, "one drawer toggle on the route");
  await back.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible" });
  assert.equal(await hashOf(page), `#/s/${encodeURIComponent(s.name)}/room`);
  // [lc74] the drawer names the agent with its persona and its role line ("Ada", "Frontend developer"), not with the room role
  assert.match(await page.getByTestId("room-drawer").innerText(), /frontend/i);
  assert.deepEqual(problems.console, []);
  assert.deepEqual(problems.pageErrors, []);
  assert.deepEqual(await cspViolations(page), []);
});

test("terminals frame (2): with no drawer open the way back lands on the room without one", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page } = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("nav-terminals").click();
  await page.getByTestId("terminals-back").click();
  await page.getByTestId("room-page").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("room-drawer").count(), 0);
});

test("terminals frame (3): the Spaces menu lists the spaces as links, Escape closes it and gives the focus back to the button", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page } = await open();
  await page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await page.getByTestId("nav-terminals").click();
  await page.getByTestId("terminals-spaces").click();
  assert.ok((await page.getByTestId("terminals-space").count()) >= 1);
  assert.match((await page.getByTestId("terminals-space").first().getAttribute("href")) ?? "", /^#\/s\/.+\/t\//);
  await page.keyboard.press("Escape");
  await page.getByTestId("terminals-spaces-menu").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "terminals-spaces");
});

test("terminals frame (4): a phone shows the frame, ONE drawer toggle, and no scrollbar around the stage", async () => {
  const s = await h.newSession();
  await fx.namedPlantedPane("frontend", "idle", undefined, s);
  const { page } = await openTouch({ width: 390, height: 844 });
  await page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.evaluate(() => { location.hash = `#/s/${encodeURIComponent(location.hash.split("/")[2] ?? "")}/terminals`; });
  await page.getByTestId("terminals-frame").waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("drawer-toggle").count(), 1);
  const box = await page.getByTestId("terminals-back").boundingBox();
  assert.ok(box !== null && box.height >= 44, `the back link is a tap target: ${box?.height}`);
  assert.equal(await page.evaluate(() => { const m = document.querySelector(".main") as HTMLElement; return m.scrollHeight <= m.clientHeight && m.scrollWidth <= m.clientWidth; }), true, "no scrollbar around the stage");
});
