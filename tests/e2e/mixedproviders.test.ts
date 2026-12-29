// Journey 2 (lc130-e1): mixed providers. One role overridden to another provider, a worker added, the preset saved and
// reopened, then the model disappears from pi's list: the dialog blocks and offers repair, never silently rerouting.
// Real app, real chromium, throwaway herdr sessions, the teamstub script (no model call), fake pi probe list.
import assert from "node:assert/strict";
import { after, before, afterEach, test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { chooseTeam, openPage, pickModel, pickPreset, PROBE_MODELS, sleep, startHarness, throwawayName, tickRole, trackWs, waitUntil, type Harness } from "./harness.ts";
import { makeTeamStub, type TeamStub } from "./teamstub.ts";

const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

let h: Harness;
let stub: TeamStub;
before(async () => {
  stub = makeTeamStub();
  h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
  stub.installPersonas(h.home);
});
after(async () => { await h?.stop(); stub?.cleanup(); });

const gap = () => sleep(2600);
const lines = async (loc: Locator): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();
const audit = (event: string): Record<string, unknown>[] =>
  h.serverLog().split("\n").flatMap((l) => { try { const o = JSON.parse(l) as Record<string, unknown>; return o.event === event ? [o] : []; } catch { return []; } });
async function openDialog(page: Page): Promise<Locator> {
  await page.getByTestId("session-new").click();
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  return dlg;
}
async function fillTeam(dlg: Locator, dir: string, name: string): Promise<void> {
  await dlg.getByLabel("Start directory").fill(dir);
  await dlg.getByLabel("Session name").fill(name);
  await dlg.getByTestId("team-mode-team").waitFor({ state: "visible", timeout: 20_000 });
  await chooseTeam(dlg, "team-mode-team");
  await dlg.getByTestId("team-picker").waitFor();
}

test("mixed providers: override, add a worker, save and reopen the preset, start on the mix", async () => {
  await gap();
  const dir = h.mkdir("proj-mixed");
  const name = throwawayName("tmix");
  const { page, context } = await openPage(h, true, { width: 1200, height: 900 });
  contexts.push(context);
  page.setDefaultTimeout(20_000);
  const log = trackWs(page);
  await h.openWorkspace(page);
  const dlg = await openDialog(page);
  await fillTeam(dlg, dir, name);
  await pickPreset(dlg, "small");
  // Override one role to the second provider (claude-bridge stays for the lead and the rest).
  await pickModel(dlg, "backend", "ollama-cloud/glm-5.3");
  assert.match(await lines(dlg.getByTestId("team-status")), /^Custom: 4 workers\.$/);
  // Add one more worker (frontend) to the same team.
  await tickRole(dlg, "frontend");
  await waitUntil("Custom: 5 workers", async () => (await lines(dlg.getByTestId("team-status"))) === "Custom: 5 workers.", 5_000);
  // Save the preset and reopen it in a fresh dialog.
  await waitUntil("preset-save-open enabled", async () => await dlg.getByTestId("preset-save-open").isEnabled(), 10_000);
  await dlg.getByTestId("preset-save-open").click();
  await dlg.getByTestId("preset-name").fill("Mixed crew");
  await dlg.getByTestId("preset-save").click();
  await waitUntil("the saved status", async () => (await dlg.getByTestId("preset-status").innerText()).trim() === "Saved", 10_000);
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await dlg.waitFor({ state: "detached" });

  const dlg2 = await openDialog(page);
  await fillTeam(dlg2, dir, name);
  const item = dlg2.getByTestId("preset-item").filter({ hasText: "Mixed crew" });
  await item.waitFor({ state: "visible", timeout: 10_000 });
  await item.getByTestId("preset-use").click();
  await waitUntil("Saved preset: 5 workers", async () => (await lines(dlg2.getByTestId("team-status"))) === "Saved preset: 5 workers.", 5_000);
  for (const k of ["backend", "tests", "senior", "reviewer", "frontend"]) assert.equal(await dlg2.getByTestId(`team-role-${k}`).isChecked(), true, `${k} is picked after reopening`);
  assert.match(await lines(dlg2.getByTestId("team-model-backend")), /ollama-cloud\/glm-5\.3/, "the override survives the reopen");
  assert.match(await lines(dlg2.getByTestId("team-model-lead")), /claude-bridge\/claude-sonnet-5-5/, "the lead stays on the first provider");

  await dlg2.getByTestId("new-session-submit").click();
  await dlg2.getByTestId("team-confirm").waitFor();
  const conf = (await dlg2.getByTestId("team-confirm-lines").locator("li").allInnerTexts()).map((l) => l.trim());
  assert.equal(conf.length, 6, "the lead + five workers");
  assert.ok(conf.includes("Lead: claude-bridge/claude-sonnet-5-5"), `lead model: ${JSON.stringify(conf)}`);
  assert.ok(conf.includes("Backend developer: ollama-cloud/glm-5.3"), `backend override: ${JSON.stringify(conf)}`);
  assert.ok(conf.some((l) => l.startsWith("Frontend developer: claude-bridge/claude-sonnet-5-5")), `added worker: ${JSON.stringify(conf)}`);
  const before = stub.calls().length;
  await dlg2.getByTestId("team-confirm-start").click();
  await dlg2.getByTestId("team-result").waitFor({ timeout: 90_000 });
  assert.equal(stub.calls().length, before + 1, "one team start");
  const argv = stub.calls().at(-1)!;
  assert.equal(argv[0], "up");
  const roles = argv[argv.indexOf("--roles") + 1] ?? "";
  assert.ok(roles.split(",").includes("backend") && roles.split(",").includes("frontend"), `the overridden role and the added worker reach the script: ${argv.join(" ")}`);
  const modelArgs = argv.flatMap((a, i) => (a === "--model" ? [argv[i + 1]!] : []));
  assert.deepEqual(modelArgs, ["backend=ollama-cloud/glm-5.3"], "only the backend override leaves the role table");
  const piArgs = readFileSync(join(h.home, "pi-args"), "utf8");
  assert.ok(piArgs.split("\n").some((l) => l.includes(`--name ${name}.lead`) && l.includes("--provider claude-bridge --model claude-sonnet-5-5")), `the lead was launched on the first provider: ${piArgs.slice(-400)}`);
  assert.ok(!argv.join(" ").includes("mystery-lab/"), "nothing went to the third provider");
  const line = audit("team_start").find((o) => o.name === name);
  assert.equal(line?.started, 5, "five workers reported started");
  assert.equal(JSON.stringify(log.received).includes("mystery-lab/mystery-1"), false, "the third provider's model was never used");
});

test("mixed providers: remove one model from pi's list; the saved preset blocks and repair works without silent rerouting", async () => {
  await gap();
  const dir = h.mkdir("proj-gone");
  const name = throwawayName("tgone");
  const { page, context } = await openPage(h, true, { width: 1200, height: 900 });
  contexts.push(context);
  page.setDefaultTimeout(20_000);
  const log = trackWs(page);
  await h.openWorkspace(page);
  const dlg = await openDialog(page);
  await fillTeam(dlg, dir, name);
  const item = dlg.getByTestId("preset-item").filter({ hasText: "Mixed crew" });
  await item.waitFor({ state: "visible", timeout: 10_000 });
  await item.getByTestId("preset-use").click();
  await waitUntil("the saved preset applied", async () => (await lines(dlg.getByTestId("team-status"))) === "Saved preset: 5 workers.", 5_000);

  // The model disappears from pi's list: refresh the picker once with the new catalogue.
  const fresh = JSON.parse(JSON.stringify(PROBE_MODELS)) as { default: { p: string; id: string }; providers: { p: string; name: string; n: number }[]; models: { p: string; id: string; name: string }[] };
  const kept = fresh.models.filter((m) => !(m.p === "ollama-cloud" && m.id === "glm-5.3"));
  h.setProbeModels({ ...fresh, providers: fresh.providers.map((r) => (r.p === "ollama-cloud" ? { ...r, n: kept.filter((m) => m.p === "ollama-cloud").length } : r)), models: kept });
  await dlg.getByTestId("team-model-backend").click();
  const picker = dlg.getByTestId("model-picker");
  await picker.waitFor({ state: "visible" });
  await sleep(1200); // models.list 1/s per login
  await picker.getByTestId("model-refresh").click();
  await waitUntil("the refreshed list", () => log.received.some((m) => m.t === "models.list" && m.state === "ok" && !(m.models as { p: string; id: string }[]).some((x) => x.p === "ollama-cloud" && x.id === "glm-5.3")), 15_000);
  await dlg.getByTestId("model-picker-close").click();
  await picker.waitFor({ state: "detached" });

  const blocked = dlg.getByTestId("model-blocked");
  await blocked.first().waitFor({ state: "visible", timeout: 10_000 });
  const message = await lines(blocked);
  assert.match(message, /Choose another model for Backend developer: ollama-cloud\/glm-5\.3 cannot be used here: it is not in pi's list now\./, `blocked text: ${message}`);
  // Start is blocked: pressing it stays on the form and sends nothing, and the gone choice is kept.
  await dlg.getByTestId("new-session-submit").click();
  await sleep(500);
  assert.equal(await dlg.getByTestId("team-confirm").count(), 0, "no confirm screen while blocked");
  assert.equal(log.sent.filter((m) => m.t === "session.new").length, 0, "nothing was started on the old choice");
  assert.equal(await blocked.first().isVisible(), true, "the blocked message stays");
  assert.match(await lines(dlg.getByTestId("team-model-backend")), /ollama-cloud\/glm-5\.3/, "the gone choice is kept, never swapped silently");

  // Repair explicitly: choose another listed model for the blocked slot.
  const before = stub.calls().length;
  await dlg.getByTestId("model-choose-backend").click();
  const p2 = dlg.getByTestId("model-picker");
  await p2.waitFor({ state: "visible" });
  if (await p2.locator('[data-testid="model-row"][data-ref="ollama-cloud/glm-5.3-flash"]').count() === 0) {
    if (await p2.getByTestId("model-back").count() > 0) await p2.getByTestId("model-back").click();
    await p2.locator('[data-testid="model-provider"][data-p="ollama-cloud"]').click();
  }
  await p2.locator('[data-testid="model-row"][data-ref="ollama-cloud/glm-5.3-flash"]').click();
  await p2.waitFor({ state: "detached" });
  await waitUntil("the blocked message gone", async () => (await dlg.getByTestId("model-blocked").count()) === 0, 5_000);
  await waitUntil("the backend model replaced", async () => /ollama-cloud\/glm-5\.3-flash/.test(await lines(dlg.getByTestId("team-model-backend"))), 5_000);
  await dlg.getByTestId("new-session-submit").click();
  await dlg.getByTestId("team-confirm").waitFor();
  const conf = (await dlg.getByTestId("team-confirm-lines").locator("li").allInnerTexts()).map((l) => l.trim());
  assert.ok(conf.includes("Backend developer: ollama-cloud/glm-5.3-flash"), `repaired model on confirm: ${JSON.stringify(conf)}`);
  assert.ok(conf.includes("Lead: claude-bridge/claude-sonnet-5-5"), `other roles unchanged: ${JSON.stringify(conf)}`);
  await dlg.getByTestId("team-confirm-start").click();
  await dlg.getByTestId("team-result").waitFor({ timeout: 90_000 });
  assert.equal(stub.calls().length, before + 1, "one repaired team start");
  const modelArgs = stub.calls().at(-1)!.flatMap((a, i, all) => (a === "--model" ? [all[i + 1]!] : []));
  assert.ok(modelArgs.includes("backend=ollama-cloud/glm-5.3-flash"), `repaired model reached the script: ${JSON.stringify(modelArgs)}`);
  assert.ok(!modelArgs.includes("backend=ollama-cloud/glm-5.3"), "the removed model was never launched");
});
