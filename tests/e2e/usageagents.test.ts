// E2E of the Spending by agent card on the Usage & budget page [lc85 e1]: it uses the Activity page's timeline loop and says it is an estimate.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, startHarness, waitUntil, type Harness, type Problems } from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

async function open(size = { width: 1280, height: 900 }): Promise<{ page: Page; problems: Problems }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return { page: p.page, problems: p.problems };
}

test("usage agents: the Spending by agent card says it is an estimate, follows the shared range and never stays at Loading", async () => {
  const { page, problems } = await open();
  await page.goto(`${h.url}/#/usage`);
  await page.getByTestId("usage-page").waitFor({ state: "visible", timeout: 30_000 });
  const card = page.getByTestId("usage-agents");
  await card.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await card.locator("h3").textContent())?.trim(), "Spending by agent");
  const text = (await card.innerText()).replace(/\s+/g, " ");
  assert.match(text, /Estimated, from recorded agent activity/, `the card says it is an estimate: ${text}`);
  assert.match(text, /Not part of the totals above: the two count differently\./, `the card says it is not added to the totals: ${text}`);
  for (const r of ["today", "7d", "30d"]) assert.equal(await card.getByTestId(`usage-agents-${r}`).count(), 1, `the ${r} range button exists`);
  await waitUntil("the card to leave Loading", async () => !/Loading/.test(await card.innerText().catch(() => "Loading")) && /No agent work in this range\.|Nothing read yet\.|no cost recorded|< \$0\.01|\$\d/.test(await card.innerText()), 30_000);
  await card.getByTestId("usage-agents-7d").click();
  await waitUntil("the 7 days range", async () => (await card.getByTestId("usage-agents-7d").getAttribute("aria-pressed")) === "true", 10_000);
  assert.match((await card.innerText()).replace(/\s+/g, " "), /Estimated, from recorded agent activity/);
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
});
