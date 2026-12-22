import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROMPT_MAX_CHARS,
  PROMPT_RAW_MAX,
  PROMPT_PASTE,
  promptAllowed,
  normalizePrompt,
  promptChars,
  promptRef,
  GEN_RE,
} from "./prompt.ts";

test("constants: the spike Decision fixes them", () => {
  assert.equal(PROMPT_MAX_CHARS, 4000);
  assert.equal(PROMPT_RAW_MAX, 16000);
  // Decision D3: herdr delivers raw pty keystrokes, no bracketed paste, a raw LF submits early in a shell
  assert.equal(PROMPT_PASTE, false);
  assert.match("0a1b2c3d", GEN_RE);
  assert.doesNotMatch("0A1B2C3D", GEN_RE);
  assert.doesNotMatch("0a1b2c3", GEN_RE);
  assert.doesNotMatch("0a1b2c3d4", GEN_RE);
});

test("line separators all become one LF (paste mode keeps it, raw mode makes it a space)", () => {
  for (const raw of ["a\r\nb", "a\rb", "a\u2028b", "a\u2029b", "a\r\n\r\nb"]) {
    assert.deepEqual(normalizePrompt(raw, true), { ok: true, text: raw.replace(/\r\n|[\r\u2028\u2029]/g, "\n") }, JSON.stringify(raw));
  }
  assert.deepEqual(normalizePrompt("a\r\nb"), { ok: true, text: "a b" });
  assert.deepEqual(normalizePrompt("a\rb"), { ok: true, text: "a b" });
});

test("controls are stripped: NUL, BEL, ESC, DEL, C1; LF and TAB survive", () => {
  assert.deepEqual(normalizePrompt("a\u0000b\u0007c\u001b[201~d", true), { ok: true, text: "abc[201~d" }, "ESC and NUL gone, nothing else invented");
  assert.deepEqual(normalizePrompt("a\u0000b", true), { ok: true, text: "ab" });
  assert.deepEqual(normalizePrompt("a\u007fb", true), { ok: true, text: "ab" }, "DEL");
  assert.deepEqual(normalizePrompt("a\u0080b\u009bc", true), { ok: true, text: "abc" }, "C1 including U+009B");
  assert.deepEqual(normalizePrompt("a\u0085b", true), { ok: true, text: "ab" }, "NEL is C1");
  assert.deepEqual(normalizePrompt("a\tb", true), { ok: true, text: "a\tb" }, "TAB stays in paste mode");
  assert.deepEqual(normalizePrompt("a\nb", true), { ok: true, text: "a\nb" }, "LF stays in paste mode");
});

test("lone surrogates are ill_formed on the raw text; valid pairs are kept and counted as 2", () => {
  assert.deepEqual(normalizePrompt("\ud800"), { ok: false, why: "ill_formed" });
  assert.deepEqual(normalizePrompt("a\udc00b"), { ok: false, why: "ill_formed" });
  assert.deepEqual(normalizePrompt("\udc00\ud800"), { ok: false, why: "ill_formed" }, "reversed pair is ill-formed");
  assert.deepEqual(normalizePrompt("a\ud83d\ude00b", true), { ok: true, text: "a\ud83d\ude00b" });
  assert.equal(promptChars("a\ud83d\ude00b", true), 4, "a + the emoji pair (2 UTF-16 units) + b");
});

test("paste=false: TAB becomes one space and each run of LF becomes one space; ends trimmed", () => {
  assert.deepEqual(normalizePrompt("a\tb"), { ok: true, text: "a b" });
  assert.deepEqual(normalizePrompt("a\n\n\nb"), { ok: true, text: "a b" });
  assert.deepEqual(normalizePrompt("a\t\tb"), { ok: true, text: "a  b" }, "each TAB is one space");
  assert.deepEqual(normalizePrompt("  a\n"), { ok: true, text: "a" });
  assert.deepEqual(normalizePrompt("\n\ta\n"), { ok: true, text: "a" });
});

test("paste=true: LF and TAB are kept, only the ends are trimmed", () => {
  assert.deepEqual(normalizePrompt("  a\nb  ", true), { ok: true, text: "a\nb" });
  assert.deepEqual(normalizePrompt("\ta\t", true), { ok: true, text: "a" });
  assert.deepEqual(normalizePrompt("a\n\nb", true), { ok: true, text: "a\n\nb" });
});

test("empty after normalisation", () => {
  for (const raw of ["", "   ", "\n\t", "\u0001\u0002", "\r\n", "\u0000\u0007"]) {
    assert.deepEqual(normalizePrompt(raw), { ok: false, why: "empty" }, JSON.stringify(raw));
    assert.deepEqual(normalizePrompt(raw, true), { ok: false, why: "empty" }, JSON.stringify(raw));
  }
});

test("the cap is 4000 normalised UTF-16 units", () => {
  assert.deepEqual(normalizePrompt("a".repeat(4000)), { ok: true, text: "a".repeat(4000) });
  assert.deepEqual(normalizePrompt("a".repeat(4001)), { ok: false, why: "too_long" });
  const shrinks = "a".repeat(1999) + "\r\n" + "a".repeat(2000); // 4001 raw chars, the CRLF sits in the middle
  assert.equal(shrinks.length, 4001);
  assert.deepEqual(normalizePrompt(shrinks, true), { ok: true, text: "a".repeat(1999) + "\n" + "a".repeat(2000) }, "CRLF shrink to exactly 4000");
  assert.deepEqual(normalizePrompt(shrinks), { ok: true, text: "a".repeat(1999) + " " + "a".repeat(2000) }, "the same in raw mode");
  assert.deepEqual(normalizePrompt("a".repeat(4002) + "\r\n", true), { ok: false, why: "too_long" });
});

test("bidi and zero-width characters stay", () => {
  assert.deepEqual(normalizePrompt("a\u202eb", true), { ok: true, text: "a\u202eb" });
  assert.deepEqual(normalizePrompt("a\u200bb", true), { ok: true, text: "a\u200bb" });
});

test("promptChars: the normalised length, the pre-cap length when too long, 0 when empty or ill-formed", () => {
  assert.equal(promptChars("a\nb"), 3, "raw mode: LF run becomes one space");
  assert.equal(promptChars("a\nb", true), 3);
  assert.equal(promptChars("a\r\nb"), 3);
  assert.equal(promptChars("  a  "), 1);
  assert.equal(promptChars(""), 0);
  assert.equal(promptChars("   "), 0);
  assert.equal(promptChars("\u0001"), 0);
  assert.equal(promptChars("\ud800"), 0);
  assert.equal(promptChars("a".repeat(5000)), 5000, "the pre-cap length when too_long");
  assert.equal(promptChars("a".repeat(1999) + "\r\n" + "a".repeat(2000)), 4000);
  assert.equal(promptChars("a".repeat(4000)), 4000);
});

test("promptRef: the pane-attributed ref or the bare prompt ref", () => {
  assert.equal(promptRef("webui-test-1", "w1:p1"), "prompt:webui-test-1/w1:p1");
  assert.equal(promptRef("webui-test-1", "x"), "prompt");
  assert.equal(promptRef("../x", "w1:p1"), "prompt");
  assert.equal(promptRef(5, "w1:p1"), "prompt");
  assert.equal(promptRef("webui-test-1", 7), "prompt");
  assert.equal(promptRef(undefined, undefined), "prompt");
});

test("a leading ! is refused as a shell escape; / and inner ! are fine; the counter still counts", () => {
  // owner-approved rule: in pi and claude a leading ! runs a shell command without the model
  assert.deepEqual(normalizePrompt("!ls -la /"), { ok: false, why: "shell" });
  assert.deepEqual(normalizePrompt("!"), { ok: false, why: "shell" });
  assert.deepEqual(normalizePrompt("  !cmd"), { ok: false, why: "shell" }, "leading spaces are trimmed first");
  assert.deepEqual(normalizePrompt("\t\n !cmd"), { ok: false, why: "shell" }, "leading tabs and LFs are trimmed first");
  assert.deepEqual(normalizePrompt(" !cmd", true), { ok: false, why: "shell" }, "paste mode trims too");
  assert.deepEqual(normalizePrompt("/cmd arg"), { ok: true, text: "/cmd arg" }, "a leading / stays allowed");
  assert.deepEqual(normalizePrompt("run !danger now"), { ok: true, text: "run !danger now" }, "an inner ! is fine");
  assert.deepEqual(normalizePrompt("hello!"), { ok: true, text: "hello!" });
  assert.deepEqual(normalizePrompt("a\n!b"), { ok: true, text: "a !b" }, "the LF run becomes a space: the ! is not leading");
  assert.equal(promptChars(" !cmd "), 4, "the counter reports the normalised length even when refused");
  assert.equal(promptChars("!x"), 2);
});

test("promptAllowed: idle/done any agent; working only exact pi; blocked/unknown/undefined and every other agent refused", () => {
  for (const status of ["idle", "done"] as const) {
    for (const agent of ["pi", "claude", undefined, "", "PI", "pi "]) {
      assert.equal(promptAllowed(status, agent), true, `${status}/${String(agent)}`);
    }
  }
  assert.equal(promptAllowed("working", "pi"), true, "working pi is allowed (pi steers after the current step)");
  for (const agent of ["claude", undefined, "", "PI", "pi ", " pi"]) {
    assert.equal(promptAllowed("working", agent), false, `working/${String(agent)}`);
  }
  for (const status of ["blocked", "unknown", undefined] as const) {
    for (const agent of ["pi", "claude", undefined, "", "PI", "pi "]) {
      assert.equal(promptAllowed(status, agent), false, `${String(status)}/${String(agent)}`);
    }
  }
});
