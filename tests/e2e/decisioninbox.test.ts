// E2E of the decision inbox [lc85 F1/F4]: open asks of the open session plus blocked agents of running sessions, the closes-all note, and answering through the inbox.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sleep, startHarness, waitUntil, type Harness } from "./harness.ts";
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

test("decision inbox: two open questions show the closes-all note, an answer from the inbox sends once, and a blocked agent is listed", async () => {
  const t = await askTeam(h, fx);
  const now = Date.now();
  plantQueue(h, t, [
    askLine(t, "Which database should the release use?", ["Use Postgres", "Use SQLite"], "p5-db", now - 120_000),
    askLine(t, "Which UI should ship?", ["Light", "Dark"], "p5-ui", now - 60_000),
  ]);
  fx.markWithSession(t.s, t.worker.pane, "blocked", t.workerFile);
  await waitTreeStatus(h, t.s, t.worker.pane, ["blocked"]);
  const { page, problems, log } = await open(h);
  await openRoom(page, h, t.s);
  const link = page.getByTestId("decision-inbox-link");
  await link.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await link.innerText()).trim(), "Decision inbox (3)", "two open questions and one blocked agent wait");
  await link.click();
  await waitUntil("the decisions route", async () => (await page.evaluate(() => location.hash)) === `#/s/${encodeURIComponent(t.s.name)}/room/decisions`, 15_000);
  const inbox = page.getByTestId("decision-inbox");
  await inbox.waitFor({ state: "visible", timeout: 20_000 });
  const text = (await inbox.innerText()).replace(/\s+/g, " ");
  assert.match(text, /Open questions of .* and blocked agents of all running sessions\./, "the inbox says what it lists");
  assert.match(text, /Questions from other sessions appear when you open them\./, "the other-sessions note is shown");
  assert.match(text, /Any answer or message to the lead closes all its open questions\. Answer them together in the conversation\./, "two open questions show the closes-all sentence");
  await page.getByTestId("decision-2").waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await page.getByTestId("decision-0").innerText(), /Which database should the release use\?/, "the oldest question is first");
  assert.match(await page.getByTestId("decision-1").innerText(), /Which UI should ship\?/, "the newer question follows");
  assert.match(await page.getByTestId("decision-2").innerText(), /Blocked, waiting for your approval\./, "the blocked agent is listed");
  assert.equal(await page.getByTestId("decision-2").locator('[data-testid^="decision-option-"]').count(), 0, "a blocked agent has no answer options");
  await sleep(700); // tapGuard: the list just appeared
  await page.getByTestId("decision-option-0-1").click(); // Use SQLite
  await waitUntil("the answer in the lead pane", () => paneScreen(t, t.lead.pane).includes("Answer to p5-db: Use SQLite"), 30_000);
  const screen = paneScreen(t, t.lead.pane);
  assert.equal((screen.match(/Answer to p5-db: Use SQLite/g) ?? []).length, 1, "the inbox sends the answer exactly once");
  assert.equal(screen.includes("Answer to p5-ui"), false, "no other question was answered");
  await waitUntil("the answered question to leave the inbox", async () => !(await inbox.innerText()).includes("Which database should the release use?"), 20_000);
  const after = await inbox.innerText();
  assert.equal(after.includes("Which UI should ship?"), true, "the other question stays open");
  assert.equal(after.includes("Blocked, waiting for your approval."), true, "the blocked agent stays listed");
  await clean(page, problems, log);
});
