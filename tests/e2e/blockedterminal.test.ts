// E2E of a blocked decision inbox entry [lc115]: its "Open live terminal" link opens the pane read-only,
// the pane header makes Take control the bright action, and typing reaches nothing.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sleep, startHarness, waitUntil, waitMode, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askTeam, paneScreen } from "./roomaskfixture.ts";
import { clean, contexts, open, openRoom, waitTreeStatus } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const tabHref = (session: string, tab: string, pane: string): string =>
  `#/s/${encodeURIComponent(session)}/t/${encodeURIComponent(tab)}/p/${encodeURIComponent(pane)}`;

test("blocked inbox entry: Open live terminal opens the pane read-only, Take control is offered and typed keys do not reach the pane", async () => {
  const t = await askTeam(h, fx);
  // a two-pane tab: a one-pane tab on a desktop sends term.control by itself for the fill size (review P2-5)
  t.s.herdr("pane", "split", t.worker.pane, "--direction", "right", "--no-focus");
  fx.markWithSession(t.s, t.worker.pane, "blocked", t.workerFile);
  await waitTreeStatus(h, t.s, t.worker.pane, ["blocked"]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const link = page.getByTestId("decision-inbox-link");
  await link.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await link.innerText()).trim(), "Decision inbox (1)", "the blocked agent is the one waiting item");
  const route = `#/s/${encodeURIComponent(t.s.name)}/room/decisions`;
  assert.equal(await link.getAttribute("href"), route, "no blocked agent in another session: the link stays in this session");
  await link.click();
  await waitUntil("the decisions route", async () => (await page.evaluate(() => location.hash)) === route, 15_000);
  const inbox = page.getByTestId("decision-inbox");
  await inbox.waitFor({ state: "visible", timeout: 20_000 });
  const entry = page.getByTestId("decision-0");
  await entry.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await entry.innerText(), /Blocked, waiting for your approval\./, "the blocked agent is listed");
  const terminal = entry.getByTestId("decision-terminal-0");
  await terminal.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await terminal.evaluate((el) => el.tagName.toLowerCase()), "a", "the inbox action is a plain link");
  assert.equal((await terminal.innerText()).trim(), "Open live terminal");
  const href = tabHref(t.s.name, t.worker.tab, t.worker.pane);
  assert.equal(await terminal.getAttribute("href"), href, "the link goes straight to the pane's route");
  const before = paneScreen(t, t.worker.pane);
  await terminal.click();
  await waitUntil("the terminal route", async () => (await page.evaluate(() => location.hash)) === href, 15_000);
  const blockedPane = page.locator('.main [data-testid="pane"]').filter({ has: page.locator(".pill-blocked") }).first();
  await blockedPane.locator(".term-wrap").waitFor({ state: "visible", timeout: 20_000 });
  await waitMode(page, "observe");
  const take = blockedPane.getByTestId("take-control");
  await take.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("Take control to be live on the blocked pane", () => take.isDisabled().then((d) => !d), 15_000);
  assert.equal(await take.isDisabled(), false, "Take control is offered on the blocked pane");
  assert.match((await take.getAttribute("class")) ?? "", /(^|\s)primary(\s|$)/, "Take control is the bright action of a blocked pane");
  const reply = blockedPane.getByTestId("pane-reply");
  await reply.waitFor({ state: "visible", timeout: 20_000 });
  assert.doesNotMatch((await reply.getAttribute("class")) ?? "", /(^|\s)primary(\s|$)/, "Reply is not the bright action of a blocked pane");
  const control = log.sent.filter((m) => (m.t === "term.control" && m.fill === undefined) || m.t === "term.takeover" || m.t === "term.input");
  assert.deepEqual(control, [], "the inbox link never requested control (a size ask with fill is allowed; no plain term.control, takeover or input)");
  await blockedPane.locator(".term-wrap").click();
  await page.keyboard.type("echo SHOULD-NOT-RUN");
  await page.keyboard.press("Enter");
  await sleep(1500);
  assert.equal(paneScreen(t, t.worker.pane), before, "typed keys did not reach the blocked pane");
  assert.ok(!(await blockedPane.locator(".xterm-rows").innerText({ timeout: 5000 }).catch(() => "")).includes("SHOULD-NOT-RUN"));
  await clean(page, problems, log);
});
