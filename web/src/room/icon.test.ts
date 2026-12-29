import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ICON_PATHS } from "./icons.ts";

// the 13 icons of lc62 keep their exact shapes; lc67 C1-T3 adds the 12 the sidebar and top bar need (names after the mock-up sprite)
const ORIGINAL = {
  session: "M8 7l-5 5l5 5M16 7l5 5l-5 5",
  ideas: "M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z",
  queue: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  timeline: "M3 12h4l3-8l4 16l3-8h4",
  menu: "M4 7h16M4 12h16M4 17h16",
  settings: "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1l2.1-2.1M17 7l2.1-2.1",
  team: "M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.3c2 .6 3.5 2.4 3.5 5.7",
  plus: "M12 5v14M5 12h14",
  terminal: "M4 6l6 6l-6 6M13 18h7",
  chevron: "M6 9l6 6l6-6",
  paperclip: "M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9",
  chat: "M4 5h16v11H9l-5 4z",
  send: "M21 3L10 13.5M21 3l-6.5 18l-4-7.5l-7.5-4z",
};
const ADDED = ["usage", "diagnostics", "activity", "panel", "more", "check", "bolt", "circle", "logout", "search", "chevron-right", "chevron-down", "chevron-left", "close", "copy", "expand", "restore", "bookmark", "sliders", "info", "filter", "camera", "user", "flag", "layers", "bars", "doc", "arrow-right", "home"];

test("the icon set: the 13 old names with their old paths, the 28 new ones, each a non-empty path of drawing commands only", () => {
  assert.deepEqual(Object.keys(ICON_PATHS).sort(), [...Object.keys(ORIGINAL), ...ADDED].sort());
  for (const [n, d] of Object.entries(ORIGINAL)) assert.equal(ICON_PATHS[n as keyof typeof ICON_PATHS], d, `${n} is unchanged`);
  for (const [n, d] of Object.entries(ICON_PATHS)) {
    assert.ok(d.length > 4, n);
    assert.match(d, /^[MLHVCSQTAZmlhvcsqtaz0-9 .,-]+$/, n);
    assert.match(d, /^M/, `${n} starts with a move`);
  }
});
test("the icon set: no name is written twice and no two names draw the same shape (chevron-down is the old chevron under its sidebar name)", () => {
  const src = readFileSync(new URL("./icons.ts", import.meta.url), "utf8");
  const keys = [...src.matchAll(/^\s+("?[a-z-]+"?): "/gm)].map((m) => m[1].replaceAll('"', ""));
  assert.equal(keys.length, 42);
  assert.equal(new Set(keys).size, keys.length, "no duplicate name");
  const shapes = Object.entries(ICON_PATHS).filter(([n]) => n !== "chevron-down").map(([, d]) => d);
  assert.equal(new Set(shapes).size, shapes.length, "no duplicate shape");
  assert.equal(ICON_PATHS["chevron-down"], ICON_PATHS.chevron);
  assert.equal(ICON_PATHS["chevron-left"], "M15 18l-6-6l6-6", "the mirror of chevron-right, same 24px grid");
});
test("source: Icon.tsx is an aria-hidden stroke svg with no style attribute, no innerHTML, no title", () => {
  const src = readFileSync(new URL("./Icon.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\sstyle=|innerHTML|<title/);
  assert.match(src, /aria-hidden="true"/);
  assert.match(src, /focusable="false"/);
  assert.match(src, /viewBox="0 0 24 24"/);
  assert.match(src, /stroke="currentColor"/);
  assert.match(src, /fill="none"/);
});
