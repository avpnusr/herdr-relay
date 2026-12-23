// E2E of the session menu's information block [lc89]: the menu of a session lists the working directories its panes recorded.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext } from "playwright-core";
import { openPage, startHarness, waitUntil, type Harness } from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

test("session menu: the menu shows the session's working directory", async () => {
  const { page, context } = await openPage(h, true, { width: 1100, height: 800 });
  contexts.push(context);
  page.setDefaultTimeout(15_000);
  await h.openWorkspace(page);
  const menu = page.getByRole("button", { name: `Menu of ${h.session.name}` });
  await menu.click();
  assert.equal(await menu.getAttribute("aria-expanded"), "true", "the menu opens");
  const dirs = page.getByTestId("session-dirs");
  await dirs.waitFor({ state: "visible" });
  assert.equal((await dirs.locator("span", { hasText: "Working directory" }).count()), 1, "the block is labelled Working directory");
  await waitUntil("the session's working directory to appear", async () => (await dirs.innerText()).includes(h.session.cwd), 20_000);
  assert.ok((await dirs.innerText()).includes(h.session.cwd), `the working directory is shown: ${await dirs.innerText()}`);
});
