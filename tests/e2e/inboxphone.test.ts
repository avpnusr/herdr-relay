// E2E of the decision inbox at 360 px [lc116 D5]: light and dark palettes, no sideways scrolling and 44 px tap targets.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { cspViolations, guardStreams, startHarness, trackWs, waitUntil, type Harness, type Problems, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askTeam } from "./roomaskfixture.ts";
import { askLine, contexts, plantQueue, waitTreeStatus } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

/** A 360 px touch phone: no sideways scroll or overflowing controls, every visible control at least 44 px in both directions. */
async function assertTouchScreen(page: Page, where: string): Promise<void> {
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, `${where}: the phone is a coarse pointer`);
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`document scrolls sideways ${doc.scrollWidth}>${innerWidth}`);
    const visible = (x: Element): boolean => {
      const r = x.getBoundingClientRect();
      const cs = getComputedStyle(x);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (el.getClientRects().length === 0 || el.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue;
      const name = `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""} ${el.dataset.testid ?? ""}`;
      const x = getComputedStyle(el).overflowX;
      if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1) out.push(`${name} scrolls sideways ${el.scrollWidth}>${el.clientWidth}`);
      if (el.matches("a, button, input, select, textarea, summary, h1, h2, h3, p, li") && el.getBoundingClientRect().right > innerWidth + 1) out.push(`${name} ends at ${Math.round(el.getBoundingClientRect().right)}`);
    }
    for (const x of document.querySelectorAll("button, a[href], select, textarea, input, summary")) {
      if (x.matches('input[type="checkbox"], input[type="radio"], input[type="hidden"]')) continue;
      if (!visible(x) || x.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue;
      const r = x.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) {
        const what = `${x.tagName.toLowerCase()} ${x.getAttribute("data-testid") ?? x.getAttribute("aria-label") ?? (x.textContent ?? "").trim().slice(0, 30)}`;
        out.push(`tap target ${what} is ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return out;
  });
  assert.deepEqual(bad, [], `${where} at 360 px`);
}

test("all-sessions inbox at 360 px: no sideways scrolling and 44 px targets in light and dark", async () => {
  const t = await askTeam(h, fx);
  const line = askLine(t, "Which plan should ship at 360 px?", ["Keep this layout", "Change the layout"], "p-phone", Date.now() - 60_000);
  plantQueue(h, t, [line]);
  fx.markWithSession(t.s, t.worker.pane, "blocked", t.workerFile);
  await waitTreeStatus(h, t.s, t.worker.pane, ["blocked"]);

  const context = await h.browser.newContext({
    viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, colorScheme: "light", storageState: await h.storageState(),
  });
  contexts.push(context);
  await guardStreams(context);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  const log: WsLog = trackWs(page);

  await page.goto(`${h.url}/#/s/${encodeURIComponent(t.s.name)}/room/decisions?scope=all`);
  await page.getByTestId("decision-inbox").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("decision-scope-all").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("decision-scope-all").getAttribute("aria-pressed"), "true", "All sessions is on");
  await waitUntil("the ask and the blocked entry", async () => (await page.locator('li[data-testid^="decision-"]').count()) >= 2, 30_000);
  assert.equal((await page.locator(".r-dec-group[data-session]").count()) >= 1, true, "the session group heading is drawn");
  const light = await page.evaluate(() => ({ bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(), dark: matchMedia("(prefers-color-scheme: dark)").matches }));
  assert.equal(light.dark, false, "starts in the light scheme");
  await assertTouchScreen(page, "light");

  await page.emulateMedia({ colorScheme: "dark" });
  await waitUntil("the dark scheme", () => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches), 5_000);
  const dark = await page.evaluate(() => ({ bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(), dark: matchMedia("(prefers-color-scheme: dark)").matches }));
  assert.equal(dark.dark, true, "the dark scheme is active");
  assert.notEqual(dark.bg, light.bg, "the dark scheme changes the palette");
  await assertTouchScreen(page, "dark");

  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => String(m.code ?? ""));
  assert.deepEqual(errors.filter((c) => c !== "no_conversation"), [], "no error frames from the server");
});
