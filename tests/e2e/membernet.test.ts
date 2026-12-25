// E2E for the last browser checks of team management [lc94-p21]: an add whose socket drops reconnects and ends with
// one new member; a pointer drag in Reorder is stored and survives a reload; and the dark palette pictures of the
// Add dialog, a member's menu and the Remove dialog. Real app, real chromium, throwaway herdr sessions, fake team script.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright-core";
import {
  guardStreamsDroppable, openPage, rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil,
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

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SHOTS = join(tmpdir(), "hw-membernet-shots");
const MODEL = "claude-bridge/claude-sonnet-5-5";
const NAME = "Rowan";
const ROLE = "Release captain";
const DESC = "Runs the release checklist.";
const TEXT = "ROLE-TEXT-PRIVATE-7f3a Own release notes and the release checklist.";
const AVATAR = "rose";

const received = (log: WsLog, t: string) => log.received.filter((m) => m.t === t);
const sent = (log: WsLog, t: string) => log.sent.filter((m) => m.t === t);
const progressOf = (log: WsLog) => received(log, "member.progress") as { op: string; step: string; key?: string }[];

interface Member { key: string; name: string; avatar: string; role: string; access: string; description?: string; pane?: string; state?: string; model?: string }
interface Rec { rev: number; sort: string; order: string[]; members: Member[] }
const teamDir = (s: Throwaway): string => join(h.home, ".local", "share", "herdr-webui", "teams", s.name);
const record = (s: Throwaway): Rec => JSON.parse(readFileSync(join(teamDir(s), "record.json"), "utf8")) as Rec;
const privateDir = (d: string): void => { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); };
const privateFile = (f: string, text: string): void => { writeFileSync(f, text, { mode: 0o600 }); chmodSync(f, 0o600); };

interface Team { s: Throwaway; lead: string; backend: string; reviewer: string }
/** A lead and two members (the reviewer read-only) as the server finds them after a start: panes, state.json and the team record. */
async function seedTeam(): Promise<Team> {
  const s = await h.newSession();
  const lead = (await fx.agentPane("lead", "idle", s)).pane;
  const backend = (await fx.namedPlantedPane("backend", "idle", undefined, s)).pane;
  const reviewer = (await fx.namedPlantedPane("reviewer", "idle", undefined, s)).pane;
  const terminal = (pane: string): string => {
    const id = (JSON.parse(s.herdr("pane", "get", pane)) as { result: { pane: { terminal_id?: string } } }).result.pane.terminal_id;
    assert.equal(typeof id, "string", "herdr names the pane's terminal");
    return id!;
  };
  const dir = realpathSync(s.cwd);
  privateDir(join(dir, ".herdr-team"));
  privateFile(join(dir, ".herdr-team", "state.json"), JSON.stringify({
    session: s.name, dir, prefix: s.name, lead_pane: lead, lead_terminal: terminal(lead),
    roles: { backend: { pane: backend, terminal: terminal(backend) }, reviewer: { pane: reviewer, terminal: terminal(reviewer) } },
  }));
  privateDir(join(h.home, ".local", "share", "herdr-webui"));
  privateDir(join(h.home, ".local", "share", "herdr-webui", "teams"));
  privateDir(teamDir(s));
  privateDir(join(teamDir(s), "prompts"));
  privateFile(join(teamDir(s), "prompts", "backend.md"), "BACKEND-TEXT Build the server.");
  privateFile(join(teamDir(s), "prompts", "reviewer.md"), "REVIEW-TEXT Read the diff and report.");
  const base = { model: MODEL, thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1_700_000_000_000 };
  privateFile(join(teamDir(s), "record.json"), JSON.stringify({
    v: 1, session: s.name, dir, prefix: s.name, rev: 1, order: ["backend", "reviewer"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: lead, rules: false },
    members: [
      { ...base, key: "backend", name: "Ada", avatar: "ada", role: "Backend developer", description: "Builds the server.", access: "write", pane: backend },
      { ...base, key: "reviewer", name: "Rex", avatar: "kit", role: "Code reviewer", access: "read", pane: reviewer },
    ],
    former: [], history: [],
  }));
  return { s, lead, backend, reviewer };
}

async function open(s: Throwaway, size = { width: 1200, height: 900 }): Promise<{ page: Page; log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  await p.page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await p.page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil(`a manageable team record for ${s.name}`, () => received(log, "members.state").some((m) => m.session === s.name && m.manageable === true && (m.members as unknown[]).length === 2), 20_000)
    .catch(() => { throw new Error(`no manageable team: ${JSON.stringify(received(log, "members.state").at(-1))}`); });
  return { page: p.page, log };
}

async function rowMenu(page: Page, pane: string, item?: string): Promise<void> {
  await page.getByTestId(`side-team-${pane}`).hover();
  await page.getByTestId(`team-row-menu-${pane}`).click();
  if (item !== undefined) await page.getByTestId(`member-menu-${item}`).click();
}

async function fillAddForm(page: Page): Promise<void> {
  const dlg = page.getByTestId("member-dialog");
  await dlg.waitFor({ state: "visible", timeout: 10_000 });
  await waitUntil("the member dialog to show pi's models", async () => (await dlg.getByTestId("member-model").innerText()).includes("Claude Sonnet 5.5"), 20_000);
  await dlg.locator("#member-name").fill(NAME);
  await dlg.locator("#member-role").fill(ROLE);
  await dlg.locator("#member-description").fill(DESC);
  await dlg.locator("#member-text").fill(TEXT);
  await dlg.locator(`input[name="member-avatar"][value="${AVATAR}"]`).check({ force: true });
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
  }, 20_000).catch((e: unknown) => { throw new Error(`${label}: last pane ${JSON.stringify(last)} (${String(e)})`); });
}

const paint = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

test("add team member: a dropped socket reconnects and the result is one new member", async () => {
  const s = await h.newSession();
  const lead = (await fx.agentPane("lead", "idle", s)).pane;
  assert.equal(typeof lead, "string");

  const context = await h.browser.newContext({ viewport: { width: 1200, height: 900 }, storageState: await h.storageState() });
  contexts.push(context);
  const g = await guardStreamsDroppable(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const log = trackWs(page);
  await page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("members.state manageable", () => received(log, "members.state").some((m) => m.session === s.name && m.manageable === true), 20_000);

  const callsBefore = stub.memberCalls().length;
  const beforePanes = new Set(((JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes).map((p) => p.pane_id));

  await page.getByTestId("team-add").click();
  await fillAddForm(page);
  await page.getByTestId("member-dialog").getByTestId("member-submit").click();

  await waitUntil("member.progress check -> start -> confirm", () => {
    const steps = progressOf(log).map((m) => m.step);
    return steps.includes("check") && steps.includes("start") && steps.includes("confirm");
  }, 20_000);
  const key = progressOf(log)[0]!.key;
  assert.ok(typeof key === "string" && key.length > 0, "progress carries the member key");

  // The server is waiting for the new pi to answer; cut the page's socket now.
  const statesBefore = received(log, "members.state").length;
  const getsBefore = sent(log, "members.get").length;
  g.drop();
  await page.getByTestId("member-lost").waitFor({ state: "visible", timeout: 15_000 });

  // Start the fake pi answer while the page is offline (or just reconnecting), as memberadd.test.ts does.
  let pane = "";
  await waitUntil("the new pane from the fake script", () => {
    const list = (JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes;
    const np = list.find((p) => !beforePanes.has(p.pane_id));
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

  // Reconnect replays members.get; the result is the active member in the record and in the next members.state push.
  await waitUntil("members.get to be replayed after the reconnect", () => sent(log, "members.get").length > getsBefore, 30_000);
  await waitUntil("the record to mark the new member active", () => {
    try { return record(s).members.some((m) => m.key === key && m.state === "active"); } catch { return false; }
  }, 35_000);
  await waitUntil("the state push after reconnect to show the new member", () => received(log, "members.state").slice(statesBefore).some((m) => {
    if (m.session !== s.name) return false;
    const ms = m.members;
    return Array.isArray(ms) && (ms as { key?: string; state?: string }[]).some((x) => x.key === key && x.state === "active");
  }), 30_000);

  // The lost form offers Try again with the same op: the result shows, and no second member is started.
  const dlg = page.getByTestId("member-dialog");
  const again = dlg.getByTestId("member-submit");
  await waitUntil('the submit button to say "Try again" and be enabled', async () => (await again.innerText()).trim() === "Try again" && await again.isEnabled(), 15_000);
  await again.click();
  const joined = page.getByTestId("member-joined");
  await joined.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await joined.innerText()).trim(), "Joined. Role instructions were given at start, but could not be confirmed.", "the unconfirmed joined result after the reconnect");
  await dlg.getByTestId("member-done").click();
  await dlg.waitFor({ state: "detached", timeout: 10_000 });

  const row = page.getByTestId(`side-team-${pane}`);
  await row.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal((await row.locator("b").first().innerText()).trim(), NAME, "My team shows the added member once");
  const rec = record(s);
  assert.deepEqual(rec.members.map((m) => [m.key, m.name, m.state, m.pane]), [[key, NAME, "active", pane]], "exactly one new member in the record");
  const calls = stub.memberCalls().slice(callsBefore);
  assert.equal(calls.filter((c) => c[0] === "member-add").length, 1, "the script ran once, also after Try again");
  const afterPanes = ((JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes).map((p) => p.pane_id).filter((p) => !beforePanes.has(p));
  assert.deepEqual(afterPanes, [pane], "exactly one new pane was created");
  assert.equal(JSON.stringify(calls).includes(TEXT), false, "script argv never carries the instructions");
});

test("reorder: dragging a member with the pointer is stored and survives a reload", async () => {
  const { s, lead, backend, reviewer } = await seedTeam();
  const { page } = await open(s);
  const rows = (): Promise<string[]> => page.locator("#side-team-list .side-tm b").allInnerTexts();
  await waitUntil("the seeded order", async () => (await rows()).slice(1).join(",") === "Ada,Rex", 15_000);

  await page.getByTestId("team-menu").click();
  await page.getByTestId("team-menu-reorder").click();
  const handle = page.getByTestId("team-handle-reviewer");
  await handle.waitFor({ state: "visible", timeout: 10_000 });
  const target = page.locator('#side-team-list [data-member="backend"]');
  await handle.scrollIntoViewIfNeeded(); // the sidebar scrolls as one column: the team list can start below the fold
  const hb = await handle.boundingBox();
  const tb = await target.boundingBox();
  assert.ok(hb !== null && tb !== null, "the drag handle and the target row have boxes");
  // A real pointer drag: down on Rex's handle, move up onto Ada's row, release.
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 10 });
  await page.mouse.up();
  await waitUntil("the live sentence to name Rex first", async () => (await page.getByTestId("team-order-live").innerText()).trim().includes("Rex is now 1 of 2."), 10_000);
  await page.getByTestId("team-order-done").click();
  await waitUntil("the stored order", () => record(s).order.join() === "reviewer,backend", 15_000);
  assert.equal(record(s).sort, "manual");

  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the order after the reload", async () => (await rows()).slice(1).join(",") === "Rex,Ada", 20_000);
  const ids = await page.locator('#side-team-list [data-testid^="side-team-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  assert.deepEqual(ids, [lead, reviewer, backend].map((p) => `side-team-${p}`), "the lead stays first and the dragged order survives");
});

test("dark theme: add dialog, member menu and remove dialog are captured for inspection", async () => {
  const { s, backend } = await seedTeam();
  const { page } = await open(s);
  try {
    await page.getByTestId("settings-open").click();
    await page.getByTestId("settings-panel").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("palette-dark").click();
    await waitUntil("the dark palette", async () => (await page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === "dark", 15_000);
    await waitUntil('the settings status to say "Saved"', async () => (await page.getByTestId("settings-status").innerText().catch(() => "")).includes("Saved"), 15_000);
    await page.getByTestId("settings-close").click();
    await page.getByTestId("settings-panel").waitFor({ state: "detached", timeout: 10_000 });

    mkdirSync(SHOTS, { recursive: true });
    const shot = async (name: string, locator: ReturnType<Page["getByTestId"]>): Promise<void> => {
      await paint(page);
      const path = join(SHOTS, name);
      await page.screenshot({ path });
      assert.ok(existsSync(path) && statSync(path).size > 5_000, `${name} was written`);
      const box = await locator.boundingBox();
      assert.ok(box !== null, `${name}: the element has a box`);
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1200 && box.y + box.height <= 900, `${name}: the element fits the 1200x900 viewport`);
    };

    await page.getByTestId("team-add").click();
    const addDlg = page.getByTestId("member-dialog");
    await addDlg.waitFor({ state: "visible", timeout: 10_000 });
    await waitUntil("the add dialog's models", async () => (await addDlg.getByTestId("member-model").innerText()).includes("Claude Sonnet 5.5"), 20_000);
    await shot("dark-add-dialog.png", addDlg);
    await addDlg.getByTestId("member-cancel").click();
    await addDlg.waitFor({ state: "detached", timeout: 10_000 });

    await page.getByTestId(`side-team-${backend}`).hover();
    await page.getByTestId(`team-row-menu-${backend}`).click();
    const removeItem = page.getByTestId("member-menu-remove");
    await removeItem.waitFor({ state: "visible", timeout: 10_000 });
    await shot("dark-member-menu.png", removeItem);
    await removeItem.click();

    const removeDlg = page.getByTestId("remove-dialog");
    await removeDlg.waitFor({ state: "visible", timeout: 15_000 });
    const nowButton = removeDlg.getByTestId("remove-now");
    await nowButton.waitFor({ state: "visible", timeout: 15_000 });
    await waitUntil("the remove button to be enabled", () => nowButton.isEnabled(), 10_000);
    await shot("dark-remove-dialog.png", removeDlg);
    await removeDlg.getByTestId("remove-cancel").click();
    await removeDlg.waitFor({ state: "detached", timeout: 10_000 });
  } finally {
    const c = await rawClient(h);
    try {
      c.send({ t: "settings.set", key: "palette", value: "auto" });
      await waitUntil("the auto palette to be stored", () => {
        try { return (JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) as { palette?: string }).palette === "auto"; } catch { return false; }
      }, 15_000);
    } finally { c.close(); }
  }
});
