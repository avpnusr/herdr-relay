// E2E for the member management actions that had no browser test yet [lc94-p19]: removing an idle member and
// finding the conversation in Team history, asking a busy member to leave when done and cancelling that,
// saving a member as a template and adding from it prefilled, and keeping the running model from the mismatch panel.
// Real app, real chromium, throwaway herdr sessions and the fake team script (teamstub.ts) like memberedit.test.ts.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, startHarness, trackWs, waitUntil, type Harness, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { laneFile } from "./roomteamfixture.ts";
import { makeTeamStub, type TeamStub } from "./teamstub.ts";

let h: Harness;
let stub: TeamStub;
let fx: PiFixture;
const contexts: BrowserContext[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});
before(async () => {
  stub = makeTeamStub();
  h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
  stub.installPersonas(h.home);
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); stub?.cleanup(); });

const MODEL = "claude-bridge/claude-sonnet-5-5";
const RUNNING = "claude-bridge/claude-opus-5-5";
const BACKEND_TEXT = "BACKEND-TEXT Build the server.";
const BACKEND_DESC = "Builds the server.";

interface Member { key: string; name: string; avatar: string; role: string; access: string; description?: string; pane?: string; state?: string; model?: string }
interface Former { key: string; name: string; avatar: string; role: string; leftAt: number; sessionFile?: string }
interface Rec { rev: number; sort: string; order: string[]; members: Member[]; former: Former[]; history: { kind: string; key?: string }[] }
const teamDir = (s: Throwaway): string => join(h.home, ".local", "share", "herdr-webui", "teams", s.name);
const record = (s: Throwaway): Rec => JSON.parse(readFileSync(join(teamDir(s), "record.json"), "utf8")) as Rec;
const member = (s: Throwaway, key: string): Member => record(s).members.find((m) => m.key === key)!;
const templatesFile = (): string => join(h.home, ".local", "share", "herdr-webui", "templates.json");

const privateDir = (d: string): void => { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); };
const privateFile = (f: string, text: string): void => { writeFileSync(f, text, { mode: 0o600 }); chmodSync(f, 0o600); };

interface Team { s: Throwaway; lead: string; backend: string; reviewer: string }
/** A lead and two members (the reviewer read-only) as the server finds them after a start: panes, state.json and the team record. */
async function seedTeam(o: { backendState?: "idle" | "working"; backendFile?: (s: Throwaway) => string } = {}): Promise<Team> {
  const s = await h.newSession();
  const lead = (await fx.agentPane("lead", "idle", s)).pane;
  const content = o.backendFile?.(s);
  const file = content === undefined ? undefined : fx.sessionFile(`p19-backend-${s.name}.jsonl`, content);
  const backend = (await fx.namedPlantedPane("backend", o.backendState ?? "idle", file, s)).pane;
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
  privateFile(join(teamDir(s), "prompts", "backend.md"), BACKEND_TEXT);
  privateFile(join(teamDir(s), "prompts", "reviewer.md"), "REVIEW-TEXT Read the diff and report.");
  const base = { model: MODEL, thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1_700_000_000_000 };
  privateFile(join(teamDir(s), "record.json"), JSON.stringify({
    v: 1, session: s.name, dir, prefix: s.name, rev: 1, order: ["backend", "reviewer"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: lead, rules: false },
    members: [
      { ...base, key: "backend", name: "Ada", avatar: "ada", role: "Backend developer", description: BACKEND_DESC, access: "write", pane: backend },
      { ...base, key: "reviewer", name: "Rex", avatar: "kit", role: "Code reviewer", access: "read", pane: reviewer },
    ],
    former: [], history: [],
  }));
  return { s, lead, backend, reviewer };
}

interface Opened { page: Page; log: WsLog }
async function open(s: Throwaway, size = { width: 1200, height: 900 }): Promise<Opened> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  await p.page.goto(`${h.url}/#/s/${encodeURIComponent(s.name)}/room`);
  await p.page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil(`a manageable team record for ${s.name}`, () => log.received.some((m) => m.t === "members.state" && m.session === s.name && m.manageable === true && (m.members as unknown[]).length === 2), 20_000)
    .catch(() => { throw new Error(`no manageable team: ${JSON.stringify(log.received.filter((m) => m.t === "members.state").at(-1))}`); });
  return { page: p.page, log };
}

async function rowMenu(page: Page, pane: string, item?: string): Promise<void> {
  await page.getByTestId(`side-team-${pane}`).hover();
  await page.getByTestId(`team-row-menu-${pane}`).click();
  if (item !== undefined) await page.getByTestId(`member-menu-${item}`).click();
}

test("remove an idle member: the dialog confirms, the row goes, the former member is in Team history", async () => {
  const { s, backend } = await seedTeam();
  const { page } = await open(s);
  await rowMenu(page, backend, "remove");
  const dlg = page.getByTestId("remove-dialog");
  await dlg.waitFor({ state: "visible", timeout: 15_000 });
  const now = dlg.getByTestId("remove-now");
  await now.waitFor({ state: "visible", timeout: 15_000 });
  await waitUntil("the remove button to be enabled", () => now.isEnabled(), 10_000).catch(() => { throw new Error(`remove-now disabled: ${record(s).members.map((m) => m.key).join()}`); });
  await now.click();
  const result = dlg.getByTestId("remove-result");
  await result.waitFor({ state: "visible", timeout: 20_000 });
  await dlg.getByTestId("remove-done").click();
  await dlg.waitFor({ state: "detached", timeout: 10_000 });

  // the record moved the member to former; the real script closes the pane, the stub does not, so close it here to match
  await waitUntil("the record to list the former member", () => record(s).members.every((m) => m.key !== "backend") && record(s).former.some((f) => f.key === "backend"), 15_000);
  s.herdr("pane", "close", backend);
  await page.getByTestId(`side-team-${backend}`).waitFor({ state: "detached", timeout: 15_000 });
  assert.equal(record(s).former.find((f) => f.key === "backend")?.name, "Ada");

  await page.getByTestId("team-menu").click();
  await page.getByTestId("team-menu-history").click();
  const history = page.getByTestId("team-history");
  await history.waitFor({ state: "visible", timeout: 15_000 });
  const former = history.getByTestId("history-former-backend");
  await former.waitFor({ state: "visible", timeout: 15_000 });
  assert.match(await former.innerText(), /Ada/, "the former member is listed with their name");
  await history.getByTestId("history-close").click();
  await history.waitFor({ state: "detached", timeout: 10_000 });
});

test("remove a busy member with Finish current work first, then cancel the removal", async () => {
  const { s, backend } = await seedTeam({ backendState: "working" });
  const { page } = await open(s);
  await waitUntil("the tree to show the backend member working", () => {
    const m = JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status: string }[] } };
    return m.result.panes.find((p) => p.pane_id === backend)?.agent_status === "working";
  }, 15_000).catch(() => { throw new Error(`backend is not working in herdr: ${s.herdr("pane", "list")}`); });
  await rowMenu(page, backend, "remove");
  const dlg = page.getByTestId("remove-dialog");
  await dlg.waitFor({ state: "visible", timeout: 15_000 });
  const whenFree = dlg.getByTestId("remove-when-free");
  await whenFree.waitFor({ state: "visible", timeout: 15_000 });
  await waitUntil("Finish current work first to be enabled", () => whenFree.isEnabled(), 10_000);
  assert.equal(await dlg.getByTestId("remove-now").count(), 0, "removing now is not offered for a busy member");
  await whenFree.click();
  await dlg.getByTestId("remove-result").waitFor({ state: "visible", timeout: 20_000 });
  await dlg.getByTestId("remove-done").click();
  await dlg.waitFor({ state: "detached", timeout: 10_000 });

  await waitUntil("the record to mark the member leaving", () => member(s, "backend").state === "leaving", 15_000);
  const row = page.getByTestId(`side-team-${backend}`);
  await waitUntil("the row to say it is leaving", async () => (await row.getAttribute("aria-label") ?? "").startsWith("Leaving when done."), 15_000);

  await row.click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 15_000 });
  await drawer.getByTestId("drawer-leaving").waitFor({ state: "visible", timeout: 15_000 });
  await drawer.getByTestId("drawer-keep").click();
  await waitUntil("the record to make the member active again", () => member(s, "backend").state === "active", 15_000);
  await drawer.getByTestId("drawer-leaving").waitFor({ state: "detached", timeout: 15_000 });
  await waitUntil("the row to stop saying it is leaving", async () => !(await row.getAttribute("aria-label") ?? "").startsWith("Leaving when done."), 15_000);
  await drawer.getByTestId("room-drawer-close").click();
  await drawer.waitFor({ state: "detached", timeout: 10_000 });
  await rowMenu(page, backend);
  assert.equal(await page.getByTestId("member-menu-remove").count(), 1, "Remove from team is offered again");
  assert.equal(await page.getByTestId("member-menu-keep").count(), 0, "Cancel removal is gone");
});

test("save a member as a template and add a new member from it with the form prefilled", async () => {
  const { s, backend } = await seedTeam();
  const { page } = await open(s);
  await rowMenu(page, backend, "template");
  const dlg = page.getByTestId("member-dialog");
  await dlg.waitFor({ state: "visible", timeout: 15_000 });
  const editor = dlg.getByTestId("template-editor");
  await editor.waitFor({ state: "visible", timeout: 15_000 });
  await waitUntil("the member's instructions to load into the template", async () => (await editor.locator("#template-text").inputValue()) === BACKEND_TEXT, 15_000);
  assert.equal(await editor.locator("#template-name").inputValue(), "Ada");
  assert.equal(await editor.locator("#template-role").inputValue(), "Backend developer");
  assert.equal(await editor.locator("#template-description").inputValue(), BACKEND_DESC);
  await editor.getByTestId("template-save").click();
  await waitUntil("the template to be saved", () => existsSync(templatesFile()) && (JSON.parse(readFileSync(templatesFile(), "utf8")) as { templates?: { name: string }[] }).templates?.some((t) => t.name === "Ada") === true, 15_000);
  const saved = (JSON.parse(readFileSync(templatesFile(), "utf8")) as { templates: { id: string; name: string; role: string; description?: string; model: string }[] }).templates.find((t) => t.name === "Ada")!;
  assert.equal(saved.role, "Backend developer");
  assert.equal(saved.description, BACKEND_DESC);
  const manager = dlg.getByTestId("template-manager");
  await manager.waitFor({ state: "visible", timeout: 15_000 });
  await manager.getByTestId("template-back").click();
  await dlg.waitFor({ state: "detached", timeout: 10_000 });

  await page.getByTestId("team-add").click();
  await dlg.waitFor({ state: "visible", timeout: 15_000 });
  const picker = dlg.getByTestId("template-picker");
  await picker.waitFor({ state: "visible", timeout: 15_000 });
  const radio = picker.locator(`input[name="member-template"][value="${saved.id}"]`);
  await radio.waitFor({ state: "attached", timeout: 15_000 });
  await radio.check({ force: true });
  const name = dlg.locator("#member-name");
  const role = dlg.locator("#member-role");
  const desc = dlg.locator("#member-description");
  const text = dlg.locator("#member-text");
  await waitUntil("the form to be prefilled from the saved template", async () => (await name.inputValue()) === "Ada 2" && (await role.inputValue()) === "Backend developer" && (await desc.inputValue()) === BACKEND_DESC && (await text.inputValue()) === BACKEND_TEXT, 15_000)
    .catch(async () => { throw new Error(`form not prefilled: name=${await name.inputValue()} role=${await role.inputValue()} desc=${await desc.inputValue()} text=${await text.inputValue()}`); });
  assert.equal(await radio.isChecked(), true, "the saved template stays selected");
  await waitUntil("the model to be prefilled from the saved template", async () => (await dlg.getByTestId("member-model").innerText()).includes("Claude Sonnet 5.5"), 15_000);
  assert.equal(await dlg.locator('input[name="member-avatar"]:checked').count(), 1, "an avatar is chosen");
});

test("model mismatch: the panel shows both models and keeping the current one removes it", async () => {
  const { s, backend } = await seedTeam({ backendFile: (t) => laneFile(t, "backend", "claude-opus-5-5") });
  const { page } = await open(s);
  assert.equal(member(s, "backend").model, MODEL, "the record still holds the configured model");
  const card = page.getByTestId(`room-card-${backend}`);
  await card.waitFor({ state: "visible", timeout: 20_000 });
  await card.click();
  const drawer = page.getByTestId("room-drawer");
  await drawer.waitFor({ state: "visible", timeout: 15_000 });
  const panel = drawer.getByTestId("drawer-mismatch");
  await panel.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(await panel.evaluate((el) => (el as HTMLDetailsElement).open), false, "the panel starts closed");
  await panel.locator("summary").click();
  const keep = panel.getByTestId("drawer-mismatch-keep");
  await keep.waitFor({ state: "visible", timeout: 10_000 });
  const shown = await panel.innerText();
  assert.ok(shown.includes("claude-opus-5-5"), `the running model is shown: ${shown}`);
  assert.ok(shown.includes("claude-sonnet-5-5"), `the configured model is shown: ${shown}`);
  await keep.click();
  await waitUntil("the record to keep the running model", () => member(s, "backend").model === RUNNING, 20_000)
    .catch(() => { throw new Error(`model after keep: ${member(s, "backend").model}`); });
  await panel.waitFor({ state: "detached", timeout: 15_000 });
  assert.equal(member(s, "backend").model, RUNNING);
  await drawer.getByTestId("room-drawer-close").click();
  await drawer.waitFor({ state: "detached", timeout: 10_000 });
});
