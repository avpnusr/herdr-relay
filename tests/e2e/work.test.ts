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

test("work (t1): a brief added by the lead CLI is delivered to a free role, done and shown in the Queue page data", async () => {
  rig = await createWorkRig();
  const task = "work-one";
  const title = "Write the report";
  const brief = rig.writeBrief(task, `# ${task}\n\nWrite the report for the owner.\n\nRun the queue CLI from the checkout when done.\n`);
  rig.setPlan("backend", {
    progress: [
      { frac: "1/2", label: "Reading the brief" },
      { frac: "2/2", label: "Writing the report" },
    ],
    report: { name: "result.md", text: "REPORT-CONTENT-T1\n" },
    summary: "Done in t1",
  });

  // The lead CLI adds the brief (and folds the title into an assignment).
  const add = rig.cli(["add", "backend", brief, "--title", title]);
  assert.equal(add.status, 0, `add failed: ${JSON.stringify(add)}`);
  assert.match(add.stdout, /^added [0-9a-f]{8}\n$/);
  assert.equal(rig.typed("backend").length, 0, "the brief is queued, not delivered before the free idle minute");

  const queued = (await rig.queueAnswer()) as unknown as Answer;
  assert.equal(queued.state, "ok", `queue answer: ${JSON.stringify(queued)}`);
  const qw = queued.workers.find((w) => w.worker === "backend");
  assert.ok(qw !== undefined, `backend in the queue answer: ${JSON.stringify(queued.workers)}`);
  assert.equal(qw.queuedCount, 1, "the brief waits in backend's queue");
  assert.equal(qw.queued[0]?.task, task);
  assert.equal(qw.doneCount, 0);
  assert.equal(qw.running, undefined);

  // The server's own queue tick delivers the exact goText once backend has been idle for a minute.
  await waitUntil("the server to deliver the GO line to backend", () => rig!.typed("backend").length > 0, 120_000);
  const typed = rig.typed("backend");
  assert.equal(typed.length, 1, `one GO line typed: ${JSON.stringify(typed)}`);
  assert.equal(typed[0]!.text, goText({ task, brief, prefix: WORK_PREFIX }), "the exact goText was typed into the worker's pane");
  assert.equal(rig.typed("frontend").length, 0, "the other free role got nothing");

  // The fake pi reads the brief and follows the scripted plan with the real CLI.
  await waitUntil("the fake pi to finish the scripted plan", () => rig!.actions("backend").some((a) => a.action === "done"), 30_000).catch((e: Error) => {
    throw new Error(`${e.message}: actions=${JSON.stringify(rig!.actions("backend"))} typed=${JSON.stringify(rig!.typed("backend"))}`);
  });
  const actions = rig.actions("backend");
  const briefRead = actions.find((a) => a.action === "brief");
  assert.equal(briefRead?.ok, true, `the fake pi read the brief: ${JSON.stringify(actions)}`);
  const progress = actions.filter((a) => a.action === "progress");
  assert.equal(progress.length, 2, `two progress calls: ${JSON.stringify(progress)}`);
  for (const p of progress) assert.equal(p.status, 0, `progress wrote through the CLI: ${JSON.stringify(p)}`);
  assert.equal(progress[0]?.out, `ok ${task} 1/2 backend`);
  assert.equal(progress[1]?.out, `ok ${task} 2/2 backend`);
  const done = actions.find((a) => a.action === "done");
  assert.equal(done?.status, 0, `done wrote through the CLI: ${JSON.stringify(done)}`);
  assert.equal(done?.out, `ok ${task} done`);
  const reportFile = join(rig.project, ".herdr-team", "reports", "result.md");
  assert.equal(readFileSync(reportFile, "utf8"), "REPORT-CONTENT-T1\n", "the report was written under .herdr-team/reports/");

  // The real queue log holds sent, progress and done (with the report).
  const logFile = join(rig.queue, `${rig.s.name}.jsonl`);
  assert.ok(existsSync(logFile), "the queue log exists in the temp queue dir");
  const events = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(events.filter((e) => e.t === "add" && e.task === task).length, 1, "one add");
  assert.equal(events.filter((e) => e.t === "sent").length, 1, "one sent (write-ahead)");
  assert.equal(events.filter((e) => e.t === "progress" && e.task === task).length, 2, "two progress events");
  const doneEv = events.find((e) => e.t === "done" && e.task === task);
  assert.ok(doneEv !== undefined, "a done event");
  assert.equal(doneEv.worker, "backend");
  assert.equal(doneEv.by, "worker");
  assert.equal(doneEv.report, "result.md");
  assert.equal(doneEv.summary, "Done in t1");

  // The Queue page data (the server's queue.get answer) shows the finished assignment, its report and its times.
  await waitUntil("the queue answer to show the done assignment", async () => {
    const a = (await rig!.queueAnswer()) as unknown as Answer;
    return a.state === "ok" && a.workers.some((w) => w.worker === "backend" && w.doneCount === 1);
  }, 20_000);
  const answer = (await rig!.queueAnswer()) as unknown as Answer;
  const w = answer.workers.find((x) => x.worker === "backend");
  assert.ok(w !== undefined);
  assert.equal(w.doneCount, 1, `backend doneCount: ${JSON.stringify(w)}`);
  assert.deepEqual(w.done.map((e) => e.task), [task]);
  assert.equal(w.queuedCount, 0);
  assert.equal(w.running, undefined);
  const assignment = answer.assignments?.find((x) => x.task === task);
  assert.ok(assignment !== undefined, `the assignment in the answer: ${JSON.stringify(answer.assignments)}`);
  assert.equal(assignment.worker, "backend");
  assert.equal(assignment.state, "done");
  assert.equal(assignment.title, title);
  assert.equal(assignment.report, "result.md");
  assert.equal(assignment.doneSummary, "Done in t1");
  assert.equal(typeof assignment.sentAt, "number");
  assert.equal(typeof assignment.doneAt, "number");

  // The Queue page itself shows the finished work row and the report name.
  const p = await openPage(rig.h, true, { width: 1200, height: 900 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  await p.page.goto(`${rig.h.url}/#/s/${encodeURIComponent(rig.s.name)}/room/queue`);
  await p.page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 30_000 });
  const row = p.page.getByTestId(`work-row-backend-${task}`);
  await row.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await row.innerText(), new RegExp(title), "the finished work row carries the title");
  const reportsBtn = p.page.getByTestId("queue-filter-reports");
  await reportsBtn.waitFor({ state: "visible", timeout: 20_000 });
  await reportsBtn.click();
  const reports = p.page.getByTestId("queue-reports");
  await reports.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the Queue page reports list to name result.md", async () => (await reports.innerText()).includes("result.md"), 15_000);
});


test("work (t2a): create a mission, assign to a member and Milo, progress, handoff, report viewer, request changes, approve, complete and Activity", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;
  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;

  // --- create a mission in the UI ---
  await page.goto(`${base}/missions`);
  await page.getByTestId("missions-page").waitFor();
  await page.getByTestId("mission-new").click();
  await page.getByTestId("mission-editor").waitFor();
  await page.getByTestId("mission-title").fill("Ship checkout");
  await page.getByTestId("mission-objective").fill("Make checkout work for guests.");
  await page.getByTestId("mission-criteria").fill("Tests pass\nReport delivered");
  await page.getByTestId("mission-save").click();
  await page.getByTestId("mission-editor").waitFor({ state: "detached" });
  const card = page.getByTestId("mission-card").filter({ hasText: "Ship checkout" });
  await card.waitFor({ state: "visible" });
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const mission = missions.missions.find((m) => m.title === "Ship checkout");
  assert.ok(mission !== undefined, `mission created: ${JSON.stringify(missions.missions)}`);
  const mid = mission.id;

  // --- assign to the member Kit (backend): progress, report and done through the real CLI ---
  r.setPlan("backend", {
    progress: [{ frac: "1/2", label: "Reading brief" }, { frac: "2/2", label: "Writing report" }],
    report: { name: "report.md", text: "# Checkout report\n\nREPORT-V1-MARKER\n" },
    summary: "Checkout built",
  });
  await card.click();
  await page.getByTestId("mission-detail").waitFor();
  await page.getByTestId("mission-add").click();
  await page.getByTestId("assign-dialog").waitFor();
  // the mission list is read after the dialog opens: wait for it
  await waitUntil("the mission is preselected", async () => (await page.getByTestId("assign-mission").inputValue()) === mid, 15_000);
  await page.getByTestId("assign-team").click();
  await page.getByTestId("assign-member-backend").click();
  await page.getByTestId("assign-text").fill("Build the checkout page");
  await page.getByTestId("assign-more").locator("summary").click(); // a mission alone keeps the extra fields closed
  await page.getByTestId("assign-title").fill("Build checkout");
  await page.getByTestId("assign-expect").fill("A working checkout page");
  await page.getByTestId("assign-submit").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached" });

  let missionNow = await waitMission(r, mid, (m) => m.assignments.some((a) => a.title === "Build checkout"), "the member assignment to exist");
  const buildRow = missionNow.assignments.find((a) => a.title === "Build checkout")!;
  const buildTask = buildRow.parts[0]!.task;
  await waitUntil("the fake pi backend to finish its plan", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  const bActions = r.actions("backend");
  assert.equal(bActions.filter((a) => a.action === "progress" && a.status === 0).length, 2, `progress ran: ${JSON.stringify(bActions)}`);
  assert.deepEqual(bActions.filter((a) => a.action === "progress").map((a) => a.out), [`ok ${buildTask} 1/2 backend`, `ok ${buildTask} 2/2 backend`]);
  assert.equal(bActions.find((a) => a.action === "report")?.ok, true, "the report was written");
  assert.equal(bActions.find((a) => a.action === "done")?.out, `ok ${buildTask} done`, `backend done: ${JSON.stringify(bActions)}`);
  const buildAssignment = await waitAssignment(r, buildRow.id, (a) => a.revisions.length === 1 && a.assignment.state === "ready_for_review", "backend result ready for review");
  assert.equal(buildAssignment.chain[0]?.task, buildTask);
  assert.equal(buildAssignment.chain[0]?.title, "Build checkout");
  assert.equal(buildAssignment.revisions[0]?.doneSummary, "Checkout built");
  assert.equal(buildAssignment.revisions[0]?.files[0]?.name, "report.md");
  assert.notEqual(buildAssignment.revisions[0]?.files[0]?.available, false, "the handed-in blob is available");

  // --- assign to Milo (lead): Milo records a proven handoff to Ada and hands in a report ---
  const handoffTask = "work-handoff";
  r.setPlan("lead", {
    progress: [{ frac: "1/1", label: "Coordinating" }],
    commands: [
      ["assign", "frontend", handoffTask, "--title", "Hand off the copy", "--mission", mid, "--for", "backend"],
      ["done", handoffTask, "--for", "frontend"],
    ],
    report: { name: "lead-report.md", text: "# Lead report\n\nLEAD-V1-MARKER\n" },
    summary: "Coordinated the work",
  });
  await page.getByTestId("mission-add").click();
  await page.getByTestId("assign-dialog").waitFor();
  await page.getByTestId("assign-text").fill("Coordinate the checkout launch");
  await page.getByTestId("assign-more").locator("summary").click();
  await page.getByTestId("assign-title").fill("Coordinate launch");
  await page.getByTestId("assign-submit").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached" });
  await waitUntil("the server to give Milo the objective", () => r.typed("lead").some((t) => /^GO .*: the owner gave you an objective\. Read .* and coordinate it\./.test(t.text)), 45_000);
  await waitUntil("the fake pi lead to finish its plan", () => r.actions("lead").some((a) => a.action === "done"), 30_000);
  const lActions = r.actions("lead");
  const cmdActions = lActions.filter((a) => a.action === "command");
  assert.equal(cmdActions.length, 2, `lead commands ran: ${JSON.stringify(lActions)}`);
  for (const c of cmdActions) assert.equal(c.status, 0, `lead command succeeded: ${JSON.stringify(c)}`);
  assert.equal(lActions.find((a) => a.action === "done")?.out !== undefined, true);
  missionNow = await waitMission(r, mid, (m) => m.assignments.some((a) => a.title === "Hand off the copy"), "the handoff assignment linked to the mission");
  const handoffRow = missionNow.assignments.find((a) => a.title === "Hand off the copy")!;
  assert.ok(handoffRow.handoffs.some((h) => h.includes("Kit handed Hand off the copy to Ada") && h.includes("recorded by Milo")), `handoff sentence: ${JSON.stringify(handoffRow.handoffs)}`);
  const leadRow = missionNow.assignments.find((a) => a.title === "Coordinate launch");
  assert.ok(leadRow !== undefined, `Milo assignment in the mission: ${JSON.stringify(missionNow.assignments.map((a) => a.title))}`);
  assert.equal(leadRow.parts[0]?.member.name, "Milo");
  await waitMission(r, mid, (m) => m.assignments.find((a) => a.title === "Coordinate launch")?.state === "ready_for_review", "Milo's report ready for review");

  // the mission UI shows the handoff sentence in the row
  const handoffUi = page.getByTestId("mission-row").filter({ hasText: "Hand off the copy" });
  await handoffUi.waitFor({ state: "visible" });
  await handoffUi.locator("button.w-row-head").click();
  await waitUntil("the handoff sentence in the mission row", async () => (await handoffUi.innerText()).includes("Kit handed Hand off the copy to Ada"), 15_000);

  // --- open the handed-in report in the viewer (the row's deliverable link) ---
  const buildUi = page.getByTestId("mission-row").filter({ hasText: "Build checkout" });
  await buildUi.locator("button.w-row-head").click();
  const reportLink = buildUi.locator('.w-row-panel a[href*="/deliverables/"]').first();
  await reportLink.waitFor({ state: "visible" });
  await reportLink.click();
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible" });
  await waitUntil("the report content in the viewer", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("REPORT-V1-MARKER"), 20_000).catch(async (e: Error) => {
    throw new Error(`${e.message}: viewer=${JSON.stringify((await page.getByTestId("deliverable-viewer").innerText()).slice(0, 500))} hash=${await page.evaluate(() => location.hash)}`);
  });
  const viewerText = await page.getByTestId("deliverable-viewer").innerText();
  assert.match(viewerText, /Kit/, "the viewer names the creator");
  assert.match(viewerText, /report\.md/, "the viewer names the file");

  // --- request changes on revision 1: a rework assignment is delivered and becomes revision 2 ---
  const reworkTask = `${buildTask}-r1`;
  r.setPlan("backend", {
    progress: [{ frac: "1/1", label: "Addressing feedback" }],
    report: { name: "report.md", text: "# Checkout report\n\nREPORT-V2-MARKER\nAddressed the feedback.\n" },
    summary: "Added order summary",
  }, reworkTask);
  await page.getByTestId("deliverable-changes").click();
  const noteBox = page.getByTestId("deliverable-note");
  await noteBox.waitFor({ state: "visible" });
  await noteBox.fill("Add the order summary");
  await page.getByTestId("deliverable-send").click();
  await waitUntil("the fake pi backend to finish the rework plan", () => r.actions("backend").filter((a) => a.action === "done").length >= 2, 45_000);
  const reworkActions = r.actions("backend");
  assert.ok(reworkActions.some((a) => a.action === "progress" && a.out === `ok ${reworkTask} 1/1 backend`), `rework progress: ${JSON.stringify(reworkActions)}`);
  assert.equal(reworkActions.filter((a) => a.action === "done").at(-1)?.out, `ok ${reworkTask} done`);
  const revised = await waitAssignment(r, buildRow.id, (a) => a.revisions.length === 2 && a.assignment.state === "ready_for_review", "the second revision ready for review");
  assert.equal(revised.revisions[1]?.rev, 2);
  assert.equal(revised.revisions[1]?.doneSummary, "Added order summary");
  assert.ok(revised.reviews.some((x) => x.verdict === "changes" && x.rev === 1 && x.note === "Add the order summary"), `changes review: ${JSON.stringify(revised.reviews)}`);

  // the viewer pins revision 1 and offers the newer one; the history keeps the change request
  await page.getByTestId("deliverable-newest").waitFor({ state: "visible" });
  await page.getByTestId("deliverable-newest").click();
  await waitUntil("revision 2 in the viewer", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("REPORT-V2-MARKER"), 20_000);
  const history = page.getByTestId("deliverable-history");
  await history.waitFor({ state: "visible" });
  await history.locator("summary").click();
  await waitUntil("the review history", async () => {
    const t = await history.innerText();
    return t.includes("asked for changes to version 1") && t.includes("Add the order summary");
  }, 15_000);
  assert.match(await history.innerText(), /asked for changes to version 1/, "the change request is in the history");

  // --- approve revision 2 of the member's deliverable ---
  await page.getByTestId("deliverable-approve").click();
  const approved = await waitAssignment(r, buildRow.id, (a) => a.assignment.state === "done" && a.reviews.some((x) => x.verdict === "approved" && x.rev === 2), "revision 2 approved and done");
  assert.equal(approved.revisions.length, 2);

  // --- back to the mission; approve Milo's report; complete the mission ---
  await page.getByTestId("deliverable-mission").click();
  await page.getByTestId("mission-detail").waitFor();
  await waitMission(r, mid, (m) => m.assignments.find((a) => a.title === "Build checkout")?.state === "done"
    && m.assignments.find((a) => a.title === "Hand off the copy")?.state === "done", "the mission to show Build checkout and the handoff done", 20_000);
  await page.getByTestId("mission-review").waitFor({ state: "visible" });
  await page.getByTestId("mission-review").click();
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible" });
  await waitUntil("Milo's report in the viewer", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("LEAD-V1-MARKER"), 20_000);
  await page.getByTestId("deliverable-approve").click();
  await waitMission(r, mid, (m) => m.assignments.filter((a) => a.title === "Build checkout" || a.title === "Coordinate launch").every((a) => a.state === "done")
    && m.assignments.every((a) => a.state === "done" || a.state === "cancelled"), "all mission work approved and done");
  await page.getByTestId("deliverable-mission").click();
  await page.getByTestId("mission-detail").waitFor();
  const completeNow = page.getByTestId("mission-complete-now");
  await completeNow.waitFor({ state: "visible" });
  await completeNow.click();
  const completeDialog = page.getByTestId("mission-complete-dialog");
  await completeDialog.waitFor({ state: "visible" });
  const criteria = completeDialog.getByTestId("mission-criterion");
  assert.equal(await criteria.count(), 2, "the mission has its two criteria");
  await criteria.nth(0).check();
  await criteria.nth(1).check();
  await page.getByTestId("mission-complete-confirm").click();
  const completed = await waitMission(r, mid, (m) => m.status === "completed" && m.met?.includes("Tests pass") === true && m.met?.includes("Report delivered") === true, "the mission completed with both criteria met");
  assert.equal(completed.progress.completed, completed.progress.total);
  await waitUntil("the completed tag on the mission page", async () => (await page.getByTestId("mission-detail").innerText()).includes("Completed"), 15_000);

  // --- Activity: the complete history is there and a record opens ---
  await page.goto(`${r.h.url}/#/activity?session=${encodeURIComponent(r.s.name)}`);
  await page.getByTestId("activity-page").waitFor();
  await waitUntil("the mission completion in Activity", async () => (await page.getByTestId("activity-page").innerText()).includes("Mission completed: Ship checkout"), 30_000);
  const activityText = await page.getByTestId("activity-page").innerText();
  assert.match(activityText, /You approved Build checkout/, "the approval is in Activity");
  assert.match(activityText, /You approved Coordinate launch/, "Milo's approval is in Activity");
  const missionEntry = page.getByTestId("activity-entry").filter({ hasText: "Mission completed: Ship checkout" });
  await missionEntry.getByTestId("activity-toggle").click();
  await waitUntil("the mission entry details", async () => (await missionEntry.getByTestId("activity-body").innerText()).includes("Mission completed"), 15_000);
  const buildEntry = page.getByTestId("activity-entry").filter({ hasText: "Build checkout" }).first();
  await buildEntry.getByTestId("activity-toggle").click();
  await buildEntry.getByTestId("activity-records").waitFor({ state: "visible" });
  await buildEntry.getByTestId("activity-report").waitFor({ state: "visible" });
});


test("work (t2b): standalone assignment, busy member, duplicate submit, missing artifact, no-login artifact, restart and reconnect", async () => {
  rig = await createWorkRig({ unit: true });
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;

  // --- a busy member is shown as busy and is still selectable ---
  r.mark("backend", "working");
  await waitUntil("the server to see Kit busy", async () => {
    const m = await workAsk<WorkMembersAnswer>(r, { t: "work.members", session: r.s.name }, "work.members");
    return m.members.some((x) => x.key === "backend" && x.availability.startsWith("Busy:"));
  }, 30_000);

  r.setPlan("frontend", {
    progress: [{ frac: "1/1", label: "Writing the note" }],
    report: { name: "report.md", text: "# Standalone report\n\nSTANDALONE-REPORT-MARKER\n" },
    summary: "Standalone finished",
  });
  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${base}/room`);
  await page.getByTestId("new-assignment").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("new-assignment").click();
  await page.getByTestId("assign-dialog").waitFor();
  await page.getByTestId("assign-team").click();
  const busyMember = page.getByTestId("assign-member-backend");
  await busyMember.waitFor({ state: "visible" });
  assert.match(await busyMember.innerText(), /Busy: starts when Kit is free/, "the busy member says so");
  assert.equal(await busyMember.isDisabled(), false, "a busy member is availability text, never disabled");
  const frontendMember = page.getByTestId("assign-member-frontend");
  assert.match(await frontendMember.innerText(), /Free/, "the free member says Free");

  // --- a standalone assignment (no mission) ---
  await frontendMember.click();
  await page.getByTestId("assign-text").fill("Standalone task\nWrite a standalone note.");
  await page.getByTestId("assign-submit").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached" });
  await waitUntil("the fake pi frontend to finish the standalone plan", () => r.actions("frontend").some((a) => a.action === "done"), 45_000);
  assert.equal(r.actions("frontend").find((a) => a.action === "done")?.out !== undefined, true);
  const allMissions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const standalone = allMissions.assignments.find((a) => a.title === "Standalone task");
  assert.ok(standalone !== undefined, `standalone assignment in work.missions: ${JSON.stringify(allMissions.assignments.map((a) => a.title))}`);
  const standaloneAssignment = await waitAssignment(r, standalone.id, (a) => a.assignment.state === "ready_for_review" && a.revisions.length === 1, "the standalone result ready for review");

  // the queue log names the delivered blob (read before any work.* file read caches it)
  const logFile = join(r.queue, `${r.s.name}.jsonl`);
  const readLog = (): QueueLogEvent[] => readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as QueueLogEvent);
  const entries = readLog();
  const standaloneAdd = entries.find((e) => e.t === "add" && e.worker === "frontend" && e.title === "Standalone task");
  assert.ok(standaloneAdd !== undefined, "the standalone queue add");
  const delivered = entries.find((e) => e.t === "deliver" && e.a === standaloneAdd.id);
  assert.ok(delivered !== undefined && delivered.files?.length === 1, `the standalone deliver event: ${JSON.stringify(entries)}`);
  const sha = delivered.files[0]!.sha;
  assert.equal(standaloneAssignment.revisions[0]?.files[0]?.name, "report.md");
  const artifactUrl = `/api/artifact?s=${encodeURIComponent(r.s.name)}&a=${standalone.id}&r=1&f=0`;

  // the logged-in owner can read the artifact
  const okRes = await page.context().request.get(`${r.h.url}${artifactUrl}`);
  assert.equal(okRes.status(), 200, "the owner can read the artifact while logged in");
  assert.match(await okRes.text(), /STANDALONE-REPORT-MARKER/);

  // --- an artifact address without a login is refused ---
  const anon = await openPage(r.h, false);
  try {
    const noLogin = await anon.context.request.get(`${r.h.url}${artifactUrl}`);
    assert.equal(noLogin.status(), 401, "an artifact address without a login is refused");
    assert.deepEqual(await noLogin.json(), { error: "unauthorized" });
  } finally {
    await anon.context.close();
  }

  // --- duplicate submit: the same op twice creates one assignment ---
  const c = await rawClient(r.h);
  try {
    const op = "1111222233334444";
    const msg = {
      t: "assign.create", session: r.s.name, op, title: "Duplicate check", text: "Only one assignment may exist.",
      to: [{ key: "backend" }], pri: "normal", start: "free", approval: false,
    };
    const before = c.msgs.length;
    c.send(msg);
    await waitUntil("the first duplicate answer", () => c.msgs.slice(before).some((m) => m.t === "work.result" && m.op === op), 15_000);
    await new Promise((resolve) => setTimeout(resolve, 1100)); // the write limiter is 2 per second per login
    c.send(msg);
    await waitUntil("the second duplicate answer", () => c.msgs.slice(before).filter((m) => m.t === "work.result" && m.op === op).length >= 2, 15_000);
    const results = c.msgs.slice(before).filter((m) => m.t === "work.result" && m.op === op) as { ok?: boolean; ids?: string[] }[];
    assert.equal(results.length, 2);
    assert.equal(results[0]?.ok, true, `first duplicate result: ${JSON.stringify(results[0])}`);
    assert.equal(results[1]?.ok, true, `second duplicate result: ${JSON.stringify(results[1])}`);
    assert.deepEqual(results[1]?.ids, results[0]?.ids, "the retry returns the same assignment id");
  } finally {
    c.close();
  }
  await waitUntil("the duplicate check assignment in the work read", async () => {
    const m = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
    return m.assignments.filter((a) => a.title === "Duplicate check").length === 1;
  }, 20_000);
  assert.equal(readLog().filter((e) => e.t === "add" && e.title === "Duplicate check").length, 1, "only one queue entry for the duplicate submit");

  // --- remove the blob, restart the app, then reconnect and inspect in a new login ---
  const blob = join(r.dataDir, "work", r.s.name, "blobs", sha);
  assert.equal(existsSync(blob), true, "the blob exists before removal");
  unlinkSync(blob);
  await p.context.close();
  contexts.pop();

  await r.h.restartApp();
  // a fresh raw connection answers after the restart (work data lives in the temp HOME)
  const afterRestart = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  assert.ok(afterRestart.assignments.some((a) => a.title === "Standalone task"), "the work record survived the restart");
  assert.ok(afterRestart.assignments.some((a) => a.title === "Duplicate check"), "the duplicate-check assignment survived the restart");
  const missing = await waitAssignment(r, standalone.id, (a) => a.revisions[0]?.files[0]?.available === false, "the missing blob is marked unavailable after the restart");
  assert.equal(missing.assignment.title, "Standalone task");

  const p2 = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p2.context);
  p2.page.setDefaultTimeout(20_000);
  const page2 = p2.page;
  await page2.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/deliverables/${standalone.id}`);
  await page2.getByTestId("deliverable-viewer").waitFor({ state: "visible" });
  await waitUntil("the viewer says the file is no longer available", async () => (await page2.getByTestId("deliverable-viewer").innerText()).includes("File no longer available."), 20_000);
  assert.equal(await page2.getByTestId("deliverable-viewer").getAttribute("aria-label"), "Standalone task", "the viewer still names the deliverable");
  // the logged-in reader gets 410 for the missing blob, the anonymous one still 401
  const goneRes = await p2.context.request.get(`${r.h.url}${artifactUrl}`);
  assert.equal(goneRes.status(), 410, "the missing artifact address answers 410 for a logged-in owner");
  const anon2 = await openPage(r.h, false);
  try {
    const anonRes = await anon2.context.request.get(`${r.h.url}${artifactUrl}`);
    assert.equal(anonRes.status(), 401, "without a login it is still unauthorized after the restart");
  } finally {
    await anon2.context.close();
  }
});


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

async function openTouchPage(r: WorkRig): Promise<{ page: Page; problems: string[]; context: BrowserContext }> {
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
  return { page, problems, context };
}

test("work (t3a): a failed dispatch is refused while the pane holds a draft and shown to the owner; an assignment created by keyboard only", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;

  r.setPlan("frontend", { report: { name: "keyboard-report.md", text: "KEYBOARD-REPORT-MARKER\n" }, summary: "Keyboard task done" });
  const frontPane = r.roles.frontend!.pane;
  // The unsent owner text sits in the editor; the fake pi echoes it between the editor's borders.
  r.s.herdr("pane", "send-text", frontPane, "unsent owner text");
  await waitUntil("the frontend pane to show the unsent text as a draft", () => editorState(r.s.read(frontPane, 30)) === "draft", 10_000);

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${base}/room`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 30_000 });

  // --- keyboard only: Ctrl+K, "new assignment", Enter, type brief, choose teammates/frontend, Ctrl+Enter ---
  const activeTestId = (): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-testid") ?? null);
  await page.keyboard.press("Control+k");
  await page.getByTestId("cmd").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "cmd-input", undefined, { timeout: 10_000 });
  await page.keyboard.type("new assignment");
  await page.waitForFunction(() => document.querySelector('[data-testid="cmd-row"][aria-selected="true"]')?.textContent?.includes("New assignment"), undefined, { timeout: 10_000 });
  await page.keyboard.press("Enter");
  await page.getByTestId("assign-dialog").waitFor({ state: "visible" });
  assert.equal(await activeTestId(), "assign-text", "focus lands in the brief textarea");
  await page.keyboard.type("Keyboard task\nWrite this with keys only.");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Load a text file…", "Tab reaches the file button");
  await page.keyboard.press("Tab");
  assert.equal(await activeTestId(), "assign-lead", "Tab reaches the lead choice");
  await page.keyboard.press("Tab");
  assert.equal(await activeTestId(), "assign-team", "Tab reaches the team choice");
  await page.keyboard.press("Enter");
  await page.getByTestId("assign-member-backend").waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await page.getByTestId("assign-team").getAttribute("aria-pressed"), "true", "Enter selects Choose teammates");
  await page.keyboard.press("Tab");
  assert.equal(await activeTestId(), "assign-member-backend", "Tab reaches the first teammate");
  await page.keyboard.press("Tab");
  assert.equal(await activeTestId(), "assign-member-frontend", "Tab reaches the frontend teammate");
  await page.keyboard.press("Space");
  assert.equal(await page.getByTestId("assign-member-frontend").getAttribute("aria-pressed"), "true", "Space picks Ada");
  await page.keyboard.press("Control+Enter");
  await page.getByTestId("assign-dialog").waitFor({ state: "detached", timeout: 20_000 });

  // --- the failed dispatch: the assignment is queued, the draft blocks delivery, and the owner sees why ---
  let row: WorkAssignmentRow | undefined;
  await waitUntil("the keyboard-only assignment to appear in work.missions", async () => {
    const m = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
    row = m.assignments.find((a) => a.title === "Keyboard task");
    return row !== undefined;
  }, 20_000);
  const task = row!.parts[0]!.task;
  await waitUntil("the delivery refusal to show as the draft waiting reason", async () => {
    const m = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
    row = m.assignments.find((a) => a.title === "Keyboard task");
    return row?.reason === "draft";
  }, 60_000);
  assert.equal(row!.state, "queued", "the assignment stays queued while delivery is refused");
  assert.ok(r.typed("frontend").every((t) => !t.text.startsWith("GO ")), `no GO was typed while the draft was there: ${JSON.stringify(r.typed("frontend"))}`);
  assert.equal(r.actions("frontend").some((a) => a.action === "done"), false, "the fake pi did not run anything yet");

  await page.goto(`${base}/room/queue`);
  await page.getByTestId("room-queue").waitFor({ state: "visible", timeout: 30_000 });
  const uiRow = page.getByTestId(`work-row-frontend-${task}`);
  await uiRow.waitFor({ state: "visible", timeout: 30_000 });
  // the row can be drawn before the answer that carries the reason: wait for it
  await waitUntil("the owner sees why execution cannot start", async () => /Waiting: unsent text in the terminal/.test(await uiRow.innerText()), 15_000);

  // clearing the draft lets the same queued assignment finally dispatch and finish
  r.s.herdr("pane", "send-text", frontPane, "\n");
  await waitUntil("the frontend editor to be empty again", () => editorState(r.s.read(frontPane, 30)) === "empty", 10_000);
  await waitUntil("the queued assignment to be delivered after the draft was cleared", () => r.typed("frontend").some((t) => t.text.startsWith("GO ")), 30_000);
  await waitUntil("the fake pi to finish after delivery", () => r.actions("frontend").some((a) => a.action === "done"), 30_000);
  const doneAction = r.actions("frontend").find((a) => a.action === "done");
  assert.equal(doneAction?.out, `ok ${task} done`, `the delivery ran through the real CLI: ${JSON.stringify(r.actions("frontend"))}`);
  await waitUntil("the assignment to finish, waiting for the owner's approval", async () => {
    const m = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
    const a = m.assignments.find((x) => x.title === "Keyboard task");
    return a !== undefined && a.state === "ready_for_review";
  }, 20_000);
});

test("work (t3b): mission, deliverable and Activity screens at 390 px with touch: no sideways scroll and 44 px targets", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;
  r.setPlan("backend", { report: { name: "phone-report.md", text: "# Phone report\n\nPHONE-MARKER\n" }, summary: "Phone report done" });

  const c = await rawClient(r.h);
  try {
    c.send({
      t: "assign.create", session: r.s.name, op: "a1a2a3a4b5b6c7c8", title: "Phone report",
      text: "Write a phone report\nMake it readable on a phone.", to: [{ key: "backend" }],
      newMission: "Phone mission", pri: "normal", start: "now", approval: true,
    });
    await waitUntil("the setup assignment answer", () => c.msgs.some((m) => m.t === "work.result" && m.op === "a1a2a3a4b5b6c7c8"), 15_000);
    const res = c.msgs.find((m) => m.t === "work.result" && m.op === "a1a2a3a4b5b6c7c8") as { ok?: boolean; code?: string };
    assert.equal(res.ok, true, `the setup assignment was accepted: ${JSON.stringify(res)}`);
  } finally {
    c.close();
  }
  await waitUntil("the fake pi backend to finish the report", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  let mid = "";
  let aid = "";
  await waitUntil("the mission and its report to be ready for review", async () => {
    const m = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
    const mission = m.missions.find((x) => x.title === "Phone mission");
    const a = m.assignments.find((x) => x.title === "Phone report");
    mid = mission?.id ?? "";
    aid = a?.id ?? "";
    return mid !== "" && aid !== "" && a?.state === "ready_for_review";
  }, 30_000);

  const { page, problems } = await openTouchPage(r);
  // --- the mission screen, with its assignment row open ---
  await page.goto(`${base}/missions/${mid}`);
  await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
  const mrow = page.getByTestId("mission-row").first();
  await mrow.waitFor({ state: "visible", timeout: 30_000 });
  assert.match(await page.getByTestId("mission-detail").innerText(), /Phone mission/);
  await assertTouchScreen(page, "mission screen");
  await mrow.locator(".w-row-head").tap();
  await mrow.locator(".w-row-panel").waitFor({ state: "visible" });
  await assertTouchScreen(page, "mission row open");

  // --- the deliverable viewer, including the feedback form ---
  await page.goto(`${base}/deliverables/${aid}`);
  await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the phone report to render", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("PHONE-MARKER"), 20_000);
  await assertTouchScreen(page, "deliverable screen");
  await page.getByTestId("deliverable-changes").tap();
  await page.getByTestId("deliverable-note").waitFor({ state: "visible" });
  await assertTouchScreen(page, "deliverable feedback form");
  await page.getByTestId("deliverable-changes").tap();
  await page.getByTestId("deliverable-note").waitFor({ state: "detached" });

  // --- the Activity screen: Highlights, more filters and an open entry ---
  await page.goto(`${r.h.url}/#/activity?session=${encodeURIComponent(r.s.name)}`);
  await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("Activity to list the assignment", async () => (await page.getByTestId("activity-entry").count()) > 0, 30_000);
  await page.getByTestId("activity-brief").waitFor({ state: "visible", timeout: 30_000 });
  const filters = page.getByTestId("activity-filters");
  assert.equal(await filters.evaluate((el) => (el as HTMLDetailsElement).open), true, "the session filter keeps More filters open");
  await assertTouchScreen(page, "Activity screen");
  await filters.locator("summary").tap();
  await page.getByTestId("activity-search").waitFor({ state: "hidden" });
  await filters.locator("summary").tap();
  await page.getByTestId("activity-search").waitFor({ state: "visible" });
  await assertTouchScreen(page, "Activity filters open");
  await filters.locator("summary").tap();
  await page.getByTestId("activity-search").waitFor({ state: "hidden" });
  const entry = page.getByTestId("activity-entry").first();
  await entry.getByTestId("activity-toggle").tap();
  await entry.getByTestId("activity-body").waitFor({ state: "visible" });
  await assertTouchScreen(page, "Activity entry open");

  assert.deepEqual(problems, [], "no console or page error");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
});
