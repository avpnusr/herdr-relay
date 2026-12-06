import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PALETTES, PALETTE_IDS } from "../shared/settings.ts";
import { renderIndex } from "./indexpage.ts";

// The real built page's shape (the server renders the built dist/index.html; this is the source of that shape).
const realShape = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");

test("the real web/index.html shape renders for every palette: attribute + exactly one theme-color meta", () => {
  for (const id of PALETTE_IDS) {
    const out = renderIndex(realShape, id);
    assert.ok(out, `renders for ${id}`);
    assert.match(out, new RegExp(`<html[^>]*data-palette="${id}"`), `${id} attribute on the html tag`);
    assert.equal((out.match(/<meta name="theme-color"/g) ?? []).length, 1, `one theme-color meta for ${id}`);
    assert.match(out, new RegExp(`<meta name="theme-color" content="${PALETTES[id].statusBar}">`), `${id} status-bar color`);
    assert.ok(!out.includes("prefers-color-scheme"), `the media-query metas are gone for ${id}`);
    assert.ok(!out.includes('data-palette="teal" data-palette'), "never two attributes");
  }
});

test("an already-attributed page is not double-attributed", () => {
  const attributed = realShape.replace("<html ", `<html data-palette="stale" `);
  const out = renderIndex(attributed, "graphite")!;
  assert.equal((out.match(/data-palette=/g) ?? []).length, 1, "exactly one data-palette");
  assert.match(out, /<html data-palette="graphite"/, "the stale value is replaced");
  assert.ok(!out.includes("stale"));
});

test("no html tag, or no theme-color metas, means undefined (serve unchanged)", () => {
  assert.equal(renderIndex("<!doctype html><title>x</title>", "teal"), undefined, "no <html> tag");
  const noMetas = realShape.replace(/<meta name="theme-color"[^>]*>\s*/g, "");
  assert.equal(renderIndex(noMetas, "teal"), undefined, "no theme-color metas");
  assert.equal(renderIndex("", "teal"), undefined);
});

test("the rest of the page is kept, multi-byte characters included", () => {
  const page = realShape.replace("<title>herdr-webui</title>", "<title>herdr — ünïcode ✓</title>");
  const out = renderIndex(page, "contrast")!;
  assert.ok(out.includes("herdr — ünïcode ✓"));
  assert.ok(out.includes('<link rel="manifest" href="./manifest.webmanifest">'));
});

test("a $& / $' / $1 inside the html tag is never expanded", () => {
  const hostile = '<!doctype html>\n<html lang="en $& $\' $1 $` $$">\n<head><meta name="theme-color" content="#0f1218"></head>\n</html>';
  const out = renderIndex(hostile, "graphite");
  assert.ok(out, "renders");
  assert.match(out, /^<html data-palette="graphite" lang="en \$& \$' \$1 \$` \$\$">/m, "the tag is kept literally, only the attribute added");
  assert.equal((out.match(/<html/g) ?? []).length, 1, "$& never duplicated the tag");
});

test("the id comes from the enum only: no string from the input ever reaches the output", () => {
  const out = renderIndex(realShape, "contrast")!;
  assert.ok(!out.includes("#0f1218"), "the old static dark meta is replaced");
  assert.ok(!out.includes("#f2f4f8"), "the old static light meta is replaced");
});
