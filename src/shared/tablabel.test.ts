import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TAB_LABEL_MAX,
  TAB_LABEL_RAW_MAX,
  RENAME_NEEDS_FROM,
  normalizeTabLabel,
  labelChars,
  foldLabel,
  tabRef,
} from "./tablabel.ts";

test("constants equal the spike Decision", () => {
  // Spike D2: herdr has NO label limit and accepts empty/whitespace/any characters unchanged -> our normaliser is the only defence.
  assert.equal(TAB_LABEL_MAX, 40);
  assert.equal(TAB_LABEL_RAW_MAX, 200);
  // Spike D3: tab ids are not reused within one herdr server (16 create+close cycles, all distinct).
  assert.equal(RENAME_NEEDS_FROM, false);
});

test("whitespace runs collapse to one space, ends trimmed", () => {
  assert.deepEqual(normalizeTabLabel("build"), { ok: true, label: "build" });
  assert.deepEqual(normalizeTabLabel("  a   b\t\nc "), { ok: true, label: "a b c" });
  for (const [ws, why] of [["\u2028", "U+2028"], ["\u2029", "U+2029"], ["\u00a0", "NBSP"], ["\u3000", "ideographic space"]] as const) {
    assert.deepEqual(normalizeTabLabel(`a${ws}b`), { ok: true, label: "a b" }, why);
  }
  assert.deepEqual(normalizeTabLabel("a\u0009b"), { ok: true, label: "a b" }, "TAB");
});

test("invisible characters are removed: zero-width, bidi, soft hyphen, C1, tags, private use, ESC", () => {
  assert.deepEqual(normalizeTabLabel("a\u200bb"), { ok: true, label: "ab" }, "zero-width space");
  assert.deepEqual(normalizeTabLabel("a \u200b b"), { ok: true, label: "a b" }, "a zero-width between two spaces collapses again");
  assert.deepEqual(normalizeTabLabel("\u001b[31mx"), { ok: true, label: "[31mx" }, "ESC gone, nothing else invented");
  for (const [ch, why] of [["\u202e", "bidi override"], ["\u00ad", "soft hyphen"], ["\u0085", "NEL C1"], ["\u009b", "CSI C1"], ["\u{E0041}", "tag character"], ["\ue000", "private use"], ["\u0001", "C0"]] as const) {
    assert.deepEqual(normalizeTabLabel(`a${ch}b`), { ok: true, label: "ab" }, why);
  }
  assert.deepEqual(normalizeTabLabel("a\u0007b"), { ok: true, label: "ab" }, "BEL");
});

test("lone surrogates are ill_formed on the raw text; an emoji counts as one code point", () => {
  assert.deepEqual(normalizeTabLabel("\ud800"), { ok: false, why: "ill_formed" });
  assert.deepEqual(normalizeTabLabel("a\udc00b"), { ok: false, why: "ill_formed" });
  assert.deepEqual(normalizeTabLabel("a\ud83d\ude00b"), { ok: true, label: "a\ud83d\ude00b" }, "a valid pair is kept");
  assert.deepEqual(normalizeTabLabel("\ud83d\ude00".repeat(40)), { ok: true, label: "\ud83d\ude00".repeat(40) }, "40 emoji");
  assert.deepEqual(normalizeTabLabel("\ud83d\ude00".repeat(41)), { ok: false, why: "too_long" }, "41 emoji");
  assert.equal(labelChars("\ud83d\ude00".repeat(5)), 5, "code points, not UTF-16 units");
});

test("empty after normalisation", () => {
  for (const raw of ["", "   ", "\u200b", "\u0001", " \u00a0\u2028 "]) {
    assert.deepEqual(normalizeTabLabel(raw), { ok: false, why: "empty" }, JSON.stringify(raw));
    assert.equal(labelChars(raw), 0, JSON.stringify(raw));
  }
});

test("the cap is 40 code points", () => {
  assert.deepEqual(normalizeTabLabel("a".repeat(40)), { ok: true, label: "a".repeat(40) });
  assert.deepEqual(normalizeTabLabel("a".repeat(41)), { ok: false, why: "too_long" });
  assert.deepEqual(normalizeTabLabel("  " + "a".repeat(40)), { ok: true, label: "a".repeat(40) }, "41+ chars that shrink to 40 after collapsing");
  assert.deepEqual(normalizeTabLabel("a".repeat(38) + "  " + "a"), { ok: true, label: "a".repeat(38) + " a" }, "a collapsed inner run shrinks to 40");
  assert.equal(labelChars("a".repeat(50)), 50, "the pre-cap count when too_long");
  assert.equal(labelChars("a b c"), 5);
});

test("foldLabel: whitespace runs to one space, trimmed, lowercased", () => {
  assert.equal(foldLabel("  Build  Tab "), "build tab");
  assert.equal(foldLabel("A\u00a0B"), "a b");
  assert.equal(foldLabel(""), "");
});

test("tabRef: the tab-attributed ref or the bare tab ref", () => {
  assert.equal(tabRef("webui-test-1", "w1:t1"), "tab:webui-test-1/w1:t1");
  assert.equal(tabRef("webui-test-1", "w1:p1"), "tab", "a pane id is not a tab id");
  assert.equal(tabRef("../x", "w1:t1"), "tab");
  assert.equal(tabRef(5, "w1:t1"), "tab");
  assert.equal(tabRef("webui-test-1", 7), "tab");
});

test("review fix: variation selectors, CGJ, Hangul fillers, unassigned and braille blank are removed too", () => {
  for (const ch of ["\ufe0f", "\u{E0100}", "\u034f", "\u115f", "\u1160", "\u3164", "\uffa0", "\u{E0000}", "\u{E0002}", "\u2800"]) {
    assert.deepEqual(normalizeTabLabel(`a${ch}b`), { ok: true, label: "ab" }, JSON.stringify(`a${ch}b`));
  }
  assert.deepEqual(normalizeTabLabel("\u3164\ufe0f\u2800"), { ok: false, why: "empty" }, "a label made only of them");
  assert.deepEqual(normalizeTabLabel(`lead\u3164`), { ok: true, label: "lead" }, "the filler is gone");
  assert.equal(labelChars(`lead\u3164`), 4);
  // a 200-char hostile battery is still fast
  const hostile = ("a\u3164b\ufe0fc\u{E0100}d\u2800e\u034f " + "\u{E0100}".repeat(30)).repeat(5);
  const t0 = performance.now();
  const out = normalizeTabLabel(hostile);
  assert.ok(performance.now() - t0 < 50, "fast");
  assert.ok(out.ok && out.label.length > 0);
});
