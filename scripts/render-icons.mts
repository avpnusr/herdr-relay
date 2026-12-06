// Renders the PWA PNG icons from the SVGs with chromium (same launch as scripts/shoot-ui.mts). The PNGs are committed.
// Usage: timeout 120 node scripts/render-icons.mts   (no arguments; run after changing icon.svg / icon-maskable.svg)
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { cleanEnv } from "../tests/e2e/harness.ts";

const pub = (f: string) => new URL(`../web/public/${f}`, import.meta.url);
// iOS fills a transparent apple-touch-icon with black, so that one gets the app's background colour
const JOBS: { svg: string; out: string; size: number; background?: string }[] = [
  { svg: "icon.svg", out: "icon-192.png", size: 192 },
  { svg: "icon.svg", out: "icon-512.png", size: 512 },
  { svg: "icon-maskable.svg", out: "icon-maskable-512.png", size: 512 },
  { svg: "icon.svg", out: "apple-touch-icon.png", size: 180, background: "#0f1218" },
];

const browser = await chromium.launch({ env: cleanEnv() });
try {
  for (const j of JOBS) {
    const page = await browser.newPage({ viewport: { width: j.size, height: j.size }, deviceScaleFactor: 1 });
    const svg = readFileSync(pub(j.svg), "utf8");
    // the SVG is inlined as a data URL so the page needs no file:// access
    await page.setContent(`<body style="margin:0"><img width="${j.size}" height="${j.size}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" style="display:block"></body>`);
    await page.evaluate(() => document.querySelector("img")!.decode());
    writeFileSync(pub(j.out), await page.screenshot({ omitBackground: j.background === undefined, ...(j.background ? { style: `body{background:${j.background}}` } : {}) }));
    await page.close();
    console.log(j.out);
  }
} finally {
  await browser.close();
}
