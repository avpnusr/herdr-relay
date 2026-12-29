// E2E for starting a team from the web (spec docs/superpowers/specs/2026-12-05-start-team-design.md).
// [lc51] the picker's presets, rows and model menus (spec docs/superpowers/specs/2026-12-15-team-presets-design.md).
// Real app, real chromium, THROWAWAY herdr sessions (webui-test-<run id>-*). The app runs the STUB script of teamstub.ts (never the real scripts, never a model call).
// Three harness groups, one after the other (they share RUN_ID and stop() sweeps the run's throwaways):
//   1  no `teamSetupDir`: the feature is off                                 (a)
//   2  the stub script, at most 3 team starts                                (b) (c) (d) (f) (k)
//   3  the stub script again (its own app: 3 team starts per hour per login)(c2) (s)
//   4  the stub in `sleep` mode, one start, killed by Stop                   (g)
// The harness config sets `teamAgentCap: 0` (the cap counts the host's REAL running agents). The app's HOME is the harness's temp home: persona files and `pi-args` live there.
// Cut by the plan's amendments (covered by unit rows): partial starts, logout-all, the hourly rate and the 44 px rows.
import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { chooseTeam, openPage, pickModel, pickPreset, pgrep, rawClient, sleep, startHarness, throwawayName, tickRole, trackWs, waitUntil, type Harness, type RawClient, type WsLog } from "./harness.ts";
import { makeTeamStub, REAL_ROLES, type TeamStub } from "./teamstub.ts";

const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

const GAP = 2600; // the lifecycle has a global 2 s cooldown between operations
const gap = () => sleep(GAP);
const SMALL = ["backend", "tests", "senior", "reviewer"]; // the Small preset in the catalogue's order (the script gets the table order)
const MEDIUM = ["backend", "frontend", "tests", "senior", "reviewer", "secrev"]; // the Medium preset in the catalogue's table order
const MEDIUM_PICKED = ["backend", "senior", "tests", "reviewer", "frontend", "secrev"]; // the Medium preset's order in the picker

async function open(h: Harness, size = { width: 1100, height: 900 }, o: { drawer?: boolean } = {}) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const log = trackWs(p.page);
  const consoleText: string[] = [];
  p.page.on("console", (m) => consoleText.push(m.text()));
  if (o.drawer === true) {
    // a phone: the sidebar is a drawer, so the workspace route (its hidden session rows) is not opened
    await p.page.goto(`${h.url}/#/`);
    await p.page.getByTestId("drawer-toggle").click();
    await p.page.getByTestId("more-sessions").click(); // "New session" is in More > Sessions [lc85]
  } else {
    await h.openWorkspace(p.page);
  }
  return { ...p, log, consoleText };
}
const audit = (h: Harness, event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
const unitsOf = (h: Harness, name: string) => h.testUnits().filter((u) => u.startsWith(`herdr-webui-${name}-`));
const stepsOf = (log: WsLog, name: string): string[] => {
  const s = log.received.filter((m) => m.t === "session.progress" && m.name === name).map((m) => m.step as string);
  return s.filter((x, i) => x !== s[i - 1]);
};

/** The dialog with the Team choice set up: directory, name, Team, a preset chip and the model menus [lc51]. */
async function fillTeamDialog(page: Page, o: { dir: string; name: string; preset?: "small" | "medium" | "full"; models?: Record<string, string> }): Promise<Locator> {
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(o.dir);
  await dlg.getByLabel("Session name").fill(o.name);
  await dlg.getByTestId("team-mode-team").waitFor({ state: "visible" }); // the Team choice appears once the server's catalogue arrived
  await chooseTeam(dlg, "team-mode-team");
  await dlg.getByTestId("team-picker").waitFor();
  if (o.preset !== undefined) await pickPreset(dlg, o.preset);
  for (const [k, m] of Object.entries(o.models ?? {})) await pickModel(dlg, k, m);
  return dlg;
}
async function confirmAndStart(dlg: Locator): Promise<void> {
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByTestId("team-confirm").waitFor();
  await dlg.getByTestId("team-confirm-start").click();
}
/** What the dialog and the progress say, for a failure message. */
const diag = async (dlg: Locator, log: WsLog, name: string): Promise<string> =>
  `dialog: ${(await dlg.innerText().catch(() => "(gone)")).replace(/\s+/g, " ").slice(0, 400)} | progress: ${JSON.stringify(log.received.filter((m) => m.t === "session.progress" && m.name === name).slice(-6))} | errors: ${JSON.stringify(log.received.filter((m) => m.t === "error").slice(-3))}`;
const lines = async (loc: Locator): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 1: no teamSetupDir
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("team e2e, group 1: the feature is off", () => {
  let h: Harness;
  before(async () => { h = await startHarness({ config: { teamAgentCap: 0 } }); });
  after(async () => { await h?.stop(); });

  test("team (a): no teamSetupDir: no Team choice in the dialog, and the catalogue answer is `roles: null`", async () => {
    const { page } = await open(h);
    await page.getByTestId("session-new").click();
    const dlg = page.getByTestId("new-session-dialog");
    await dlg.waitFor();
    await dlg.getByLabel("Start directory").waitFor();
    await sleep(1500); // a late team.catalog answer must not add the choice either
    assert.equal(await dlg.getByTestId("team-mode-team").count(), 0, "no Team choice");
    assert.equal(await dlg.getByTestId("team-picker").count(), 0, "no picker");
    const c = await rawClient(h);
    raws.push(c);
    c.send({ t: "team.catalog" });
    await waitUntil("the catalogue answer", () => c.msgs.some((m) => m.t === "team.catalog"), 10_000);
    assert.deepEqual(c.msgs.find((m) => m.t === "team.catalog"), { t: "team.catalog", roles: null });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 2: the stub script
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("team e2e, group 2: the stub script", () => {
  let h: Harness;
  let stub: TeamStub;
  before(async () => {
    stub = makeTeamStub();
    h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
    stub.installPersonas(h.home);
  });
  after(async () => { await h?.stop(); stub?.cleanup(); });

  test("team (b): the Small preset fills its four rows, a model change makes it Custom and shows on the confirm screen, Solo sends no team key", async () => {
    const dir = h.mkdir("proj-b");
    const { page, log } = await open(h);
    const soloName = throwawayName("tbs");
    const dlg = await fillTeamDialog(page, { dir, name: soloName, preset: "small" });
    // the preset chip fills the rows; the status says which preset it is
    assert.equal(await dlg.getByTestId("team-preset-small").getAttribute("aria-pressed"), "true", "the Small chip is pressed");
    for (const k of ["backend", "senior", "tests", "reviewer"]) assert.equal(await dlg.getByTestId(`team-role-${k}`).isChecked(), true, `${k} is picked by the preset`);
    for (const k of ["architect", "planner", "explorer", "frontend", "secrev", "debugger"]) assert.equal(await dlg.getByTestId(`team-role-${k}`).isChecked(), false, `${k} is not in the Small preset`);
    await waitUntil("the status", async () => (await lines(dlg.getByTestId("team-status"))) === "Small: 4 workers.", 5000);

    // a model change: the status says Custom and the confirm screen names the chosen model
    await pickModel(dlg, "backend", "ollama-cloud/glm-5.3");
    await waitUntil("the Custom status", async () => (await lines(dlg.getByTestId("team-status"))) === "Custom: 4 workers.", 5000);
    await dlg.getByTestId("new-session-submit").click();
    await dlg.getByTestId("team-confirm").waitFor();
    const lis = (await dlg.getByTestId("team-confirm-lines").locator("li").allInnerTexts()).map((l) => l.trim());
    assert.ok(lis.includes("Backend developer: ollama-cloud/glm-5.3"), `the confirm screen names the changed model: ${JSON.stringify(lis)}`);
    assert.ok(lis.includes("Lead: claude-bridge/claude-sonnet-5-5"), `the confirm screen names the lead's model: ${JSON.stringify(lis)}`);
    assert.ok(lis.includes("Senior developer: claude-bridge/claude-sonnet-5-5"), `the confirm screen names every role: ${JSON.stringify(lis)}`);
    assert.equal(lis.length, 5, "the lead + four workers");
    await dlg.getByTestId("team-confirm-back").click();
    assert.equal(stub.calls().length, 0, "nothing ran");

    // Solo still works and sends no `team` key
    await chooseTeam(dlg, "team-mode-solo");
    await dlg.getByTestId("new-session-submit").click();
    await waitUntil("the Solo session", () => h.sessionList()[soloName]?.running === true, 90_000);
    await waitUntil("the Solo operation to end (done)", () => stepsOf(log, soloName).includes("done"), 90_000); // the next test must not meet the lifecycle's busy window
    const frames = log.sent.filter((m) => m.t === "session.new" && m.name === soloName);
    assert.equal(frames.length, 1, "one session.new frame");
    assert.deepEqual(Object.keys(frames[0]).sort(), ["cwd", "name", "t"], "a Solo request carries no team key");
    assert.equal(stub.calls().length, 0, "the script was never run for Solo");
  });

  test("team (preset): save a team preset and use it; neither starts a session or runs the team script", async () => {
    const dir = h.mkdir("proj-preset");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name: throwawayName("tp"), preset: "small" });
    await tickRole(dlg, "frontend"); // a team that is not one of the three built-in presets: 5 workers
    await waitUntil("the Custom status", async () => (await lines(dlg.getByTestId("team-status"))) === "Custom: 5 workers.", 5000);
    const starts = stub.calls().length;
    const frames = log.sent.filter((m) => m.t === "session.new").length;
    const sessions = Object.keys(h.sessionList()).length;
    await waitUntil("the saved presets to load", async () => await dlg.getByTestId("preset-save-open").isEnabled(), 10_000);
    await dlg.getByTestId("preset-save-open").click();
    await dlg.getByTestId("preset-name").fill("Night crew");
    await dlg.getByTestId("preset-save").click();
    const item = dlg.getByTestId("preset-item").filter({ hasText: "Night crew" });
    await item.waitFor({ state: "visible", timeout: 10_000 });
    await waitUntil("the saved status", async () => (await dlg.getByTestId("preset-status").innerText()).trim() === "Saved", 10_000);
    assert.equal(stub.calls().length, starts, "saving a preset runs no team script");
    assert.equal(log.sent.filter((m) => m.t === "session.new").length, frames, "saving a preset sends no session.new");
    assert.equal(Object.keys(h.sessionList()).length, sessions, "saving a preset creates no session");

    await pickPreset(dlg, "full"); // change the picker away from the saved team
    await waitUntil("the Full status", async () => (await lines(dlg.getByTestId("team-status"))) === "Full: 9 workers.", 5000);
    await item.getByTestId("preset-use").click();
    await waitUntil("the saved preset applied", async () => (await lines(dlg.getByTestId("team-status"))) === "Saved preset: 5 workers.", 5000);
    for (const k of ["backend", "senior", "tests", "reviewer", "frontend"]) assert.equal(await dlg.getByTestId(`team-role-${k}`).isChecked(), true, `${k} is picked by the saved preset`);
    for (const k of ["architect", "planner", "explorer", "secrev", "debugger"]) assert.equal(await dlg.getByTestId(`team-role-${k}`).isChecked(), false, `${k} is not in the saved preset`);
    assert.equal(stub.calls().length, starts, "using a preset runs no team script");
    assert.equal(log.sent.filter((m) => m.t === "session.new").length, frames, "using a preset sends no session.new");
    assert.equal(Object.keys(h.sessionList()).length, sessions, "using a preset starts no session");
    await dlg.getByRole("button", { name: "Cancel" }).click();
  });

  test("team (c): a Small team: one `up` call WITHOUT a model, the lead's name, the result panel, the audit line", async () => {
    await gap();
    const dir = h.mkdir("proj-c");
    const name = throwawayName("tc");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small" });
    assert.equal(await lines(dlg.getByTestId("team-status")), "Small: 4 workers.");
    const before = stub.calls().length;
    await confirmAndStart(dlg);
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 60_000).catch(async (e) => { throw new Error(`${e.message}: ${await diag(dlg, log, name)}`); });
    const steps = stepsOf(log, name);
    assert.ok(steps.includes("team"), `the progress shows the team step: ${steps.join(",")}`);
    assert.deepEqual(steps.slice(0, 3), ["server", "workspace", "agent"]);
    const up = stub.calls().slice(before);
    assert.equal(up.length, 1, "exactly one up call");
    assert.deepEqual(up[0], ["up", "--session", name, "--dir", realpathSync(dir), "--roles", SMALL.join(",")], "the argument array: canonical role order, resolved dir, NO model override");
    const piArgs = readFileSync(join(h.home, "pi-args"), "utf8");
    assert.ok(piArgs.split("\n").some((l) => l.includes(`--name ${name}.lead`)), `the lead is started as ${name}.lead (pi-args: ${piArgs.trim().split("\n").slice(-3).join(" | ")})`);
    assert.ok(piArgs.split("\n").some((l) => l.includes("--provider claude-bridge --model claude-sonnet-5-5")), `the lead got the catalogue's lead model (pi-args: ${piArgs.trim().split("\n").slice(-3).join(" | ")})`);
    const panel = await lines(dlg.getByTestId("team-result"));
    assert.match(panel, /Team started: 4 workers\./);
    assert.match(panel, /Ask the lead to read \.herdr-team\/lead\.md\./);
    await dlg.getByTestId("team-open").click();
    await dlg.waitFor({ state: "detached" });
    await waitUntil("the route of the new session", async () => decodeURIComponent(await page.evaluate(() => location.hash)) === `#/s/${name}/room`, 20_000); // the team opens in its room [lc63 T6]
    assert.equal(h.sessionList()[name]?.running, true, "the session runs");
    const line = audit(h, "team_start").find((o) => o.name === name);
    assert.ok(line, "a team_start audit line");
    assert.deepEqual({ workers: line.workers, started: line.started, failed: line.failed, reason: line.reason, roles: line.roles }, { workers: 4, started: 4, failed: 0, reason: "none", roles: SMALL.join(",") });
    const text = JSON.stringify(line);
    assert.ok(!text.includes(dir) && !text.includes(stub.dir) && !text.includes(h.home), "no path in the audit line");
  });

  test("team (p): Full + senior on a 390 px phone: no horizontal overflow, the dialog scrolls", async () => {
    await gap();
    const { page } = await open(h, { width: 390, height: 800 }, { drawer: true });
    const dlg = await fillTeamDialog(page, { dir: h.mkdir("proj-phone"), name: throwawayName("tph"), preset: "full" });
    await tickRole(dlg, "senior"); // the Full preset has no senior: the owner adds it
    await waitUntil("the Custom status", async () => (await lines(dlg.getByTestId("team-status"))) === "Custom: 10 workers.", 5000);
    const m = await dlg.evaluate((el) => {
      const de = el as HTMLElement;
      const body = de.querySelector(".dialog-body") as HTMLElement | null;
      return { scrollW: de.scrollWidth, clientW: de.clientWidth, scrollH: de.scrollHeight, clientH: de.clientHeight, overflowY: getComputedStyle(de).overflowY, bodyScrollW: body?.scrollWidth ?? 0, bodyClientW: body?.clientWidth ?? 0 };
    });
    assert.ok(m.scrollW <= m.clientW, `the dialog has no horizontal overflow: ${JSON.stringify(m)}`);
    assert.ok(m.bodyScrollW <= m.bodyClientW, `the body has no horizontal overflow: ${JSON.stringify(m)}`);
    assert.ok(m.scrollH > m.clientH, `the dialog body scrolls: ${JSON.stringify(m)}`);
    assert.equal(m.overflowY, "auto", "the dialog scrolls on the Y axis");
  });

  test("team (d): a failing script: all roles named, the session and its lead stay, the stderr marker appears nowhere", async () => {
    await gap();
    stub.setMode("fail");
    const dir = h.mkdir("proj-d");
    const name = throwawayName("td");
    const { page, log, consoleText } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small" });
    const before = stub.calls().length;
    await confirmAndStart(dlg);
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 120_000).catch(async (e) => { throw new Error(`${e.message}: ${await diag(dlg, log, name)}`); });
    const panel = await lines(dlg.getByTestId("team-result"));
    assert.match(panel, /These roles did not start: backend, tests, senior, reviewer\. The session and its lead are fine\./);
    assert.match(panel, /The team script reported a failure\./);
    assert.equal(stub.calls().length, before + 1);
    assert.equal(h.sessionList()[name]?.running, true, "the session is still running");
    const agents = JSON.parse(h.herdr(name, "agent", "list")) as { result: { agents: { agent: string }[] } };
    assert.ok(agents.result.agents.some((a) => a.agent === "pi"), "the lead pi still runs");
    const line = audit(h, "team_start").find((o) => o.name === name);
    assert.ok(line && line.reason === "script_failed" && line.started === 0 && line.failed === 4, `the audit line: ${JSON.stringify(line)}`);
    assert.equal(h.serverLog().includes(stub.stderrMarker), false, "the script's stderr is not in the server log");
    assert.equal(JSON.stringify(log.received).includes(stub.stderrMarker), false, "nor in any frame the server sent");
    assert.equal(consoleText.join("\n").includes(stub.stderrMarker), false, "nor in the page console");
    stub.setMode("ok");
  });

  // (f) pre-flight refusals: every foreseeable failure happens BEFORE the session exists
  const noSession = (name: string, what: string, callsBefore: number): void => {
    assert.equal(h.sessionList()[name], undefined, `${what}: no session was created`);
    assert.deepEqual(unitsOf(h, name), [], `${what}: no unit`);
    assert.equal(stub.calls().length, callsBefore, `${what}: the script never ran`);
  };

  test("team (f): a project that already has a team (.herdr-team/state.json) is refused before any session exists", async () => {
    await gap();
    const callsBefore = stub.calls().length;
    const { page } = await open(h);
    const dir = h.mkdir("proj-f-state");
    mkdirSync(join(dir, ".herdr-team"));
    writeFileSync(join(dir, ".herdr-team", "state.json"), "{}\n");
    const name = throwawayName("tf1");
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small" });
    await confirmAndStart(dlg);
    await waitUntil("the refusal text", async () => /has the team of another session/.test(await dlg.innerText()), 30_000);
    noSession(name, "existing state.json", callsBefore);
  });

  test("team (f): a project whose .herdr-team is tracked by git is refused before any session exists", async () => {
    await gap();
    const callsBefore = stub.calls().length;
    const { page, log } = await open(h);
    const dir = h.mkdir("proj-f-tracked");
    const git = (...a: string[]) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
    assert.equal(git("init", "-q").status, 0);
    mkdirSync(join(dir, ".herdr-team"));
    writeFileSync(join(dir, ".herdr-team", "board.md"), "x\n");
    assert.equal(git("add", "-f", ".herdr-team/board.md").status, 0);
    const name = throwawayName("tf2");
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small" });
    await confirmAndStart(dlg);
    await waitUntil("the refusal text", async () => /tracks a \.herdr-team folder in git/.test(await dlg.innerText()), 30_000).catch(async (e) => {
      throw new Error(`${e.message} (session created: ${JSON.stringify(h.sessionList()[name])}, units: ${unitsOf(h, name).length}, script runs since the test began: ${stub.calls().length - callsBefore}, ${await diag(dlg, log, name)})`);
    });
    noSession(name, "a tracked .herdr-team", callsBefore);
  });

  test("team (k): a real git repository with nothing tracked under .herdr-team is NOT refused: the team starts", async () => {
    await gap();
    const { page } = await open(h);
    const dir = h.mkdir("proj-k");
    const git = (...a: string[]) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
    assert.equal(git("init", "-q").status, 0);
    writeFileSync(join(dir, "README.md"), "a project\n"); // something tracked elsewhere: a repository is not a refusal
    assert.equal(git("add", "README.md").status, 0);
    const before = stub.calls().length;
    const name = throwawayName("tk");
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small" });
    await confirmAndStart(dlg);
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 120_000);
    assert.match(await lines(dlg.getByTestId("team-result")), /Team started: 4 workers\./);
    assert.equal(stub.calls().length, before + 1, "the script ran once");
    assert.equal(h.sessionList()[name]?.running, true, "the session runs");
  });

  test("team (f): a 42-character name and a directory with a space send no session.new frame", async () => {
    const callsBefore = stub.calls().length;
    const { page, log } = await open(h);
    const sent = () => log.sent.filter((m) => m.t === "session.new").length;
    const frames = sent();
    const long = `${throwawayName("x").slice(0, 20)}${"n".repeat(22)}`;
    assert.equal(long.length, 42);
    const dlg = await fillTeamDialog(page, { dir: h.mkdir("proj-f-long"), name: long, preset: "small" });
    await dlg.getByTestId("new-session-submit").click();
    await dlg.locator("#new-name-err").waitFor();
    assert.equal(await dlg.getByTestId("team-confirm").count(), 0, "no confirm screen");
    assert.equal(sent(), frames, "a 42-character name with a team sends nothing");
    await dlg.getByLabel("Session name").fill(throwawayName("tf3"));
    await dlg.getByLabel("Start directory").fill(`${h.mkdir("proj-f space")} x`);
    await dlg.getByTestId("new-session-submit").click();
    await dlg.locator("#new-dir-err").waitFor();
    assert.equal(sent(), frames, "a directory with a space with a team sends nothing");
    assert.equal(stub.calls().length, callsBefore, "no script run");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 3: the model cases [lc51] - their OWN harness: the app allows 3 team starts per hour per login
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("team e2e, group 3: the model cases", () => {
  let h: Harness;
  let stub: TeamStub;
  before(async () => {
    stub = makeTeamStub();
    h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
    stub.installPersonas(h.home);
  });
  after(async () => { await h?.stop(); stub?.cleanup(); });

  test("team (c2): a changed model reaches the script as `--model backend=...` and the audit line", async () => {
    await gap();
    const dir = h.mkdir("proj-c2");
    const name = throwawayName("tc2");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small", models: { backend: "ollama-cloud/glm-5.3" } });
    const before = stub.calls().length;
    await confirmAndStart(dlg);
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 60_000).catch(async (e) => { throw new Error(`${e.message}: ${await diag(dlg, log, name)}`); });
    const up = stub.calls().slice(before);
    assert.equal(up.length, 1, "exactly one up call");
    assert.deepEqual(up[0], ["up", "--session", name, "--dir", realpathSync(dir), "--roles", SMALL.join(","), "--model", "backend=ollama-cloud/glm-5.3"], "the model rides as one --model pair");
    const line = audit(h, "team_start").find((o) => o.name === name);
    assert.ok(line, "a team_start audit line");
    assert.equal(line.models, "backend=ollama-cloud/glm-5.3", "the audit line names the model");
  });

  test("team (s): 'Use this path' after a symlink keeps the roles AND the model", async () => {
    await gap();
    const real = realpathSync(h.mkdir("proj-s-real"));
    const link = `${real}-link`;
    symlinkSync(real, link);
    const name = throwawayName("ts");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir: link, name, preset: "small", models: { backend: "ollama-cloud/glm-5.3" } });
    await confirmAndStart(dlg);
    await dlg.getByText("This directory resolves to").waitFor({ timeout: 30_000 });
    await sleep(400); // past the refusal guard, inside the lifecycle's 2 s cooldown
    await dlg.getByRole("button", { name: "Use this path" }).click();
    await waitUntil("the second session.new frame", () => log.sent.filter((m) => m.t === "session.new" && m.name === name).length === 2, 30_000);
    const frames = log.sent.filter((m) => m.t === "session.new" && m.name === name);
    assert.deepEqual(frames[1]!.team, { roles: SMALL, models: { backend: "ollama-cloud/glm-5.3" } }, "the resend keeps the roles and the model");
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 120_000).catch(async (e) => { throw new Error(`${e.message}: ${await diag(dlg, log, name)}`); });
    const up = stub.calls();
    assert.ok(up.some((c) => c.includes("--model") && c.includes("backend=ollama-cloud/glm-5.3")), `the script got the model: ${JSON.stringify(up)}`);
  });

  test("team (m): the Medium preset ticks six roles, shows 7 members and starts with the table-order roles", async () => {
    await gap();
    const dir = h.mkdir("proj-m");
    const name = throwawayName("tm");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, preset: "medium" });
    assert.equal(await dlg.getByTestId("team-preset-medium").getAttribute("aria-pressed"), "true", "the Medium chip is pressed");
    for (const other of ["small", "full"]) assert.equal(await dlg.getByTestId(`team-preset-${other}`).getAttribute("aria-pressed"), "false", `${other} is not pressed`);
    assert.match(await lines(dlg.getByTestId("team-preset-medium")), /7 members/, "the card counts the lead and six workers");
    await waitUntil("the Medium status", async () => (await lines(dlg.getByTestId("team-status"))) === "Medium: 6 workers.", 5000);
    for (const k of MEDIUM_PICKED) assert.equal(await dlg.getByTestId(`team-role-${k}`).isChecked(), true, `${k} is ticked by the Medium preset`);
    for (const k of ["architect", "planner", "explorer", "debugger"]) assert.equal(await dlg.getByTestId(`team-role-${k}`).isChecked(), false, `${k} is not in the Medium preset`);

    const before = stub.calls().length;
    await dlg.getByTestId("new-session-submit").click();
    await dlg.getByTestId("team-confirm").waitFor();
    const lis = (await dlg.getByTestId("team-confirm-lines").locator("li").allInnerTexts()).map((l) => l.trim());
    assert.equal(lis.length, 7, `the lead + six workers on the confirm screen: ${JSON.stringify(lis)}`);
    for (const label of ["Lead", "Backend developer", "Senior developer", "Tester", "Reviewer", "Frontend developer", "Security reviewer"]) {
      assert.ok(lis.some((l) => l.startsWith(`${label}:`)), `the confirm screen names ${label}: ${JSON.stringify(lis)}`);
    }
    assert.equal(await dlg.getByTestId("team-unlisted").count(), 0, "all seven standard models are in the fake pi's list");
    assert.equal(await lines(dlg.getByTestId("team-confirm-start")), "Start 7 agents");
    await dlg.getByTestId("team-confirm-start").click();
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 60_000).catch(async (e) => { throw new Error(`${e.message}: ${await diag(dlg, log, name)}`); });
    assert.match(await lines(dlg.getByTestId("team-result")), /Team started: 6 workers\./);
    const frames = log.sent.filter((m) => m.t === "session.new" && m.name === name);
    assert.equal(frames.length, 1, "one session.new frame");
    assert.deepEqual([...((frames[0]!.team as { roles: string[] }).roles)].sort(), [...MEDIUM_PICKED].sort(), "the wire frame carries the Medium roles");
    const up = stub.calls().slice(before);
    assert.equal(up.length, 1, "exactly one up call");
    assert.deepEqual(up[0], ["up", "--session", name, "--dir", realpathSync(dir), "--roles", MEDIUM.join(",")], "the script gets the roles in table order");
    const line = audit(h, "team_start").find((o) => o.name === name);
    assert.ok(line, "a team_start audit line");
    assert.equal(line.roles, MEDIUM.join(","), "the audit line names the roles in table order");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 4: Stop during a team start
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("team e2e, group 4: Stop during a team start", () => {
  let h: Harness;
  let stub: TeamStub;
  before(async () => {
    stub = makeTeamStub();
    stub.setMode("sleep");
    h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
    stub.installPersonas(h.home);
  });
  after(async () => { await h?.stop(); stub?.cleanup(); });

  test("team (g): Stop while the script sleeps: the session stops within seconds, the process group is gone, the dialog says it was stopped", async () => {
    const dir = h.mkdir("proj-g");
    const name = throwawayName("tg");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, preset: "small" });
    await confirmAndStart(dlg);
    await waitUntil("the team step", () => stepsOf(log, name).includes("team"), 120_000);
    await waitUntil("the sleeping script", () => pgrep(stub.sleepMarker).length > 0, 20_000);
    assert.equal(stub.calls().length, 1, "the script was started once");
    const c = await rawClient(h);
    raws.push(c);
    const t0 = Date.now();
    c.send({ t: "session.stop", name, typedName: name });
    await waitUntil("the session to be stopped", () => h.sessionList()[name]?.running === false, 30_000);
    const took = Date.now() - t0;
    assert.ok(took < 12_000, `Stop resolved within seconds (${took} ms)`);
    await waitUntil("the sleeping process group to be gone", () => pgrep(stub.sleepMarker).length === 0, 10_000);
    await waitUntil("the dialog says the team start was stopped", async () => /The team start was stopped\./.test(await dlg.innerText().catch(() => "")), 30_000);
    const line = audit(h, "team_start").find((o) => o.name === name);
    assert.ok(line && line.reason === "stopped", `the audit line says stopped: ${JSON.stringify(line)}`);
    assert.equal(c.msgs.some((m) => m.t === "error" && m.code === "busy"), false, "Stop was not answered busy");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 5: under the current mix, a standard model the fake pi does not list is named before Start [lc130-u2c]
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("team e2e, group 5: an unlisted standard model under the current mix", () => {
  let h: Harness;
  let stub: TeamStub;
  before(async () => {
    const roles = REAL_ROLES.map((r) => (r.key === "reviewer" ? { ...r, model: "claude-bridge/claude-opus-5-6" } : r));
    stub = makeTeamStub({ roles });
    h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
    stub.installPersonas(h.home);
  });
  after(async () => { await h?.stop(); stub?.cleanup(); });

  test("team (u): the confirm screen names the unlisted standard model, offers Choose one model for all and reads Start anyway", async () => {
    const dir = h.mkdir("proj-u");
    const { page } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name: throwawayName("tu"), preset: "medium" });
    await dlg.getByTestId("new-session-submit").click();
    await dlg.getByTestId("team-confirm").waitFor();
    const warning = await lines(dlg.getByTestId("team-unlisted"));
    assert.match(warning, /Pi does not list these standard models now: Reviewer \(claude-bridge\/claude-opus-5-6\)\./, `the unlisted standard model is named: ${warning}`);
    assert.match(warning, /These agents may not start or may not answer\. Pi will not use another provider for them\./);
    assert.equal(await lines(dlg.getByTestId("team-confirm-start")), "Start anyway");
    assert.equal(await dlg.getByTestId("team-one-model").count(), 1, "Choose one model for all is offered");
    assert.equal(stub.calls().length, 0, "nothing started before the confirmation is clicked");
    await dlg.getByTestId("team-confirm-back").click();
    assert.equal(stub.calls().length, 0, "Back starts nothing");
  });
});
