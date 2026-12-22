import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PALETTES, PALETTE_IDS } from "../shared/settings.ts";
import { renderIndex } from "./indexpage.ts";

// The real built page's shape (the server renders the built dist/index.html; this is the source of that shape).
const realShape = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");

test("the real web/index.html shape renders: one meta for light/dark/contrast, TWO media metas for auto", () => {
  for (const id of PALETTE_IDS) {
    const out = renderIndex(realShape, id);
    assert.ok(out, `renders for ${id}`);
    assert.match(out, new RegExp(`<html[^>]*data-palette="${id}"`), `${id} attribute on the html tag`);
    assert.ok(!out.includes(`data-palette="${id}" data-palette`), "never two attributes");
    if (id === "auto") {
      assert.equal((out.match(/<meta name="theme-color"/g) ?? []).length, 2, "two theme-color metas for auto");
      assert.ok(out.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBar}" media="(prefers-color-scheme: light)">`), "auto light meta");
      assert.ok(out.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBarDark}" media="(prefers-color-scheme: dark)">`), "auto dark meta");
      assert.match(out, /content="[^"]+" media="\(prefers-color-scheme: light\)">\n\s*<meta name="theme-color" content="[^"]+" media="\(prefers-color-scheme: dark\)">/, "light meta then dark meta");
      assert.ok(!out.includes('<meta name="theme-color" content="' + PALETTES.auto.statusBar + '">'), "no bare meta for auto");
    } else {
      assert.equal((out.match(/<meta name="theme-color"/g) ?? []).length, 1, `one theme-color meta for ${id}`);
      assert.ok(out.includes(`<meta name="theme-color" content="${PALETTES[id].statusBar}">`), `${id} status-bar color`);
      assert.ok(!out.includes("prefers-color-scheme"), `no media meta for ${id}`);
    }
  }
});

test("[lc63] re-rendering an auto page to dark and dark back to auto never doubles the metas", () => {
  const auto = renderIndex(realShape, "auto")!;
  assert.equal((auto.match(/<meta name="theme-color"/g) ?? []).length, 2);
  const toDark = renderIndex(auto, "dark")!;
  assert.equal((toDark.match(/<meta name="theme-color"/g) ?? []).length, 1);
  assert.ok(toDark.includes(`<meta name="theme-color" content="${PALETTES.dark.statusBar}">`));
  assert.ok(!toDark.includes("prefers-color-scheme"));
  const backAuto = renderIndex(toDark, "auto")!;
  assert.equal((backAuto.match(/<meta name="theme-color"/g) ?? []).length, 2);
  assert.ok(backAuto.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBar}" media="(prefers-color-scheme: light)">`));
  assert.ok(backAuto.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBarDark}" media="(prefers-color-scheme: dark)">`));
  assert.equal((backAuto.match(/<html/g) ?? []).length, 1, "one html tag");
  assert.equal((backAuto.match(/data-palette=/g) ?? []).length, 1, "one data-palette");
});

test("an already-attributed page is not double-attributed", () => {
  const attributed = realShape.replace('data-palette="auto"', 'data-palette="stale"'); // the static page already carries the default [lc63 T8]
  const out = renderIndex(attributed, "light")!;
  assert.equal((out.match(/data-palette=/g) ?? []).length, 1, "exactly one data-palette");
  assert.match(out, /<html lang="en" data-palette="light"/, "the stale value is replaced");
  assert.ok(!out.includes("stale"));
});

test("no html tag, or no theme-color metas, means undefined (serve unchanged)", () => {
  assert.equal(renderIndex("<!doctype html><title>x</title>", "dark"), undefined, "no <html> tag");
  const noMetas = realShape.replace(/<meta name="theme-color"[^>]*>\s*/g, "");
  assert.equal(renderIndex(noMetas, "dark"), undefined, "no theme-color metas");
  assert.equal(renderIndex("", "dark"), undefined);
});

test("the rest of the page is kept, multi-byte characters included", () => {
  const page = realShape.replace("<title>herdr relay</title>", "<title>herdr — ünïcode ✓</title>");
  const out = renderIndex(page, "contrast")!;
  assert.ok(out.includes("herdr — ünïcode ✓"));
  assert.ok(out.includes('<link rel="manifest" href="./manifest.webmanifest">'));
});

test("a $& / $' / $1 inside the html tag is never expanded", () => {
  const hostile = '<!doctype html>\n<html lang="en $& $\' $1 $` $$">\n<head><meta name="theme-color" content="#0f1218"></head>\n</html>';
  const out = renderIndex(hostile, "light");
  assert.ok(out, "renders");
  assert.match(out, /^<html data-palette="light" lang="en \$& \$' \$1 \$` \$\$">/m, "the tag is kept literally, only the attribute added");
  assert.equal((out.match(/<html/g) ?? []).length, 1, "$& never duplicated the tag");
});

test("the id comes from the enum only: no string from the input ever reaches the output", () => {
  const out = renderIndex(realShape, "contrast")!;
  assert.ok(!out.includes("#0f1218"), "the old static dark meta is replaced");
  assert.ok(!out.includes("#f2f4f8"), "the old static light meta is replaced");
});
