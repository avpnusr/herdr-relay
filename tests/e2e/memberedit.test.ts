// E2E for managing existing members [lc94-p14b]: edit, the "changed" conflict, reorder, duplicate of a read-only member, what the lead
// does not offer, and the row menu on a phone. A team record and state.json are seeded; real app, real chromium, throwaway herdr sessions.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, rawClient, sleep, startHarness, trackWs, waitTabKnown, waitUntil, type Harness, type RawClient, type Throwaway, type WsLog } from "./harness.ts";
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

const MODEL = "claude-bridge/claude-sonnet-5-5";
const REVIEW_TEXT = "REVIEW-TEXT Read the diff and report.";

interface Member { key: string; name: string; avatar: string; role: string; access: string; description?: string; pane?: string }
interface Rec { rev: number; sort: string; order: string[]; members: Member[] }
const teamDir = (s: Throwaway): string => join(h.home, ".local", "share", "herdr-webui", "teams", s.name);
const record = (s: Throwaway): Rec => JSON.parse(readFileSync(join(teamDir(s), "record.json"), "utf8")) as Rec;
const member = (s: Throwaway, key: string): Member => record(s).members.find((m) => m.key === key)!;

const privateDir = (d: string): void => { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); };
const privateFile = (f: string, text: string): void => { writeFileSync(f, text, { mode: 0o600 }); chmodSync(f, 0o600); };

interface Team { s: Throwaway; lead: string; backend: string; reviewer: string }
/** A lead and two members (the reviewer read-only) as the server would find them after a start: panes, state.json and the team record. */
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
  privateFile(join(teamDir(s), "prompts", "reviewer.md"), REVIEW_TEXT);
  const base = { model: MODEL, thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1_700_000_000_000 };
  privateFile(join(teamDir(s), "record.json"), JSON.stringify({
    v: 1, session: s.name, dir, prefix: s.name, rev: 1, order: ["backend", "reviewer"], sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: lead, rules: false },
    members: [
      { ...base, key: "backend", name: "Ada", avatar: "ada", role: "Backend developer", access: "write", pane: backend },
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

/** Opens "Edit team member" and waits for the member's own instructions to be there. */
async function openEditor(page: Page, pane: string): Promise<void> {
  await rowMenu(page, pane, "edit");
  const text = page.getByTestId("member-dialog").locator("#member-text");
  await waitUntil("the instructions to load", async () => (await text.inputValue()).includes("-TEXT"), 15_000);
}

test("edit name and avatar: shown in My team, the room and the drawer, also after a reload", async () => {
  const { s, backend } = await seedTeam();
  const { page } = await open(s);
  await openEditor(page, backend);
  const dlg = page.getByTestId("member-dialog");
  await dlg.locator("#member-name").fill("Grace");
  await dlg.locator('input[name="member-avatar"][value="rose"]').check({ force: true });
  await dlg.getByTestId("member-submit").click();
  await page.getByTestId("member-edit-saved").waitFor({ state: "visible" });
  await page.getByTestId("member-done").click();
  assert.deepEqual([member(s, "backend").name, member(s, "backend").avatar], ["Grace", "rose"]);

  const everywhere = async (when: string): Promise<void> => {
    const row = page.getByTestId(`side-team-${backend}`);
    await waitUntil(`${when}: the row shows Grace`, async () => (await row.locator("b").first().innerText()).trim() === "Grace", 15_000);
    assert.match(await row.locator("img").getAttribute("src") ?? "", /avatars\/rose\.webp$/, `${when}: row avatar`);
    const card = page.getByTestId(`room-card-${backend}`);
    assert.equal((await card.getByTestId("tile-name").innerText()).trim(), "Grace", `${when}: room card name`);
    assert.equal(await card.getAttribute("data-av"), "rose", `${when}: room card avatar`);
    await card.click();
    await waitUntil(`${when}: the drawer shows Grace`, async () => (await page.locator("#r-drawer-title").innerText()).trim() === "Grace", 10_000);
    await page.getByTestId("room-drawer-close").click();
  };
  await everywhere("before the reload");
  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await everywhere("after the reload");
});

test("changed elsewhere: the typed text is kept, and saving again stores it", async () => {
  const { s, backend } = await seedTeam();
  const { page } = await open(s);
  await openEditor(page, backend);
  const dlg = page.getByTestId("member-dialog");
  await dlg.locator("#member-description").fill("Typed by the owner.");

  const other = await rawClient(h);
  raws.push(other);
  other.send({ t: "tree.sub", session: s.name });
  let instance = "";
  await waitUntil("the tree instance", () => {
    instance = (other.msgs.filter((m) => m.t === "tree").at(-1) as { tree?: { instance?: string } } | undefined)?.tree?.instance ?? "";
    return instance !== "";
  }, 15_000);
  const op = randomBytes(8).toString("hex");
  other.send({ t: "member.edit", session: s.name, instance, op, key: "backend", rev: record(s).rev, patch: { description: "Changed somewhere else." } });
  await waitUntil("the other client's edit", () => other.msgs.some((m) => m.t === "member.result" && m.op === op), 15_000);
  assert.equal(member(s, "backend").description, "Changed somewhere else.");

  await dlg.getByTestId("member-submit").click();
  const refused = dlg.getByTestId("member-edit-refused");
  await refused.waitFor({ state: "visible" });
  assert.equal((await refused.innerText()).trim(), "This member was changed somewhere else. Your changes are kept; check them and save again.");
  assert.equal(await dlg.locator("#member-description").inputValue(), "Typed by the owner.", "the typed text is kept");
  assert.equal(member(s, "backend").description, "Changed somewhere else.", "nothing was overwritten");

  await dlg.getByTestId("member-submit").click();
  await page.getByTestId("member-edit-saved").waitFor({ state: "visible" });
  assert.equal(member(s, "backend").description, "Typed by the owner.");
});

test("reorder: the new order is stored and still shown after a reload", async () => {
  const { s, lead, backend, reviewer } = await seedTeam();
  const { page } = await open(s);
  const rows = (): Promise<string[]> => page.locator("#side-team-list .side-tm b").allInnerTexts();
  await waitUntil("the seeded order", async () => (await rows()).slice(1).join() === "Ada,Rex", 15_000);
  await page.getByTestId("team-menu").click();
  await page.getByTestId("team-menu-reorder").click();
  await page.getByTestId("team-up-reviewer").click();
  await page.getByTestId("team-order-done").click();
  await waitUntil("the stored order", () => record(s).order.join() === "reviewer,backend", 15_000);
  assert.equal(record(s).sort, "manual");
  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil("the order after the reload", async () => (await rows()).slice(1).join() === "Rex,Ada", 15_000);
  const ids = await page.locator('#side-team-list [data-testid^="side-team-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  assert.deepEqual(ids, [lead, reviewer, backend].map((p) => `side-team-${p}`), "the lead stays first");
});

test("duplicate of a read-only member stays read-only in the record", async () => {
  const { s, reviewer } = await seedTeam();
  const { page, log } = await open(s);
  const panes = (): string[] => (JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string }[] } }).result.panes.map((p) => p.pane_id);
  const had = new Set(panes());
  await rowMenu(page, reviewer, "duplicate");
  const dlg = page.getByTestId("member-dialog");
  await waitUntil("the copied instructions", async () => (await dlg.locator("#member-text").inputValue()) === REVIEW_TEXT, 15_000);
  const name = await dlg.locator("#member-name").inputValue();
  assert.notEqual(name, "Rex", "the copy gets a free name");
  await waitUntil("the models", async () => (await dlg.getByTestId("member-model").innerText()).includes("Claude Sonnet 5.5"), 20_000);
  await dlg.getByTestId("member-submit").click();

  // join the fake script's new pane as the new member (as memberadd.test.ts does)
  let key = "";
  await waitUntil("the member key", () => {
    key = (log.received.find((m) => m.t === "member.progress" && typeof m.key === "string") as { key?: string } | undefined)?.key ?? "";
    return key !== "";
  }, 20_000);
  let pane = "";
  await waitUntil("the new pane", () => (pane = panes().find((p) => !had.has(p)) ?? "") !== "", 20_000);
  await waitUntil("the fake pi process", () => {
    try {
      const info = JSON.parse(s.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
      return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
    } catch { return false; }
  }, 15_000);
  const cycle = async (): Promise<void> => {
    for (let i = 0; i < 40; i++) {
      fx.mark(s, pane, "working");
      fx.mark(s, pane, "idle");
      const st = (JSON.parse(s.herdr("pane", "list")) as { result: { panes: { pane_id: string; agent_status: string }[] } }).result.panes.find((p) => p.pane_id === pane)?.agent_status;
      if (st === "idle" || st === "done") return;
      await sleep(150);
    }
  };
  await cycle();
  try { s.herdr("agent", "rename", pane, key); } catch { await cycle(); s.herdr("agent", "rename", pane, key); }
  await waitTabKnown(h, s.name, (JSON.parse(s.herdr("pane", "get", pane)) as { result: { pane: { tab_id: string } } }).result.pane.tab_id);
  fx.mark(s, pane, "idle");
  await page.getByTestId("member-joined").waitFor({ state: "visible", timeout: 30_000 });

  const copy = member(s, key);
  assert.equal(copy.name, name);
  assert.equal(copy.access, "read", "the duplicate is read-only");
  assert.equal(copy.role, "Code reviewer");
  assert.equal(readFileSync(join(teamDir(s), "prompts", `${key}.md`), "utf8"), REVIEW_TEXT, "the instructions are copied");
  assert.equal(member(s, "reviewer").access, "read", "the original is unchanged");
});

test("the lead offers no Remove, no duplicate and no instructions", async () => {
  const { s, lead, backend } = await seedTeam();
  const { page } = await open(s);
  await rowMenu(page, lead);
  const items = await page.locator('[data-testid^="member-menu-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.slice("member-menu-".length)));
  assert.deepEqual(items, ["open", "message", "edit", "model"]);
  assert.equal(await page.getByRole("menuitem", { name: /remove/i }).count(), 0);
  await page.getByTestId("member-menu-edit").click();
  const dlg = page.getByTestId("member-dialog");
  await dlg.locator("#member-name").waitFor({ state: "visible" });
  assert.equal((await dlg.locator("h2").innerText()).trim(), "Edit the lead");
  for (const id of ["#member-role", "#member-description", "#member-text"]) assert.equal(await dlg.locator(id).count(), 0, `${id} is not offered for the lead`);
  await dlg.getByTestId("member-cancel").click();
  // a member's menu does offer the rest, so the list above is the lead's own
  await rowMenu(page, backend);
  assert.equal(await page.getByTestId("member-menu-duplicate").count(), 1);
  // and the server does not hand out the lead's instructions
  const c = await rawClient(h);
  raws.push(c);
  c.send({ t: "member.text", session: s.name, key: "lead" });
  await waitUntil("the refusal", () => c.msgs.some((m) => m.t === "member.text" && m.ok === false && m.code === "lead"), 10_000);
});

test("phone 390: the row menu is reachable and its targets are 44 px", async () => {
  const { s, backend } = await seedTeam();
  const { page } = await open(s, { width: 390, height: 844 });
  await page.getByTestId("drawer-toggle").click();
  await page.getByTestId("more-team").click();
  const trigger = page.getByTestId(`team-row-menu-${backend}`);
  await trigger.waitFor({ state: "visible" });
  const box = (await trigger.boundingBox())!;
  assert.ok(box.width >= 44 && box.height >= 44, `the row "..." is ${box.width}x${box.height}`);
  assert.ok(box.x >= 0 && box.x + box.width <= 390, "inside the screen");
  assert.equal(await trigger.evaluate((el) => getComputedStyle(el).opacity), "1", "shown without hover");
  await trigger.click(); // Playwright clicks only what is on top at that point
  const items = page.locator('[data-testid^="member-menu-"]');
  await items.first().waitFor({ state: "visible" });
  assert.ok((await items.count()) >= 5);
  for (const item of await items.all()) {
    await item.scrollIntoViewIfNeeded();
    const b = (await item.boundingBox())!;
    assert.ok(b.height >= 44, `${await item.getAttribute("data-testid")} is ${b.height} px high`);
    assert.ok(b.x >= 0 && b.x + b.width <= 390, `${await item.getAttribute("data-testid")} is inside the screen`);
  }
  await page.getByTestId("member-menu-edit").click();
  await page.getByTestId("member-dialog").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 390), true, "no sideways scroll");
});
