// lc98-t8: split from work.test.ts; shared setup is in workhelpers.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { encodeQueueEvent, goText, parseQueueLine } from "../../src/shared/queue.ts";
import { cspViolations, guardStreams, openPage, rawClient, sleep, waitUntil } from "./harness.ts";
import { createWorkRig, WORK_PREFIX, type WorkRig } from "./workrig.ts";
import { editorState } from "../../src/server/editorstate.ts";
import { registerWorkHooks, rawWrite, waitAssignment, waitMission, workAsk, type Answer, type AssignmentView, type EntryView, type JournalAnswer, type JournalEvent, type MissionsAnswer, type QueueLogEvent, type QueueWorkerView, type WorkAssignmentAnswer, type WorkAssignmentRow, type WorkMembersAnswer, type WorkMissionAnswer, type WorkMissionCard } from "./workhelpers.ts";

const contexts: BrowserContext[] = [];
let rig: WorkRig | undefined;
registerWorkHooks(contexts, () => rig, () => { rig = undefined; });

test("work (t4a): a result without files is reviewed from the Room banner and approved", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("backend", { report: false, summary: "Checked without files" });
  const res = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "c1c2c3c4d5d6e7e8", title: "Review the checklist",
    text: "Review the checklist without any file.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true,
  });
  assert.equal(res.ok, true, `the assignment was accepted: ${JSON.stringify(res)}`);
  const aid = res.ids![0]!;
  await waitUntil("the fake pi backend to finish without files", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  const ready = await waitAssignment(r, aid, (a) => a.assignment.state === "ready_for_review" && a.revisions.length === 1 && a.revisions[0]!.files.length === 0, "the result waiting for review without files");
  assert.equal(ready.revisions[0]?.files.length, 0, "the version has no files");

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;

  // --- the result is an item of the Room's one attention banner ------------------------------------
  await page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/room`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 30_000 });
  const hero = page.getByTestId("room-hero");
  await hero.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the review item in the Room banner", async () => {
    const t = await hero.innerText();
    return t.includes("Ready for your review") && t.includes("Review the checklist");
  }, 20_000);
  const link = page.getByTestId("room-hero-review");
  assert.match((await link.getAttribute("href")) ?? "", new RegExp(`/deliverables/${aid}$`), "the banner links to the deliverable viewer of the result");
  await link.click();

  // --- the viewer opens for a revision without files and approves it -------------------------------
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the viewer to say that no files were handed in", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("No files were handed in with this version."), 20_000);
  assert.equal(await page.getByTestId("deliverable-viewer").getAttribute("aria-label"), "Review the checklist");
  const approve = page.getByTestId("deliverable-approve");
  await approve.waitFor({ state: "visible" });
  assert.equal(await approve.isDisabled(), false, "approve is offered for a result without files");
  await approve.click();
  const done = await waitAssignment(r, aid, (a) => a.assignment.state === "done" && a.reviews.some((x) => x.verdict === "approved" && x.rev === 1), "the result approved without files");
  assert.equal(done.assignment.state, "done");
});

test("work (t4b): a mission's usage and estimated cost counts a bar inside one assignment", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("backend", { report: false, summary: "Measured work done" });
  const res = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "d1d2d3d4e5e6f7f8", title: "Measure the work",
    text: "Measure the work and report no files.", to: [{ key: "backend" }], newMission: "Usage mission", pri: "normal", start: "now", approval: false,
  });
  assert.equal(res.ok, true, `the assignment was accepted: ${JSON.stringify(res)}`);
  const aid = res.ids![0]!;
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  await waitAssignment(r, aid, (a) => a.assignment.state === "done", "the assignment done");

  // The journal knows when the assignment was sent; a planted pi session file holds one bar inside that span.
  const journal = await workAsk<JournalAnswer>(r, { t: "work.journal", session: r.s.name, from: 0, to: Date.now() + 60_000 }, "work.journal");
  const assigned = journal.events.find((e) => e.assignment === aid && e.kind === "assigned");
  assert.ok(assigned !== undefined, `the assigned event: ${JSON.stringify(journal.events)}`);
  const from = assigned.sentAt ?? assigned.ts;
  const root = join(r.home, ".pi", "agent", "sessions", "t4-usage");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const iso = (ms: number): string => new Date(ms).toISOString();
  const L = (o: unknown): string => JSON.stringify(o);
  const lines = [
    L({ type: "session", version: 3, id: "t4-usage-backend", timestamp: iso(from), cwd: r.project }),
    L({ type: "session_info", name: `${r.s.name}.backend`, timestamp: iso(from) }),
    L({ type: "message", timestamp: iso(from), message: { role: "user" } }),
    L({ type: "message", timestamp: iso(from + 5), message: { role: "assistant", stopReason: "stop", model: "a/b", usage: { cost: { total: 0.04 } } } }),
  ];
  writeFileSync(join(root, "0001_backend.jsonl"), lines.join("\n") + "\n", { mode: 0o600 });
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const mission = missions.missions.find((m) => m.title === "Usage mission");
  assert.ok(mission !== undefined, `the mission: ${JSON.stringify(missions.missions)}`);
  await sleep(5200); // the timeline scanner caches for 5 seconds

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/missions/${mission.id}`);
  await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("mission-total-usage").locator("summary").click();
  await waitUntil("the mission total usage", async () => (await page.getByTestId("mission-total-usage").innerText()).includes("At least $0.04, from 1 of 1 assignments (pi's estimate)"), 30_000);
  const row = page.getByTestId("mission-row").filter({ hasText: "Measure the work" });
  await row.locator("button.w-row-head").click();
  await row.getByTestId("mission-usage").locator("summary").click();
  await waitUntil("the row usage", async () => (await row.getByTestId("mission-usage").innerText()).includes("At least $0.04 (pi's estimate)"), 20_000);
});

test("work (t4c): the addressed queue row shows the records' history of its assignment", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("backend", { progress: [{ frac: "1/1", label: "Writing the history report" }], report: { name: "history.md", text: "# History\n\nHISTORY-MARKER\n" }, summary: "History done" });
  const res = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "e1e2e3e4f5f6a7a8", title: "History task",
    text: "Produce a history report.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: false,
  });
  assert.equal(res.ok, true, `the assignment was accepted: ${JSON.stringify(res)}`);
  const aid = res.ids![0]!;
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const row = missions.assignments.find((a) => a.title === "History task");
  assert.ok(row !== undefined, `the assignment row: ${JSON.stringify(missions.assignments.map((a) => a.title))}`);
  const task = row.parts[0]!.task;
  await waitAssignment(r, aid, (a) => a.assignment.state === "done" && a.history.length >= 3, "the assignment done with history");

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/queue/${aid}`);
  await page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 30_000 });
  const ui = page.getByTestId(`work-row-backend-${task}`);
  await ui.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the addressed row to be open", async () => (await ui.locator("button.w-row-head").getAttribute("aria-expanded")) === "true", 15_000);
  const history = ui.getByTestId("assignment-history");
  await history.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the history lines", async () => (await history.locator("li").count()) >= 3 && /assigned/.test(await history.innerText()) && /done/.test(await history.innerText()), 20_000);
  assert.match(await history.innerText(), /Kit/, "the history names the worker");
  assert.equal(await ui.locator("a", { hasText: "Open history" }).count(), 0, "the addressed row shows the history instead of the link to it");
});

test("work (t4d): Turn into mission creates a mission linked to the idea", async () => {
  rig = await createWorkRig();
  const r = rig;
  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/ideas`);
  await page.getByTestId("ideas-view").waitFor({ state: "visible", timeout: 30_000 });
  const text = "Ship the guest checkout";
  await page.getByTestId("ideas-add").click();
  await page.getByTestId("idea-dialog").waitFor();
  await page.getByTestId("idea-kind-task").click();
  await page.getByTestId("idea-text").fill(text);
  await page.getByTestId("idea-add").click();
  await page.getByTestId("idea-dialog").waitFor({ state: "detached" });
  const ideaRow = page.getByTestId("idea-row").filter({ hasText: text }).first();
  await ideaRow.waitFor({ state: "visible", timeout: 20_000 });
  const ideaId = await ideaRow.getAttribute("data-id");
  assert.ok(ideaId !== undefined && ideaId !== "", "the idea has an id");
  const head = ideaRow.locator(".idea-head");
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await ideaRow.getByTestId("idea-mission").click();

  // the mission editor starts with the idea's words
  const editor = page.getByTestId("mission-editor");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("mission-title").inputValue(), text, "the title comes from the idea");
  assert.match(await page.getByTestId("mission-objective").inputValue(), /Ship the guest checkout/);
  await page.getByTestId("mission-criteria").fill("Checkout works for a guest");
  await page.getByTestId("mission-save").click();
  await editor.waitFor({ state: "detached", timeout: 20_000 });
  await page.getByTestId("idea-mission-made").waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await page.getByTestId("idea-mission-made").innerText(), /Mission created from the idea\./);

  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const card = missions.missions.find((m) => m.title === text);
  assert.ok(card !== undefined, `the mission exists: ${JSON.stringify(missions.missions)}`);
  const detail = await workAsk<{ t: string; mission: { title: string; objective: string; criteria: string[]; ideas: string[] } }>(r, { t: "work.mission", session: r.s.name, id: card.id }, "work.mission");
  assert.deepEqual(detail.mission.ideas, [ideaId], "the mission keeps the source idea linked");
  assert.deepEqual(detail.mission.criteria, ["Checkout works for a guest"]);
  await page.getByTestId("idea-mission-made").locator("a").click();
  await page.getByTestId("missions-page").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("mission-card").filter({ hasText: text }).waitFor({ state: "visible", timeout: 20_000 });
});

test("work (t4e): a later revision without a review asks for one by hand and queues the configured reviewer", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("backend", { report: { name: "report.md", text: "# Review me\n\nREVIEW-REQUEST-V1\n" }, summary: "First pass done" });
  r.setPlan("frontend", { report: false, done: false }); // the review is queued but never finished by the fake pi
  const res = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "f1f2f3f4a5a6b7b8", title: "Review me",
    text: "Write a report that needs a review.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: true, review: "frontend",
  });
  assert.equal(res.ok, true, `the assignment was accepted: ${JSON.stringify(res)}`);
  const aid = res.ids![0]!;
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const row = missions.assignments.find((a) => a.title === "Review me");
  assert.ok(row !== undefined, `the row: ${JSON.stringify(missions.assignments.map((a) => a.title))}`);
  const task = row.parts[0]!.task;
  const logFile = join(r.queue, `${r.s.name}.jsonl`);
  const log = (): QueueLogEvent[] => readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as QueueLogEvent);

  // The done queues the automatic review of revision 1; wait for it before a late file adds revision 2.
  await waitUntil("the automatic review of revision 1", () => log().some((e) => e.task === `${task}-rev1`), 30_000);
  const late = join(r.project, ".herdr-team", "reports", "late.txt");
  writeFileSync(late, "LATE-REVIEW-FILE\n", { mode: 0o600 });
  const delivered = r.cli(["deliver", task, ".herdr-team/reports/late.txt"], { pane: r.roles.backend!.pane });
  assert.equal(delivered.status, 0, `late deliver: ${JSON.stringify(delivered)}`);
  assert.match(delivered.stdout, new RegExp(`^ok ${task} 1 file handed in backend`), `late deliver output: ${JSON.stringify(delivered)}`);
  const unreviewed = await waitAssignment(r, aid, (a) => a.revisions.length === 2 && a.assignment.notReviewed === true, "revision 2 marked not reviewed");
  assert.equal(unreviewed.assignment.notReviewed, true);
  assert.equal(log().some((e) => e.task === `${task}-rev2`), false, "no automatic review for a late revision");

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/queue/${aid}`);
  await page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 30_000 });
  const ui = page.getByTestId(`work-row-backend-${task}`);
  await ui.waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the Not reviewed tag on the row", async () => (await ui.innerText()).includes("Not reviewed"), 20_000);
  await ui.getByTestId("review-ask").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await ui.getByTestId("review-reviewer").count(), 0, "no reviewer picker while the configured reviewer can be asked");
  await ui.getByTestId("review-request").click();
  await waitUntil("the manual review of revision 2 to be queued for the configured reviewer", () => log().some((e) => e.task === `${task}-rev2` && e.worker === "frontend"), 20_000);
  const cleared = await waitAssignment(r, aid, (a) => a.assignment.notReviewed !== true, "the review requested clears Not reviewed");
  assert.equal(cleared.assignment.notReviewed, undefined);
  // "Review requested." is shown by ReviewRequest; the row refresh that clears the tag may remove it first, so only check it when still there.
  if ((await ui.getByTestId("review-said").count()) > 0) assert.match(await ui.getByTestId("review-said").innerText(), /Review requested\./);
});


test("work (t5): a timeline bar whose period covers an assignment shows its title", async () => {
  rig = await createWorkRig();
  const r = rig;
  for (const role of ["lead", "backend", "frontend"]) r.setPlan(role, { report: false, done: false });
  const res = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "1a2b3c4d5e6f7a8b", title: "Fix cart",
    text: "Fix the cart total for a guest.", to: [{ key: "backend" }], pri: "normal", start: "now", approval: false,
  });
  assert.equal(res.ok, true, `the assignment was accepted: ${JSON.stringify(res)}`);
  const aid = res.ids![0]!;
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const row = missions.assignments.find((a) => a.title === "Fix cart");
  assert.ok(row !== undefined, `the row: ${JSON.stringify(missions.assignments.map((a) => a.title))}`);
  const task = row.parts[0]!.task;
  await waitUntil("GO in the backend pane", () => r.typed("backend").some((l) => l.text.includes(`GO ${task}:`)), 30_000);

  // Backdate the assignment by 30 minutes: the work period then lies inside its open span.
  const logFile = join(r.queue, `${r.s.name}.jsonl`);
  const shift = 30 * 60_000;
  const shifted = readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => {
    const e = parseQueueLine(line);
    assert.ok(e !== undefined, `queue line parses: ${line.slice(0, 80)}`);
    if ("ts" in e && typeof e.ts === "number") e.ts -= shift;
    return encodeQueueEvent(e).trimEnd();
  });
  writeFileSync(logFile, shifted.join("\n") + "\n");
  const journal = await workAsk<JournalAnswer>(r, { t: "work.journal", session: r.s.name, from: 0, to: Date.now() + 60_000 }, "work.journal");
  const assigned = journal.events.find((e) => e.kind === "assigned" && e.assignment === aid);
  assert.ok(assigned?.sentAt !== undefined, `the assigned event is read fresh: ${JSON.stringify(journal.events)}`);
  const sentAt = assigned.sentAt;
  assert.ok(sentAt < Date.now() - 25 * 60_000, "the backdated sentAt is what the real server now reports");

  // One backend lane with two periods: one before the assignment (no title) and one inside it (its title).
  const dir = join(r.home, ".pi", "agent", "sessions", "t5-backend");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const iso = (ms: number): string => new Date(ms).toISOString();
  const L = (o: unknown): string => JSON.stringify(o);
  const earlyS = sentAt - 20 * 60_000, earlyE = sentAt - 10 * 60_000;
  const barS = sentAt + 60_000, barE = sentAt + 11 * 60_000;
  const turn = (s: number, e: number): string[] => [
    L({ type: "message", timestamp: iso(s), message: { role: "user" } }),
    L({ type: "message", timestamp: iso(s + (e - s) * 0.2), message: { role: "assistant", stopReason: "toolUse", model: "claude-sonnet-4-5", usage: { cost: { total: 0.01 } } } }),
    L({ type: "message", timestamp: iso(e), message: { role: "assistant", stopReason: "stop", model: "claude-sonnet-4-5", usage: { cost: { total: 0.01 } } } }),
  ];
  writeFileSync(join(dir, "0001_backend.jsonl"), [
    L({ type: "session", version: 3, id: "t5-backend", timestamp: iso(earlyS), cwd: r.project }),
    L({ type: "session_info", name: `${r.s.name}.backend`, timestamp: iso(earlyS) }),
    ...turn(earlyS, earlyE),
    ...turn(barS, barE),
  ].join("\n") + "\n", { mode: 0o600 });
  await sleep(5_500); // the timeline scanner caches its walk for 5 seconds

  const p = await openPage(r.h, true, { width: 1200, height: 900 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${r.h.url}/#/timeline`);
  await page.getByTestId("timeline-view").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("timeline-range-7d").click();
  await waitUntil("the 7 days chip", async () => (await page.getByTestId("timeline-range-7d").getAttribute("aria-pressed")) === "true", 10_000);
  await waitUntil("the two backend bars", async () => (await page.getByTestId("timeline-bar").count()) === 2, 30_000);
  const labels = await page.getByTestId("timeline-bar").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  const titledIndex = labels.findIndex((l) => l.startsWith("Fix cart, "));
  const untitledIndex = labels.findIndex((l) => !l.startsWith("Fix cart, "));
  assert.ok(titledIndex >= 0, `the bar inside the assignment carries its title: ${JSON.stringify(labels)}`);
  assert.ok(untitledIndex >= 0, `the bar outside every assignment carries only its time range: ${JSON.stringify(labels)}`);
  assert.match(labels[untitledIndex]!, /^\d{2}:\d{2}-\d{2}:\d{2}, 10m$/, `the untitled bar's label: ${labels[untitledIndex]}`);
  assert.match(labels[titledIndex]!, /^Fix cart, \d{2}:\d{2}-\d{2}:\d{2}, 10m$/, `the titled bar's label: ${labels[titledIndex]}`);
  const shown = await page.getByTestId("timeline-bar").nth(titledIndex).evaluate((el) => el.parentElement?.querySelector("svg.tl-bar-text text")?.textContent ?? "");
  assert.equal(shown, "Fix cart", "the bar's own visible label is its title");

  await page.getByTestId("timeline-bar").nth(untitledIndex).click();
  await page.getByTestId("timeline-card").waitFor({ state: "visible", timeout: 10_000 });
  assert.match(await page.getByTestId("timeline-card").innerText(), /No recorded assignment/, "the old demo timing shows why: no matching assignment");
  await page.getByTestId("timeline-bar").nth(titledIndex).click();
  const entry = page.getByTestId("activity-entry").filter({ hasText: "Fix cart" }).first();
  await entry.waitFor({ state: "visible", timeout: 10_000 });
  assert.match(await entry.innerText(), /You gave Fix cart to Kit/, "the matching assignment's entry is shown under the chart");
});
