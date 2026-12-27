// lc114-b1: browser tests for evidence beside Approve, "Review results", the next waiting result and the plain consequences [design B3/B4/B8].
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, guardStreams, openPage, sleep, waitUntil } from "./harness.ts";
import { createWorkRig, type WorkRig } from "./workrig.ts";
import { registerWorkHooks, rawWrite, waitAssignment, workAsk, type MissionsAnswer, type WorkAssignmentRow } from "./workhelpers.ts";

const contexts: BrowserContext[] = [];
let rig: WorkRig | undefined;
registerWorkHooks(contexts, () => rig, () => { rig = undefined; });

/** The task id of the root assignment of a raw assign.create result (the server's own naming). */
const rootTask = (aid: string): string => `w${aid}-backend`;

async function openDesktop(r: WorkRig): Promise<Page> {
  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return p.page;
}

/** A 390 px touch phone: no sideways scroll or overflowing controls, every visible control at least 44 px in both directions. */
async function assertTouchScreen(page: Page, where: string): Promise<void> {
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, `${where}: the phone is a coarse pointer`);
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`document scrolls sideways ${doc.scrollWidth}>${innerWidth}`);
    const visible = (x: Element): boolean => {
      const r = x.getBoundingClientRect();
      const cs = getComputedStyle(x);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (el.getClientRects().length === 0 || el.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue;
      const name = `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""} ${el.dataset.testid ?? ""}`;
      const x = getComputedStyle(el).overflowX;
      if ((x === "auto" || x === "scroll") && el.scrollWidth > el.clientWidth + 1) out.push(`${name} scrolls sideways ${el.scrollWidth}>${el.clientWidth}`);
      if (el.matches("a, button, input, select, textarea, summary, h1, h2, h3, p, li") && el.getBoundingClientRect().right > innerWidth + 1) out.push(`${name} ends at ${Math.round(el.getBoundingClientRect().right)}`);
    }
    for (const x of document.querySelectorAll("button, a[href], select, textarea, input, summary")) {
      if (x.matches('input[type="checkbox"], input[type="radio"], input[type="hidden"]')) continue;
      if (!visible(x) || x.closest(".sidebar:not(.open):not(.more-sheet)") !== null) continue;
      const r = x.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) {
        const what = `${x.tagName.toLowerCase()} ${x.getAttribute("data-testid") ?? x.getAttribute("aria-label") ?? (x.textContent ?? "").trim().slice(0, 30)}`;
        out.push(`tap target ${what} is ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return out;
  });
  assert.deepEqual(bad, [], `${where} at 390 px`);
}

async function openTouchPage(r: WorkRig): Promise<{ page: Page; problems: string[] }> {
  const context = await r.h.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await r.h.storageState() });
  contexts.push(context);
  await guardStreams(context);
  const problems: string[] = [];
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  return { page, problems };
}

test("work (t8a): evidence beside Approve, 'Send and queue rework', and the next version's 'You asked for'", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;
  r.setPlan("backend", { report: { name: "evidence-v1.md", text: "# Evidence\n\nEVIDENCE-V1-MARKER\n" }, summary: "First pass: evidence" });
  const res = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "a8a8a8a8b9b9c1c1", title: "Evidence report",
    text: "Write the evidence report body.", expect: "A report that proves the evidence section.",
    to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  });
  assert.equal(res.ok, true, `the assignment was accepted: ${JSON.stringify(res)}`);
  const aid = res.ids![0]!;
  const task = rootTask(aid);
  const reworkTask = `${task}-r1`;
  r.setPlan("backend", { report: { name: "evidence-v1.md", text: "# Evidence\n\nEVIDENCE-V2-MARKER\n" }, summary: "Second pass with the evidence table" }, reworkTask);
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  await waitAssignment(r, aid, (a) => a.assignment.state === "ready_for_review" && a.revisions.length === 1, "the first version ready for review");

  const page = await openDesktop(r);
  await page.goto(`${base}/deliverables/${aid}`);
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the first version's content", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("EVIDENCE-V1-MARKER"), 20_000);
  const evidence = page.getByTestId("deliverable-evidence");
  await evidence.waitFor({ state: "visible", timeout: 20_000 });
  const v1 = await evidence.innerText();
  assert.match(v1, /Requested/, "the request is labelled");
  assert.ok(v1.includes("A report that proves the evidence section."), `the expected outcome is preferred over the task text: ${JSON.stringify(v1)}`);
  assert.ok(!v1.includes("Write the evidence report body."), "the task text is not shown beside an expected outcome");
  assert.match(v1, /Delivered/, "the delivery is labelled");
  assert.ok(v1.includes("First pass: evidence") && v1.includes("1 file"), `the summary and file count are shown: ${JSON.stringify(v1)}`);
  assert.match(v1, /Independent review/, "the review state is labelled");
  assert.ok(v1.includes("No independent review of this version."), `no review is claimed: ${JSON.stringify(v1)}`);
  assert.ok(!v1.includes("You asked for"), "version 1 has no earlier change request");

  // B8: the request-changes form says what it will do
  await page.getByTestId("deliverable-changes").click();
  const noteBox = page.getByTestId("deliverable-note");
  await noteBox.waitFor({ state: "visible" });
  assert.equal((await page.locator("#w-sends").innerText()).trim(), "This queues a new task for Kit and uses model time. Only a question? Use Ask a question.");
  assert.equal((await page.getByTestId("deliverable-send").innerText()).trim(), "Send and queue rework");
  await noteBox.fill("Add the evidence table");
  await page.getByTestId("deliverable-send").click();
  await sleep(1_100); // the owner's writes are limited to two per second
  await waitUntil("the fake pi backend to finish the rework", () => r.actions("backend").filter((a) => a.action === "done").length >= 2, 45_000);
  const revised = await waitAssignment(r, aid, (a) => a.revisions.length === 2 && a.assignment.state === "ready_for_review", "the second version ready for review");
  assert.equal(revised.revisions[1]?.doneSummary, "Second pass with the evidence table");

  await page.getByTestId("deliverable-newest").waitFor({ state: "visible" });
  await page.getByTestId("deliverable-newest").click();
  await waitUntil("the second version's content", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("EVIDENCE-V2-MARKER"), 20_000);
  await waitUntil("the second version's evidence", async () => (await evidence.innerText()).includes("You asked for"), 20_000);
  const v2 = await evidence.innerText();
  assert.ok(v2.includes("Add the evidence table"), `version 2 shows the owner's last change request: ${JSON.stringify(v2)}`);
  assert.ok(v2.includes("Second pass with the evidence table") && v2.includes("1 file"), `version 2 shows its own delivery: ${JSON.stringify(v2)}`);
  assert.ok(v2.includes("No independent review of this version."), `version 2 shows its own review state: ${JSON.stringify(v2)}`);
});

test("work (t8b): independent review evidence and the Approve warnings for changes, an approval and an open review", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;
  r.setPlan("frontend", { report: false, done: false }); // review tasks wait until a task-specific plan says otherwise

  // --- a reviewer asked for changes: the warning says Approve overrules it, and the evidence has the verdict + summary ---
  const b = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "b8b8b8b8c9c9d1d1", title: "Needs tightening",
    text: "Write the proposal.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true, review: "frontend",
  });
  assert.equal(b.ok, true, `assignment B accepted: ${JSON.stringify(b)}`);
  const aidB = b.ids![0]!;
  const taskB = rootTask(aidB);
  const reviewB = `${taskB}-rev1`;
  r.setPlan("backend", { report: { name: "changes.md", text: "# Proposal\n\nCHANGES-MARKER\n" }, summary: "Proposal ready" }, taskB);
  r.setPlan("frontend", {
    report: false, done: false,
    commands: [["done", reviewB, "--summary", "Tighten the introduction", "--verdict", "changes"]],
  }, reviewB);
  await waitUntil("the fake pi backend to finish B", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  // the automatic review is a free-idle entry: the first one waits for the worker's idle minute; later ones deliver at once
  await waitAssignment(r, aidB, (a) => a.assignment.state === "changes_requested", "B with the reviewer's changes verdict", 90_000);
  await sleep(1_100);

  // --- a reviewer approved: no warning, the evidence names the approval and its summary ---
  const c = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "c8c8c8c8d9d9e1e1", title: "Approved proposal",
    text: "Write the approved proposal.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true, review: "frontend",
  });
  assert.equal(c.ok, true, `assignment C accepted: ${JSON.stringify(c)}`);
  const aidC = c.ids![0]!;
  const taskC = rootTask(aidC);
  const reviewC = `${taskC}-rev1`;
  r.setPlan("backend", { report: { name: "approved.md", text: "# Proposal\n\nAPPROVED-MARKER\n" }, summary: "Approved proposal ready" }, taskC);
  r.setPlan("frontend", {
    report: false, done: false,
    commands: [["done", reviewC, "--summary", "Looks good to ship", "--verdict", "approved"]],
  }, reviewC);
  await waitUntil("the fake pi backend to finish C", () => r.actions("backend").filter((a) => a.action === "done").length >= 2, 45_000);
  await waitAssignment(r, aidC, (a) => a.assignment.state === "ready_for_review" && a.chain.some((x) => x.kind === "review" && x.doneSummary === "Looks good to ship"), "C with the reviewer's approval");
  await sleep(1_100);

  // --- an open review: the warning says it may be accepted without the review, and the evidence says it was asked ---
  const a = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "d8d8d8d8e9e9f1f1", title: "Waiting for review",
    text: "Write the report under review.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true, review: "frontend",
  });
  assert.equal(a.ok, true, `assignment A accepted: ${JSON.stringify(a)}`);
  const aidA = a.ids![0]!;
  const taskA = rootTask(aidA);
  const reviewA = `${taskA}-rev1`;
  r.setPlan("backend", { report: { name: "open.md", text: "# Proposal\n\nOPEN-REVIEW-MARKER\n" }, summary: "Open review report" }, taskA);
  r.setPlan("frontend", { report: false, done: false }, reviewA);
  await waitUntil("the fake pi backend to finish A", () => r.actions("backend").filter((a) => a.action === "done").length >= 3, 45_000);
  await waitAssignment(r, aidA, (x) => x.assignment.state === "in_review" && x.chain.some((c) => c.kind === "review" && c.task === reviewA), "A waiting in review");

  const page = await openDesktop(r);

  await page.goto(`${base}/deliverables/${aidB}`);
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("B's content", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("CHANGES-MARKER"), 20_000);
  const warnB = page.getByTestId("deliverable-warning");
  await warnB.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await warnB.innerText()).trim(), "Ada asked for changes. Approving accepts this version anyway.");
  assert.equal(await page.getByTestId("deliverable-approve").isDisabled(), false, "Approve stays possible over a reviewer's changes");
  const evB = await page.getByTestId("deliverable-evidence").innerText();
  assert.match(evB, /Ada asked for changes:/, `the reviewer's verdict is named: ${JSON.stringify(evB)}`);
  assert.ok(evB.includes("Tighten the introduction"), `the reviewer's summary is shown: ${JSON.stringify(evB)}`);

  await page.goto(`${base}/deliverables/${aidC}`);
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("C's content", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("APPROVED-MARKER"), 20_000);
  const evC = await page.getByTestId("deliverable-evidence").innerText();
  assert.match(evC, /Ada approved:/, `the reviewer's approval is named: ${JSON.stringify(evC)}`);
  assert.ok(evC.includes("Looks good to ship"), `the approval summary is shown: ${JSON.stringify(evC)}`);
  assert.equal(await page.getByTestId("deliverable-warning").count(), 0, "an approving review adds no warning");

  await page.goto(`${base}/deliverables/${aidA}`);
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("A's content", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("OPEN-REVIEW-MARKER"), 20_000);
  const warnA = page.getByTestId("deliverable-warning");
  await warnA.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await warnA.innerText()).trim(), "Ada has not answered yet. Approving accepts it without that review; a review already queued still runs.");
  assert.equal(await page.getByTestId("deliverable-approve").isDisabled(), false, "Approve stays possible while the review is open");
  const evA = await page.getByTestId("deliverable-evidence").innerText();
  assert.ok(evA.includes("Asked Ada, no answer yet"), `the open review is named without a verdict: ${JSON.stringify(evA)}`);
});

test("work (t8c): on a phone approve, Next result with the list query, approve, and no other result is waiting", async () => {
  rig = await createWorkRig();
  const r = rig;
  const hashBase = `#/s/${encodeURIComponent(r.s.name)}`;
  const base = `${r.h.url}/${hashBase}`;
  r.setPlan("backend", { report: { name: "next.md", text: "# Next result\n\nNEXT-RESULT-MARKER\n" }, summary: "Review ready" });

  const first = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "e8e8e8e8f9f9a1a1", title: "First result",
    text: "Write the first result.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  });
  assert.equal(first.ok, true, `first assignment accepted: ${JSON.stringify(first)}`);
  const aid1 = first.ids![0]!;
  await sleep(1_100);
  const second = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "f8f8f8f8a9a9b1b1", title: "Second result",
    text: "Write the second result.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  });
  assert.equal(second.ok, true, `second assignment accepted: ${JSON.stringify(second)}`);
  const aid2 = second.ids![0]!;
  await waitUntil("the fake pi backend to finish both results", () => r.actions("backend").filter((a) => a.action === "done").length >= 2, 60_000);
  await waitAssignment(r, aid1, (a) => a.assignment.state === "ready_for_review", "result 1 ready");
  await waitAssignment(r, aid2, (a) => a.assignment.state === "ready_for_review", "result 2 ready");

  const { page, problems } = await openTouchPage(r);
  await page.goto(`${base}/deliverables/${aid1}?state=ready`);
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the first result in the viewer", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("NEXT-RESULT-MARKER"), 20_000);
  await page.getByTestId("deliverable-evidence").waitFor({ state: "visible", timeout: 20_000 });
  await assertTouchScreen(page, "deliverable with evidence");

  await page.getByTestId("deliverable-approve").tap();
  await waitAssignment(r, aid1, (a) => a.assignment.state === "done" && a.reviews.some((x) => x.verdict === "approved" && x.rev === 1), "the first result approved");
  const next = page.getByTestId("deliverable-next");
  await next.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await next.innerText()).trim(), "Next result (1 waiting)");
  const nextHref = (await next.getAttribute("href")) ?? "";
  assert.equal(nextHref, `${hashBase}/deliverables/${aid2}?state=ready`, "Next result opens the other waiting result and keeps the list's filter");
  await waitUntil("the focus to move to Next result", async () => await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "deliverable-next"), 10_000);
  await assertTouchScreen(page, "deliverable with Next result");

  await next.tap();
  await waitUntil("the next result in the viewer", async () => (await page.evaluate(() => location.hash)).startsWith(`${hashBase}/deliverables/${aid2}`), 20_000);
  await waitUntil("the second result's content", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("NEXT-RESULT-MARKER"), 20_000);
  await sleep(1_100); // the owner's writes are limited to two per second
  await page.getByTestId("deliverable-approve").tap();
  await waitAssignment(r, aid2, (a) => a.assignment.state === "done" && a.reviews.some((x) => x.verdict === "approved" && x.rev === 1), "the second result approved");
  await waitUntil("the no-other-result status", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("No other result is waiting."), 20_000);
  assert.match(await page.getByTestId("deliverable-viewer").innerText(), /No other result is waiting\./, "after the last result the viewer says nothing else waits");
  assert.equal(await page.getByTestId("deliverable-next").count(), 0, "there is no next result when the list is empty");
  await assertTouchScreen(page, "deliverable after the last decision");
  assert.deepEqual(problems, [], "no console or page error");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
});

test("work (t8d): briefing and While you were away say See completed work, then Review results opens the first waiting result", async () => {
  rig = await createWorkRig();
  const r = rig;
  const hashBase = `#/s/${encodeURIComponent(r.s.name)}`;
  const base = `${r.h.url}/${hashBase}`;
  r.setPlan("backend", { report: { name: "briefing.md", text: "# Briefing\n\nBRIEFING-MARKER\n" }, summary: "Briefing result" });

  // one finished result and nothing waiting: both links keep today's targets and say See completed work
  const done = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "a9a9a9a9b1b1c1c1", title: "Finished result",
    text: "Finish the report.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: false,
  });
  assert.equal(done.ok, true, `done assignment accepted: ${JSON.stringify(done)}`);
  const doneId = done.ids![0]!;
  await waitUntil("the fake pi backend to finish the done result", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  await waitAssignment(r, doneId, (a) => a.assignment.state === "done", "the finished result");

  const page = await openDesktop(r);
  await page.addInitScript((session: string) => {
    localStorage.setItem(`hw.room.away.${session}`, JSON.stringify({ leftAt: Date.now() - 11 * 60_000 }));
  }, r.s.name);
  await page.goto(`${base}/room`);
  await page.getByTestId("room-briefing").waitFor({ state: "visible", timeout: 30_000 });
  const briefResults = page.getByTestId("briefing-results");
  await briefResults.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await briefResults.innerText()).trim(), "See completed work");
  assert.equal(await briefResults.getAttribute("href"), `${hashBase}/room/messages`);

  const awayToggle = page.getByTestId("away-toggle");
  await awayToggle.waitFor({ state: "visible", timeout: 20_000 });
  await awayToggle.click();
  const awayResults = page.getByTestId("away-results");
  await awayResults.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await awayResults.innerText()).trim(), "See completed work");
  assert.equal(await awayResults.getAttribute("href"), `${hashBase}/room/queue`);

  // two results now wait: the link says Review results and opens the first waiting one, not the finished one
  await sleep(1_100);
  const wait1 = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "b9b9b9b9c1c1d1d1", title: "Waiting one",
    text: "Wait for approval one.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  });
  assert.equal(wait1.ok, true, `waiting one accepted: ${JSON.stringify(wait1)}`);
  const wait1Id = wait1.ids![0]!;
  await waitUntil("the fake pi backend to finish waiting one", () => r.actions("backend").filter((a) => a.action === "done").length >= 2, 60_000);
  await waitAssignment(r, wait1Id, (a) => a.assignment.state === "ready_for_review", "waiting one ready");
  await sleep(1_100);
  const wait2 = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "c9c9c9c9d1d1e1e1", title: "Waiting two",
    text: "Wait for approval two.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  });
  assert.equal(wait2.ok, true, `waiting two accepted: ${JSON.stringify(wait2)}`);
  const wait2Id = wait2.ids![0]!;
  await waitUntil("the fake pi backend to finish waiting two", () => r.actions("backend").filter((a) => a.action === "done").length >= 3, 60_000);
  await waitAssignment(r, wait2Id, (a) => a.assignment.state === "ready_for_review", "waiting two ready");

  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const firstWaiting: WorkAssignmentRow | undefined = missions.assignments.find((a) => a.state === "ready_for_review");
  assert.ok(firstWaiting !== undefined, `a waiting result is in the list: ${JSON.stringify(missions.assignments.map((a) => [a.id, a.state]))}`);
  const expectedHref = firstWaiting.deliverables[0]?.href ?? `${hashBase}/deliverables/${firstWaiting.id}`;
  assert.ok([wait1Id, wait2Id].includes(firstWaiting.id), "the first waiting row is one of the two new results");

  await page.reload();
  await page.getByTestId("room-briefing").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the briefing Review results link", async () => (await page.getByTestId("briefing-results").count()) > 0 && (await page.getByTestId("briefing-results").innerText()).trim() === "Review results", 20_000);
  assert.equal(await page.getByTestId("briefing-results").getAttribute("href"), expectedHref, "the briefing opens the first waiting result");
  await page.getByTestId("away-toggle").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("away-toggle").click();
  const awayResults2 = page.getByTestId("away-results");
  await awayResults2.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await awayResults2.innerText()).trim(), "Review results");
  assert.equal(await awayResults2.getAttribute("href"), expectedHref, "While you were away opens the first waiting result");

  await page.getByTestId("briefing-results").click();
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the first waiting result in the viewer", async () => (await page.evaluate(() => location.hash)).startsWith(expectedHref), 20_000);
  assert.equal(await page.getByTestId("deliverables-page").count(), 1, "the link lands on the deliverable viewer");
});
