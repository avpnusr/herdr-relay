// E2E for starting a team from the web (spec docs/superpowers/specs/2026-12-05-start-team-design.md).
// Real app, real chromium, THROWAWAY herdr sessions (webui-test-<run id>-*). The app runs the STUB script of teamstub.ts (never the real scripts, never a model call).
// Three harness groups, one after the other (they share RUN_ID and stop() sweeps the run's throwaways):
//   1  no `teamSetupDir`: the feature is off                                 (a)
//   2  the stub script, at most 3 team starts                                (b) (c) (d) (f)
//   3  the stub in `sleep` mode, one start, killed by Stop                   (g)
// The harness config sets `teamAgentCap: 0` (the cap counts the host's REAL running agents). The app's HOME is the harness's temp home: persona files and `pi-args` live there.
// Cut by the plan's amendments (covered by unit rows): partial starts, logout-all, the hourly rate and the 44 px rows.
import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { chooseTeam, openPage, openRolesFold, pgrep, rawClient, sleep, startHarness, throwawayName, trackWs, waitUntil, type Harness, type RawClient, type WsLog } from "./harness.ts";
import { makeTeamStub, type TeamStub } from "./teamstub.ts";

const contexts: BrowserContext[] = [];
const raws: RawClient[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  while (raws.length) raws.pop()!.close();
});

const GAP = 2600; // the lifecycle has a global 2 s cooldown between operations
const gap = () => sleep(GAP);
const SMALL = ["explorer", "backend", "tests", "reviewer"];

async function open(h: Harness, size = { width: 1100, height: 900 }) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const log = trackWs(p.page);
  const consoleText: string[] = [];
  p.page.on("console", (m) => consoleText.push(m.text()));
  await h.openWorkspace(p.page);
  return { ...p, log, consoleText };
}
const audit = (h: Harness, event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
const unitsOf = (h: Harness, name: string) => h.testUnits().filter((u) => u.startsWith(`herdr-webui-${name}-`));
const stepsOf = (log: WsLog, name: string): string[] => {
  const s = log.received.filter((m) => m.t === "session.progress" && m.name === name).map((m) => m.step as string);
  return s.filter((x, i) => x !== s[i - 1]);
};

/** The dialog with the Team choice set up: directory, name, Team, the given role chips (taps in the given order). */
async function fillTeamDialog(page: Page, o: { dir: string; name: string; picks?: string[] }): Promise<Locator> {
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill(o.dir);
  await dlg.getByLabel("Session name").fill(o.name);
  await chooseTeam(dlg, "team-mode-team"); // appears once the server's catalogue arrived
  if ((o.picks ?? []).length > 0) await openRolesFold(dlg); // the role chips sit in a fold, closed until a role was touched [lc46]
  for (const k of o.picks ?? []) await dlg.getByTestId(`team-role-${k}`).click();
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

  test("team (b): the Team choice, the suggestion, the owner's pick, Reset, the confirm screen; Solo sends no team key", async () => {
    const dir = h.mkdir("proj-b");
    const { page, log } = await open(h);
    await page.getByTestId("session-new").click();
    const dlg = page.getByTestId("new-session-dialog");
    await dlg.waitFor();
    await dlg.getByLabel("Start directory").fill(dir);
    const soloName = throwawayName("tbs");
    await dlg.getByLabel("Session name").fill(soloName);
    await dlg.getByTestId("team-mode-team").waitFor({ state: "visible" }); // the Team choice appears with the catalogue
    await chooseTeam(dlg, "team-mode-team");
    await dlg.getByTestId("team-picker").waitFor();
    // feature / backend + UI + data + security / a day or two
    await chooseTeam(dlg, "team-job-feature");
    for (const t of ["backend", "ui", "data", "security"]) await chooseTeam(dlg, `team-touch-${t}`);
    await chooseTeam(dlg, "team-length-days");
    const label = dlg.getByTestId("team-label");
    await waitUntil("the suggestion label", async () => (await lines(label)) === "Suggested: Custom (8 workers)", 5000);
    await openRolesFold(dlg);
    const pressed = async (k: string) => (await dlg.getByTestId(`team-role-${k}`).getAttribute("aria-pressed")) === "true";
    for (const k of ["explorer", "planner", "architect", "frontend", "backend", "tests", "reviewer", "secrev"]) assert.equal(await pressed(k), true, `${k} is suggested`);
    assert.equal(await pressed("debugger"), false, "a fix-only role is not suggested");
    assert.match(await lines(dlg.getByTestId("team-role-architect")), /three areas touched: design decisions are hard to undo/, "a reason per role");
    assert.match(await lines(dlg.getByTestId("team-role-frontend")), /UI work/);
    assert.equal(await dlg.getByTestId("team-reset").isDisabled(), true, "nothing to reset yet");

    // the owner's tap wins: a later answer change does not move the selection
    await dlg.getByTestId("team-role-debugger").click();
    assert.equal(await pressed("debugger"), true);
    assert.match(await lines(label), /Your pick: Full/, "the pick is labelled");
    await chooseTeam(dlg, "team-length-hours"); // planner would drop out of the suggestion
    assert.equal(await pressed("planner"), true, "the owner's selection did not move");
    assert.equal(await pressed("debugger"), true);
    assert.match(await lines(label), /Suggested: Custom \(7 workers\)/, "the suggestion itself follows the answers");
    // Reset restores the suggestion
    await dlg.getByTestId("team-reset").click();
    assert.equal(await pressed("planner"), false);
    assert.equal(await pressed("debugger"), false);
    assert.doesNotMatch(await lines(label), /Your pick/);
    // back to the first answers: the (untouched) selection follows again, then the confirm screen
    await chooseTeam(dlg, "team-length-days");
    await waitUntil("8 workers again", async () => (await lines(label)) === "Suggested: Custom (8 workers)", 5000);
    await dlg.getByTestId("new-session-submit").click();
    const confirm = dlg.getByTestId("team-confirm");
    await confirm.waitFor();
    assert.equal(await lines(confirm),
      "Start 9 agents (the lead + 8 workers)? Models: Opus x3, Sonnet x2, other x3 (+ the lead). They cost money while they work. Roles: architect, planner, explorer, backend, frontend, tests, reviewer, secrev Back Start 9 agents",
      "the confirm text: workers + the lead, with the model tally");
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

  test("team (c): a Small team: one `up` call, the lead's name, the result panel, the audit line", async () => {
    await gap();
    const dir = h.mkdir("proj-c");
    const name = throwawayName("tc");
    const { page, log } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, picks: ["reviewer", "explorer", "tests", "backend"] }); // scrambled
    assert.match(await lines(dlg.getByTestId("team-label")), /Your pick: Small/);
    const before = stub.calls().length;
    await confirmAndStart(dlg);
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 60_000).catch(async (e) => { throw new Error(`${e.message}: ${await diag(dlg, log, name)}`); });
    const steps = stepsOf(log, name);
    assert.ok(steps.includes("team"), `the progress shows the team step: ${steps.join(",")}`);
    assert.deepEqual(steps.slice(0, 3), ["server", "workspace", "agent"]);
    const up = stub.calls().slice(before);
    assert.equal(up.length, 1, "exactly one up call");
    assert.deepEqual(up[0], ["up", "--session", name, "--dir", realpathSync(dir), "--roles", SMALL.join(",")], "the argument array: canonical role order, resolved dir");
    const piArgs = readFileSync(join(h.home, "pi-args"), "utf8");
    assert.ok(piArgs.split("\n").some((l) => l.includes(`--name ${name}.lead`)), `the lead is started as ${name}.lead (pi-args: ${piArgs.trim().split("\n").slice(-3).join(" | ")})`);
    const panel = await lines(dlg.getByTestId("team-result"));
    assert.match(panel, /Team started: 4 workers\./);
    assert.match(panel, /Ask the lead to read \.herdr-team\/lead-guidelines\.md\./);
    await dlg.getByTestId("team-open").click();
    await dlg.waitFor({ state: "detached" });
    await waitUntil("the route of the new session", async () => decodeURIComponent(await page.evaluate(() => location.hash)).startsWith(`#/s/${name}/t/`), 20_000);
    assert.equal(h.sessionList()[name]?.running, true, "the session runs");
    const line = audit(h, "team_start").find((o) => o.name === name);
    assert.ok(line, "a team_start audit line");
    assert.deepEqual({ workers: line.workers, started: line.started, failed: line.failed, reason: line.reason, roles: line.roles }, { workers: 4, started: 4, failed: 0, reason: "none", roles: SMALL.join(",") });
    const text = JSON.stringify(line);
    assert.ok(!text.includes(dir) && !text.includes(stub.dir) && !text.includes(h.home), "no path in the audit line");
  });

  test("team (d): a failing script: all roles named, the session and its lead stay, the stderr marker appears nowhere", async () => {
    await gap();
    stub.setMode("fail");
    const dir = h.mkdir("proj-d");
    const name = throwawayName("td");
    const { page, log, consoleText } = await open(h);
    const dlg = await fillTeamDialog(page, { dir, name, picks: SMALL });
    const before = stub.calls().length;
    await confirmAndStart(dlg);
    await waitUntil("the team result panel", async () => (await dlg.getByTestId("team-result").count()) > 0, 120_000);
    const panel = await lines(dlg.getByTestId("team-result"));
    assert.match(panel, /These roles did not start: explorer, backend, tests, reviewer\. The session and its lead are fine\./);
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
    const dlg = await fillTeamDialog(page, { dir, name, picks: SMALL });
    await confirmAndStart(dlg);
    await waitUntil("the refusal text", async () => /already has a team/.test(await dlg.innerText()), 30_000);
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
    const dlg = await fillTeamDialog(page, { dir, name, picks: SMALL });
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
    const dlg = await fillTeamDialog(page, { dir, name, picks: SMALL });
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
    const dlg = await fillTeamDialog(page, { dir: h.mkdir("proj-f-long"), name: long, picks: SMALL });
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
// group 3: Stop during a team start
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("team e2e, group 3: Stop during a team start", () => {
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
    const dlg = await fillTeamDialog(page, { dir, name, picks: SMALL });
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
