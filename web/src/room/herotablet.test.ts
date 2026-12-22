// The hero beside the 16.75rem sidebar at 720-899px [lc63 T1b]: the 240px art left a ~170px text column ("approva|l"), so the art shrinks there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { roomCssSource } from "../csssource.ts";

test("hero: a tablet width (720-899px) shrinks the art and the headline so words are not broken", () => {
  const css = roomCssSource();
  const m = /@media \(min-width: 720px\) and \(max-width: 899px\) \{([^}]*\{[^}]*\}\s*)+\}/.exec(css);
  assert.ok(m, "a 720-899 block exists");
  assert.match(m[0], /\.r-hero \{[^}]*grid-template-columns: 120px minmax\(0, 1fr\)/);
  assert.match(m[0], /\.r-hero-art \.r-av \{[^}]*width: 112px; height: 112px/);
  assert.match(m[0], /\.r-hero h2 \{[^}]*font-size: 1\.5rem/);
});
