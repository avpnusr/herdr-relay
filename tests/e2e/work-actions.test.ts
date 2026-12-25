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

test("work (t7a): a teammate who cannot take work is unavailable in the assignment dialog and cannot be chosen", async () => {
  rig = await createWorkRig({ extraRoles: [{ key: "tests", name: "Pip", avatar: "pip", role: "Tester" }] });
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;
  interface RigRecord {
    rev: number;
    members: { key: string; name: string; avatar: string; role: string; state: string }[];
    order: string[];
    former: { key: string; name: string; avatar: string; role: string; leftAt: number }[];
  }
  const recordFile = join(r.dataDir, "teams", r.s.name, "record.json");
  const record = JSON.parse(readFileSync(recordFile, "utf8")) as RigRecord;
  const ada = record.members.find((m) => m.key === "frontend");
  const pip = record.members.find((m) => m.key === "tests");
  assert.ok(ada !== undefined && pip !== undefined, "the rig record has Ada and Pip");
  ada.state = "leaving";
  record.members = record.members.filter((m) => m.key !== "tests");
  record.order = record.order.filter((k) => k !== "tests");
  record.former.push({ key: pip.key, name: pip.name, avatar: pip.avatar, role: pip.role, leftAt: Date.now() });
  record.rev += 1;
  writeFileSync(recordFile, JSON.stringify(record), { mode: 0o600 });
  chmodSync(recordFile, 0o600);

  await waitUntil("the server to show the leaving and former teammates", async () => {
    const m = await workAsk<WorkMembersAnswer>(r, { t: "work.members", session: r.s.name }, "work.members");
    return m.members.some((x) => x.key === "frontend" && x.disabled === "That teammate is leaving the team.")
      && !m.members.some((x) => x.key === "tests");
  }, 20_000);
  r.setPlan("backend", { report: false, summary: "Taken by Kit" });

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${base}/room`);
  await page.getByTestId("new-assignment").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("new-assignment").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "visible" });
  await page.getByTestId("assign-team").click();

  const frontend = page.getByTestId("assign-member-frontend");
  await frontend.waitFor({ state: "visible" });
  assert.equal(await frontend.isDisabled(), true, "the leaving teammate cannot be chosen");
  assert.equal(await frontend.getAttribute("aria-pressed"), "false");
  assert.match(await frontend.innerText(), /That teammate is leaving the team\./);
  assert.match((await frontend.getAttribute("title")) ?? "", /Frontend developer · That teammate is leaving the team\./);
  assert.match((await frontend.locator(".sr-only").textContent()) ?? "", /Frontend developer, That teammate is leaving the team\./);
  await frontend.evaluate((el) => (el as HTMLButtonElement).click());
  assert.equal(await frontend.getAttribute("aria-pressed"), "false", "a disabled click does not select the leaving teammate");
  assert.equal(await page.getByTestId("assign-member-tests").count(), 0, "a teammate who left is not offered");
  assert.doesNotMatch(await page.getByTestId("assign-team").innerText(), /Pip/, "the former teammate is not in the people picker");

  await page.getByTestId("assign-member-backend").click();
  assert.equal(await page.getByTestId("assign-receives").innerText(), "Kit receives it.");
  await page.getByTestId("assign-text").fill("Kit takes the available work\nOnly Kit may receive this.");
  await page.getByTestId("assign-submit").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached", timeout: 20_000 });
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const row = missions.assignments.find((a) => a.title === "Kit takes the available work");
  assert.ok(row !== undefined, `the assignment row: ${JSON.stringify(missions.assignments.map((a) => a.title))}`);
  assert.deepEqual(row.parts.map((x) => x.member.name), ["Kit"], "only the available teammate received the assignment");
});

test("work (t7b): incomplete activity history says so, invents nothing and loads older pages", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;
  r.setPlan("backend", { report: false, summary: "Result with incomplete history" });
  const res0 = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "a7a7a7a7b8b8c9c9", title: "Incomplete history task",
    text: "Record a result before the history becomes incomplete.", to: [{ key: "backend" }], newMission: "Incomplete mission", pri: "normal", start: "now", approval: false,
  });
  assert.equal(res0.ok, true, `the setup assignment was accepted: ${JSON.stringify(res0)}`);
  const aid = res0.ids![0]!;
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  await waitAssignment(r, aid, (a) => a.assignment.state === "done", "the setup assignment done");
  const missions0 = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const mid = missions0.missions.find((m) => m.title === "Incomplete mission")?.id;
  assert.ok(mid !== undefined, `the mission exists: ${JSON.stringify(missions0.missions.map((m) => m.title))}`);

  // A real journal page is cut at 400 events; 420 valid older questions force an older page.
  // One unreadable line in the live queue log marks the history incomplete.
  const logFile = join(r.queue, `${r.s.name}.jsonl`);
  const existing = readFileSync(logFile, "utf8");
  const baseTs = Date.now() - 2 * 3600_000;
  const asks = Array.from({ length: 420 }, (_, i) => encodeQueueEvent({
    t: "ask", id: `e1${i.toString(16).padStart(6, "0")}`, text: `Earlier journal question ${String(i).padStart(3, "0")}`,
    dir: r.project, ts: baseTs + i * 1000,
  })).join("");
  writeFileSync(logFile, `${existing}${existing.endsWith("\n") ? "" : "\n"}${asks}UNREADABLE-QUEUE-LINE-MARKER\n`);

  await waitUntil("the server to report the unreadable history", async () => {
    const m = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
    return m.notice === "Some older records could not be read." && m.missions.some((x) => x.id === mid);
  }, 20_000);
  const detail = await waitMission(r, mid, (m) => m.progress.incomplete === true && m.progress.completed === 1, "the mission progress to say at least");
  assert.equal(detail.progress.total, 1);
  const to = Date.now() + 60_000;
  const first = await workAsk<JournalAnswer>(r, { t: "work.journal", session: r.s.name, from: 0, to }, "work.journal");
  assert.equal(first.events.length, 400, "the first journal page is full");
  assert.equal(first.more, true, "the first page says there are older records");
  assert.equal(first.events.some((e) => JSON.stringify(e).includes("UNREADABLE-QUEUE-LINE-MARKER")), false, "the unreadable line is not turned into an event");
  const lastTs = first.events.at(-1)!.ts;
  const older = await workAsk<JournalAnswer>(r, { t: "work.journal", session: r.s.name, from: 0, to, before: lastTs }, "work.journal");
  assert.ok(older.events.length > 0, "the older page has events");
  assert.ok(older.events.every((e) => e.ts < lastTs), "the older page only holds events before the cut");
  assert.ok(older.events.some((e) => e.kind === "asked" && e.text === "Earlier journal question 000"), "the oldest question is on the older page");

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${base}/missions/${mid}`);
  await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the mission to say at least", async () => (await page.getByTestId("mission-detail").innerText()).includes("at least 1 complete"), 20_000);
  await waitUntil("the mission to say older records could not be read", async () => {
    const note = page.getByTestId("mission-note");
    return (await note.count()) > 0 && (await note.innerText()).includes("Some older records could not be read.");
  }, 20_000);

  await page.goto(`${r.h.url}/#/activity?session=${encodeURIComponent(r.s.name)}`);
  await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("activity-older").waitFor({ state: "visible", timeout: 40_000 });
  await waitUntil("the first Activity page to list entries", async () => (await page.getByTestId("activity-entry").count()) >= 100, 30_000);
  const data = page.getByTestId("activity-data");
  assert.match(await data.locator("summary").innerText(), /Partial history/, "the data notice marks the cut journal");
  await data.locator("summary").click();
  await waitUntil("the data notice to name the unreadable records and the cut page", async () => {
    const t = await data.innerText();
    return t.includes("Some older records could not be read.") && t.includes('Only the newest records are loaded: counts say "at least".');
  }, 20_000);
  assert.equal(await page.getByText("UNREADABLE-QUEUE-LINE-MARKER").count(), 0, "the unreadable record is not shown as activity");
  assert.ok((await page.getByTestId("activity-entry").filter({ hasText: "Incomplete history task" }).count()) > 0, "the recorded work is still shown");
  assert.equal(await page.getByText("Earlier journal question 000").count(), 0, "the oldest question is not on the first page");
  await page.getByTestId("activity-older").click();
  await waitUntil("the older page to load", async () => (await page.getByText("Earlier journal question 000").count()) > 0, 30_000);
  await waitUntil("the Older button to go after the last page", async () => (await page.getByTestId("activity-older").count()) === 0, 15_000);
});

test("work (t7c): By mission groups activity under the mission and keeps standalone work accessible", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("backend", { report: false, summary: "Cart built" });
  r.setPlan("frontend", { report: false, summary: "Docs tidied" });
  const resM = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "b7b7b7b7c8c8d9d9", title: "Build cart",
    text: "Build the cart for the guest checkout.", to: [{ key: "backend" }], newMission: "Checkout launch", pri: "normal", start: "now", approval: false,
  });
  assert.equal(resM.ok, true, `the mission assignment was accepted: ${JSON.stringify(resM)}`);
  const aidM = resM.ids![0]!;
  await waitUntil("the fake pi backend to finish", () => r.actions("backend").some((a) => a.action === "done"), 45_000);
  await waitAssignment(r, aidM, (a) => a.assignment.state === "done", "the mission assignment done");
  const missions = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const mid = missions.missions.find((m) => m.title === "Checkout launch")?.id;
  assert.ok(mid !== undefined, `the mission exists: ${JSON.stringify(missions.missions.map((m) => m.title))}`);
  const resS = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "c7c7c7c7d8d8e9e9", title: "Tidy docs",
    text: "Tidy the docs without a mission.", to: [{ key: "frontend" }], pri: "normal", start: "now", approval: false,
  });
  assert.equal(resS.ok, true, `the standalone assignment was accepted: ${JSON.stringify(resS)}`);
  await waitUntil("the fake pi frontend to finish", () => r.actions("frontend").some((a) => a.action === "done"), 45_000);
  await waitAssignment(r, resS.ids![0]!, (a) => a.assignment.state === "done", "the standalone assignment done");

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${r.h.url}/#/activity?session=${encodeURIComponent(r.s.name)}`);
  await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("activity-tab-mission").click();
  await waitUntil("the By mission groups", async () => (await page.getByTestId("activity-mission-group").count()) === 2, 30_000);
  const mg = page.getByTestId("activity-mission-group").filter({ hasText: "Checkout launch" });
  const stand = page.getByTestId("activity-mission-group").filter({ hasText: "Without a mission" });
  await mg.waitFor({ state: "visible", timeout: 20_000 });
  const mgText = await mg.innerText();
  assert.match(mgText, /You created the mission Checkout launch/, "the mission creation is in its group");
  assert.match(mgText, /Build cart/, "the mission assignment is in its group");
  assert.match(mgText, /Cart built/, "the mission result is in its group");
  const open = mg.getByTestId("activity-mission-open");
  assert.equal(await open.count(), 1, "the mission group links to its mission workspace");
  assert.match((await open.getAttribute("href")) ?? "", new RegExp(`/missions/${mid}$`), "the link names this mission");
  await open.click();
  await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the mission workspace to load", async () => (await page.getByTestId("mission-detail").innerText()).includes("Checkout launch"), 20_000);
  assert.match(await page.getByTestId("mission-detail").innerText(), /Checkout launch/, "the link opens the mission workspace");

  await page.goto(`${r.h.url}/#/activity?session=${encodeURIComponent(r.s.name)}&view=mission`);
  await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
  await waitUntil("the By mission view from the address", async () => (await page.getByTestId("activity-mission-group").count()) === 2, 30_000);
  const standAgain = page.getByTestId("activity-mission-group").filter({ hasText: "Without a mission" });
  await standAgain.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await standAgain.innerText(), /Tidy docs/, "the standalone assignment is still accessible under Without a mission");
  assert.equal(await standAgain.getByTestId("activity-mission-open").count(), 0, "standalone work has no mission to open");
});

test("work (t7d): queued and working assignment row actions: Edit, Cancel, Stop, Close without a result", async () => {
  rig = await createWorkRig();
  const r = rig;
  const base = `${r.h.url}/#/s/${encodeURIComponent(r.s.name)}`;

  r.mark("backend", "working");
  await waitUntil("the server to see Kit busy", async () => {
    const m = await workAsk<WorkMembersAnswer>(r, { t: "work.members", session: r.s.name }, "work.members");
    return m.members.some((x) => x.key === "backend" && x.availability.startsWith("Busy:"));
  }, 30_000);
  const qres = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "d7d7d7d7e8e8f9f9", title: "Queued row",
    text: "Queue it while Kit is busy.", to: [{ key: "backend" }], newMission: "Row actions", pri: "normal", start: "free", approval: false,
  });
  assert.equal(qres.ok, true, `the queued assignment was accepted: ${JSON.stringify(qres)}`);
  const qid = qres.ids![0]!;
  const missions0 = await workAsk<MissionsAnswer>(r, { t: "work.missions", session: r.s.name }, "work.missions");
  const mid = missions0.missions.find((m) => m.title === "Row actions")?.id;
  assert.ok(mid !== undefined, `the mission exists: ${JSON.stringify(missions0.missions.map((m) => m.title))}`);
  const qrow = await waitMission(r, mid, (m) => m.assignments.some((a) => a.id === qid && a.state === "queued"), "the queued row to be queued");
  const taskQ = qrow.assignments.find((a) => a.id === qid)!.parts[0]!.task;

  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const page = p.page;
  await page.goto(`${base}/missions/${mid}`);
  await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
  const rowQ = page.locator(`[data-testid="mission-row"][data-id="${qid}"]`);
  await rowQ.waitFor({ state: "visible", timeout: 20_000 });
  await rowQ.locator("button.w-row-head").click();
  await rowQ.locator(".w-row-panel").waitFor({ state: "visible", timeout: 20_000 });

  // --- Edit a queued row ---
  await rowQ.getByTestId("mission-act-edit").click();
  const editDlg = page.getByTestId("mission-edit-assignment");
  await editDlg.waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("mission-edit-text").waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await page.getByTestId("mission-edit-title").inputValue(), "Queued row");
  assert.equal(await page.getByTestId("mission-edit-text").inputValue(), "Queue it while Kit is busy.");
  await page.getByTestId("mission-edit-title").fill("Queued row edited");
  await page.getByTestId("mission-edit-text").fill("Edited description for the queued row.");
  await page.getByTestId("mission-edit-priority").selectOption("high");
  await page.getByTestId("mission-edit-save").click();
  await editDlg.waitFor({ state: "detached", timeout: 20_000 });
  const edited = await waitAssignment(r, qid, (a) => a.assignment.title === "Queued row edited" && a.assignment.state === "queued"
    && a.assignment.text === "Edited description for the queued row." && /High priority/.test(a.assignment.meta ?? ""), "the edited queued row");
  assert.equal(edited.assignment.title, "Queued row edited");
  await waitUntil("the edited queued row in the UI", async () => {
    const t = await rowQ.innerText();
    return t.includes("Queued row edited") && t.includes("High priority");
  }, 20_000);

  // --- Cancel the queued row ---
  await rowQ.getByTestId("mission-act-cancel").click();
  const cancelAsk = rowQ.locator(".w-ask");
  await cancelAsk.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok((await cancelAsk.innerText()).includes(`Cancel Kit's queued assignment "Queued row edited" (${taskQ})?`), `cancel question: ${await cancelAsk.innerText()}`);
  await rowQ.getByTestId("mission-confirm").click();
  await waitMission(r, mid, (m) => m.assignments.find((a) => a.id === qid)?.state === "cancelled", "the queued row to be cancelled");
  await waitUntil("the cancelled tag on the queued row", async () => (await rowQ.innerText()).includes("Cancelled"), 20_000);
  await rowQ.getByTestId("mission-act-again").waitFor({ state: "visible", timeout: 20_000 });

  // --- Make Kit free, then two working rows: Stop one, Close the other without a result ---
  r.mark("backend", "idle");
  await waitUntil("the server to see Kit free again", async () => {
    const m = await workAsk<WorkMembersAnswer>(r, { t: "work.members", session: r.s.name }, "work.members");
    return m.members.some((x) => x.key === "backend" && x.availability === "Free");
  }, 30_000);
  r.setPlan("backend", { progress: [{ frac: "1/2", label: "Working on the task" }], report: false, done: false });
  r.setPlan("frontend", { progress: [{ frac: "1/2", label: "Working on the task" }], report: false, done: false });
  await sleep(1_200); // the work writes are limited to 2 per second and 30 per minute
  const resA = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "e7e7e7e7f8f8a9a9", title: "Working row A",
    text: "Keep working on A.", to: [{ key: "backend" }], mission: mid, pri: "normal", start: "now", approval: false,
  });
  assert.equal(resA.ok, true, `working row A accepted: ${JSON.stringify(resA)}`);
  const aidA = resA.ids![0]!;
  await sleep(1_100);
  const resB = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: "f7f7f7f7a8a8b9b9", title: "Working row B",
    text: "Keep working on B.", to: [{ key: "frontend" }], mission: mid, pri: "normal", start: "now", approval: false,
  });
  assert.equal(resB.ok, true, `working row B accepted: ${JSON.stringify(resB)}`);
  const aidB = resB.ids![0]!;
  const working = await waitMission(r, mid, (m) => [aidA, aidB].every((id) => {
    const a = m.assignments.find((x) => x.id === id);
    return a?.state === "working" && a.parts[0]?.idle === true;
  }), "both working rows to be working and idle", 45_000);
  const taskA = working.assignments.find((a) => a.id === aidA)!.parts[0]!.task;
  const taskB = working.assignments.find((a) => a.id === aidB)!.parts[0]!.task;
  const rowA = page.locator(`[data-testid="mission-row"][data-id="${aidA}"]`);
  const rowB = page.locator(`[data-testid="mission-row"][data-id="${aidB}"]`);
  await rowA.waitFor({ state: "visible", timeout: 30_000 });
  await rowB.waitFor({ state: "visible", timeout: 30_000 });
  const openRow = async (row: typeof rowA): Promise<void> => {
    if ((await row.locator("button.w-row-head").getAttribute("aria-expanded")) !== "true") await row.locator("button.w-row-head").click();
    await row.locator(".w-row-panel").waitFor({ state: "visible", timeout: 20_000 });
  };

  await openRow(rowA);
  await rowA.getByTestId("mission-act-stop").waitFor({ state: "visible", timeout: 20_000 });
  await rowA.getByTestId("mission-act-close").waitFor({ state: "visible", timeout: 20_000 });
  await rowA.getByTestId("mission-act-stop").click();
  const stopAsk = rowA.locator(".w-ask");
  await stopAsk.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok((await stopAsk.innerText()).includes(`Stop Kit's work on "Working row A" (${taskA})? The files stay as they are.`), `stop question: ${await stopAsk.innerText()}`);
  await rowA.getByTestId("mission-confirm").click();
  const stopPrompt = `Stop ${taskA}, leave the files as they are, then run herdr-queue done ${taskA}`;
  await waitUntil("the stop prompt in Kit's pane", () => r.typed("backend").some((t) => t.text === stopPrompt), 30_000);
  await waitMission(r, mid, (m) => m.assignments.find((a) => a.id === aidA)?.state === "stopping", "working row A to be stopping");
  await waitUntil("the stopping tag on working row A", async () => (await rowA.innerText()).includes("Stopping"), 20_000);

  await openRow(rowB);
  const closeBtn = rowB.getByTestId("mission-act-close");
  await closeBtn.waitFor({ state: "visible", timeout: 20_000 });
  await closeBtn.click();
  const closeAsk = rowB.locator(".w-ask");
  await closeAsk.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok((await closeAsk.innerText()).includes(`Close "Working row B" (${taskB}) without a result from Ada?`), `close question: ${await closeAsk.innerText()}`);
  await rowB.getByTestId("mission-confirm").click();
  await waitMission(r, mid, (m) => m.assignments.find((a) => a.id === aidB)?.state === "cancelled", "working row B closed without a result");
  await waitUntil("the cancelled tag on working row B", async () => (await rowB.innerText()).includes("Cancelled"), 20_000);
});
