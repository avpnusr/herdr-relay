// E2E of the model a pi agent reports on its herdr pane tokens [w8869b8f8]: a throwaway herdr session with a
// fake `pi` pane that has an agent session path but NO session file and no prompt. The model comes only from
// `pane report-metadata` (the three tokens of src/shared/modellink.ts; relay_session = hash of the session path).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { REPORT_KEYS } from "../../src/shared/modellink.ts";
import { startHarness, waitUntil, type Harness } from "./harness.ts";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { card, clean, contexts, open, openRoom } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
let CLAUDE = "";
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  CLAUDE = join(h.mkdir("rm-claude-bin"), "claude");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), CLAUDE);
});
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const sessionHash = (path: string): string => createHash("sha256").update(path).digest("hex").slice(0, 16);

test("reported model: Set to at once with no session file or prompt, follows a changed token, gone for another agent", async () => {
  const s = await h.newSession();
  const missing = join(s.cwd, "reported-session-not-written.jsonl");
  assert.equal(existsSync(missing), false, "the reported session file does not exist yet");
  const pane = await fx.namedPlantedPane("backend", "idle", missing, s, { fresh: true });
  let seq = 1000;
  const report = (provider: string, model: string): string => s.herdr(
    "pane", "report-metadata", pane.pane,
    "--source", "herdr-relay:model",
    "--seq", String(seq++),
    "--token", `${REPORT_KEYS.provider}=${provider}`,
    "--token", `${REPORT_KEYS.model}=${model}`,
    "--token", `${REPORT_KEYS.session}=${sessionHash(missing)}`,
  );
  report("claude-bridge", "claude-sonnet-5-5");
  const { page, problems, log } = await open(h);
  await openRoom(page, h, s);
  await card(page, pane.pane).waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("roster-models").click(); // Show models on
  const chip = card(page, pane.pane).getByTestId("card-model");
  await waitUntil("the card to show the reported model as set", async () => ((await chip.innerText().catch(() => "")) ?? "").trim() === "Set to Sonnet 5.5", 30_000);
  assert.equal(await chip.getAttribute("title"), "claude-sonnet-5-5", "the title carries the reported full id");
  assert.equal(existsSync(missing), false, "still no session file: the model came from the pane report, not a reply");

  // A changed token updates the card without a reload.
  await page.evaluate(() => { (window as unknown as { __noReload?: boolean }).__noReload = true; });
  report("ollama-cloud", "glm-5.3");
  await waitUntil("the card to follow the changed token", async () => ((await chip.innerText().catch(() => "")) ?? "").trim() === "Set to glm-5.3", 20_000);
  assert.equal(await chip.getAttribute("title"), "glm-5.3", "the title carries the changed full id");
  assert.equal(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload), true, "the page did not reload");

  // The fake pi ends, and a fake claude runs in the pane instead: the pane's tokens are no longer a pi report.
  const fg = (JSON.parse(s.herdr("pane", "process-info", "--pane", pane.pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } }).result.process_info.foreground_processes?.[0]?.pid;
  assert.equal(typeof fg, "number", "the fake pi process is in the foreground");
  process.kill(fg!, "SIGINT");
  await waitUntil("herdr to drop the exited pi agent", () => {
    const p = (JSON.parse(s.herdr("pane", "get", pane.pane)) as { result: { pane: { agent?: string } } }).result.pane;
    return p.agent === undefined;
  }, 15_000);
  s.run(`${CLAUDE} -v`, pane.pane);
  await waitUntil("a process named claude in the foreground", () => {
    try {
      const info = JSON.parse(s.herdr("pane", "process-info", "--pane", pane.pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
      return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "claude");
    } catch { return false; }
  }, 15_000);
  s.herdr("pane", "report-agent", pane.pane, "--source", "e2e-reported", "--agent", "claude", "--state", "working", "--seq", "2000");
  let last = "";
  await waitUntil("the card to drop the reported model", async () => { last = ((await chip.innerText().catch(() => "")) ?? "").trim(); return last === "Not confirmed"; }, 20_000)
    .catch((err: unknown) => { throw new Error(`${(err as Error).message}; the card still reads ${JSON.stringify(last)}`); });
  await clean(page, problems, log);
});
