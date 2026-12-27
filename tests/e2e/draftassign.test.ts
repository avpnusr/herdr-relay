// E2E of "Make this an assignment" [lc115]: the lead's composer draft opens the New assignment form;
// Cancel keeps the draft byte for byte, recording clears it and sends no pane.prompt.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cspViolations, startHarness, waitUntil, type Harness, type Problems, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { askTeam } from "./roomaskfixture.ts";
import { contexts, open, openRoom, queueDir, type Team } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);

/** Like roomteamfixture.clean, but the read cooldowns ("limit" on feed, thread or lastmessage) are allowed with their own ref. */
async function cleanFeed(page: import("playwright-core").Page, problems: Problems, log: WsLog): Promise<void> {
  assert.deepEqual(problems.console, [], "no console errors");
  assert.deepEqual(problems.pageErrors, [], "no page errors");
  assert.deepEqual(await cspViolations(page), [], "no CSP violations");
  const errors = log.received.filter((m) => m.t === "error").map((m) => ({ code: String(m.code ?? ""), ref: String(m.ref ?? "") }));
  const bad = errors.filter((e) => e.code !== "no_conversation" && !(e.code === "limit" && (e.ref.startsWith("feed") || e.ref.startsWith("thread") || e.ref.startsWith("lastmessage:"))));
  assert.deepEqual(bad, [], "no unexpected error frames from the server");
}

/** The record and the queue CLI stub the assignment write needs in the harness's own HOME (never the real one). */
function assignmentSetup(t: Team): void {
  const home = h.home;
  const dataDir = join(home, ".local", "share", "herdr-webui");
  const teamDir = join(dataDir, "teams", t.s.name);
  mkdirSync(teamDir, { recursive: true, mode: 0o700 });
  chmodSync(teamDir, 0o700);
  const now = Date.now();
  const record = {
    v: 1, session: t.s.name, dir: t.proj, prefix: "lead", rev: 1,
    order: ["backend"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: t.lead.pane, rules: true },
    members: [{
      key: "backend", name: "Kit", avatar: "kit", role: "Backend developer", access: "write",
      model: "a/b", thinking: "low", prompt: { from: "own" }, promptRev: 0,
      pane: t.worker.pane, state: "active", joinedAt: now - 1000,
    }],
    former: [], history: [],
  };
  writeFileSync(join(teamDir, "record.json"), JSON.stringify(record), { mode: 0o600 });
  chmodSync(join(teamDir, "record.json"), 0o600);
  const localBin = join(home, ".local", "bin");
  mkdirSync(localBin, { recursive: true, mode: 0o700 });
  chmodSync(localBin, 0o700);
  const stub = join(localBin, "herdr-queue");
  writeFileSync(stub, "#!/bin/sh\nexit 127\n", { mode: 0o700 });
  chmodSync(stub, 0o700);
  queueDir(h);
  const teamFolder = join(t.proj, ".herdr-team");
  for (const d of [teamFolder, join(teamFolder, "briefs"), join(teamFolder, "reports")]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
}

test("draft assignment: Cancel keeps the composer draft, recording clears it and sends no pane.prompt", async () => {
  const t = await askTeam(h, fx);
  assignmentSetup(t);
  const { page, problems, log } = await open(h);
  page.setDefaultTimeout(20_000);
  await openRoom(page, h, t.s);
  const leadCard = page.getByTestId(`room-card-${t.lead.pane}`);
  await leadCard.waitFor({ state: "visible", timeout: 30_000 });
  await leadCard.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const field = page.getByTestId("room-hero-reply");
  await field.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await field.getAttribute("aria-label"), "Prompt for Milo", "the composer belongs to the lead");
  const draft = "Ship the weekly report\n\nInclude last month's totals.";
  await field.fill(draft);
  const button = page.getByTestId("draft-assign");
  await button.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await button.isDisabled(), false, "a non-empty draft can become an assignment");

  // Cancel: the draft stays byte for byte and the drawer reopens with the composer focused.
  await button.click();
  const dialog = page.getByTestId("assign-dialog");
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("assign-text").inputValue(), draft, "the form holds the draft text");
  await page.getByTestId("assign-cancel").click();
  await dialog.waitFor({ state: "detached", timeout: 20_000 });
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("room-hero-reply").inputValue(), draft, "Cancel kept the draft byte for byte");
  await waitUntil("the focus back in the composer", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "room-hero-reply"), 10_000);
  assert.equal(sent(log, "pane.prompt").length, 0, "the button and Cancel sent no prompt");

  // Record: the dialog closes on the receipt, the draft is gone and still no prompt was sent.
  await page.getByTestId("draft-assign").click();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("assign-text").inputValue(), draft, "the form still holds the draft text");
  await page.getByTestId("assign-submit").click();
  await dialog.waitFor({ state: "detached", timeout: 25_000 });
  const receipt = page.getByTestId("assign-receipt");
  await receipt.waitFor({ state: "visible", timeout: 15_000 });
  assert.match(await receipt.innerText(), /Recorded for Milo/, "the receipt names the recipient");
  assert.equal(sent(log, "pane.prompt").length, 0, "recording an assignment never sends the draft as a prompt");
  await page.getByTestId(`room-card-${t.lead.pane}`).click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const after = page.getByTestId("room-hero-reply");
  await after.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await after.inputValue(), "", "the recorded assignment cleared the draft");
  await cleanFeed(page, problems, log);
});
