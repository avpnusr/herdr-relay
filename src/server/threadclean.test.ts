// lc74-fx4: invisible characters stripped from conversation text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanText } from "./threadclean.ts";

test("[lc74-fx4] cleanText strips U+2061-U+2064, U+180E, U+115F, U+1160, U+3164 and U+FFA0", () => {
  const chars = ["\u2061", "\u2062", "\u2063", "\u2064", "\u180E", "\u115F", "\u1160", "\u3164", "\uFFA0"];
  for (const c of chars) {
    const code = `U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
    assert.equal(cleanText(`a${c}b`), "ab", code);
  }
  assert.equal(cleanText(`x${chars.join("")}y`), "xy", "all together");
});
