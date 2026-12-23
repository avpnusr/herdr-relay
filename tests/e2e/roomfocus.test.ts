// E2E of Focus Mode [lc85 F5]: the desktop button hides the shell chrome, Exit and Escape leave it, and a phone has no button.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { clean, contexts, open, openRoom, plantQueue, team, waitCards, writeState } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const focused = (page: Parameters<typeof clean>[0]): Promise<boolean> => page.locator("html").evaluate((el) => el.classList.contains("is-focus"));

test("focus mode (desktop): Focus hides the sidebar, Exit and Escape leave it", async () => {
  const t = await team(h, fx);
  writeState(t);
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  const toggle = page.getByTestId("focus-toggle");
  const sidebar = page.getByTestId("sidebar").first();
  await toggle.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await toggle.innerText()).trim(), "Focus", "the button starts as Focus");
  assert.equal(await sidebar.isVisible(), true, "the sidebar is visible before Focus");
  await toggle.click();
  await waitUntil("Focus Mode on", () => focused(page), 10_000);
  assert.equal((await toggle.innerText()).trim(), "Exit focus", "the button becomes Exit focus");
  assert.equal(await sidebar.isVisible(), false, "Focus hides the sidebar");
  assert.equal(await page.getByTestId("room-briefing").isVisible(), true, "the room content stays");
  await toggle.click();
  await waitUntil("Focus Mode off", async () => !(await focused(page)), 10_000);
  assert.equal((await toggle.innerText()).trim(), "Focus", "the button returns to Focus");
  assert.equal(await sidebar.isVisible(), true, "the sidebar returns on Exit");
  await toggle.click();
  await waitUntil("Focus Mode on again", () => focused(page), 10_000);
  await page.keyboard.press("Escape");
  await waitUntil("Escape to leave Focus Mode", async () => !(await focused(page)), 10_000);
  assert.equal(await sidebar.isVisible(), true, "the sidebar returns after Escape");
  await clean(page, problems, log);
});

test("focus mode (phone): there is no Focus button", async () => {
  const t = await team(h, fx);
  writeState(t);
  const { page, problems, log } = await open(h, { width: 390, height: 844 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  await page.getByTestId("room-phone-nav").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("focus-toggle").count(), 0, "a phone shows no Focus button");
  assert.equal(await focused(page), false, "and Focus Mode is off");
  await clean(page, problems, log);
});

test("focus mode: a recorded mission shows only in Focus Mode", async () => {
  const t = await team(h, fx, { leadState: "idle" });
  writeState(t);
  plantQueue(h, t, [JSON.stringify({ t: "assign", id: "f0c0a001", task: "focus-one", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Write the report", mission: "checkout", dir: t.proj, ts: Date.now() - 60_000 })]);
  const { page, problems, log } = await open(h, { width: 1440, height: 900 });
  await openRoom(page, h, t.s);
  await waitCards(page, 2);
  const mission = page.getByTestId("focus-mission");
  assert.equal(await mission.count(), 0, "the mission is hidden outside Focus Mode");
  await page.getByTestId("focus-toggle").click();
  await waitUntil("Focus Mode on", () => focused(page), 10_000);
  await mission.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await mission.innerText()).replace(/[\u2066-\u2069]/g, "").trim(), "Mission: checkout", "Focus Mode shows the recorded mission");
  await clean(page, problems, log);
});
