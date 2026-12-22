// lc76-p0 (design D): a hidden page pauses the animations. main.tsx mirrors document.hidden to <html data-hidden>; base.css pauses on it. Source pins: main.tsx cannot run in node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("main.tsx mirrors document.hidden to data-hidden on <html>, now and on every change", () => {
  const main = read("main.tsx");
  assert.match(main, /document\.documentElement\.toggleAttribute\("data-hidden", document\.hidden\)/);
  assert.match(main, /document\.addEventListener\("visibilitychange", (\w+)\);\n\1\(\);/);
});

test("base.css pauses every animation while data-hidden, over the `animation:` shorthand of any later rule", () => {
  assert.match(read("base.css"), /:root\[data-hidden\] \*, :root\[data-hidden\] \*::before, :root\[data-hidden\] \*::after \{ animation-play-state: paused !important; \}/);
});
