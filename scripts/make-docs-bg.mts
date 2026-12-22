// A neutral background picture for the screenshot script (no text, no logo, no third-party picture): a dark 1600x900 gradient scene with a soft ring and a rounded square.
// Usage: node scripts/make-docs-bg.mts /tmp/docs-bg.jpg   then   DOCS_BG_PICTURE=/tmp/docs-bg.jpg node scripts/shoot-docs.mts
import { chromium } from "playwright-core";

const out = process.argv[2] ?? "/tmp/docs-bg.jpg";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.setContent(`<body style="margin:0;width:1600px;height:900px;overflow:hidden;position:relative;background:radial-gradient(ellipse at 20% 15%,#3b2a6b 0,transparent 55%),radial-gradient(ellipse at 85% 90%,#0e5a63 0,transparent 55%),linear-gradient(135deg,#10142a,#1b1030 60%,#0b2230)">
<div style="position:absolute;left:980px;top:110px;width:480px;height:480px;border-radius:50%;border:56px solid rgba(255,190,120,.55);box-shadow:0 0 90px rgba(255,160,90,.5),inset 0 0 70px rgba(255,160,90,.35)"></div>
<div style="position:absolute;left:250px;top:430px;width:360px;height:360px;border-radius:72px;background:linear-gradient(145deg,#6f5cff,#2ad4c4);box-shadow:0 0 110px rgba(90,200,255,.45);transform:rotate(-12deg)"></div></body>`);
await page.screenshot({ path: out, type: "jpeg", quality: 88 });
await browser.close();
console.log(`${out} written`);
