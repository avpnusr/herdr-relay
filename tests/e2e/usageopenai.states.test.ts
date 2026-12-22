// E2E of the OpenAI meter in its error states [lc68-T7 case (c)]: a rejected key, an expired login, a reached limit and a stale reading.
// The readings are faked in the browser (the server's `usage` frames are rewritten on their way to the page, the mechanism of tests/e2e/usagemeters.test.ts): no real usage file, no network.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cspViolations, startHarness, type Harness } from "./harness.ts";
import { contexts, gotoUsage, open, withOpenAi } from "./openaiusage.ts";

let h: Harness;
before(async () => {
  // the usage files live in the temp dir: the owner's real ones are never read
  h = await startHarness({ config: { claudeUsageFile: join(tmpdir(), `herdr-webui-e2e-usageopenai-states-${process.pid}.json`) } });
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- c1: the key is rejected ---------------------------------------------------------------------------------------------------------

test("usage openai (c1): a rejected key is a crit ring that says so, and the card explains it", async () => {
  const { page, problems } = await open(h, { extra: withOpenAi({}, { state: "unauthorized" }) });
  const chip = page.getByTestId("usage-openai");
  await chip.waitFor({ state: "attached", timeout: 20_000 });
  const btn = chip.locator(".ui-pop-btn");
  assert.match((await btn.getAttribute("aria-label")) ?? "", /login rejected/i, "the ring says in words that the login was rejected");
  assert.doesNotMatch(await btn.innerText(), /\d+\s*%/, "no percentage is invented");
  assert.ok(((await chip.getAttribute("class")) ?? "").includes("level-crit"), "the ring is crit");
  await gotoUsage(page);
  const card = page.getByTestId("usage-panel-openai");
  await card.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await card.innerText(), /OpenAI login rejected \(401\)/, "the card says what to do");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- c2: the login expired -----------------------------------------------------------------------------------------------------------

test("usage openai (c2): an expired login dims the ring and the card says how to renew it", async () => {
  const { page, problems } = await open(h, { extra: withOpenAi({}, { state: "token_expired" }) });
  const chip = page.getByTestId("usage-openai");
  await chip.waitFor({ state: "attached", timeout: 20_000 });
  assert.ok(((await chip.getAttribute("class")) ?? "").includes("dim"), "the ring of an expired login is dim");
  await gotoUsage(page);
  const card = page.getByTestId("usage-panel-openai");
  await card.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await card.innerText(), /OpenAI login expired: use pi with openai-codex to renew/, "the card names the way out");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- c3: the limit is reached ---------------------------------------------------------------------------------------------------------

test("usage openai (c3): a reached limit is a crit ring at 100 % and the card says so", async () => {
  const { page, problems } = await open(h, { extra: withOpenAi({ limitReached: true }) });
  const chip = page.getByTestId("usage-openai");
  await chip.waitFor({ state: "attached", timeout: 20_000 });
  assert.ok(((await chip.getAttribute("class")) ?? "").includes("level-crit"), "the ring is crit");
  assert.match(await chip.locator(".ui-pop-btn").innerText(), /100%/, "the ring shows the full window");
  await gotoUsage(page);
  const card = page.getByTestId("usage-panel-openai");
  await card.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await card.innerText(), /OpenAI limit reached/, "the card says that the limit is reached");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

// ---- c4: the reading is stale ---------------------------------------------------------------------------------------------------------

test("usage openai (c4): a reading of 20 minutes ago is a dim ring and the card calls it stale", async () => {
  const { page, problems } = await open(h, { extra: withOpenAi({ checkedAt: Date.now() - 20 * 60_000 }) });
  const chip = page.getByTestId("usage-openai");
  await chip.waitFor({ state: "attached", timeout: 20_000 });
  assert.ok(((await chip.getAttribute("class")) ?? "").includes("dim"), "the ring of a stale reading is dim");
  await gotoUsage(page);
  const card = page.getByTestId("usage-panel-openai");
  await card.waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await card.innerText(), /Stale reading/, "the card calls the reading stale");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});
