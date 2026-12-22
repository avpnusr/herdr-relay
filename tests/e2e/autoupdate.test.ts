// E2E of lc77 in the built app: a page that sees another script in the served index.html reloads by itself, once; with unsent text it does not.
// The "new build" is faked inside the page (window.fetch), so the served files are never touched.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openPage, startHarness, waitUntil, type Harness } from "./harness.ts";

let h: Harness;
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });

const fakeNewBuild = () => {
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "./index.html") return new Response('<script type="module" src="./assets/index-NEXT.js"></script>');
    if (url === "./assets/index-NEXT.js") return new Response("");
    return real(input, init);
  };
};

test("autoupdate (1): the page reloads by itself for a new build, and only once", async () => {
  const { page, context } = await openPage(h);
  await context.addInitScript(fakeNewBuild);
  let loads = 0;
  page.on("load", () => { loads++; });
  await page.goto(h.url);
  await waitUntil("the reload", () => loads === 2, 90_000);
  await page.waitForTimeout(45_000); // two more ticks: the reload did not help, it is not repeated
  assert.equal(loads, 2);
  await context.close();
});

test("autoupdate (2): unsent text keeps the page", async () => {
  const { page, context } = await openPage(h);
  await context.addInitScript(fakeNewBuild);
  await context.addInitScript(() => addEventListener("DOMContentLoaded", () => { // after the app's module ran, before its first check
    const el = document.body.appendChild(document.createElement("textarea"));
    el.value = "unsent";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }));
  let loads = 0;
  page.on("load", () => { loads++; });
  await page.goto(h.url);
  await page.waitForTimeout(55_000); // past the 30 s quiet time and a tick after it
  assert.equal(loads, 1);
  await context.close();
});
