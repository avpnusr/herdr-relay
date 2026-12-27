// E2E of the receipt after giving an assignment [lc114-b2]: the dialog closes on a successful assign, the non-modal receipt names what was recorded, and a page change closes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, waitUntil } from "./harness.ts";
import { createWorkRig, type WorkRig } from "./workrig.ts";
import { registerWorkHooks, workAsk, type WorkMembersAnswer } from "./workhelpers.ts";

const contexts: BrowserContext[] = [];
let rig: WorkRig | undefined;
registerWorkHooks(contexts, () => rig, () => { rig = undefined; });

async function openRoomPage(r: WorkRig): Promise<Page> {
  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await p.page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/room`);
  await p.page.getByTestId("new-assignment").waitFor({ state: "visible", timeout: 30_000 });
  return p.page;
}

/** The receipt's state line is one of the recorded states, never a guessed "Delivered" while queued. */
const receiptStates = /^(In the queue|Waiting: .+|Delivered to Kit|Kit is working on it|Queued|Open|Delivered|Working|No result yet|Stopping|In review|Ready for your review|Changes requested|Done|Cancelled)$/;

test("assign receipt (a): assigning to a teammate shows the receipt and a page change closes it", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("backend", { report: false, summary: "Receipt test done" });
  const page = await openRoomPage(r);
  await page.getByTestId("new-assignment").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "visible" });
  await page.getByTestId("assign-team").click();
  await page.getByTestId("assign-member-backend").click();
  await page.getByTestId("assign-text").fill("Check the receipt of this assignment");
  await page.getByTestId("assign-submit").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached", timeout: 20_000 });
  const receipt = page.getByTestId("assign-receipt");
  await receipt.waitFor({ state: "visible", timeout: 15_000 });
  const text = await receipt.innerText();
  assert.match(text, /Recorded for Kit/, `the receipt names the recipient: ${JSON.stringify(text)}`);
  assert.equal(await receipt.getByRole("link", { name: "Open assignment" }).count(), 1, "the receipt offers Open assignment");
  await waitUntil("the receipt's state line", async () => {
    const line = receipt.locator("p").nth(1);
    return (await line.count()) === 1 && receiptStates.test((await line.innerText()).trim());
  }, 20_000);
  // a hash change (a page change inside the app) closes the receipt
  await page.getByTestId("nav-queue").click();
  await waitUntil("the worker queue route", async () => (await page.evaluate(() => location.hash)).endsWith("/room/queue"), 15_000);
  await receipt.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(await page.getByTestId("assign-receipt").count(), 0, "a page change closes the receipt");
});

test("assign receipt (b): with a working lead Queue instead records the same draft and the receipt says Recorded for Milo", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.mark("lead", "working");
  await waitUntil("work.members to show the lead working", async () => {
    const m = await workAsk<WorkMembersAnswer>(r, { t: "work.members", session: r.s.name }, "work.members");
    return m.lead?.working === true;
  }, 30_000);
  const page = await openRoomPage(r);
  await page.getByTestId("new-assignment").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "visible" });
  await page.getByTestId("assign-text").fill("Queued for the working lead");
  await page.getByTestId("assign-submit").click();
  const queue = page.getByTestId("assign-queue");
  await queue.waitFor({ state: "visible", timeout: 10_000 });
  assert.match(await page.getByTestId("assign-dialog").innerText(), /Queue instead: Milo gets it when this turn ends\./, "the steer question says when the queue delivers");
  await queue.click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached", timeout: 20_000 });
  const receipt = page.getByTestId("assign-receipt");
  await receipt.waitFor({ state: "visible", timeout: 15_000 });
  assert.match(await receipt.innerText(), /Recorded for Milo/, "the receipt names the lead");
  await waitUntil("the receipt to say the work is queued", async () => /^(In the queue|Waiting: .+)$/.test((await receipt.locator("p").nth(1).innerText()).trim()), 20_000);
  assert.equal(r.typed("lead").length, 0, "Queue instead sends nothing into the running turn");
  // Close takes it away too.
  await receipt.getByRole("button", { name: "Close" }).click();
  await receipt.waitFor({ state: "detached", timeout: 10_000 });
});
