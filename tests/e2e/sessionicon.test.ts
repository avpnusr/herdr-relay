// E2E for the session icons [lc126]: the automatic icon top left and in the row, an uploaded own picture, reload,
// "Use automatic icon", Activity keeping the last session's icon, and the phone's More > Sessions list at 375 px.
// Real app, real chromium, throwaway herdr sessions only. Uploads go through the page's own login (the upload budget is per login).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { BrowserContext, Locator, Request } from "playwright-core";
import { cspViolations, login, openPage, startHarness, trackWs, waitUntil, type E2EPage, type Harness } from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];

before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const DESKTOP = { width: 1100, height: 800 };
const PHONE = { width: 375, height: 800 };

const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
/** An 8-bit RGB PNG with a gradient, so the browser re-encodes a real picture to JPEG. */
function png(w: number, hgt: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(hgt, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(hgt * (1 + w * 3));
  for (let y = 0; y < hgt; y++) {
    const off = y * (1 + w * 3);
    for (let x = 0; x < w; x++) {
      raw[off + 1 + x * 3] = Math.round((x * 255) / w);
      raw[off + 2 + x * 3] = Math.round((y * 255) / hgt);
      raw[off + 3 + x * 3] = 180;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PIC = { name: "icon.png", mimeType: "image/png", buffer: png(600, 400) };
const PIC2 = { name: "other-icon.png", mimeType: "image/png", buffer: png(500, 300) };

/** The width and height of the first SOF of a JPEG. */
function jpegSize(b: Buffer): { w: number; h: number } | undefined {
  let i = 2;
  while (i < b.length - 9) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1]!;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    if (m === 0xda) return undefined;
    i += 2 + b.readUInt16BE(i + 2);
  }
  return undefined;
}

/** A page with its own login (its own upload budget), so the uploads of this file do not share one limiter bucket. */
async function openOwn(): Promise<E2EPage & { log: ReturnType<typeof trackWs> }> {
  const p = await openPage(h, false, DESKTOP);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  const log = trackWs(p.page); // before the login/navigation opens the page's websocket
  await login(h, p.page);
  await p.page.getByTestId("shell").waitFor({ timeout: 20_000 });
  return { ...p, log };
}

const rowOf = (page: E2EPage["page"], name: string) => page.locator(`[data-testid="session-row"][data-session="${name}"]`);
const brandIcon = (page: E2EPage["page"]) => page.locator('[data-testid="sidebar"] .side-brand [data-testid="session-icon"]');
const rowIcon = (page: E2EPage["page"], name: string) => rowOf(page, name).getByTestId("session-icon");

async function waitIcon(loc: Locator, kind: "auto" | "picture", where: string): Promise<void> {
  await loc.waitFor({ state: "visible", timeout: 20_000 });
  await waitUntil(`${where}: the session icon to be ${kind}`, async () => (await loc.getAttribute("data-kind")) === kind, 20_000);
}
async function waitPictureLoaded(loc: Locator, where: string): Promise<void> {
  await waitUntil(`${where}: the 128 px picture to load`, () => loc.evaluate((el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth === 128 && el.naturalHeight === 128), 20_000);
}
async function openIconDialog(page: E2EPage["page"], name: string): Promise<void> {
  await page.getByRole("button", { name: `Menu of ${name}` }).click();
  const item = page.getByTestId("session-icon-change");
  await item.waitFor({ state: "visible" });
  await item.click();
  await page.getByTestId("session-icon-dialog").waitFor({ state: "visible" });
}
async function saveIcon(page: E2EPage["page"], file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  await page.getByTestId("session-icon-file").setInputFiles(file);
  await page.getByTestId("owner-crop").waitFor({ state: "visible", timeout: 20_000 });
  await page.getByTestId("owner-crop-save").click();
  await page.getByTestId("session-icon-dialog").waitFor({ state: "detached", timeout: 20_000 });
}

test("session icons (a): the automatic icon top left and in the row; an uploaded picture shows in both, survives a reload, and 'Use automatic icon' restores the automatic one", async () => {
  const t = h.session;
  const p = await openOwn();
  const page = p.page;
  await h.openWorkspace(page, t);
  await rowOf(page, t.name).waitFor({ state: "visible", timeout: 20_000 });

  const brand0 = brandIcon(page);
  const row0 = rowIcon(page, t.name);
  await waitIcon(brand0, "auto", "top left before upload");
  await waitIcon(row0, "auto", "row before upload");
  const colour0 = await brand0.getAttribute("data-colour");
  assert.equal((await brand0.innerText()).trim(), "WT", "the top-left automatic icon carries the first letters of the throwaway name");
  assert.equal((await row0.innerText()).trim(), "WT", "the row automatic icon carries the same letters");
  assert.equal(await row0.getAttribute("data-colour"), colour0, "the row icon has the same colour as the top-left icon");

  // No picture yet: the dialog offers no "Use automatic icon".
  await openIconDialog(page, t.name);
  assert.equal(await page.getByTestId("session-icon-remove").count(), 0, "no 'Use automatic icon' before a picture is set");
  await saveIcon(page, PIC);

  await waitIcon(brandIcon(page), "picture", "top left after upload");
  await waitIcon(rowIcon(page, t.name), "picture", "row after upload");
  const src = await brandIcon(page).getAttribute("src");
  assert.match(src ?? "", /^\/api\/bg\?v=[0-9a-f]{16}$/, "the top-left icon points at the uploaded picture");
  assert.equal(await rowIcon(page, t.name).getAttribute("src"), src, "the row shows the same uploaded picture");
  await waitPictureLoaded(brandIcon(page), "top left after upload");
  await waitPictureLoaded(rowIcon(page, t.name), "row after upload");

  // The stored picture is in the harness HOME, not the real home: a 128 x 128 JPEG of at most 32 KiB.
  const v = /^\/api\/bg\?v=([0-9a-f]{16})$/.exec(src ?? "")?.[1];
  assert.ok(v !== undefined);
  const file = join(h.home, ".local", "share", "herdr-webui", "backgrounds", `${v}.jpg`);
  assert.equal(existsSync(file), true, "the uploaded icon is in the harness home's picture store");
  const bytes = readFileSync(file);
  assert.ok(bytes.length <= 32 * 1024, `the stored icon is ${bytes.length} bytes, over the 32 KiB limit`);
  assert.deepEqual(jpegSize(bytes), { w: 128, h: 128 }, "the stored icon is a 128 x 128 JPEG");
  assert.deepEqual(await cspViolations(page), [], "the session icon raised a CSP violation");
  assert.deepEqual(p.problems, { console: [], pageErrors: [], csp: [] });

  // A reload keeps the picture in both places.
  await page.reload();
  await rowOf(page, t.name).waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "picture", "top left after reload");
  await waitIcon(rowIcon(page, t.name), "picture", "row after reload");
  assert.equal(await brandIcon(page).getAttribute("src"), src, "the top-left picture survived the reload");
  assert.equal(await rowIcon(page, t.name).getAttribute("src"), src, "the row picture survived the reload");

  // "Use automatic icon" removes the picture and brings the automatic icon back in both places.
  await openIconDialog(page, t.name);
  await page.getByTestId("session-icon-remove").waitFor({ state: "visible" });
  await page.getByTestId("session-icon-remove").click();
  await page.getByTestId("session-icon-dialog").waitFor({ state: "detached", timeout: 20_000 });
  await waitIcon(brandIcon(page), "auto", "top left after Use automatic icon");
  await waitIcon(rowIcon(page, t.name), "auto", "row after Use automatic icon");
  assert.equal((await brandIcon(page).innerText()).trim(), "WT", "the top-left automatic icon is back");
  assert.equal(await brandIcon(page).getAttribute("data-colour"), colour0, "the top-left automatic colour is the same as before");
  assert.equal((await rowIcon(page, t.name).innerText()).trim(), "WT", "the row automatic icon is back");
  assert.equal(await rowIcon(page, t.name).getAttribute("data-colour"), colour0, "the row automatic colour is the same as before");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation after removing the icon");
  assert.deepEqual(p.problems, { console: [], pageErrors: [], csp: [] });
});

test("session icons (b): Activity keeps the last session's icon", async () => {
  const first = h.session;
  const second = await h.newSession();
  const p = await openOwn();
  const page = p.page;
  await h.openWorkspace(page, first);
  await rowOf(page, second.name).waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "auto", "top left with the first session selected");
  assert.equal((await brandIcon(page).innerText()).trim(), "WT");

  // Give the second session its own picture while the first is still selected.
  await openIconDialog(page, second.name);
  await saveIcon(page, PIC2);
  await waitIcon(rowIcon(page, second.name), "picture", "second row after upload");
  const secondSrc = await rowIcon(page, second.name).getAttribute("src");
  assert.match(secondSrc ?? "", /^\/api\/bg\?v=[0-9a-f]{16}$/);
  await waitIcon(brandIcon(page), "auto", "top left while the first is still selected");
  assert.equal((await brandIcon(page).innerText()).trim(), "WT", "editing the second session's icon did not change the selected first session's brand icon");

  // Select the second session, then open Activity: the brand icon stays the second session's picture.
  await rowOf(page, second.name).click();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "picture", "top left after selecting the second session");
  assert.equal(await brandIcon(page).getAttribute("src"), secondSrc);
  await page.getByTestId("timeline-open").click();
  await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "picture", "top left on Activity after the second session");
  assert.equal(await brandIcon(page).getAttribute("src"), secondSrc, "Activity keeps the last session's (second) picture");

  // Select the first session, then open Activity again: the brand icon is the first session's automatic icon, not the picture.
  await rowOf(page, first.name).click();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "auto", "top left after selecting the first session");
  assert.equal((await brandIcon(page).innerText()).trim(), "WT");
  await page.getByTestId("timeline-open").click();
  await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "auto", "top left on Activity after the first session");
  assert.equal((await brandIcon(page).innerText()).trim(), "WT", "Activity keeps the last session's (first) automatic icon");
  assert.deepEqual(await cspViolations(page), [], "no CSP violation on Activity");
  assert.deepEqual(p.problems, { console: [], pageErrors: [], csp: [] });
});

test("session icons (c): at 375 px More > Sessions shows the icons", async () => {
  const first = h.session;
  const second = await h.newSession();
  const p = await openPage(h, true, PHONE);
  contexts.push(p.context);
  const page = p.page;
  page.setDefaultTimeout(20_000);
  await page.goto(`${h.url}/#/s/${encodeURIComponent(first.name)}/room`);
  const menu = page.getByTestId("drawer-toggle");
  await menu.waitFor({ state: "visible", timeout: 20_000 });
  await menu.click();
  const sheet = page.getByTestId("more-sheet");
  await sheet.waitFor({ state: "visible", timeout: 15_000 });
  await page.getByTestId("more-sessions").click();
  await waitUntil("both sessions in More > Sessions at 375 px", async () => {
    const names = await sheet.locator('[data-testid="session-row"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.session));
    return names.includes(first.name) && names.includes(second.name);
  }, 20_000);
  for (const name of [first.name, second.name]) {
    const icon = sheet.locator(`[data-testid="session-row"][data-session="${name}"] [data-testid="session-icon"]`);
    await waitIcon(icon, "auto", `More > Sessions row of ${name}`);
    assert.equal((await icon.innerText()).trim(), "WT", "the phone's session row shows the automatic icon");
    const box = await icon.boundingBox();
    assert.ok(box !== null && box.width > 0 && box.height > 0, "the phone's session icon has a visible box");
  }
  assert.deepEqual(await cspViolations(page), [], "no CSP violation in the phone sheet");
  assert.deepEqual(p.problems, { console: [], pageErrors: [], csp: [] });
});

test("session icons (d): closing the dialog during an upload keeps the automatic icon", async () => {
  const t = h.session;
  const p = await openOwn();
  const page = p.page;
  await h.openWorkspace(page, t);
  await rowOf(page, t.name).waitFor({ state: "visible", timeout: 20_000 });
  await waitIcon(brandIcon(page), "auto", "top left before the held upload");
  await waitIcon(rowIcon(page, t.name), "auto", "row before the held upload");

  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let uploadSeen = false;
  let settle: "aborted" | "finished" | undefined;
  const isUpload = (r: Request): boolean => r.method() === "PUT" && r.url().endsWith("/api/background");
  const onFinished = (r: Request): void => { if (isUpload(r)) settle ??= "finished"; };
  const onFailed = (r: Request): void => { if (isUpload(r)) settle ??= "aborted"; };
  page.on("requestfinished", onFinished);
  page.on("requestfailed", onFailed);

  await page.route("**/api/background", async (route) => {
    if (route.request().method() !== "PUT") { await route.continue(); return; }
    uploadSeen = true;
    await held;
    await route.continue().catch(() => { /* the page aborted the upload while it was held */ });
  });
  const puts = (): number => p.log.sent.filter((m) => m.t === "settings.put" && m.key === "sessionIcons").length;

  try {
    await openIconDialog(page, t.name);
    await page.getByTestId("session-icon-file").setInputFiles(PIC);
    await page.getByTestId("owner-crop").waitFor({ state: "visible" });
    await page.getByTestId("owner-crop-save").click();
    await waitUntil("the upload request to start", () => uploadSeen, 20_000);
    assert.match(await page.getByTestId("session-icon-status").innerText(), /Uploading/, "the dialog says it is uploading");
    await page.getByTestId("session-icon-close").click();
    await page.getByTestId("session-icon-dialog").waitFor({ state: "detached", timeout: 20_000 });
    release();
    await waitUntil("the held upload to settle", () => settle !== undefined, 20_000);
    if (settle === "finished") await waitUntil("the un-aborted upload to save the icon", () => puts() > 0, 20_000);
    assert.equal(puts(), 0, "closing the dialog during an upload must not save the icon");
    await waitIcon(brandIcon(page), "auto", "top left after closing during upload");
    await waitIcon(rowIcon(page, t.name), "auto", "row after closing during upload");
    await page.reload();
    await rowOf(page, t.name).waitFor({ state: "visible", timeout: 20_000 });
    await waitIcon(brandIcon(page), "auto", "top left after reload");
    await waitIcon(rowIcon(page, t.name), "auto", "row after reload");
  } finally {
    release();
    await page.unroute("**/api/background");
    page.off("requestfinished", onFinished);
    page.off("requestfailed", onFailed);
  }
  assert.deepEqual(await cspViolations(page), [], "no CSP violation after aborted upload");
  assert.deepEqual(p.problems, { console: [], pageErrors: [], csp: [] });
});
