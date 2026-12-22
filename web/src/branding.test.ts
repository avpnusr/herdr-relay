// The display name is "herdr relay" [lc67 T7]: the page title, the PWA manifest name and the login heading. Technical names (the unit, paths, short_name, sw.js) are NOT renamed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("display name: <title>, manifest name and the Login heading say \"herdr relay\"; short_name stays \"herdr\"", () => {
  assert.match(read("../index.html"), /<title>herdr relay<\/title>/);
  const manifest = JSON.parse(read("../public/manifest.webmanifest"));
  assert.equal(manifest.name, "herdr relay");
  assert.equal(manifest.short_name, "herdr");
  assert.match(read("Login.tsx"), /<h1>herdr relay<\/h1>/);
  assert.match(read("Logo.tsx") + read("Sidebar.tsx"), /herdr relay/, "the sidebar brand");
});

test("technical names are untouched: the service worker never mentions the display name", () => {
  assert.doesNotMatch(read("../public/sw.js"), /herdr relay/);
});
