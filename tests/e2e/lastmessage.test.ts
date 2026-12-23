// E2E for the "last message of the agent" in the Reply dialog [lc61] (plan docs/superpowers/plans/2026-12-18-reply-last-message.md, task E1;
// spec docs/superpowers/specs/2026-12-18-reply-last-message-design.md). The whole chain in one file: a planted pi session file -> herdr's agent_session ->
// the app's reader -> the `pane.lastmessage` answer -> the block in the Reply dialog.
//
// THE PLANT (three traps, .herdr-team/reports/lc61-x1.md): the pane must run a foreground process named `pi` (or herdr drops every report of it silently);
// only the official source `herdr:pi` may carry a session path (one source owns the pane); and every later state report must repeat `--agent-session-path`,
// or the path is wiped again. The fixture does all of it (`plantedPane`). The file itself lives under the app's own sessions root
// (<HOME>/.pi/agent/sessions): the root must be 0700 and inside the home, the file 0600 and a plain `.jsonl` (the reader's rules).
//
// One planted pane per case. The prompts (case d) share ONE login: `pace()` spaces them (1 per 1.5 s, 6 per minute).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import type { BrowserContext, Page } from "playwright-core";
import { createPiFixture, type PiFixture } from "./pifixture.ts";
import { cspViolations, openPage, openPane, sleep, startHarness, trackWs, waitScreen, waitUntil, type Harness } from "./harness.ts";

let h: Harness;
let fx: PiFixture;
before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the planted session file ---------------------------------------------------------------------------------------------------

const iso = (): string => new Date().toISOString();
/** A user turn (it resets the last spoken text). */
const userLine = (text: string): string => JSON.stringify({ type: "message", timestamp: iso(), message: { role: "user", content: text } }) + "\n";
/** An assistant turn (it IS the last spoken text). */
const asstLine = (text: string): string => JSON.stringify({ type: "message", timestamp: iso(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";
/** An idle note (a custom_message): it does NOT start a turn, so it must not reset the last spoken text. */
const noteLine = (text: string): string => JSON.stringify({ type: "custom_message", customType: "intercom_message", timestamp: iso(), display: true, content: text }) + "\n";

// ---- the page --------------------------------------------------------------------------------------------------------------------

async function open(size = { width: 1100, height: 800 }) {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  const log = trackWs(p.page);
  return { ...p, log };
}
const replyBtn = (page: Page) => page.locator('[data-testid="pane-reply"]').first();
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const textarea = (page: Page) => page.getByTestId("reply-text");
const sendBtn = (page: Page) => page.getByTestId("reply-send");
const block = (page: Page) => page.getByTestId("reply-last");
const blockText = (page: Page) => page.getByTestId("reply-last-text");
const toggle = (page: Page) => page.getByTestId("reply-last-toggle");
const expanded = (page: Page) => toggle(page).getAttribute("aria-expanded");
const openDialog = async (page: Page): Promise<void> => {
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
};

// ---- a: the block shows the END of the last message --------------------------------------------------------------------------------

test("lastmessage (a): the block shows the END of the last message, above the chips, with the age and a Show all toggle", async () => {
  const file = fx.sessionFile("lm-a.jsonl", userLine("A0: q") + asstLine("A1: l1\nA1: l2\nA1: l3\nA1: l4\nA1: l5\nA1: l6\nA1: l7\nA1: l8\nA1: l9"));
  const pane = await fx.plantedPane("lm-a", "idle", file);
  const { page } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  const shown = await blockText(page).innerText();
  assert.ok(shown.includes("A1: l9"), `the last line is shown (${JSON.stringify(shown)})`);
  assert.ok(!shown.includes("A1: l1"), `the first line is cut away (${JSON.stringify(shown)})`);
  // the age is a button with its exact time [lc85 §10]: innerText breaks a line around its flex item, so the words are read from textContent and "one line" is checked by place
  const label = page.getByTestId("reply-last-label");
  assert.match((await label.textContent()) ?? "", /^Last message, (just now|\d+ min ago)$/, "the label carries the age");
  const line = await label.evaluate((el) => {
    const words = document.createRange();
    words.selectNodeContents(el.firstChild!);
    const w = words.getBoundingClientRect(), t = el.querySelector("time")!.getBoundingClientRect();
    return { words: (w.top + w.bottom) / 2, top: t.top, bottom: t.bottom };
  });
  assert.ok(line.words > line.top && line.words < line.bottom, `the age stands on the line of the words: ${JSON.stringify(line)}`);
  assert.match((await label.locator("button").getAttribute("title")) ?? "", /\d/, "the exact time on hover");
  // the block is ABOVE the quick replies
  const chips = page.getByTestId("quick-reply-row");
  await chips.waitFor({ state: "visible", timeout: 20_000 });
  const lastBox = await block(page).boundingBox();
  const chipsBox = await chips.boundingBox();
  assert.ok(lastBox !== null && chipsBox !== null && lastBox.y < chipsBox.y, `the block is above the chips (${lastBox?.y} < ${chipsBox?.y})`);
  // the toggle shows the whole message
  assert.equal(await toggle(page).count(), 1, "the toggle is there");
  assert.equal(await expanded(page), "false");
  await toggle(page).click();
  await waitUntil("the block to be expanded", async () => (await expanded(page)) === "true", 5000);
  const full = await blockText(page).innerText();
  assert.ok(full.includes("A1: l1"), `the whole message is shown (${JSON.stringify(full.slice(0, 40))})`);
  assert.ok(full.includes("A1: l9"));
  await toggle(page).click();
  await waitUntil("the block to be collapsed", async () => (await expanded(page)) === "false", 5000);
  assert.ok(!(await blockText(page).innerText()).includes("A1: l1"), "collapsed again");
});

// ---- b: a short message fits (no toggle) -------------------------------------------------------------------------------------------

test("lastmessage (b): a short last message is shown whole and has no toggle", async () => {
  const file = fx.sessionFile("lm-b.jsonl", userLine("B0: q") + asstLine("B1: one\nB2: two"));
  const pane = await fx.plantedPane("lm-b", "idle", file);
  const { page } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  const shown = await blockText(page).innerText();
  assert.ok(shown.includes("B1: one") && shown.includes("B2: two"), `the whole message is shown (${JSON.stringify(shown)})`);
  assert.ok(!shown.startsWith("…"), `nothing was cut (${JSON.stringify(shown)})`);
  assert.equal(await toggle(page).count(), 0, "no toggle for a message that fits");
});

// ---- c: an idle note does not reset the last message -------------------------------------------------------------------------------

test("lastmessage (c): an idle note (custom_message) does not reset the last message", async () => {
  const file = fx.sessionFile("lm-c.jsonl", userLine("C0: q") + asstLine("old words") + noteLine("idle note"));
  const pane = await fx.plantedPane("lm-c", "idle", file);
  const { page } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  const shown = await blockText(page).innerText();
  assert.ok(shown.includes("old words"), `the last spoken text is still there (${JSON.stringify(shown)})`);
  assert.ok(!shown.includes("idle note"), "the note itself is not the last spoken text");
});

// ---- d: a pane without a planted path --------------------------------------------------------------------------------------------

test("lastmessage (d): a pane without a session file shows no block and Send still works", async () => {
  const pane = await fx.agentPane("lm-d", "idle");
  const { page, log } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await waitUntil("the refusal of the last message", () => log.received.some((m) => m.t === "error" && String(m.ref ?? "").startsWith("lastmessage:")), 15_000);
  assert.equal(await block(page).count(), 0, "no block without a session file");
  await textarea(page).fill("LM-E2E-D1");
  assert.equal(await sendBtn(page).isDisabled(), false, "Send is enabled");
  await fx.pace();
  await sendBtn(page).click();
  await waitScreen(page, /LM-E2E-D1/, 20_000); // the marker appears in the pane (cat -v prints what it receives)
});

// ---- e: hostile text stays text ----------------------------------------------------------------------------------------------------

test("lastmessage (e): hostile text stays text (no markup, no escape, no script)", async () => {
  const hostile = "E1: <img src=x onerror=window.__pwned=1> \u001b[31mred";
  const file = fx.sessionFile("lm-e.jsonl", userLine("E0: q") + asstLine(hostile));
  const pane = await fx.plantedPane("lm-e", "idle", file);
  const { page, problems } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  const raw = (await blockText(page).textContent()) ?? "";
  assert.ok(raw.includes("<img src=x onerror=window.__pwned=1>"), `the markup is text (${JSON.stringify(raw)})`);
  assert.ok(!raw.includes("\u001b"), "the escape is gone");
  assert.equal(await page.locator('[data-testid="reply-last"] img').count(), 0, "no element was created");
  assert.equal(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned), undefined, "no script ran");
  assert.deepEqual(problems.console, [], "no console error");
  assert.deepEqual(problems.pageErrors, [], "no page error");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
});

// ---- f: the phone (the composer stays reachable) ------------------------------------------------------------------------------------

test("lastmessage (f): on a 390x700 phone the composer works at once and stays inside the viewport with the block expanded", async () => {
  const file = fx.sessionFile("lm-f.jsonl", userLine("F0: q") + asstLine("F1: l1\nF2: l2\nF3: l3\nF4: l4\nF5: l5\nF6: l6"));
  const pane = await fx.plantedPane("lm-f", "idle", file);
  const { page } = await open({ width: 390, height: 700 });
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  // the dialog never waits for the last message: the composer is there at once
  await waitUntil("the focus in the textarea", () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "reply-text"), 5000);
  await textarea(page).fill("F-draft");
  assert.equal(await textarea(page).inputValue(), "F-draft", "the composer works while the block is there");
  // with the block expanded the composer stays inside the viewport
  await toggle(page).click();
  await waitUntil("the block to be expanded", async () => (await expanded(page)) === "true", 5000);
  const vh = page.viewportSize()?.height ?? 0;
  const t = await textarea(page).boundingBox();
  const s = await sendBtn(page).boundingBox();
  assert.ok(t !== null && t.y >= 0 && t.y + t.height <= vh, `the textarea is inside the viewport (${JSON.stringify(t)}, viewport ${vh})`);
  assert.ok(s !== null && s.y >= 0 && s.y + s.height <= vh, `Send is inside the viewport (${JSON.stringify(s)}, viewport ${vh})`);
});

// ---- g: one re-ask when the pane turns idle ------------------------------------------------------------------------------------------

test("lastmessage (g): the pane turns idle -> the block shows the new message (one re-ask)", async () => {
  const file = fx.sessionFile("lm-g.jsonl", userLine("G0: q") + asstLine("first answer"));
  const pane = await fx.plantedPane("lm-g", "working", file);
  const { page } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  assert.match(await blockText(page).innerText(), /first answer/, "the first answer is shown");
  appendFileSync(file, asstLine("second answer"));
  await sleep(1700); // the client's re-ask margin is 1.5 s (web/src/lastmessage.ts), the server's cooldown 1 s per pane
  fx.markWithSession(h.session, pane.pane, "idle", file);
  await waitUntil("the new last message", async () => (await blockText(page).innerText()).includes("second answer"), 10_000);
});

// ---- h: a message longer than the server's 4000 units keeps its END -------------------------------------------------------------------

test("lastmessage (h): a message longer than the server's 4000 units keeps its END", async () => {
  const long = `LM-START\n${"pad ".repeat(1100)}\nLM-END`;
  const file = fx.sessionFile("lm-h.jsonl", userLine("H0: q") + asstLine(long));
  const pane = await fx.plantedPane("lm-h", "idle", file);
  const { page } = await open();
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  const shown = await blockText(page).innerText();
  assert.ok(shown.includes("LM-END"), `the end of the message is shown (${JSON.stringify(shown.slice(-40))})`);
  assert.ok(!shown.includes("LM-START"), `the start was cut (${JSON.stringify(shown.slice(0, 40))})`);
  await toggle(page).click();
  await waitUntil("the block to be expanded", async () => (await expanded(page)) === "true", 5000);
  const full = await blockText(page).innerText();
  assert.ok(full.includes("LM-END") && !full.includes("LM-START"), "the expanded block is the end of the message too");
  assert.ok(full.startsWith("…"), "the server cut the start");
});

// ---- i: the collapsed block opens at its END (a long paragraph on a phone) --------------------------------------------------------

test("lastmessage (i): the collapsed block opens at the end of a long paragraph (the question stays visible)", async () => {
  const para = `STARTMARK ${"word ".repeat(72).trim()} ENDMARK`;
  const file = fx.sessionFile("lm-i.jsonl", userLine("I0: q") + asstLine(para));
  const pane = await fx.plantedPane("lm-i", "idle", file);
  const { page } = await open({ width: 390, height: 700 });
  await openPane(h, page, { pane: pane.pane, fill: "off" });
  await openDialog(page);
  await block(page).waitFor({ state: "visible", timeout: 20_000 });
  const g = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="reply-last-text"]') as HTMLElement;
    const box = el.getBoundingClientRect();
    // the text is rendered as markdown (elements), so the last text node is looked up in the tree
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) node = n as Text;
    if (node === null) throw new Error("the preview has no text");
    const end = document.createRange(); end.selectNodeContents(node); end.collapse(false); // the last line
    const start = document.createRange(); start.setStart(node, 0); start.setEnd(node, 9); // "STARTMARK"
    const rect = (r: Range) => { const b = r.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
    return { overflow: el.scrollHeight > el.clientHeight, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, box: { top: box.top, bottom: box.bottom }, end: rect(end), start: rect(start) };
  });
  assert.ok(g.overflow, `the collapsed block really overflows (scrollHeight ${g.scrollHeight}, clientHeight ${g.clientHeight})`);
  const inside = (r: { top: number; bottom: number }): boolean => r.top >= g.box.top - 1 && r.bottom <= g.box.bottom + 1;
  assert.ok(inside(g.end), `the end of the text is in view (${JSON.stringify(g.end)} in ${JSON.stringify(g.box)})`);
  assert.ok(!inside(g.start), `the start is scrolled out (${JSON.stringify(g.start)} in ${JSON.stringify(g.box)})`);
  assert.equal(await toggle(page).count(), 0, "the paragraph fits the preview: no toggle");
});
