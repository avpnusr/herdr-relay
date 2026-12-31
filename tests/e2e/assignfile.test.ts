// E2E of "Load a text file…" in the New assignment form [w613e382e-f1]: a long Markdown file goes whole into the brief; a binary one is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { briefSection } from "../../src/server/workbrief.ts";
import { openPage, waitUntil } from "./harness.ts";
import { createWorkRig, type WorkRig } from "./workrig.ts";
import { registerWorkHooks } from "./workhelpers.ts";

const contexts: BrowserContext[] = [];
let rig: WorkRig | undefined;
registerWorkHooks(contexts, () => rig, () => { rig = undefined; });

test("assign from a file: a Markdown file over 16,000 characters is in the brief whole; a binary file is refused and leaves the text", async () => {
  rig = await createWorkRig();
  const r = rig;
  r.setPlan("lead", { report: false, summary: "read it" });
  const p = await openPage(r.h, true, { width: 1280, height: 1000 });
  contexts.push(p.context);
  const page = p.page;
  page.setDefaultTimeout(20_000);
  await page.goto(`${r.h.url}/#/s/${encodeURIComponent(r.s.name)}/room`);
  await page.getByTestId("new-assignment").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("new-assignment").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "visible" });

  const lines = Array.from({ length: 400 }, (_, i) => `- step ${i + 1}: check the guest checkout on a small phone, then write down what you saw`);
  const plan = `# Checkout plan\r\n\r\n${lines.join("\r\n")}\r\n`;
  const whole = plan.replace(/\r\n/g, "\n").trim();
  assert.ok(whole.length > 16_000, `${whole.length}`);
  const briefs = join(r.project, ".herdr-team", "briefs");
  const list = (): string[] => { try { return readdirSync(briefs); } catch { return []; } };
  const before = new Set(list());

  await page.getByTestId("assign-file").setInputFiles({ name: "plan.md", mimeType: "text/markdown", buffer: Buffer.from(plan) });
  const field = page.getByTestId("assign-text");
  await waitUntil("the file in the field", async () => (await field.inputValue()).trim() === whole, 10_000);

  await page.getByTestId("assign-file").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]) });
  const error = page.getByTestId("assign-file-error");
  await error.waitFor({ state: "visible" });
  assert.equal((await error.innerText()).trim(), "The file is not UTF-8 text.");
  assert.equal(await error.getAttribute("role"), "alert");
  assert.equal((await field.inputValue()).trim(), whole, "the text stayed");

  await page.setViewportSize({ width: 390, height: 844 });
  const button = page.getByRole("button", { name: "Load a text file…" });
  assert.ok((await button.boundingBox())!.height >= 44, "a tap target on a phone");

  await page.getByTestId("assign-submit").click();
  await page.getByTestId("assign-dialog").waitFor({ state: "detached", timeout: 25_000 });
  await waitUntil("the brief file", () => list().some((f) => !before.has(f)), 15_000);
  const [made, ...more] = list().filter((f) => !before.has(f));
  assert.deepEqual(more, []);
  const brief = readFileSync(join(briefs, made!), "utf8");
  assert.match(brief, /^# Checkout plan\n/, "the title without its heading mark");
  assert.equal(briefSection(brief, "Objective"), whole);
  assert.deepEqual(p.problems.pageErrors, []);
});
