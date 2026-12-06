import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeSgr, capAnsiTail, ANSI_HISTORY_MAX_BYTES } from "./ansisanitize.ts";

const ESC = "\u001b";

test("keeps SGR sequences (colours and attributes) and plain text", () => {
  for (const seq of [`${ESC}[31m`, `${ESC}[0m`, `${ESC}[m`, `${ESC}[1;38;5;208m`, `${ESC}[38;2;1;2;3m`, `${ESC}[38:2::1:2:3m`, `${ESC}[0;1;4;7m`]) {
    assert.equal(sanitizeSgr(`a${seq}b`), `a${seq}b`, JSON.stringify(seq));
  }
  assert.equal(sanitizeSgr("héllo wörld\n\ttab"), "héllo wörld\n\ttab", "text, LF and TAB pass through");
});

test("drops every other escape: OSC 52/8, DCS, other CSI, private modes, bare ESC, C1, C0", () => {
  assert.equal(sanitizeSgr(`a${ESC}]52;c;SGVsbG8=\u0007b`), "ab", "OSC 52 clipboard");
  assert.equal(sanitizeSgr(`a${ESC}]8;;http://evil.example\u001b\\link${ESC}]8;;\u001b\\b`), "alinkb", "OSC 8 hyperlinks (ST-terminated)");
  assert.equal(sanitizeSgr(`a${ESC}]0;window title\u0007b`), "ab", "OSC title (BEL-terminated)");
  assert.equal(sanitizeSgr(`a${ESC}P1;2;3q data\u001b\\b`), "ab", "DCS");
  assert.equal(sanitizeSgr(`a${ESC}_apc\u001b\\b`), "ab", "APC");
  assert.equal(sanitizeSgr(`a${ESC}^pm\u001b\\b`), "ab", "PM");
  assert.equal(sanitizeSgr(`a${ESC}Xsos\u001b\\b`), "ab", "SOS");
  assert.equal(sanitizeSgr(`a${ESC}[2Jb`), "ab", "erase screen");
  assert.equal(sanitizeSgr(`a${ESC}[Hb`), "ab", "cursor home");
  assert.equal(sanitizeSgr(`a${ESC}[?1049hb`), "ab", "private mode (the ? aborts: no SGR)");
  assert.equal(sanitizeSgr(`a${ESC}[10Ab`), "ab", "cursor up");
  assert.equal(sanitizeSgr(`a${ESC}(Bb`), "a(Bb", "a bare ESC before ( B: the ESC drops, ( B is plain text");
  assert.equal(sanitizeSgr(`a${ESC}b`), "ab", "a bare ESC before text");
  assert.equal(sanitizeSgr(`a${ESC}`), "a", "a trailing bare ESC");
  assert.equal(sanitizeSgr("a\u009b31mb"), "a31mb", "C1 CSI (0x9b) is dropped, the digits are plain text");
  assert.equal(sanitizeSgr("a\u0080\u009f b"), "a b", "C1 range dropped");
  assert.equal(sanitizeSgr("a\u0000\u0007\u0008\u000b\u000c\u007fb"), "ab", "NUL, BEL, BS, VT, FF, DEL dropped; LF and TAB stay");
  assert.equal(sanitizeSgr("a\rb"), "ab", "CR dropped");
});

test("unterminated and over-long sequences are dropped whole", () => {
  assert.equal(sanitizeSgr(`a${ESC}]0;never terminated`), "a", "unterminated OSC eats the rest");
  assert.equal(sanitizeSgr(`a${ESC}[31`), "a", "unterminated CSI");
  assert.equal(sanitizeSgr(`a${ESC}[${"9".repeat(9000)}mb`), "ab", "an over-long CSI is one dropped sequence; the rest survives");
  assert.equal(sanitizeSgr(`a${ESC}]${"x".repeat(9000)}\u0007b`), "ab", "an over-long OSC with a terminator is dropped whole; the rest survives");
});

test("parameter bounds: more than 32 params or a param over 8 digits is dropped even with a final m", () => {
  assert.equal(sanitizeSgr(`${ESC}[${"1;".repeat(32)}1m`), `${ESC}[${"1;".repeat(32)}1m`, "32 separators are fine");
  assert.equal(sanitizeSgr(`${ESC}[${"1;".repeat(33)}1m`), "", "33 separators: the whole sequence is dropped, final byte included");
  assert.equal(sanitizeSgr(`${ESC}[12345678m`), `${ESC}[12345678m`, "8 digits are fine");
  assert.equal(sanitizeSgr(`a${ESC}[123456789mb`), "ab", "9 digits: the whole sequence is dropped, final byte included");
  assert.equal(sanitizeSgr(`${ESC}[3;4;1${"2".repeat(9)}m`), "", "one over-long param poisons the whole sequence");
});

test("no escape can be smuggled through by splitting around a dropped sequence", () => {
  // the design's example: a pending CSI aborted by an OSC must not re-form an SGR from the pieces
  const out = sanitizeSgr(`${ESC}[${ESC}]0;x\u000731m`);
  assert.equal(out, "31m", "the fragments become plain text");
  assert.ok(!out.includes(ESC), "no ESC survives");
  // the same with a DCS, an ST terminator and a C1 abort
  for (const middle of [`${ESC}Pq${ESC}\\`, `${ESC}]8;;u${ESC}\\`, "\u009b", `${ESC}[?25h`]) {
    const out2 = sanitizeSgr(`${ESC}[${middle}31m`);
    assert.ok(!out2.includes(ESC), `no ESC survives around ${JSON.stringify(middle)}`);
    assert.equal(out2, "31m", JSON.stringify(middle));
  }
  // an OSC body must not be able to close itself and leave a live escape behind
  const out3 = sanitizeSgr(`${ESC}]0;${ESC}[31m x\u0007`);
  assert.equal(out3, "", "the OSC swallows its payload whole, live escape included: nothing survives to the BEL");
  assert.ok(!out3.includes(ESC));
});

test("the output can never contain anything but text, LF, TAB and well-formed SGR", () => {
  const hostile = [
    "plain", `${ESC}[31m red ${ESC}[0m`, `${ESC}]52;c;secret=BEL`, "\u0000bel\u0007", "\u009b44m",
    `${ESC}[2J`, `${ESC}M`, "tab\there", "line\nbreak", `${ESC}[38;2;255;0;0;1m`,
    `${ESC}P+q5448\u001b\\`, `${ESC}[${ESC}]0;t\u000731m`, `${ESC}[99999999999m`,
  ].join("");
  const out = sanitizeSgr(hostile);
  for (const match of out.matchAll(/\u001b\[[0-9;:]*m/g)) assert.ok(match[0].length <= 200, "no over-long SGR kept");
  // no escape other than SGR survives anywhere
  const escapes = out.split("\u001b").slice(1).map((rest) => "\u001b" + rest.slice(0, rest.indexOf("m") + 1));
  for (const e of escapes) assert.match(e, /^\u001b\[[0-9;:]*m$/, `only SGR survives: ${JSON.stringify(e)}`);
  assert.ok(!/[\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f-\u009f]/.test(out.replace(/\u001b\[[0-9;:]*m/g, "")), "no control chars outside SGR");
});

test("capAnsiTail: 768 KiB tail cut at a line start, truncated flag", () => {
  assert.equal(ANSI_HISTORY_MAX_BYTES, 768 * 1024);
  const line = `${ESC}[31m${"x".repeat(99)}\n`; // 100 bytes + 5 for the SGR
  const small = line.repeat(10);
  assert.deepEqual(capAnsiTail(small), { text: small, truncated: false });
  const big = line.repeat(9000); // ~945 KiB
  const capped = capAnsiTail(big);
  assert.equal(capped.truncated, true);
  assert.ok(capped.text.startsWith(`${ESC}[31m`), "starts at a line start (with its SGR)");
  assert.ok(!capped.text.startsWith("x"), "not cut mid-line");
  assert.ok(Buffer.byteLength(capped.text, "utf8") <= ANSI_HISTORY_MAX_BYTES);
  // no line start after the cut: the byte cut stays on a codepoint boundary
  const noLines = "é".repeat(400 * 1024); // 800 KiB, no LF
  const capped2 = capAnsiTail(noLines);
  assert.equal(capped2.truncated, true);
  assert.ok(capped2.text.length > 0 && !capped2.text.startsWith("\ufffd"), "starts on a codepoint boundary");
});

test("review fix: < = > ? poison the SGR but are consumed as one dropped sequence", () => {
  assert.equal(sanitizeSgr(`a${ESC}[?25mb`), "ab", "no leaked '?25m' text");
  assert.equal(sanitizeSgr(`a${ESC}[>4;2mb`), "ab");
  assert.equal(sanitizeSgr(`a${ESC}[<1;2mb`), "ab");
  assert.equal(sanitizeSgr(`a${ESC}[=3mb`), "ab");
  assert.equal(sanitizeSgr(`a${ESC}[38:2::1:2:3mb`), `a${ESC}[38:2::1:2:3mb`, "digits, ; and : still keep");
});

test("review fix: an over-long CSI keeps the rest of the history (linear scan to the final byte)", () => {
  assert.equal(sanitizeSgr(`a${ESC}[${"9".repeat(10_000)}mb`), "ab", "10k digits: one dropped sequence, 'b' survives");
  assert.equal(sanitizeSgr(`a${ESC}[${"1;".repeat(5000)}m` + "visible"), "avisible");
});

test("review fix: a string sequence drops only to its terminator or the end (no length bound)", () => {
  assert.equal(sanitizeSgr(`a${ESC}]0;HIDDEN\u0007tail`), "atail", "the OSC eats through its later BEL: HIDDEN gone, tail survives");
  assert.equal(sanitizeSgr(`a${ESC}]0;HIDDEN`), "a", "no terminator at all: drop to the end");
});

test("1 MB of hostile input sanitizes in well under a second", () => {
  const chunk = `plain ${ESC}[31mred${ESC}[0m ${ESC}]52;c;secret=\u0007 ${ESC}[?25h ${ESC}Pq data ${ESC}\\ \u009b44m tab\there\n`;
  const big = chunk.repeat(Math.ceil((1024 * 1024) / chunk.length));
  const t0 = performance.now();
  const out = sanitizeSgr(big);
  const ms = performance.now() - t0;
  assert.ok(out.length > 512 * 1024, "most of the text survives");
  assert.ok(ms < 500, `1 MB sanitized in ${ms.toFixed(0)} ms (well under a second)`);
});
