// E2E for the terminal backgrounds (spec rev 2, plan Task 8 + amendments A1 + the final review fixes).
//
// Real app, real chromium, throwaway herdr sessions only (the harness). The harness app runs with HOME=<h.home>, so the picture store is
// <h.home>/.local/share/herdr-webui/backgrounds - NEVER the owner's real home. The stored bytes are read from that temp home only.
//
// Rules of this file (amendments A1):
//   * the upload budget is PER LOGIN (2/s, 6/min), so every test that uploads a picture logs in for ITSELF (ownLogin); the pages that only read share the harness login.
//     The login itself is limited to 10 per address and 10 minutes, so the file stays below it.
//   * every page is its own browser CONTEXT, so the per-device switch (localStorage) is per page.
//   * a crafted JPEG comes from src/server/jpegfixture.ts (the same helper the stripper's tests use).
//   * every row that needs a picture sets it up ITSELF (an upload + a settings.put over the websocket), so a single row can be run alone.
//   * the home route is only reachable while the session list is missing (the app redirects "#/" to the first running session), so the "home" row drops the
//     list frame but keeps the settings: the app knows the default and still shows no session and asks for no picture.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright-core";
import type { Backgrounds } from "../../src/shared/background.ts";
import { jpeg } from "../../src/server/jpegfixture.ts";
import {
  anonymousState, cspViolations, guardStreams, noFill, openPage, ptySize, rawClient, sleep, startHarness, tabUrl, trackWs, waitTabKnown, waitUntil,
  type E2EPage, type Harness, type Problems, type WsLog,
} from "./harness.ts";

const DESKTOP = { width: 1100, height: 800 };
type State = Awaited<ReturnType<BrowserContext["storageState"]>>;

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

/** A page in its own context (the harness cookie is shared: its settings budget is shared too). */
async function open(size = DESKTOP): Promise<E2EPage & { log: WsLog }> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return { ...p, log: trackWs(p.page) };
}

/** A login of its own: the upload budget is per login, so a test that uploads needs one. */
async function ownState(): Promise<State> {
  const ctx = await h.browser.newContext({ storageState: anonymousState(h.url) });
  try {
    const res = await ctx.request.post(`${h.url}/api/login`, { data: { token: h.token }, headers: { Origin: h.url, "Content-Type": "application/json" } });
    if (!res.ok()) throw new Error(`api login failed: ${res.status()}`);
    const state = await ctx.storageState();
    // the login context never visited the origin: the origin's localStorage is added by hand (it is empty now, there is no UI preference any more)
    return { ...state, origins: [...state.origins.filter((o) => o.origin !== h.url), ...anonymousState(h.url).origins] };
  } finally {
    await ctx.close();
  }
}

/** A page in its own context with its OWN login (its own upload budget). */
async function ownLogin(size = DESKTOP): Promise<E2EPage & { log: WsLog }> {
  const state = await ownState();
  const context = await h.browser.newContext({ viewport: size, storageState: state });
  contexts.push(context);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await guardStreams(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  return { page, context, problems, blocked: [], log: trackWs(page) };
}

/** A context whose websocket NEVER connects: the app is offline (no session list, no settings). */
async function offline(state?: State, size = DESKTOP): Promise<E2EPage> {
  const context = await h.browser.newContext({ viewport: size, storageState: state ?? await h.storageState() });
  contexts.push(context);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await context.routeWebSocket(/\/ws(\?.*)?$/, (ws) => { ws.close(); }); // never connected to the server
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  return { page, context, problems, blocked: [] };
}

/**
 * A LIVE context whose session list never arrives: the route stays "home" (the app redirects "#/" to the first running session), but every other frame
 * does - the settings included, so the app really knows the default.
 */
async function homeRoute(size = DESKTOP): Promise<E2EPage> {
  const context = await h.browser.newContext({ viewport: size, storageState: await h.storageState() });
  contexts.push(context);
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await context.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    const parse = (p: Buffer | string): { t?: string; session?: string } | undefined => { try { return JSON.parse(String(p)); } catch { return undefined; } };
    server.onMessage((m) => {
      if (parse(m)?.t === "list") return; // the session list never arrives: the route stays home
      ws.send(m);
    });
    ws.onMessage((m) => {
      const o = parse(m);
      if (o?.t === "term.open" && o.session !== undefined && !o.session.startsWith("webui-test-")) return; // never open a stream of a real session
      server.send(m);
    });
    server.onClose((code, reason) => { void ws.close({ code, reason }); });
    ws.onClose((code, reason) => { void server.close({ code, reason }); });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  return { page, context, problems, blocked: [] };
}

// --- a PNG, built here (the browser re-encodes it to JPEG; the server strips it again) ---

const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};

/** An 8-bit RGB PNG of the given size (a gradient, so the JPEG is not flat). */
function png(w: number, hgt: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(hgt, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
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

/** The markers of a JPEG (its segment list), walked without decoding a pixel. */
function markers(b: Buffer): number[] {
  const out: number[] = [];
  let i = 2;
  while (i < b.length - 1) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1]!;
    if (m === 0xd8) { out.push(m); i += 2; continue; }
    if (m === 0xd9) { out.push(m); break; }
    if (m === 0xda) {
      out.push(m);
      i += 2 + b.readUInt16BE(i + 2);
      while (i < b.length - 1) {
        if (b[i] !== 0xff) { i++; continue; }
        const n = b[i + 1]!;
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { i += 2; continue; }
        break;
      }
      continue;
    }
    out.push(m);
    i += 2 + b.readUInt16BE(i + 2);
  }
  return out;
}

/** The size of the first SOF of a JPEG. */
function sofSize(b: Buffer): { w: number; h: number } | undefined {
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

const sha16 = (b: Buffer): string => createHash("sha256").update(b).digest("hex").slice(0, 16);

/** A colour as "r,g,b" (a hex or an rgb() string), so two colours can be compared. */
const rgbOf = (c: string): string | undefined => {
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (hex) {
    const h = hex[1]!.length === 3 ? hex[1]!.split("").map((x) => x + x).join("") : hex[1]!;
    const n = parseInt(h, 16);
    return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
  }
  const nums = c.match(/[\d.]+/g);
  return nums && nums.length >= 3 ? `${Math.round(Number(nums[0]))},${Math.round(Number(nums[1]))},${Math.round(Number(nums[2]))}` : undefined;
};

// --- the app's own words ---

const panel = (page: Page) => page.getByTestId("settings-panel");
const bgStatus = (page: Page) => page.getByTestId("bg-status");

async function openSettings(page: Page): Promise<void> {
  await page.getByTestId("settings-open").click();
  await panel(page).waitFor({ state: "visible" });
  await page.locator('[data-section="background"]').scrollIntoViewIfNeeded();
}
async function closeSettings(page: Page): Promise<void> {
  await page.getByTestId("settings-close").click();
  await panel(page).waitFor({ state: "detached" });
}

/** What `.main` shows: the background kind, the preset, the dimming and the picture URL. */
async function mainState(page: Page): Promise<{ bg: string | null; bgp: string | null; dim: string | null; image: string }> {
  return page.locator(".main").evaluate((el) => ({
    bg: el.getAttribute("data-bg"),
    bgp: el.getAttribute("data-bgp"),
    dim: el.getAttribute("data-dim"),
    image: getComputedStyle(el).getPropertyValue("--bg-image").trim(),
  }));
}

/** The veil of `.main` as the browser resolved it, in percent (the computed string is "color-mix(in srgb, rgb(..) 78%, transparent)"). */
const veilPercent = async (page: Page): Promise<number> => page.locator(".main").evaluate((el) => {
  const m = /(\d+(?:\.\d+)?)%/.exec(getComputedStyle(el).getPropertyValue("--bg-veil"));
  return m === null ? NaN : Number(m[1]);
});

/** The pictures in the harness home's store: file name -> bytes. */
const storedPictures = (): Record<string, Buffer> => {
  const dir = join(h.home, ".local", "share", "herdr-webui", "backgrounds");
  if (!existsSync(dir)) return {};
  const out: Record<string, Buffer> = {};
  for (const n of readdirSync(dir)) if (/^[0-9a-f]{16}\.jpg$/.test(n)) out[n] = readFileSync(join(dir, n));
  return out;
};

// --- the setup every row that needs a picture does for itself ---

/** Uploads a picture (the raw route) with a login of its own and returns its content address. */
let uploadNo = 0;
async function uploadPicture(): Promise<string> {
  const ctx = await h.browser.newContext({ storageState: await ownState() });
  contexts.push(ctx);
  uploadNo++;
  // every upload has its own bytes (and so its own content address): the stripped entropy data differs
  const data = jpeg({ entropy: Buffer.from([uploadNo & 0xff, (uploadNo >> 8) & 0xff, 0x34, 0x12]) });
  const res = await ctx.request.put(`${h.url}/api/background`, {
    headers: { "Content-Type": "image/jpeg", Origin: h.url },
    data,
  });
  assert.equal(res.status(), 200, `the upload failed: ${res.status()} ${await res.text()}`);
  const { v } = (await res.json()) as { v: string };
  assert.match(v, /^[0-9a-f]{16}$/);
  return v;
}

/** Puts the whole `backgrounds` value over the websocket (the setting is per instance, so every browser sees it). */
async function putBackgrounds(value: unknown): Promise<void> {
  const c = await rawClient(h);
  try {
    c.send({ t: "settings.sub" });
    await waitUntil("the settings", () => c.msgs.some((m) => m.t === "settings"), 15_000);
    const before = c.msgs.filter((m) => m.t === "settings").length;
    c.send({ t: "settings.put", key: "backgrounds", value });
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const err = c.msgs.find((m) => m.t === "error");
      if (err !== undefined) throw new Error(`the settings put was refused: ${JSON.stringify(err)}`);
      if (c.msgs.filter((m) => m.t === "settings").length > before) return;
      await sleep(100);
    }
    throw new Error("the settings put was not answered (the server answers an unchanged value without a push)");
  } finally {
    c.close();
  }
}

/** A picture for one session: upload it and make it the session's own choice. */
async function ownPicture(session: string): Promise<string> {
  const v = await uploadPicture();
  await putBackgrounds({ default: { kind: "none" }, sessions: { [session]: { kind: "image", v, dim: "medium" } } });
  return v;
}

/** The server's current `backgrounds` value (read over a websocket). */
async function serverBackgrounds(): Promise<Backgrounds> {
  const c = await rawClient(h);
  try {
    c.send({ t: "settings.sub" });
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const m = c.msgs.find((x) => x.t === "settings");
      if (m !== undefined) return (m.settings as { backgrounds: Backgrounds }).backgrounds;
      await sleep(100);
    }
    throw new Error("the server sent no settings");
  } finally {
    c.close();
  }
}

// --- the tests ---

test("backgrounds (a): a picked PNG becomes a stripped JPEG in the store and shows behind the terminals in two browsers", async () => {
  const t = h.session;
  const a = await ownLogin();
  await a.page.goto(tabUrl(h, t, t.tab));
  await a.page.locator(".main .term-wrap").first().waitFor();
  await openSettings(a.page);
  await a.page.locator('input[type=file]').setInputFiles({ name: "x.png", mimeType: "image/png", buffer: png(2400, 1200) });

  await a.page.locator('.main[data-bg="image"]').waitFor({ timeout: 40_000 });

  // the stored bytes: one file, no APPn, small enough, the size the browser shrank it to
  const files = storedPictures();
  const names = Object.keys(files);
  assert.equal(names.length, 1, `the store holds ${names.length} pictures, not 1`);
  const bytes = files[names[0]!]!;
  const ms = markers(bytes);
  assert.ok(!ms.some((m) => m >= 0xe0 && m <= 0xef), `the stored file still has an APPn marker: ${ms.map((m) => m.toString(16)).join(" ")}`);
  assert.ok(!ms.includes(0xfe), "the stored file still has a COM marker");
  assert.ok(bytes.length <= 400 * 1024, `the stored file is ${bytes.length} bytes, over the 400 KiB the browser allows`);
  assert.deepEqual(sofSize(bytes), { w: 1600, h: 800 }, "the browser did not shrink the picture to 1600x800");

  // the URL on `.main` points at the stored picture
  const state = await mainState(a.page);
  const v = /\/api\/bg\?v=([0-9a-f]{16})/.exec(state.image)?.[1];
  assert.ok(v !== undefined, `--bg-image is "${state.image}", not a url("/api/bg?v=<16 hex>")`);
  assert.equal(names[0], `${v}.jpg`, "the stored file is not the one the page shows");
  assert.equal(sha16(bytes), v, "the v is not the sha256 of the stored bytes");

  // the terminal layers are transparent over the picture
  const termBg = await a.page.locator(".main .term-wrap .xterm").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(termBg, "rgba(0, 0, 0, 0)", "the xterm layer is not transparent over the picture");

  // a SECOND browser (its own context) shows the same picture
  const b = await open();
  await b.page.goto(tabUrl(h, t, t.tab));
  await b.page.locator('.main[data-bg="image"]').waitFor({ timeout: 40_000 });
  assert.deepEqual((await mainState(b.page)).bg, "image");

  // the History overlay stays opaque over the picture (the settings panel makes the shell inert: close it first)
  await closeSettings(a.page);
  await a.page.locator('.main [data-testid="pane-history"]').first().click();
  await a.page.locator('[data-testid="scroll-overlay"]').waitFor({ timeout: 15_000 });
  const overlayBg = await a.page.locator('[data-testid="scroll-overlay"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  const paletteBg = await a.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--term-bg").trim());
  assert.equal(rgbOf(overlayBg), rgbOf(paletteBg), `the History overlay is ${overlayBg}, not the opaque --term-bg (${paletteBg})`);

  assert.deepEqual(await cspViolations(a.page), [], "the picture raised a CSP violation");
  assert.deepEqual(a.problems.pageErrors, []);
});

test("backgrounds (b): a fresh browser opened straight on the session's URL shows the picture (no click, no warm cache)", async () => {
  const t = h.session;
  await ownPicture(t.name); // this row's own picture
  const c = await open();
  await c.page.goto(tabUrl(h, t, t.tab)); // the deep link, cold
  await c.page.locator('.main[data-bg="image"]').waitFor({ timeout: 40_000 });
  assert.equal((await mainState(c.page)).bg, "image");
});

test("backgrounds (c): the device switch turns the picture off on this device only, and survives a reload", async () => {
  const t = h.session;
  await ownPicture(t.name); // this row's own picture
  const a = await open();
  await a.page.goto(tabUrl(h, t, t.tab));
  await a.page.locator('.main[data-bg="image"]').waitFor({ timeout: 40_000 });
  await openSettings(a.page);
  await a.page.locator('[data-testid="bg-switch"], .bg-switch').click();
  await a.page.locator(".main:not([data-bg])").waitFor({ timeout: 20_000 });

  // the terminal is opaque again
  const termBg = await a.page.locator(".main .term-wrap .xterm").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.notEqual(termBg, "rgba(0, 0, 0, 0)", "the terminal layer is still transparent with the device switch off");

  // the switch survives a reload
  await a.page.reload();
  await a.page.locator(".main .term-wrap").first().waitFor();
  await sleep(750);
  assert.equal(await a.page.locator(".main[data-bg]").count(), 0, "the device switch did not survive the reload");

  // another device (its own context, its own localStorage) still shows the picture
  const b = await open();
  await b.page.goto(tabUrl(h, t, t.tab));
  await b.page.locator('.main[data-bg="image"]').waitFor({ timeout: 40_000 });
});

test("backgrounds (d): the fill measurement of a grid is the same with and without a background", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture();
  await waitTabKnown(h, t.name, f.tab);
  const url = noFill(tabUrl(h, t, f.tab)); // fill off: the real pty is not resized, so the measurement is stable

  /** What every cell shows: the terminal box, the scrollbars and the REAL pty size. */
  const measure = async (page: Page): Promise<unknown[]> => {
    const cells = page.locator(".main .cell[data-pane]");
    const n = await cells.count();
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) {
      const c = cells.nth(i);
      const box = await c.evaluate((el) => {
        const wrap = el.querySelector(".term-wrap") as HTMLElement;
        const desk = el.querySelector(".desk") as HTMLElement;
        return {
          pane: el.getAttribute("data-pane"),
          wrap: { w: wrap.clientWidth, h: wrap.clientHeight },
          scroll: { x: desk.scrollWidth > desk.clientWidth + 1, y: desk.scrollHeight > desk.clientHeight + 1 },
        };
      });
      out.push({ ...(box as object), pty: ptySize(t, f.panes[i]!) });
    }
    return out;
  };

  /** The measurement once the layout has stopped moving (two identical readings in a row): a pane that changes its state moves the cell head by a few pixels. */
  const settled = async (page: Page): Promise<unknown[]> => {
    let last = await measure(page);
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      const now = await measure(page);
      if (JSON.stringify(now) === JSON.stringify(last)) return now;
      last = now;
    }
    return last;
  };

  const p = await open();
  await p.page.goto(url);
  await waitUntil("the 4 cells", async () => (await p.page.locator(".main .cell[data-pane]").count()) === 4, 20_000);
  const before = await settled(p.page);
  assert.equal(before.length, 4, "the grid does not show 4 cells");

  // a preset for this session, sent over the websocket: the settings panel would change the layout between the two measurements
  await putBackgrounds({ default: { kind: "none" }, sessions: { [t.name]: { kind: "preset", id: 3, dim: "subtle" } } });
  await p.page.locator('.main[data-bg="preset"]').waitFor({ timeout: 20_000 });

  const after = await settled(p.page);
  assert.deepEqual(after, before, "the background changed the fill measurement");
});

test("backgrounds (e): a session without its own picture shows the default; \"Use default\" gives the session's picture back to the default", async () => {
  const t = h.session;
  const other = await h.newSession();

  // this row's own setup: a picture for t, the default is preset 1
  const v = await uploadPicture();
  await putBackgrounds({ default: { kind: "preset", id: 1, dim: "subtle" }, sessions: { [t.name]: { kind: "image", v, dim: "medium" } } });

  const a = await open();
  await a.page.goto(tabUrl(h, t, t.tab));
  await a.page.locator('.main[data-bg="image"]').waitFor({ timeout: 40_000 });
  await openSettings(a.page);
  await a.page.getByTestId("bg-scope-default").click();
  await a.page.getByTestId("bg-swatch-1").click();

  // the other session has no own entry: it shows the default preset
  const b = await open();
  await b.page.goto(tabUrl(h, other, other.tab));
  await b.page.locator('.main[data-bg="preset"]').waitFor({ timeout: 40_000 });
  const bs = await mainState(b.page);
  assert.equal(bs.bgp, "1", "the other session does not show the default preset 1");

  // "Use default" on the session with its own picture: the picture is gone, the default preset shows
  await a.page.getByTestId("bg-scope-session").click();
  await a.page.getByTestId("bg-kind-inherit").click();
  await a.page.locator('.main[data-bg="preset"]').waitFor({ timeout: 20_000 });
  const as = await mainState(a.page);
  assert.equal(as.bgp, "1", "the session does not fall back to the default preset");
  assert.ok(!as.image.includes("/api/bg"), "a stale picture URL is left on .main");
});

test("backgrounds (f): the three dimming levels give three different veils, in growing order", async () => {
  const t = await h.newSession(); // a session without its own entry: it shows the default
  const p = await open();
  await p.page.goto(tabUrl(h, t, t.tab));
  await p.page.locator(".main .term-wrap").first().waitFor();
  await openSettings(p.page);
  await p.page.getByTestId("bg-scope-default").click();
  await p.page.getByTestId("bg-swatch-2").click();
  await p.page.locator('.main[data-bg="preset"]').waitFor({ timeout: 20_000 });

  const seen: number[] = [];
  for (const dim of ["subtle", "medium", "strong"]) {
    await sleep(700); // the settings budget is 2 writes per second per login: a refused save would revert the choice
    await p.page.getByTestId(`bg-dim-${dim}`).click();
    await waitUntil(`the ${dim} veil`, async () => (await p.page.locator(".main").getAttribute("data-dim")) === dim, 15_000);
    const v = await veilPercent(p.page);
    await sleep(700); // a refused save reverts the value: the veil must still be the one of the clicked level
    assert.equal(await veilPercent(p.page), v, `the ${dim} veil did not stick`);
    seen.push(v);
  }
  assert.ok(seen.every((v) => Number.isFinite(v) && v > 0 && v <= 100), `the veil levels are not percentages: ${seen.join(", ")}`);
  assert.ok(seen[0]! < seen[1]! && seen[1]! < seen[2]!, `the veil levels do not grow: ${seen.join(", ")}`);
});

test("backgrounds (g): the home screen has no session scope and asks for no picture, even with a picture as the default", async () => {
  // the default IS a picture: the app knows it (the settings arrive) and still asks for no picture (no session is selected)
  const v = await uploadPicture();
  await putBackgrounds({ default: { kind: "image", v, dim: "medium" }, sessions: {} });

  const o = await homeRoute();
  const requests: string[] = [];
  o.page.on("request", (r) => requests.push(r.url()));
  await o.page.goto(`${h.url}/#/`);
  await o.page.getByTestId("settings-open").click();
  await panel(o.page).waitFor({ state: "visible" });
  await o.page.locator('[data-section="background"]').scrollIntoViewIfNeeded();

  // the app really knows the default (the "My picture" chip is the current choice of the default scope)
  await waitUntil("the default to arrive", async () =>
    (await o.page.locator('[data-testid="bg-kind-image"]').getAttribute("aria-checked")) === "true", 15_000);
  assert.equal(await o.page.locator('[data-testid="bg-scope-session"]').count(), 0, "the home screen offers a session scope");
  assert.equal(requests.filter((u) => u.includes("/api/bg")).length, 0, "the home screen asked for a picture");
});

test("backgrounds (h): a file the browser cannot read shows the fixed text and saves nothing", async () => {
  const t = h.session;
  const p = await open();
  await p.page.goto(tabUrl(h, t, t.tab));
  await p.page.locator(".main .term-wrap").first().waitFor();
  await openSettings(p.page);
  await p.page.locator('input[type=file]').setInputFiles({ name: "x.heic", mimeType: "image/heic", buffer: Buffer.from("not an image at all") });
  await waitUntil("the error text", async () => (await bgStatus(p.page).innerText()).includes("cannot read"), 20_000);
  assert.match(await bgStatus(p.page).innerText(), /cannot read that picture/i);
  const puts = p.log.sent.filter((m) => m.t === "settings.put" && m.key === "backgrounds");
  assert.equal(puts.length, 0, "a settings.put was sent for a picture that could not be read");
});

test("backgrounds (i): with the socket down the picture is uploaded but the choice is not saved: \"Not connected.\"", async () => {
  const t = h.session;
  const before = Object.keys(storedPictures());
  const o = await offline(await ownState());
  await o.page.goto(tabUrl(h, t, t.tab));
  await o.page.getByTestId("settings-open").click();
  await panel(o.page).waitFor({ state: "visible" });
  await o.page.locator('[data-section="background"]').scrollIntoViewIfNeeded();
  await o.page.locator('input[type=file]').setInputFiles({ name: "x.png", mimeType: "image/png", buffer: png(800, 600) });
  await waitUntil("the status line", async () => (await bgStatus(o.page).innerText()).includes("Not connected."), 30_000);
  assert.match(await bgStatus(o.page).innerText(), /Not connected\./);

  // the picture IS in the store (the upload is an HTTP request, the socket is not needed for it) ...
  const names = Object.keys(storedPictures());
  const added = names.filter((n) => !before.includes(n));
  assert.equal(added.length, 1, `the store holds ${names.length} pictures, not ${before.length + 1}`);
  const v = added[0]!.replace(/\.jpg$/, "");
  // ... but no setting references it: the choice was never saved
  const settings = await serverBackgrounds();
  const refs = [settings.default, ...Object.values(settings.sessions)].filter((c) => c.kind === "image").map((c) => (c as { v: string }).v);
  assert.ok(!refs.includes(v), `the server value references the unsaved picture ${v}`);
});

test("backgrounds (j): the server strips the metadata of a picture uploaded outside the browser and serves it only to a login", async () => {
  const p = await ownLogin();
  await p.page.goto(tabUrl(h, h.session, h.session.tab));
  await p.page.locator(".main .term-wrap").first().waitFor();

  const crafted = jpeg({ app: [{ marker: 0xe1, payload: Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from("GPSLATITUDE")]) }] });
  const res = await p.page.request.put(`${h.url}/api/background`, {
    headers: { "Content-Type": "image/jpeg", Origin: h.url },
    data: crafted,
  });
  assert.equal(res.status(), 200, `the upload failed: ${res.status()} ${await res.text()}`);
  const body = (await res.json()) as { v: string };
  assert.match(body.v, /^[0-9a-f]{16}$/);

  const stored = storedPictures()[`${body.v}.jpg`];
  assert.ok(stored !== undefined, "the uploaded picture was not stored");
  assert.ok(!stored!.includes("GPSLATITUDE"), "the GPS payload survived the stripper");
  assert.equal(sha16(stored!), body.v, "the v is not the sha256 of the stored bytes");
  const upload = h.serverLog().split("\n").map((l) => { try { return JSON.parse(l) as Record<string, string | number>; } catch { return undefined; } })
    .find((l) => l?.event === "background_upload" && l.v === body.v);
  assert.ok(upload !== undefined, "the journal has no background_upload line");
  assert.equal(upload!.size, stored!.length, "the audit size is not the size of the stored file");

  // without a cookie: 401 (the picture is not public)
  const anon = await openPage(h, false);
  contexts.push(anon.context);
  const noAuth = await anon.page.request.put(`${h.url}/api/background`, { headers: { "Content-Type": "image/jpeg", Origin: h.url }, data: crafted });
  assert.equal(noAuth.status(), 401, "an anonymous upload was not refused");
  const noGet = await anon.page.request.get(`${h.url}/api/bg?v=${body.v}`);
  assert.equal(noGet.status(), 401, "an anonymous read of the picture was not refused");

  // with a cookie: the picture, with the fixed headers
  const get = await p.page.request.get(`${h.url}/api/bg?v=${body.v}`);
  assert.equal(get.status(), 200);
  assert.equal(get.headers()["content-type"], "image/jpeg");
  assert.equal(get.headers()["x-content-type-options"], "nosniff");
  assert.equal(get.headers()["cache-control"], "private, max-age=31536000, immutable");
  assert.equal(get.headers()["accept-ranges"], undefined, "the picture answers with ranges");
  assert.deepEqual(Buffer.from(await get.body()), stored!);

  // a v that is not a hex never reaches a path
  const bad = await p.page.request.get(`${h.url}/api/bg?v=../x`);
  assert.equal(bad.status(), 404);
});

test("backgrounds (k): two devices that change different scopes at the same time converge", async () => {
  const t = h.session;
  const a = await open();
  const b = await open();
  await a.page.goto(tabUrl(h, t, t.tab));
  await b.page.goto(tabUrl(h, t, t.tab));
  await a.page.locator(".main .term-wrap").first().waitFor();
  await b.page.locator(".main .term-wrap").first().waitFor();
  await openSettings(a.page);
  await openSettings(b.page);

  // a: the session scope gets preset 2, b: the default gets preset 3 - at the same time
  await a.page.getByTestId("bg-scope-session").click();
  await b.page.getByTestId("bg-scope-default").click();
  await Promise.all([
    a.page.getByTestId("bg-swatch-2").click(),
    b.page.getByTestId("bg-swatch-3").click(),
  ]);

  // both pages end up with the SAME background (the server is the authority) and no stale picture URL
  await waitUntil("the two pages to agree", async () => {
    const x = await mainState(a.page);
    const y = await mainState(b.page);
    return x.bg !== null && x.bg === y.bg && x.bgp === y.bgp && x.dim === y.dim && x.image === y.image;
  }, 30_000);
  const x = await mainState(a.page);
  assert.equal(x.bg, "preset", "the race left no preset on .main");
  assert.ok(!x.image.includes("/api/bg"), "a stale picture URL is left on .main");
});

test("backgrounds (l): a placeholder cell keeps its own background while the picture shows around it", async () => {
  const t = await h.newSession();
  const f = await t.splitFixture5();
  await waitTabKnown(h, t.name, f.tab);
  const p = await open();
  await p.page.goto(tabUrl(h, t, f.tab));
  await waitUntil("the 5 cells", async () => (await p.page.locator(".main .cell[data-pane]").count()) === 5, 20_000);
  await waitUntil("the placeholder", async () => (await p.page.locator('[data-testid="pane-placeholder"]').count()) === 1, 20_000);

  // a preset for this session: the picture is on
  await openSettings(p.page);
  await p.page.getByTestId("bg-scope-session").click();
  await p.page.getByTestId("bg-swatch-4").click();
  await p.page.locator('.main[data-bg="preset"]').waitFor({ timeout: 20_000 });
  await closeSettings(p.page);

  const ph = await p.page.locator('[data-testid="pane-placeholder"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  // the placeholder keeps its OWN background (the terminal's, opaque over the picture) [lc63 T4]: the page's surface would let the picture through
  const termBg = await p.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--term-bg").trim());
  assert.equal(rgbOf(ph), rgbOf(termBg), `the placeholder cell is ${ph}, not the --term-bg of the terminal (${termBg})`);
});
