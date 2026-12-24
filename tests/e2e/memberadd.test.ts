// E2E for "Add team member" [lc94-p5a/p11a]: with a fake team script (tests/e2e/teamstub.ts) and a fake pi process it shows
// progress, joins, and names the chosen person and face in My team; when the script fails the form is kept and the team is unchanged.
// Real app, real chromium, throwaway herdr sessions only.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import {
  openPage, rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil,
  type Harness, type RawClient, type Throwaway, type WsLog,
} from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { makeTeamStub, type TeamStub } from "./teamstub.ts";

let h: Harness;
let stub: TeamStub;
let fx: PiFixture;
const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

before(async () => {
  stub = makeTeamStub();
  h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
  stub.installPersonas(h.home);
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); stub?.cleanup(); });

const NAME = "Rowan";
const ROLE = "Release captain";
const DESC = "Runs the release checklist.";
const TEXT = "ROLE-TEXT-PRIVATE-7f3a Own release notes and the release checklist.";
const AVATAR = "rose";

interface Opened { page: Page; log: WsLog }
async function openRoom(s: Throwaway): Promise<Opened> {
  const p = await openPage(h, true, { width: 1200, height: 900 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  await p.page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await p.page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil(`members.state manageable for ${s.name}`, () => {
    const ms = log.received.filter((m) => m.t === "members.state" && m.session === s.name) as { manageable?: unknown }[];
    return ms.some((m) => m.manageable === true);
  }, 20_000);
  return { page: p.page, log };
}

const progressOf = (log: WsLog) =>
  log.received.filter((m) => m.t === "member.progress") as { op: string; step: string; key?: string }[];
const resultsOf = (log: WsLog, op?: string) =>
  log.received.filter((m) => m.t === "member.result" && (op === undefined || m.op === op)) as { op: string; ok: boolean; key?: string; code?: string; confirmed?: boolean }[];

/** A herdr session with one idle pi pane as lead and the page in its room. */
async function leadSetup(label: string): Promise<{ s: Throwaway; lead: string; opened: Opened }> {
  const s = await h.newSession();
  const lead = await fx.agentPane(label, "idle", s);
  const opened = await openRoom(s);
  return { s, lead: lead.pane, opened };
}

async function fillForm(page: Page, o: { name: string; role: string; desc: string; text: string; avatar: string }): Promise<void> {
  const dlg = page.getByTestId("member-dialog");
  await dlg.waitFor({ state: "visible", timeout: 10_000 });
  await waitUntil("the member dialog to show pi's models", async () => (await dlg.getByTestId("member-model").innerText()).includes("Claude Sonnet 5.5"), 20_000);
  await dlg.locator("#member-name").fill(o.name);
  await dlg.locator("#member-role").fill(o.role);
  await dlg.locator("#member-description").fill(o.desc);
  await dlg.locator("#member-text").fill(o.text);
  await dlg.locator(`input[name="member-avatar"][value="${o.avatar}"]`).check({ force: true });
}

async function treePaneHas(pane: string, sessionName: string, test: (p: { agent?: string; agentName?: string; status?: string }) => boolean, label: string): Promise<void> {
  const c = await rawClient(h);
  raws.push(c);
  c.send({ t: "tree.sub", session: sessionName });
  let last: unknown;
  await waitUntil(label, () => {
    const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { instance?: string; panes?: Record<string, { agent?: string; agentName?: string; status?: string }> } } | undefined;
    const p = m?.tree?.panes?.[pane];
    last = p;
    return p !== undefined && test(p);
  }, 20_000).catch((e: unknown) => { throw new Error(`${label}: last pane ${JSON.stringify(last)}`); });
}

test("add team member: progress, joined, and shown in My team with the chosen name and avatar", async () => {
  const { s, opened: { page, log } } = await leadSetup("member-lead");
  const callsBefore = stub.memberCalls().length;
  const before = new Set(((JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes).map((p) => p.pane_id));

  await page.getByTestId("team-add").click();
  await fillForm(page, { name: NAME, role: ROLE, desc: DESC, text: TEXT, avatar: AVATAR });
  await page.getByTestId("member-dialog").getByTestId("member-submit").click();

  // progress: check -> start -> confirm, and the dialog shows the confirm step while the server waits
  await waitUntil("member.progress check -> start -> confirm", () => {
    const steps = progressOf(log).map((m) => m.step);
    return steps.includes("check") && steps.includes("start") && steps.includes("confirm");
  }, 20_000);
  const steps = progressOf(log).map((m) => m.step);
  assert.deepEqual(steps.slice(0, 3), ["check", "start", "confirm"], "progress steps in order");
  const key = progressOf(log)[0]!.key;
  assert.ok(typeof key === "string" && key.length > 0, "progress carries the member key");
  const progress = page.getByTestId("member-progress");
  await progress.waitFor({ state: "visible", timeout: 5_000 });
  assert.match((await progress.innerText()).trim(), /^Waiting for the new agent to answer… You can close this window; it goes on\.$/, "the confirm step is shown");

  // the fake script made a new pane in this session; start the pi-named process, rename it to the key, report it idle
  let pane = "";
  await waitUntil("the new pane from the fake script", () => {
    const list = (JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes;
    const np = list.find((p) => !before.has(p.pane_id));
    if (np === undefined) return false;
    pane = np.pane_id;
    return true;
  }, 20_000);
  await waitUntil("the fake pi process in the new pane", () => {
    try {
      const info = JSON.parse(s.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
      return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
    } catch { return false; }
  }, 15_000);
  const cycle = async (): Promise<void> => {
    for (let attempt = 0; attempt < 40; attempt++) {
      fx.mark(s, pane, "working");
      fx.mark(s, pane, "idle");
      const st = (JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status: string }[] } }).result.panes.find((p) => p.pane_id === pane)?.agent_status;
      if (st === "idle" || st === "done") break;
      await sleep(150);
    }
  };
  await cycle();
  try { s.herdr("agent", "rename", pane, key!); } catch { await cycle(); s.herdr("agent", "rename", pane, key!); }
  await waitUntil(`herdr to know the agent ${key}`, () => {
    const agents = (JSON.parse(s.herdr("agent", "list")) as { result: { agents: { name?: string }[] } }).result.agents;
    return agents.some((a) => a.name === key);
  }, 15_000);
  fx.mark(s, pane, "idle");
  await waitTabKnown(h, s.name, (JSON.parse(s.herdr("pane", "get", pane)) as { result: { pane: { tab_id: string } } }).result.pane.tab_id);
  await treePaneHas(pane, s.name, (p) => p.agent === "pi" && p.agentName === key, "the app's tree to show the named member");

  // joined: no extension report channel, so the server truthfully answers confirmed:false after its wait
  const joined = page.getByTestId("member-joined");
  await joined.waitFor({ state: "visible", timeout: 25_000 });
  assert.equal((await joined.innerText()).trim(), "Joined. Role instructions were given at start, but could not be confirmed.", "the unconfirmed sentence, never a fake confirmation");
  const result = resultsOf(log).at(-1);
  assert.deepEqual(result, { t: "member.result", op: result?.op, ok: true, key, confirmed: false }, "the server result names the key and the unconfirmed join");
  assert.equal(await page.getByTestId("member-dialog").locator("img.r-md-face").getAttribute("src"), `./avatars/${AVATAR}.webp`, "the dialog shows the chosen avatar");

  // the script saw only the member key and the team arguments, never the form text
  const calls = stub.memberCalls().slice(callsBefore);
  assert.equal(calls.filter((c) => c[0] === "member-add").length, 1, "one member-add call");
  const argv = JSON.stringify(calls);
  for (const secret of [NAME, ROLE, DESC, TEXT]) assert.equal(argv.includes(secret), false, `script argv must not carry ${secret.slice(0, 12)}`);
  assert.equal(calls[0]!.includes(key!), true, "the script gets the key");

  // close the dialog; My team now shows the added person with the chosen name and avatar
  await page.getByTestId("member-done").click();
  await page.getByTestId("member-dialog").waitFor({ state: "detached" });
  const row = page.getByTestId(`side-team-${pane}`);
  await row.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await row.locator("b").first().innerText()).trim(), NAME, "the row shows the chosen name");
  assert.match(await row.locator("img").getAttribute("src") ?? "", new RegExp(`avatars/${AVATAR}\\.webp$`), "the row shows the chosen avatar");
  assert.match((await row.innerText()).trim(), new RegExp(`${ROLE}`), "the row shows the role");
  assert.match(await row.getAttribute("aria-label") ?? "", new RegExp(`^${NAME},`), "the accessible name starts with the chosen name");
  assert.equal(existsSync(join(h.home, ".local", "share", "herdr-webui", "teams", s.name, "record.json")), true, "the team record exists");
});

test("add refused: when the script fails the form is kept and the team is unchanged", async () => {
  stub.setMode("ok");
  const { s, opened: { page, log } } = await leadSetup("member-lead-fail");
  const callsBefore = stub.memberCalls().length;
  const before = new Set(((JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes).map((p) => p.pane_id));
  const teamsDir = join(h.home, ".local", "share", "herdr-webui", "teams", s.name);

  await page.getByTestId("team-add").click();
  await fillForm(page, { name: "Nora", role: "Docs editor", desc: "Keeps the guides current.", text: "DOCS-TEXT-PRIVATE-9b21 Edit the guides.", avatar: "kit" });
  stub.setMode("fail");
  await page.getByTestId("member-dialog").getByTestId("member-submit").click();

  const refused = page.getByTestId("member-refused");
  await refused.waitFor({ state: "visible", timeout: 20_000 });
  const refusal = (await refused.innerText()).trim();
  assert.match(refusal, /^The new agent could not be started\. Nothing was added\.$/, "the refusal says what happened and that nothing was added");
  assert.equal(refusal.includes(stub.stderrMarker), false, "the script's stderr is never shown");

  // the form is kept as typed, with Try again
  const dlg = page.getByTestId("member-dialog");
  await dlg.waitFor({ state: "visible" });
  assert.equal(await dlg.locator("#member-name").inputValue(), "Nora", "name kept");
  assert.equal(await dlg.locator("#member-role").inputValue(), "Docs editor", "role kept");
  assert.equal(await dlg.locator("#member-description").inputValue(), "Keeps the guides current.", "description kept");
  assert.equal(await dlg.locator("#member-text").inputValue(), "DOCS-TEXT-PRIVATE-9b21 Edit the guides.", "instructions kept");
  assert.equal(await dlg.locator('input[name="member-avatar"][value="kit"]').isChecked(), true, "avatar kept");
  assert.equal((await dlg.getByTestId("member-submit").innerText()).trim(), "Try again", "the submit button offers a retry");
  assert.equal(await page.getByTestId("member-progress").count(), 0, "no progress line once refused");

  // team unchanged: no new pane, no member listed, no record left behind
  const panesNow = new Set(((JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes).map((p) => p.pane_id));
  assert.deepEqual([...panesNow].sort(), [...before].sort(), "no pane was added");
  assert.equal(existsSync(join(teamsDir, "record.json")), false, "no team record is left behind");
  assert.equal(JSON.stringify(stub.memberCalls().slice(callsBefore)).includes("Nora"), false, "script argv never carries the name");
  assert.equal(JSON.stringify(stub.memberCalls().slice(callsBefore)).includes("DOCS-TEXT-PRIVATE-9b21"), false, "script argv never carries the instructions");
  const calls = stub.memberCalls().slice(callsBefore);
  assert.equal(calls.filter((c) => c[0] === "member-add").length, 1, "the script ran once");
  assert.equal(calls.some((c) => c[0] === "member-remove"), true, "the server cleaned up through the script");

  const c = await rawClient(h);
  raws.push(c);
  c.send({ t: "members.get", session: s.name });
  await waitUntil("members.get to answer an empty team", () => {
    const ms = c.msgs.filter((m) => m.t === "members.state" && m.session === s.name) as { rev?: number; manageable?: unknown; members?: unknown[] }[];
    const m = ms.at(-1);
    return m !== undefined && m.manageable === true && m.rev === 0 && Array.isArray(m.members) && m.members.length === 0;
  }, 15_000);
  assert.equal(log.received.some((m) => m.t === "member.result" && m.ok === false && m.code === "start_failed"), true, "the server answered start_failed");
  await sleep(300);
  const rows = page.locator('#side-team-list [data-testid^="side-team-"]');
  assert.equal(await rows.count(), 1, "My team still shows only the lead");
  assert.equal((await page.locator("#side-team-list").innerText()).includes("Nora"), false, "the refused name is not in My team");
});
