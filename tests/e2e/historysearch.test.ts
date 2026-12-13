// E2E for the History search [lc45]: real app, real chromium, a THROWAWAY herdr session. A shell pane prints known lines, the History overlay is opened
// and searched with Ctrl+F, Enter / Shift+Enter, and left with Esc (first the search row, then the overlay).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openPage, openPane, sleep, startHarness, waitUntil, type Harness } from "./harness.ts";

let h: Harness;
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });

test("history search: Ctrl+F opens the row, counts and moves between matches, Esc closes the row and then the overlay", async () => {
  const t = h.session;
  t.run('for i in 1 2 3 4 5; do echo "needle line $i"; done; echo end-marker-xyz');
  const p = await openPage(h, true, { width: 1100, height: 800 });
  try {
    const page = p.page;
    page.setDefaultTimeout(15_000);
    await openPane(h, page, { fill: "off" });
    await waitUntil("the printed lines", async () => (await page.locator(".main .term-wrap .xterm-rows").first().innerText()).includes("end-marker-xyz"));
    await page.locator('.main [data-testid="pane-history"]').first().click();
    await page.locator('[data-testid="scroll-overlay"]').waitFor();
    await waitUntil("the history text", async () => (await page.locator(".scroll-term .xterm-rows").innerText()).includes("end-marker-xyz"));

    await page.keyboard.press("Control+f");
    const input = page.getByTestId("scroll-search-input");
    await input.waitFor();
    await waitUntil("the input to have the focus", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "scroll-search-input"), 3000);
    await page.keyboard.type("needle"); // typing must not return to Live
    const count = page.getByTestId("scroll-search-count");
    await waitUntil("6 matches counted (the echoed command line holds the word too)", async () => /^\d+ \/ 6$/.test((await count.innerText()).trim()));
    assert.equal(await page.locator('[data-testid="scroll-overlay"]').count(), 1, "typing in the search closed the overlay");

    const before = (await count.innerText()).trim();
    await page.keyboard.press("Enter");
    await waitUntil("the active match moved", async () => (await count.innerText()).trim() !== before);
    const after = (await count.innerText()).trim();
    await page.keyboard.press("Shift+Enter");
    await waitUntil("moved back", async () => (await count.innerText()).trim() === before);
    assert.notEqual(after, before);

    await input.fill("qqqzzz-not-there");
    await waitUntil("no match", async () => (await count.innerText()).trim() === "no match");

    await page.keyboard.press("Escape"); // first Esc: the search row only
    await page.getByTestId("scroll-search-row").waitFor({ state: "detached" });
    assert.equal(await page.locator('[data-testid="scroll-overlay"]').count(), 1, "the first Esc closed the overlay too");
    await page.keyboard.press("Escape"); // second Esc: the overlay
    await page.locator('[data-testid="scroll-overlay"]').waitFor({ state: "detached" });

    await sleep(200);
    assert.deepEqual(p.problems.pageErrors, [], "page errors");
    assert.deepEqual(p.problems.csp, [], "CSP violations");
  } finally { await p.context.close().catch(() => {}); }
});
