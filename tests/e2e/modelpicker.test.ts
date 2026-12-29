// E2E for the provider-then-model picker and the owner's name and picture [UI-REV2-3, lc90 t8/t10b].
//
// The model probe is FAKED in the harness: its fake systemd-run answers the `-e .../modelprobe-ext.ts`
// invocation with one HERDR-MODELS line (three providers, one id under two providers, one unknown
// provider) and never runs the real pi. Every lifecycle unit still goes to the real systemd-run.
// The tests run in order; the harness temp home holds `pi-args` (the stub pi's argv) and the probe switch.
import { describe, test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { cspViolations, chooseTeam, guardStreams, openPage, pickPreset, sleep, startHarness, throwawayName, trackWs, waitUntil, type Harness, type Throwaway, type WsLog } from "./harness.ts";
import { makeTeamStub, type TeamStub } from "./teamstub.ts";

const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

async function open(h: Harness, size = { width: 1100, height: 900 }, o: { drawer?: boolean } = {}) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const log = trackWs(p.page);
  if (o.drawer === true) {
    await p.page.goto(`${h.url}/#/`);
    await p.page.getByTestId("drawer-toggle").click();
    await p.page.getByTestId("more-sessions").click();
  } else {
    await h.openWorkspace(p.page);
  }
  return { ...p, log };
}

/** Opens New session after the per-login models.list rate limit (1/s) has certainly cleared. */
async function openDialog(page: Page, keyboard = false): Promise<Locator> {
  await sleep(1100);
  if (keyboard) {
    await page.getByTestId("session-new").focus();
    await page.keyboard.press("Enter");
  } else {
    await page.getByTestId("session-new").click();
  }
  const dlg = page.getByTestId("new-session-dialog");
  await dlg.waitFor({ state: "visible" });
  return dlg;
}

const activeTestId = (page: Page): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? null);
const lines = async (loc: Locator): Promise<string> => (await loc.innerText()).replace(/\s+/g, " ").trim();
const piArgLines = (h: Harness): string[] => {
  const file = join(h.home, "pi-args");
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, "utf8");
  return raw === "" ? [] : raw.split("\n").slice(0, -1); // the stub writes one line per start, even an empty one
};

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 1: the picker and the solo start, without a team catalogue
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("model picker, group 1: provider then model", () => {
  let h: Harness;
  before(async () => { h = await startHarness({ config: { teamAgentCap: 0 } }); });
  after(async () => { await h?.stop(); });

  test("model picker (1): provider step, then the model step with search, and one id under two providers stays distinct", async () => {
    const { page } = await open(h);
    const dlg = await openDialog(page);
    const solo = dlg.getByTestId("solo-model");
    await solo.waitFor({ state: "visible" });
    // the default comes from the probe: the button shows it, while the picker opens on its provider
    await waitUntil("the solo button to name pi's default", async () => (await lines(solo)).includes("claude-bridge/claude-sonnet-5-5"), 10_000);
    await solo.click();
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    const back = picker.getByTestId("model-back");
    await back.waitFor({ state: "visible" });
    await back.click();

    await waitUntil("three provider tiles", async () => (await picker.getByTestId("model-provider").count()) === 3, 5000);
    assert.equal(await lines(dlg.locator("#new-title")), "Model for pi", "the picker title names the slot");
    assert.match(await lines(picker.getByTestId("model-provider").first()), /Claude Bridge.*3 models/);
    assert.match(await lines(picker.locator('[data-testid="model-provider"][data-p="ollama-cloud"]')), /Ollama Cloud.*5 models/);
    assert.match(await lines(picker.locator('[data-testid="model-provider"][data-p="mystery-lab"]')), /Mystery Lab.*1 model/);

    await picker.locator('[data-testid="model-provider"][data-p="claude-bridge"]').click();
    await waitUntil("the Claude Bridge rows", async () => (await picker.getByTestId("model-row").count()) === 3, 5000);
    assert.equal(await lines(picker.locator(".mp-title")), "Claude Bridge");
    const search = picker.getByTestId("model-search");
    assert.equal(await search.getAttribute("placeholder"), "Search name or id");
    await search.fill("opus");
    await waitUntil("the opus row", async () => (await picker.getByTestId("model-row").count()) === 1, 5000);
    const opus = picker.getByTestId("model-row");
    assert.equal(await opus.getAttribute("data-ref"), "claude-bridge/claude-opus-5-5");
    const opusText = await lines(opus);
    assert.match(opusText, /Claude Opus 5\.5/);
    assert.match(opusText, /claude-opus-5-5/);
    assert.match(opusText, /1M context · Reasoning · Images/);
    await opus.click();
    await picker.waitFor({ state: "detached" });
    await waitUntil("the solo button to show the chosen model", async () => {
      const t = await lines(solo);
      return t.includes("Claude Opus 5.5") && t.includes("claude-bridge/claude-opus-5-5");
    }, 5000);

    // shared-model exists under both providers: the Ollama row picks ollama-cloud/shared-model, never the Claude one
    await solo.click();
    await picker.waitFor({ state: "visible" });
    const back2 = picker.getByTestId("model-back");
    await back2.waitFor({ state: "visible" });
    await back2.click();
    await picker.locator('[data-testid="model-provider"][data-p="ollama-cloud"]').click();
    await search.fill("shared");
    await waitUntil("the Ollama shared row", async () => (await picker.getByTestId("model-row").count()) === 1, 5000);
    const shared = picker.getByTestId("model-row");
    assert.equal(await shared.getAttribute("data-ref"), "ollama-cloud/shared-model");
    assert.match(await lines(shared), /Shared Model \(Ollama\)/);
    await shared.click();
    await picker.waitFor({ state: "detached" });
    await waitUntil("the solo button to show the Ollama shared model", async () => {
      const t = await lines(solo);
      return t.includes("Shared Model (Ollama)") && t.includes("ollama-cloud/shared-model") && !t.includes("claude-bridge/shared-model");
    }, 5000);
  });

  test("model picker (2): an unknown provider gets a letter badge", async () => {
    const { page } = await open(h);
    const dlg = await openDialog(page);
    await dlg.getByTestId("solo-model").click();
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    const back = picker.getByTestId("model-back");
    await back.waitFor({ state: "visible" });
    await back.click();
    const tile = picker.locator('[data-testid="model-provider"][data-p="mystery-lab"]');
    await tile.waitFor({ state: "visible" });
    const letter = tile.locator(".ui-mark-letter");
    assert.equal(await letter.count(), 1, "the unknown provider has a letter mark");
    assert.equal((await letter.innerText()).trim(), "M", "the letter is the provider's first letter");
    assert.equal(await tile.locator("svg").count(), 0, "the unknown provider has no logo svg");
    assert.match(await lines(tile), /Mystery Lab.*1 model/);
    await tile.click();
    const row = picker.locator('[data-testid="model-row"][data-ref="mystery-lab/mystery-1"]');
    await row.waitFor({ state: "visible" });
    assert.match(await lines(row), /Mystery One.*mystery-1/);
    await row.click();
    await picker.waitFor({ state: "detached" });
    const btn = dlg.getByTestId("solo-model");
    await waitUntil("the solo button to show Mystery One", async () => (await lines(btn)).includes("mystery-lab/mystery-1"), 5000);
    assert.equal((await btn.locator(".ui-mark-letter").innerText()).trim(), "M", "the chosen unknown provider keeps its letter badge on the button");
  });

  test("model picker (3): solo starts with the chosen model in argv, and without a choice passes no --model", async () => {
    const { page, log } = await open(h);
    const dir = h.mkdir("proj-model");
    const name = throwawayName("mpm");
    const dlg = await openDialog(page);
    await dlg.getByLabel("Start directory").fill(dir);
    await dlg.getByLabel("Session name").fill(name);
    await dlg.getByTestId("solo-model").click();
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    const back = picker.getByTestId("model-back");
    await back.waitFor({ state: "visible" });
    await back.click();
    await picker.locator('[data-testid="model-provider"][data-p="ollama-cloud"]').click();
    await picker.getByTestId("model-search").fill("glm-5.3");
    await picker.locator('[data-testid="model-row"][data-ref="ollama-cloud/glm-5.3"]').click();
    await picker.waitFor({ state: "detached" });
    const before = piArgLines(h).length;
    await sleep(2600); // lifecycle global 2 s cooldown
    await dlg.getByTestId("new-session-submit").click();
    await waitUntil("the solo session to run", () => h.sessionList()[name]?.running === true, 60_000);
    await waitUntil("the pi stub argv to record the chosen model", () => piArgLines(h).length > before && piArgLines(h).slice(before).some((l) => l.includes("--provider ollama-cloud --model glm-5.3")), 30_000);
    const added = piArgLines(h).slice(before);
    assert.ok(added.some((l) => l.includes("--provider ollama-cloud --model glm-5.3")), `the server passed the chosen model to pi: ${JSON.stringify(added)}`);
    const frames = log.sent.filter((m) => m.t === "session.new" && m.name === name);
    assert.equal(frames.length, 1, "one session.new frame");
    assert.equal(frames[0]!.model, "ollama-cloud/glm-5.3", "the wire frame carries the chosen model");
    await waitUntil("the Solo operation to end (done)", () => log.received.some((m) => m.t === "session.progress" && m.name === name && m.step === "done"), 60_000);

    // no choice: pi's default is shown, yet the frame has no model and pi gets no --model
    const { page: p2, log: l2 } = await open(h);
    const dir2 = h.mkdir("proj-default");
    const name2 = throwawayName("mpd");
    const d2 = await openDialog(p2);
    await d2.getByLabel("Start directory").fill(dir2);
    await d2.getByLabel("Session name").fill(name2);
    assert.ok((await lines(d2.getByTestId("solo-model"))).includes("claude-bridge/claude-sonnet-5-5"), "the default model is shown on the button");
    assert.match(await lines(d2.getByTestId("solo-model")), /pi's default/, "the button tags pi's default");
    const before2 = piArgLines(h).length;
    await sleep(2600);
    await d2.getByTestId("new-session-submit").click();
    await waitUntil("the default solo session to run", () => h.sessionList()[name2]?.running === true, 60_000);
    await waitUntil("the default solo pi stub argv", () => piArgLines(h).length > before2, 30_000);
    const added2 = piArgLines(h).slice(before2);
    assert.ok(added2.length >= 1, "the stub pi started");
    assert.ok(added2.every((l) => !l.includes("--model")), `no --model flag without a choice: ${JSON.stringify(added2)}`);
    const f2 = l2.sent.filter((m) => m.t === "session.new" && m.name === name2);
    assert.equal(f2.length, 1, "one session.new frame");
    assert.equal(Object.hasOwn(f2[0]!, "model"), false, "no model key on the wire without a choice");
    await waitUntil("the default Solo operation to end (done)", () => l2.received.some((m) => m.t === "session.progress" && m.name === name2 && m.step === "done"), 60_000);
  });

  test("model picker (4): keyboard only: provider list, search, model row and back to the button", async () => {
    const { page } = await open(h);
    const dlg = await openDialog(page, true);
    // Tab from the focused first input until the model button owns the focus
    for (let i = 0; i < 12 && (await activeTestId(page)) !== "solo-model"; i++) await page.keyboard.press("Tab");
    assert.equal(await activeTestId(page), "solo-model", "Tab reaches the model button");
    await page.keyboard.press("Enter");
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    await picker.getByTestId("model-row").first().waitFor({ state: "visible" });
    await waitUntil("focus to land on a model row", async () => (await activeTestId(page)) === "model-row", 5000);
    // Escape steps back to the provider list (never closes the host dialog)
    await page.keyboard.press("Escape");
    await picker.getByTestId("model-provider").first().waitFor({ state: "visible" });
    await waitUntil("focus to land on a provider tile", async () => (await activeTestId(page)) === "model-provider", 5000);
    await page.keyboard.press("ArrowDown"); // claude-bridge -> ollama-cloud
    const focusedProvider = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.p);
    assert.equal(focusedProvider, "ollama-cloud", "ArrowDown moves to Ollama Cloud");
    await page.keyboard.press("Enter");
    await picker.locator(".mp-title", { hasText: "Ollama Cloud" }).waitFor();
    await waitUntil("focus to land on a model row of Ollama Cloud", async () => (await activeTestId(page)) === "model-row", 5000);
    await page.keyboard.press("ArrowUp"); // first row -> search field
    await waitUntil("ArrowUp to reach the search field", async () => (await activeTestId(page)) === "model-search", 5000);
    await page.keyboard.type("glm-5.3-flash");
    await waitUntil("the search to leave one row", async () => (await picker.getByTestId("model-row").count()) === 1, 5000);
    assert.equal(await picker.getByTestId("model-row").getAttribute("data-ref"), "ollama-cloud/glm-5.3-flash");
    await page.keyboard.press("ArrowDown");
    await waitUntil("ArrowDown to focus the row", async () => (await activeTestId(page)) === "model-row", 5000);
    await page.keyboard.press("Enter");
    await picker.waitFor({ state: "detached" });
    await waitUntil("focus to return to the model button", async () => (await activeTestId(page)) === "solo-model", 5000);
    assert.ok((await lines(dlg.getByTestId("solo-model"))).includes("ollama-cloud/glm-5.3-flash"), "the keyboard choice is shown on the button");
    // Escape on the provider list closes the picker, not the dialog
    await page.keyboard.press("Enter");
    await picker.waitFor({ state: "visible" });
    await waitUntil("focus to land on the reopened model row", async () => (await activeTestId(page)) === "model-row", 5000);
    await page.keyboard.press("Escape"); // back to provider list
    await picker.getByTestId("model-provider").first().waitFor({ state: "visible" });
    await waitUntil("focus to land on a provider tile again", async () => (await activeTestId(page)) === "model-provider", 5000);
    await page.keyboard.press("Escape"); // closes the picker
    await picker.waitFor({ state: "detached" });
    assert.equal(await dlg.isVisible(), true, "the dialog stays open");
  });

  test("model picker (5): 390x844 and 360x800 have no sideways overflow and 44 px tap targets", async () => {
    for (const size of [{ width: 390, height: 844 }, { width: 360, height: 800 }]) {
      // a real touch phone: --tap is 44 px only under pointer: coarse (base.css), a mouse context would measure 30 px
      const context = await h.browser.newContext({ viewport: size, hasTouch: true, isMobile: true, storageState: await h.storageState() });
      contexts.push(context);
      await guardStreams(context);
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await page.goto(`${h.url}/#/`);
      await page.getByTestId("drawer-toggle").click();
      await page.getByTestId("more-sessions").click();
      const dlg = await openDialog(page);
      await dlg.getByTestId("solo-model").click();
      const picker = dlg.getByTestId("model-picker");
      await picker.waitFor({ state: "visible" });
      await picker.getByTestId("model-back").waitFor({ state: "visible" });
      const check = async (where: string): Promise<void> => {
        const m = await dlg.evaluate((el) => {
          const de = el as HTMLElement;
          const body = de.querySelector(".dialog-body") as HTMLElement | null;
          return {
            winW: window.innerWidth, docW: document.documentElement.scrollWidth,
            dlgW: de.clientWidth, dlgScrollW: de.scrollWidth,
            bodyW: body?.clientWidth ?? 0, bodyScrollW: body?.scrollWidth ?? 0,
          };
        });
        assert.ok(m.docW <= m.winW, `${where} at ${size.width}: the page has no sideways overflow (${m.docW} > ${m.winW})`);
        assert.ok(m.dlgScrollW <= m.dlgW, `${where} at ${size.width}: the dialog has no sideways overflow (${m.dlgScrollW} > ${m.dlgW})`);
        assert.ok(m.bodyScrollW <= m.bodyW, `${where} at ${size.width}: the dialog body has no sideways overflow (${m.bodyScrollW} > ${m.bodyW})`);
        const controls = dlg.locator('button:visible, input:visible');
        const n = await controls.count();
        const small: { testid: string | null; text: string; w: number; h: number }[] = [];
        for (let i = 0; i < n; i++) {
          const c = controls.nth(i);
          const box = await c.boundingBox();
          if (box === null) continue;
          if (box.height < 43.5) small.push({ testid: await c.getAttribute("data-testid"), text: (await c.innerText().catch(() => "")).trim().slice(0, 30), w: box.width, h: box.height });
        }
        assert.deepEqual(small, [], `${where} at ${size.width}: every visible control is at least 44 px high`);
      };
      await check("model step");
      await picker.getByTestId("model-back").click();
      await picker.getByTestId("model-provider").first().waitFor({ state: "visible" });
      await check("provider step");
      await page.context().close().catch(() => {});
    }
  });

  test("model picker (8): 820x1180 touch has no sideways overflow and 44 px tap targets", async () => {
    const size = { width: 820, height: 1180 };
    const context = await h.browser.newContext({ viewport: size, hasTouch: true, isMobile: true, storageState: await h.storageState() });
    contexts.push(context);
    await guardStreams(context);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await h.openWorkspace(page);
    const dlg = await openDialog(page);
    await dlg.getByTestId("solo-model").click();
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    await picker.getByTestId("model-back").waitFor({ state: "visible" });
    const check = async (where: string): Promise<void> => {
      const m = await dlg.evaluate((el) => {
        const de = el as HTMLElement;
        const body = de.querySelector(".dialog-body") as HTMLElement | null;
        const pickerEl = de.querySelector<HTMLElement>('[data-testid="model-picker"]');
        return {
          winW: window.innerWidth, docW: document.documentElement.scrollWidth,
          dlgW: de.clientWidth, dlgScrollW: de.scrollWidth,
          bodyW: body?.clientWidth ?? 0, bodyScrollW: body?.scrollWidth ?? 0,
          pickW: pickerEl?.clientWidth ?? 0, pickSW: pickerEl?.scrollWidth ?? 0,
        };
      });
      assert.ok(m.docW <= m.winW, `${where} at 820x1180: the page has no sideways overflow (${m.docW} > ${m.winW})`);
      assert.ok(m.dlgScrollW <= m.dlgW, `${where} at 820x1180: the dialog has no sideways overflow (${m.dlgScrollW} > ${m.dlgW})`);
      assert.ok(m.bodyScrollW <= m.bodyW, `${where} at 820x1180: the dialog body has no sideways overflow (${m.bodyScrollW} > ${m.bodyW})`);
      assert.ok(m.pickSW <= m.pickW, `${where} at 820x1180: the picker has no sideways overflow (${m.pickSW} > ${m.pickW})`);
      const controls = dlg.locator('button:visible, input:visible');
      const n = await controls.count();
      const small: { testid: string | null; text: string; w: number; h: number }[] = [];
      for (let i = 0; i < n; i++) {
        const c = controls.nth(i);
        const box = await c.boundingBox();
        if (box === null) continue;
        if (box.height < 43.5) small.push({ testid: await c.getAttribute("data-testid"), text: (await c.innerText().catch(() => "")).trim().slice(0, 30), w: box.width, h: box.height });
      }
      assert.deepEqual(small, [], `${where} at 820x1180: every visible control is at least 44 px high`);
    };
    await check("model step");
    await picker.getByTestId("model-back").click();
    await picker.getByTestId("model-provider").first().waitFor({ state: "visible" });
    await check("provider step");
    await context.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 2: a team's "Use one model for all" (needs the stub catalogue)
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("model picker, group 2: one model for all", () => {
  let h: Harness;
  let stub: TeamStub;
  before(async () => {
    stub = makeTeamStub();
    h = await startHarness({ config: { teamSetupDir: stub.dir, teamAgentCap: 0, sessionPath: stub.sessionPath } });
    stub.installPersonas(h.home);
  });
  after(async () => { await h?.stop(); stub?.cleanup(); });

  test("model picker (6): Use one model for all fills the lead and every picked role", async () => {
    const { page } = await open(h);
    const dlg = await openDialog(page);
    await dlg.getByTestId("team-mode-team").waitFor({ state: "visible" });
    await chooseTeam(dlg, "team-mode-team");
    await dlg.getByTestId("team-picker").waitFor();
    await pickPreset(dlg, "small");
    await waitUntil("the Small status", async () => (await lines(dlg.getByTestId("team-status"))) === "Small: 4 workers.", 5000);
    const all = dlg.getByTestId("team-model-all");
    assert.match(await lines(all), /Use one model for all 5/);
    await all.click();
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    assert.equal(await lines(dlg.locator("#new-title")), "Model for all 5 agents", "the picker names all five slots");
    await picker.getByTestId("model-provider").first().waitFor({ state: "visible" });
    await picker.locator('[data-testid="model-provider"][data-p="ollama-cloud"]').click();
    await picker.getByTestId("model-search").fill("glm-5.3");
    await picker.locator('[data-testid="model-row"][data-ref="ollama-cloud/glm-5.3"]').click();
    await picker.waitFor({ state: "detached" });
    for (const key of ["lead", "backend", "tests", "senior", "reviewer"]) {
      const text = await lines(dlg.getByTestId(`team-model-${key}`));
      assert.ok(text.includes("ollama-cloud/glm-5.3"), `${key} shows ollama-cloud/glm-5.3: ${text}`);
    }
    await dlg.getByTestId("new-session-submit").click();
    await dlg.getByTestId("team-confirm").waitFor({ state: "visible" });
    const lis = (await dlg.getByTestId("team-confirm-lines").locator("li").allInnerTexts()).map((l) => l.trim());
    assert.equal(lis.length, 5, `the lead + four workers: ${JSON.stringify(lis)}`);
    assert.ok(lis.every((l) => l.includes("ollama-cloud/glm-5.3")), `every confirm line names the one model: ${JSON.stringify(lis)}`);
    assert.ok(lis.includes("Lead: ollama-cloud/glm-5.3"), "the lead too");
    assert.equal(stub.calls().length, 0, "nothing ran");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// group 3: a failed probe (its own app, failed before the first models.list)
// ---------------------------------------------------------------------------------------------------------------------------------------------
describe("model picker, group 3: a failed probe", () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ config: { teamAgentCap: 0 } });
    h.setProbeMode("fail");
  });
  after(async () => { await h?.stop(); });

  test("model picker (7): a failed probe shows Retry, and the default still starts without --model", async () => {
    const { page, log } = await open(h);
    const dlg = await openDialog(page);
    await dlg.getByTestId("solo-model").click();
    const picker = dlg.getByTestId("model-picker");
    await picker.waitFor({ state: "visible" });
    const status = picker.locator(".mp-status");
    await status.waitFor({ state: "visible" });
    assert.match(await lines(status), /The model list could not be read\./);
    const retry = status.getByTestId("model-refresh");
    assert.equal((await retry.innerText()).trim(), "Retry", "the failed probe offers Retry");
    assert.equal(await picker.getByTestId("model-provider").count(), 0, "no provider tiles without a list");
    assert.equal(await picker.getByTestId("model-row").count(), 0, "no rows without a list");

    // Retry once the probe can answer: the list arrives without restarting the dialog
    await sleep(1100); // the models.list rate limit is 1/s per login
    h.setProbeMode("ok");
    await retry.click();
    try {
      // once the list arrives, the solo default resolves and the picker lands on its provider's model step
      await picker.getByTestId("model-row").first().waitFor({ state: "visible", timeout: 15_000 });
    } catch (e) {
      throw new Error(`Retry did not load the model list: ${(e as Error).message}; status=${await picker.locator(".mp-status").innerText().catch(() => "(none)")}`);
    }
    assert.equal(await picker.getByTestId("model-row").count(), 3, "the default provider's three models are listed after Retry");
    assert.equal(await lines(picker.locator(".mp-title")), "Claude Bridge", "the picker opened on the resolved default provider");
    assert.match(await lines(status), /^List from \d{2}:\d{2}\./, "the failure is gone: the status says when the list was read");

    // back to the form, still no choice: the default starts with no --model
    await dlg.getByTestId("model-picker-close").click();
    await picker.waitFor({ state: "detached" });
    const dir = h.mkdir("proj-failed-probe");
    const name = throwawayName("mpf");
    await dlg.getByLabel("Start directory").fill(dir);
    await dlg.getByLabel("Session name").fill(name);
    const before = piArgLines(h).length;
    await sleep(2600);
    await dlg.getByTestId("new-session-submit").click();
    await waitUntil("the default solo session to run", () => h.sessionList()[name]?.running === true, 60_000);
    await waitUntil("the pi stub argv for the default start", () => piArgLines(h).length > before, 30_000);
    const added = piArgLines(h).slice(before);
    assert.ok(added.every((l) => !l.includes("--model")), `defaults still start without --model: ${JSON.stringify(added)}`);
    const frames = log.sent.filter((m) => m.t === "session.new" && m.name === name);
    assert.equal(frames.length, 1, "one session.new frame");
    assert.equal(Object.hasOwn(frames[0]!, "model"), false, "no model key on the wire");
    await waitUntil("the Solo operation to end (done)", () => log.received.some((m) => m.t === "session.progress" && m.name === name && m.step === "done"), 60_000);
    assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  });
});
