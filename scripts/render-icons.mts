// Renders the app icons from the logo (docs/logo.png, a square picture) with chromium (same launch as scripts/shoot-ui.mts). The PNGs are committed.
// Usage: timeout 120 node scripts/render-icons.mts   (no arguments; run after changing docs/logo.png)
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { cleanEnv } from "../tests/e2e/harness.ts";

const pub = (f: string) => new URL(`../web/public/${f}`, import.meta.url);
const logo = `data:image/png;base64,${readFileSync(new URL("../docs/logo.png", import.meta.url)).toString("base64")}`;
// corner: the radius as a part of the size. scale: the maskable icon may be cut to a circle, so the art is smaller on the logo's own ground.
// apple-touch-icon stays square and opaque: iOS rounds it itself and fills transparency with black.
const JOBS = [
  { out: "icon-192.png", size: 192, corner: 0.19, scale: 1 },
  { out: "icon-512.png", size: 512, corner: 0.19, scale: 1 },
  { out: "icon-maskable-512.png", size: 512, corner: 0, scale: 0.68 },
  { out: "apple-touch-icon.png", size: 180, corner: 0, scale: 1 },
];

const browser = await chromium.launch({ env: cleanEnv() });
try {
  const page = await browser.newPage();
  for (const j of JOBS) {
    const url = await page.evaluate(async ({ src, size, corner, scale }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = c.height = size;
      const g = c.getContext("2d")!;
      g.imageSmoothingQuality = "high";
      g.beginPath();
      g.roundRect(0, 0, size, size, size * corner);
      g.clip();
      g.drawImage(img, 0, 0, 1, 1, 0, 0, size, size); // the ground: the logo's own corner colour
      const art = size * scale;
      g.drawImage(img, (size - art) / 2, (size - art) / 2, art, art);
      return c.toDataURL("image/png");
    }, { src: logo, ...j });
    writeFileSync(pub(j.out), Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
    console.log(j.out);
  }
} finally {
  await browser.close();
}
