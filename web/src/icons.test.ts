// PWA icons: the manifest, the committed PNGs (scripts/render-icons.mts) and the apple-touch-icon link must agree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { CSP } from "../../src/server/http-fixture.ts";

const pub = (f: string) => new URL(`../public/${f}`, import.meta.url);
const manifest = JSON.parse(readFileSync(pub("manifest.webmanifest"), "utf8"));
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from the IHDR chunk, after checking the PNG signature. */
function pngSize(file: string): [number, number] {
  const b = readFileSync(pub(file));
  assert.ok(b.subarray(0, 8).equals(SIGNATURE), `${file} is a PNG`);
  assert.equal(b.subarray(12, 16).toString("latin1"), "IHDR", `${file} starts with IHDR`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test("every manifest icon exists in web/public", () => {
  for (const i of manifest.icons) assert.ok(existsSync(pub(i.src.replace(/^\.\//, ""))), i.src);
});

test("manifest PNG entries: size matches the file, any/any/maskable", () => {
  const png = manifest.icons.filter((i: { type: string }) => i.type === "image/png");
  assert.deepEqual(png.map((i: { src: string; sizes: string; purpose: string }) => [i.src, i.sizes, i.purpose]), [
    ["./icon-192.png", "192x192", "any"],
    ["./icon-512.png", "512x512", "any"],
    ["./icon-maskable-512.png", "512x512", "maskable"],
  ]);
  for (const i of png) {
    const [w, h] = i.sizes.split("x").map(Number);
    assert.deepEqual(pngSize(i.src.replace(/^\.\//, "")), [w, h], i.src);
  }
});

test("the two SVG entries stay, exactly one maskable PNG", () => {
  const svg = manifest.icons.filter((i: { type: string }) => i.type === "image/svg+xml").map((i: { src: string }) => i.src);
  assert.deepEqual(svg, ["./icon.svg", "./icon-maskable.svg"]);
  assert.equal(manifest.icons.filter((i: { type: string; purpose: string }) => i.type === "image/png" && i.purpose === "maskable").length, 1);
});

test("apple-touch-icon is 180x180 and linked from index.html", () => {
  assert.deepEqual(pngSize("apple-touch-icon.png"), [180, 180]);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.includes('<link rel="apple-touch-icon" href="./apple-touch-icon.png">'));
});

test("manifest id is './', start_url and scope unchanged", () => {
  assert.equal(manifest.id, "./");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
});

test("CSP still allows 'self' images (no change needed for the PNGs)", () => {
  assert.ok(readFileSync(new URL("../../src/server/httpcommon.ts", import.meta.url), "utf8").includes(CSP));
  assert.ok(CSP.includes("img-src 'self' data:"));
});
