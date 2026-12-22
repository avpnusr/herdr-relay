// The static web/index.html is what a page shows before the server renders the saved palette (and what a server that cannot render serves): it must already be the DEFAULT palette, exactly as renderIndex writes it [lc63 T8 P2-3].
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderIndex } from "../../src/server/indexpage.ts";
import { DEFAULT_SETTINGS, PALETTES } from "../../src/shared/settings.ts";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("web/index.html is a fixed point of renderIndex(default palette): data-palette on <html>, light meta first, dark meta second", () => {
  assert.equal(DEFAULT_SETTINGS.palette, "auto");
  assert.equal(renderIndex(html, DEFAULT_SETTINGS.palette), html);
  assert.match(html, /<html lang="en" data-palette="auto">/);
  assert.ok(html.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBar}" media="(prefers-color-scheme: light)">`));
  assert.ok(html.includes(`<meta name="theme-color" content="${PALETTES.auto.statusBarDark}" media="(prefers-color-scheme: dark)">`));
  assert.ok(!html.includes("#f2f4f8"), "the old light status-bar colour is gone");
});
