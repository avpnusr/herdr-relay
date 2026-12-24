// E2E for the unsent-text guard [lc94-b29a]: a pi pane whose editor rules hold text refuses the web reply before anything
// reaches the pane and shows why; an empty editor box sends as before.
// Real app, real chromium, throwaway herdr session (webui-test-<run id>-*). A pane runs a shell script named `pi` that draws a
// pi-like editor (two rule lines, one optional draft line between) and then reads its input, echoing each line; it is marked with
// `herdr pane report-agent <pane> --source e2e-draft --agent pi --state idle`.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import {
  openPage, openPane, rawClient, screenText, sleep, startHarness, trackWs, waitMode, waitScreen, waitTabKnown, waitUntil,
  type Harness, type Throwaway, type WsLog,
} from "./harness.ts";

let h: Harness;
let PI = ""; // <dir>/pi: prints the editor screen, then echoes what it receives
const contexts: BrowserContext[] = [];
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
});

const REASON = "The terminal has unsent text or an open dialog. Not sent. Finish it in the terminal first.";

before(async () => {
  h = await startHarness();
  const dir = h.mkdir("draft-pi-bin");
  PI = join(dir, "pi");
  // The script name makes the foreground process `pi` (herdr accepts reports of the pane). `draft` puts a line between the
  // two rules; `empty` puts a blank line there. After drawing, the script stays alive reading input without needing a home.
  writeFileSync(PI, `#!/bin/bash
mode="\${1:-empty}"
printf '\\033[2J\\033[H'
printf '%s\\n' '────────────────────────────────────────'
if [ "$mode" = draft ]; then printf '%s\\n' 'half typed line'; else printf '\\n'; fi
printf '%s\\n' '────────────────────────────────────────'
while IFS= read -r line; do printf 'GOT %s\\n' "$line"; done
`, { mode: 0o755 });
  chmodSync(PI, 0o755);
});
after(async () => { await h?.stop(); });

type State = "idle" | "working" | "blocked";
const mark = (t: Throwaway, pane: string, state: State): string =>
  t.herdr("pane", "report-agent", pane, "--source", "e2e-draft", "--agent", "pi", "--state", state);

/** herdr's own test: is a process named pi in the pane's foreground? Read from /proc, not from the app. */
function foregroundIsPi(t: Throwaway, pane: string): boolean {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
  } catch { return false; }
}

interface Fx { pane: string; tab: string }
async function editorPane(label: string, mode: "draft" | "empty"): Promise<Fx> {
  const t = h.session;
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.run(`${PI} ${mode}`, fx.pane);
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
  await waitUntil(`the editor screen of ${fx.pane}`, () => h.session.read(fx.pane, 30).includes("─"), 10_000);
  mark(t, fx.pane, "idle");
  await waitTabKnown(h, t.name, fx.tab);
  await treeOf(fx.pane, "idle");
  return fx;
}

interface PaneInfo { instance: string; gen: string; status: string }
/** What the app's hub says about a pane (a raw client follows the same tree), waiting for `status` when given. */
async function treeOf(pane: string, status?: string): Promise<PaneInfo> {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: h.session.name });
    let info: PaneInfo | undefined;
    await waitUntil(`the tree to show ${pane}${status ? ` as ${status}` : ""}`, () => {
      const m = c.msgs.filter((x) => x.t === "tree").at(-1) as { tree?: { instance?: string; panes?: Record<string, { status?: string; gen?: string }> } } | undefined;
      const p = m?.tree?.panes?.[pane];
      if (!m?.tree?.instance || !p || p.status === undefined || p.gen === undefined || (status !== undefined && p.status !== status)) return false;
      info = { instance: m.tree.instance, gen: p.gen, status: p.status };
      return true;
    }, 20_000);
    return info!;
  } finally { c.close(); }
}

async function open(size = { width: 1100, height: 800 }): Promise<{ page: Page; log: WsLog; consoleText: string[] }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  const consoleText: string[] = [];
  p.page.on("console", (m) => consoleText.push(m.text()));
  return { ...p, log, consoleText };
}

const replyBtn = (page: Page) => page.locator('[data-testid="pane-reply"]').first();
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const textarea = (page: Page) => page.getByTestId("reply-text");
const sendBtn = (page: Page) => page.getByTestId("reply-send");

test("draft guard: a pi pane with text between the editor rules refuses the reply; the empty editor sends", async () => {
  const draft = await editorPane("draft-guard-draft", "draft");
  const empty = await editorPane("draft-guard-empty", "empty");
  const { page, log, consoleText } = await open();

  // ---- the draft: refused, nothing reaches the pane, the reason is shown --------------------------------
  await openPane(h, page, { pane: draft.pane, fill: "off" });
  await waitMode(page, "observe");
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  const MARK1 = "DRAFT-GUARD-MARKER-1";
  await textarea(page).fill(MARK1);
  assert.equal(await sendBtn(page).isDisabled(), false, "Send is enabled for an idle agent");
  await sleep(1800); // the per-login spacing (refusals count too)
  await sendBtn(page).click();
  const err = page.getByTestId("reply-error");
  await err.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal((await err.innerText()).trim(), REASON, "the reason shown to the owner");
  await sleep(1200);
  assert.equal(log.received.some((m) => m.t === "prompt.result"), false, "no prompt was delivered");
  assert.ok(log.received.some((m) => m.t === "error" && m.code === "draft"), "the server answered the draft refusal");
  assert.equal(h.session.read(draft.pane, 40).includes(MARK1), false, "nothing reached the pane");
  assert.equal((await screenText(page)).includes(MARK1), false, "the terminal on screen never got the text");
  assert.equal(await textarea(page).inputValue(), MARK1, "the draft in the dialog is kept");
  assert.equal(await dialog(page).count(), 1, "the dialog stays open");
  assert.equal(h.serverLog().includes(MARK1), false, "the server log never contains the prompt text");
  assert.equal(JSON.stringify(log.received).includes(MARK1), false, "no frame the server sent contains the prompt text");
  assert.equal(consoleText.join("\n").includes(MARK1), false, "the page console never contains the prompt text");
  await page.getByTestId("reply-cancel").click();
  await dialog(page).waitFor({ state: "detached" });

  // ---- the empty editor: the same reply goes through ---------------------------------------------------
  const MARK2 = "DRAFT-GUARD-MARKER-2";
  await openPane(h, page, { pane: empty.pane, fill: "off" });
  await waitMode(page, "observe");
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).fill(MARK2);
  await sleep(1800);
  await sendBtn(page).click();
  await waitScreen(page, /DRAFT-GUARD-MARKER-2/, 20_000);
  await dialog(page).waitFor({ state: "detached", timeout: 5_000 });
  assert.ok(h.session.read(empty.pane, 40).includes(MARK2), "the text reached the empty editor");
  assert.ok(log.received.some((m) => m.t === "prompt.result" && m.pane === empty.pane), "the server confirmed delivery");
});
