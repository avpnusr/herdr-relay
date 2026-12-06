// iOS dictation: the interim text replaces the previous interim text that is still SELECTED in xterm's helper textarea (beforeinput/input
// inputType=insertText, no composition events). Without a fix xterm forwards every cumulative chunk, so "this is a test" arrives as
// "tthisthis isthis is a...". The events are replayed here exactly like iOS fires them, on a REAL xterm in Chromium, in a throwaway pane under control.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { openPage, sleep, startHarness, takeControl, trackWs, waitUntil, type Harness, type WsLog } from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

/** A page on the throwaway pane, under control (fill off: the real pane is never resized), optionally with the input diagnostics overlay. */
async function open(diag: boolean): Promise<{ page: Page; log: WsLog }> {
  const p = await openPage(h, true);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const log = trackWs(p.page);
  const t = h.session;
  const route = `/s/${encodeURIComponent(t.name)}/t/${encodeURIComponent(t.tab)}`;
  await p.page.goto(`${h.url}/?fill=off${diag ? "&inputdiag=1" : ""}#${route}`);
  await p.page.locator(".main .term-wrap").first().waitFor();
  await p.page.locator('.main [data-testid="take-control"]:not([disabled])').first().waitFor();
  await takeControl(p.page);
  await p.page.locator(".main .xterm-helper-textarea").first().waitFor({ state: "attached" });
  await clearLine(p.page); // a failed earlier test may have left text on the shell's line
  await sleep(400);
  log.sent.length = 0; // from here on only what the test itself sends
  return { page: p.page, log };
}

/** The pane as a line editor: DEL (0x7f) and BS erase the last character, ^U clears the line, everything else is typed. */
function lineOf(log: WsLog): string {
  const chars = [...log.sent.filter((m) => m.t === "term.input").map((m) => String(m.data)).join("")];
  const line: string[] = [];
  for (const c of chars) {
    if (c === "\x7f" || c === "\b") line.pop();
    else if (c === "\x15") line.length = 0;
    else line.push(c);
  }
  return line.join("");
}
const sentBytes = (log: WsLog): string => log.sent.filter((m) => m.t === "term.input").map((m) => String(m.data)).join("");

/** iOS dictation: each chunk replaces the previous interim text, which is still selected in the textarea (selStart < selEnd). */
async function dictate(page: Page, chunks: string[]): Promise<void> {
  await page.evaluate((cs) => {
    const ta = document.querySelector<HTMLTextAreaElement>(".main .xterm-helper-textarea")!;
    ta.focus();
    let prev = "";
    for (const data of cs) {
      ta.value = prev;
      ta.setSelectionRange(0, prev.length); // collapsed for the first chunk (prev is empty), selected afterwards
      ta.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true, composed: false }));
      ta.value = data;
      ta.dispatchEvent(new InputEvent("input", { inputType: "insertText", data, bubbles: true, composed: false }));
      ta.setSelectionRange(0, data.length); // iOS keeps the interim text selected for the next chunk
      prev = data;
    }
  }, chunks);
}

/** A synthetic insertText with a COLLAPSED selection (normal typing, a paste of one chunk, the first dictated chunk). */
const typeCollapsed = (page: Page, data: string) => page.evaluate((d) => {
  const ta = document.querySelector<HTMLTextAreaElement>(".main .xterm-helper-textarea")!;
  ta.focus();
  ta.value = "";
  ta.setSelectionRange(0, 0);
  ta.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: d, bubbles: true, cancelable: true, composed: false }));
  ta.value = d;
  ta.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: d, bubbles: true, composed: false }));
}, data);

async function clearLine(page: Page): Promise<void> {
  await page.locator(".main .term-wrap").first().click();
  await page.keyboard.press("Control+u");
}

/** What stands after the shell prompt on the last non-empty line of the pane ("" for an empty prompt). */
const promptText = (): string => /\$ ?(.*)$/.exec(h.session.read().split("\n").map((l) => l.trimEnd()).filter(Boolean).at(-1) ?? "")?.[1] ?? "";

test("iOS dictation 't','this','this is','this is a','this is a test','this is a test' types exactly 'this is a test' once", async () => {
  const { page, log } = await open(false);
  await dictate(page, ["t", "this", "this is", "this is a", "this is a test", "this is a test"]);
  await waitUntil("the dictated text to reach the pane", () => lineOf(log) === "this is a test" && promptText() === "this is a test", 10_000);
  await sleep(500);
  assert.equal(lineOf(log), "this is a test", `bytes the server received: ${JSON.stringify(sentBytes(log))}`);
  assert.equal(promptText(), "this is a test", `the pane line:\n${h.session.read()}`);
});

test("normal typing (collapsed selection) still arrives exactly once", async () => {
  const { page, log } = await open(false);
  await typeCollapsed(page, "abc");
  await waitUntil("abc to reach the pane", () => promptText() === "abc", 10_000);
  await sleep(500);
  assert.equal(sentBytes(log), "abc", "nothing but the typed text: no DEL, no repeat");
  assert.equal(promptText(), "abc");
});

test("a textarea rewritten by xterm (mouse selection fill) is not mistaken for dictation: the next insertText is sent as is", async () => {
  const { page, log } = await open(false);
  await page.evaluate(() => {
    const ta = document.querySelector<HTMLTextAreaElement>(".main .xterm-helper-textarea")!;
    ta.focus();
    ta.value = "selected text"; // what xterm does for a selection: value + selection, no input event
    ta.setSelectionRange(0, ta.value.length);
    ta.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, cancelable: true, composed: false }));
    ta.value = "x";
    ta.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "x", bubbles: true, composed: false }));
  });
  await waitUntil("x to reach the pane", () => promptText() === "x", 10_000);
  await sleep(500);
  assert.equal(sentBytes(log), "x", "no DEL: the selection was xterm's, not the terminal's");
});

test("a composition (CJK IME: composition events, isComposing) is NOT intercepted", async () => {
  const { page, log } = await open(true);
  await page.evaluate(() => {
    const ta = document.querySelector<HTMLTextAreaElement>(".main .xterm-helper-textarea")!;
    ta.focus();
    const ev = (type: string, init: InputEventInit & { data?: string }) => ta.dispatchEvent(new InputEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }));
    ta.value = "";
    ev("compositionstart", { data: "" });
    ta.value = "你好";
    ta.setSelectionRange(0, 2); // a non-collapsed selection during the composition
    ev("compositionupdate", { data: "你好" });
    ev("beforeinput", { inputType: "insertCompositionText", data: "你好吗", isComposing: true });
    ev("input", { inputType: "insertCompositionText", data: "你好吗", isComposing: true });
    ev("beforeinput", { inputType: "insertText", data: "你好吗", isComposing: true });
    ev("input", { inputType: "insertText", data: "你好吗", isComposing: true });
    ev("compositionend", { data: "你好吗" });
  });
  await sleep(800);
  assert.ok(!sentBytes(log).includes("\x7f"), `no erase may be sent for a composition: ${JSON.stringify(sentBytes(log))}`);
  const overlay = await page.locator(".inputdiag").innerText();
  assert.ok(overlay.includes("compositionstart") && overlay.includes("compositionend"), overlay);
  assert.ok(!overlay.includes("REPLACE"), `a composition is not a replacement:\n${overlay}`);
});

test("?inputdiag=1 shows the textarea's events and the interception", async () => {
  const on = await open(true);
  await on.page.locator(".inputdiag").waitFor({ state: "attached" });
  assert.equal(await on.page.locator(".inputdiag").count(), 1, "one overlay for the document");
  await dictate(on.page, ["t", "this", "this is", "this is a", "this is a test", "this is a test"]);
  await waitUntil("the overlay to list the replacement", async () => (await on.page.locator(".inputdiag").innerText()).includes("REPLACE erase=4"), 10_000);
  const text = await on.page.locator(".inputdiag").innerText();
  const lines = text.split("\n").filter(Boolean);
  assert.ok(lines.length <= 12, `at most 12 lines, got ${lines.length}`);
  assert.ok(lines.some((l) => /^beforeinput insertText "this is" sel=0-4 /.test(l)), text);
  assert.ok(lines.some((l) => /^input insertText "this is" sel=\d+-\d+ comp=0 composed=0 REPLACE erase=4$/.test(l)), text);
  assert.equal(await on.page.locator(".inputdiag").evaluate((el) => getComputedStyle(el).pointerEvents), "none");
  assert.equal(await on.page.locator(".inputdiag *").count(), 0, "text nodes only");
});

test("without ?inputdiag=1 there is no overlay", async () => {
  const { page } = await open(false);
  await dictate(page, ["t", "this"]);
  await sleep(300);
  assert.equal(await page.locator(".inputdiag").count(), 0);
});
