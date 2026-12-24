// E2E of the navigation polish [lc76-p3]: Activity and Usage keep the navigation of the session you came from, and the "My team" rows of the sidebar are not cut.
// The room is the avatar fixture's (a throwaway session with the lead, `backend` and `frontend`).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, waitUntil } from "./harness.ts";
import { startAvatarFixture, type AvatarFixture } from "./avataranimfixture.ts";

let f: AvatarFixture;
before(async () => { f = await startAvatarFixture(); });
after(async () => { await f?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const ENTRIES = ["open-room", "nav-messages", "nav-queue", "nav-ideas", "nav-terminals"] as const;

const open = async (size = { width: 1440, height: 900 }) => {
  const p = await openPage(f.h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return p;
};
/** Changes the hash in the SAME document (a reload would forget the remembered session). */
const go = async (page: Page, hash: string): Promise<void> => { await page.evaluate((h) => { location.hash = h; }, hash); };
const sessionPart = (): string => `#/s/${encodeURIComponent(f.s.name)}/`;

test("navpolish (A): Activity and Usage keep the sidebar entries, My team and Terminals of the session you came from, with nothing of it marked current", async () => {
  const { page } = await open();
  await f.gotoRoom(page);
  for (const [hash, view] of [["#/usage", "side-usage"], ["#/timeline", "timeline-open"]] as const) {
    await go(page, hash);
    await waitUntil(`${hash} is current`, async () => (await page.getByTestId(view).getAttribute("aria-current")) === "page", 10_000);
    for (const id of ENTRIES) {
      const e = page.getByTestId(id);
      await e.waitFor({ state: "attached" });
      assert.ok(((await e.getAttribute("href")) ?? "").startsWith(sessionPart()), `${hash}: ${id} points at the session you came from`);
      assert.equal(await e.getAttribute("aria-current"), null, `${hash}: ${id} is not current`);
    }
    await page.getByTestId(`side-team-${f.kit.pane}`).waitFor({ state: "attached" });
    assert.equal(await page.locator('[data-testid="sidebar"] .row.selected').count(), 0, `${hash}: no session row is current`);
  }
  assert.deepEqual(await cspViolations(page), []);
});

test("navpolish (A phone): the bar keeps Team, Chat and Ideas on Activity and Usage, none current; a direct load uses a running session", async () => {
  const { page } = await open({ width: 390, height: 844 });
  await f.gotoRoom(page);
  await go(page, "#/usage");
  await page.getByTestId("usage-page").waitFor().catch(() => {});
  for (const id of ["room-pnav-team", "room-pnav-chat", "room-pnav-ideas"]) {
    const e = page.getByTestId(id);
    await e.waitFor();
    assert.ok(((await e.getAttribute("href")) ?? "").startsWith(sessionPart()), id);
    assert.equal(await e.getAttribute("aria-current"), null, id);
  }
  const direct = await open({ width: 390, height: 844 });
  await direct.page.goto(`${f.h.url}/#/usage`); // a new page: nothing is remembered
  await direct.page.getByTestId("room-pnav-team").waitFor();
});

test("navpolish (B): a My team row shows one word for the state and cuts nothing; its spoken name keeps the long text", async () => {
  const { page } = await open({ width: 1024, height: 768 });
  await f.gotoRoom(page);
  const kit = page.getByTestId(`side-team-${f.kit.pane}`);
  await kit.waitFor();
  const cut = () => page.locator(".side-tm").evaluateAll((rows) => rows.flatMap((r) => [...r.querySelectorAll<HTMLElement>(".side-tm-nm b, .side-tm-role, .side-tm-st")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)));
  const word = async () => ((await kit.locator(".side-tm-st").textContent()) ?? "").trim();
  for (const [state, want, long] of [["working", "Working", /Working/], ["blocked", "Waiting for input", /Waiting for input/]] as const) {
    f.fx.markWithSession(f.s, f.kit.pane, state, f.kitFile);
    await waitUntil(`the row says ${want}`, async () => (await word()) === want, 30_000);
    assert.match((await kit.getAttribute("aria-label")) ?? "", long);
    assert.deepEqual(await cut(), [], `${want}: nothing is cut`);
  }
});
