// E2E of the cross-session decision inbox [lc116 D5]: from session A's room the inbox shows session B's waiting
// question and blocked agent; answering B's question reaches only B's lead, and B's "Open live terminal" opens read-only.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sleep, startHarness, waitUntil, waitMode, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askTeam, paneScreen } from "./roomaskfixture.ts";
import { askLine, clean, contexts, open, openRoom, plantQueue, waitTreeStatus } from "./roomteamfixture.ts";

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

test("all-sessions inbox: answer another session's question without touching this one's lead, and open the other session's blocked pane read-only", async () => {
  const a = await askTeam(h, fx);
  const b = await askTeam(h, fx);
  const now = Date.now();
  const aLine = askLine(a, "Which gateway does A use?", ["Alpha", "Beta"], "pA", now - 180_000);
  const bLine = askLine(b, "Which queue does B use?", ["One", "Two"], "pB", now - 120_000);
  plantQueue(h, a, [aLine]);
  plantQueue(h, b, [bLine]);
  // a two-pane tab for B: a one-pane tab on a desktop sends term.control by itself for the fill size (review P2-5)
  b.s.herdr("pane", "split", b.worker.pane, "--direction", "right", "--no-focus");
  fx.markWithSession(b.s, b.worker.pane, "blocked", b.workerFile);
  await waitTreeStatus(h, b.s, b.worker.pane, ["blocked"]);

  const { page, problems, log } = await open(h);
  page.setDefaultTimeout(20_000);
  await openRoom(page, h, a.s);
  const link = page.getByTestId("decision-inbox-link");
  await link.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await link.innerText()).trim(), "Decision inbox (2)", "A's question and B's blocked agent wait");
  const decisionsHref = `#/s/${encodeURIComponent(a.s.name)}/room/decisions`;
  assert.equal(await link.getAttribute("href"), `${decisionsHref}?scope=all`, "a blocked agent elsewhere opens All sessions");
  await link.click();
  await waitUntil("the all-sessions decisions route", async () => (await page.evaluate(() => location.hash)) === `${decisionsHref}?scope=all`, 15_000);

  const inbox = page.getByTestId("decision-inbox");
  await inbox.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("decision-scope-all").getAttribute("aria-pressed"), "true", "All sessions is on");
  assert.match((await inbox.innerText()).replace(/\s+/g, " "), /Open questions, results to review and blocked agents of all sessions\./);
  const coverage = page.getByTestId("decision-coverage");
  await coverage.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the coverage to finish", async () => /were read\.$/.test((await coverage.innerText()).trim()), 30_000);
  const listed = Object.keys(h.sessionList());
  assert.equal((await coverage.innerText()).replace(/\s+/g, " ").trim(), `All ${listed.length} sessions were read.`, `every listed session (${listed.join(", ")}) is read completely`);
  assert.ok(listed.includes(a.s.name) && listed.includes(b.s.name), "both teams are among the sessions read");

  const aGroup = page.locator(`.r-dec-group[data-session="${a.s.name}"]`);
  const bGroup = page.locator(`.r-dec-group[data-session="${b.s.name}"]`);
  await aGroup.waitFor({ state: "visible", timeout: 20_000 });
  await bGroup.waitFor({ state: "visible", timeout: 20_000 });
  assert.deepEqual(await page.locator(".r-dec-group").evaluateAll((els) => els.map((e) => e.getAttribute("data-session"))), [a.s.name, b.s.name], "this session first, then the other");
  assert.match(await aGroup.innerText(), /Which gateway does A use\?/, "A's question is listed");
  assert.match(await bGroup.innerText(), /Which queue does B use\?/, "B's question is listed");
  assert.match(await bGroup.innerText(), /Blocked, waiting for your approval\./, "B's blocked agent is listed");

  const bItems = bGroup.locator('li[data-testid^="decision-"]');
  await waitUntil("B's two items", async () => (await bItems.count()) === 2, 20_000);
  const bAsk = bItems.filter({ hasText: "Which queue does B use?" });
  assert.equal(await bAsk.count(), 1, "one item holds B's question");
  await sleep(700); // tapGuard: the list just appeared
  await bAsk.locator('button[data-testid^="decision-option-"]').nth(1).click(); // Two
  const bId = (JSON.parse(bLine) as { id: string }).id;
  const answer = `Answer to pB (${bId}): Two`;
  await waitUntil("the answer in B's lead pane", () => paneScreen(b, b.lead.pane).includes(answer), 30_000);
  assert.equal(paneScreen(b, b.lead.pane).split(answer).length - 1, 1, "B's lead receives the answer exactly once");
  assert.equal(paneScreen(a, a.lead.pane).includes("Answer to pB"), false, "A's lead receives nothing of B's answer");
  assert.equal(paneScreen(a, a.lead.pane).includes("Answer to pA"), false, "A's own question was not answered either");
  await waitUntil("B's answered question to leave the inbox", async () => !(await bGroup.innerText()).includes("Which queue does B use?"), 20_000);
  assert.equal((await bGroup.innerText()).includes("Blocked, waiting for your approval."), true, "B's blocked agent stays listed");
  assert.match(await aGroup.innerText(), /Which gateway does A use\?/, "A's question stays open");

  const blocked = bGroup.locator('li[data-testid^="decision-"]').filter({ hasText: "Blocked, waiting for your approval." });
  const terminal = blocked.locator('[data-testid^="decision-terminal-"]');
  await terminal.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await terminal.evaluate((el) => el.tagName.toLowerCase()), "a", "the inbox action is a plain link");
  assert.equal((await terminal.innerText()).trim(), "Open live terminal");
  const href = tabHref(b.s.name, b.worker.tab, b.worker.pane);
  assert.equal(await terminal.getAttribute("href"), href, "the link goes to B's pane route");
  const before = paneScreen(b, b.worker.pane);
  await terminal.click();
  await waitUntil("B's terminal route", async () => (await page.evaluate(() => location.hash)) === href, 15_000);
  const blockedPane = page.locator('.main [data-testid="pane"]').filter({ has: page.locator(".pill-blocked") }).first();
  await blockedPane.locator(".term-wrap").waitFor({ state: "visible", timeout: 20_000 });
  await waitMode(page, "observe");
  const take = blockedPane.getByTestId("take-control");
  await take.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("Take control to be live on B's blocked pane", () => take.isDisabled().then((d) => !d), 15_000);
  assert.match((await take.getAttribute("class")) ?? "", /(^|\s)primary(\s|$)/, "Take control is the bright action on B's blocked pane");
  const control = log.sent.filter((m) => (m.t === "term.control" && m.fill === undefined) || m.t === "term.takeover" || m.t === "term.input");
  assert.deepEqual(control, [], "the other session's inbox link never requested control (a size ask with fill is allowed; no plain term.control, takeover or input)");
  await blockedPane.locator(".term-wrap").click();
  await page.keyboard.type("echo OTHER-SESSION-MUST-NOT-RUN");
  await page.keyboard.press("Enter");
  await sleep(1500);
  assert.equal(paneScreen(b, b.worker.pane), before, "typed keys did not reach B's blocked pane");
  await clean(page, problems, log);
});
