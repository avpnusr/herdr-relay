// E2E for the profile editor and its account entries [lc91 E]: crop and Save, Cancel, a failed upload, and the two Edit profile entries; [lc91-g] JPEG and WebP, a file that is
// no picture, a change from another browser in the open decision and activity views, and a change missed while the connection was down.
// Rules: only throwaway herdr sessions (the harness); every upload is undone in afterEach (the harness config dir and its settings.json are shared by the file);
// the upload requests are observed on the page's network, not mocked away.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { BrowserContext, Page, WebSocketRoute } from "playwright-core";
import { guardStreams, openPage, rawClient, sleep, startHarness, waitUntil, type Harness, type Throwaway } from "./harness.ts";
import { asstLine, userLine } from "./convlines.ts";
import { waitConversation } from "./drawerfixture.ts";
import { createPiFixture, type PiFixture, type PiPane } from "./pifixture.ts";
import { askTeam } from "./roomaskfixture.ts";
import { askLine, card, openRoom, plantQueue, roomUrl } from "./roomteamfixture.ts";

let h: Harness;
let fx: PiFixture;
let s: Throwaway;
let pane: PiPane;
const contexts: BrowserContext[] = [];

before(async () => {
  h = await startHarness();
  fx = createPiFixture(h);
  s = await h.newSession();
  const file = fx.sessionFile("profile-conv.jsonl", userLine("the owner asks") + asstLine("the agent answers"));
  pane = await fx.plantedPane("frontend", "idle", file, s);
});
after(async () => { await h?.stop(); });
afterEach(async () => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
  // leave the shared harness's settings at the default owner for any later test
  const c = await rawClient(h);
  // sent again until stored: the server takes 2 setting changes a second per login and refuses the rest, and a reset right after a test's own Save can be the third
  try {
    await waitUntil("the owner to be reset", async () => {
      if (storedAvatar() === "" && (storedOwner()?.name ?? "") === "") return true;
      c.send({ t: "settings.put", key: "owner", value: { name: "", avatar: "" } });
      await sleep(700);
      return false;
    }, 15_000);
  } finally { c.close(); }
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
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
const PIC1 = { name: "me.png", mimeType: "image/png", buffer: png(1200, 800) };
const PIC2 = { name: "other.png", mimeType: "image/png", buffer: png(500, 400) };

const storedOwner = (): { name?: string; avatar?: string } | undefined => {
  try { return (JSON.parse(readFileSync(join(h.configDir, "settings.json"), "utf8")) as { owner?: { name?: string; avatar?: string } }).owner; } catch { return undefined; }
};
const storedAvatar = (): string => storedOwner()?.avatar ?? "";

async function open(size = DESKTOP): Promise<Page> {
  const p = await openPage(h, true, size);
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  return p.page;
}
const focused = (page: Page): Promise<string | null> => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null);
const accountImg = (page: Page) => page.getByTestId("side-account").locator("img.owner-av");
const settingsImg = (page: Page) => page.getByTestId("owner-avatar").locator("img.owner-av");
const ownerBubbleImg = (page: Page) => page.locator('[data-testid^="conv-bubble-"].is-you img.owner-av');

const closeSettings = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-close").click();
  await page.getByTestId("settings-panel").waitFor({ state: "detached" });
};
const closeDrawer = async (page: Page): Promise<void> => {
  if ((await page.getByTestId("room-drawer").count()) > 0) {
    await page.getByTestId("room-drawer-close").click();
    await page.getByTestId("room-drawer").waitFor({ state: "detached" });
  }
};
/** Opens the owner's conversation in the drawer (the planted agent has one owner bubble). */
const showConversation = async (page: Page): Promise<void> => {
  if ((await page.getByTestId("room-drawer").count()) === 0) {
    await card(page, pane.pane).locator(".r-card-name").click();
    await page.getByTestId("room-drawer").waitFor({ state: "visible" });
  }
  await waitConversation(page, 2);
};

/** The custom picture in the Account button, the conversation's owner bubble and Settings. */
async function assertAvatarShown(page: Page, avatar: string, where: string): Promise<void> {
  await waitUntil(`${where}: the Account button to show the saved picture`, async () => (await accountImg(page).getAttribute("src")) === `/api/bg?v=${avatar}`, 15_000);
  assert.match((await accountImg(page).getAttribute("class")) ?? "", /\bis-custom\b/, `${where}: the Account button shows the custom picture`);
  await closeDrawer(page);
  if ((await page.getByTestId("room-page").count()) === 0) await openRoom(page, h, s);
  await showConversation(page);
  await waitUntil(`${where}: the conversation to show the saved picture`, async () => (await ownerBubbleImg(page).getAttribute("src")) === `/api/bg?v=${avatar}`, 15_000);
  assert.match((await ownerBubbleImg(page).getAttribute("class")) ?? "", /\bis-custom\b/, `${where}: the conversation shows the custom picture`);
  await closeDrawer(page);
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await waitUntil(`${where}: Settings to show the saved picture`, async () => (await settingsImg(page).getAttribute("src")) === `/api/bg?v=${avatar}`, 15_000);
  assert.match((await settingsImg(page).getAttribute("class")) ?? "", /\bis-custom\b/, `${where}: Settings shows the custom picture`);
  await closeSettings(page);
}

test("a: crop and Save shows the avatar in Settings, the Account button and the conversation, also after a reload and in a second browser context", async () => {
  const page = await open();
  const uploads: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/background") uploads.push(`${r.method()} ${r.url()}`); });
  await openRoom(page, h, s);
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await page.getByTestId("owner-avatar").waitFor({ state: "visible" });
  assert.match((await settingsImg(page).getAttribute("src")) ?? "", /avatars\/owner\.webp$/, "Settings starts with the default art");

  // crop, then Save: nothing is sent before Save
  await page.getByTestId("owner-file").setInputFiles(PIC1);
  await page.getByTestId("owner-crop").waitFor({ state: "visible" });
  await page.getByTestId("owner-zoom").fill("2");
  assert.equal(storedAvatar(), "", "nothing is stored before Save");
  assert.deepEqual(uploads, [], "no upload before Save");
  await page.getByTestId("owner-crop-save").click();
  await waitUntil("the upload and the stored picture", () => uploads.length === 1 && /^[0-9a-f]{16}$/.test(storedAvatar()), 20_000);
  assert.match(uploads[0]!, /^PUT /, "the upload is a PUT /api/background");
  const avatar = storedAvatar();
  await page.getByTestId("owner-crop").waitFor({ state: "detached" });
  await closeSettings(page);

  await assertAvatarShown(page, avatar, "after Save");

  // a reload keeps it
  await page.reload();
  await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 20_000 });
  await assertAvatarShown(page, avatar, "after a reload");

  // a second browser context sees it too
  const ctx = await h.browser.newContext({ viewport: DESKTOP, storageState: await h.storageState() });
  contexts.push(ctx);
  await guardStreams(ctx);
  const other = await ctx.newPage();
  other.setDefaultTimeout(15_000);
  await openRoom(other, h, s);
  await assertAvatarShown(other, avatar, "in a second browser context");
});

test("b: Cancel sends no upload and stores nothing", async () => {
  const page = await open();
  const requests: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/background") requests.push(`${r.method()} ${r.url()}`); });
  await openRoom(page, h, s);
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await page.getByTestId("owner-avatar").waitFor({ state: "visible" });

  await page.getByTestId("owner-file").setInputFiles(PIC1);
  await page.getByTestId("owner-crop").waitFor({ state: "visible" });
  await page.getByTestId("owner-crop-cancel").click();
  await page.getByTestId("owner-crop").waitFor({ state: "detached" });
  await page.getByTestId("owner-avatar").waitFor({ state: "visible" });
  await sleep(300); // a late request would show up by now
  assert.deepEqual(requests, [], "Cancel sent no request to /api/background");
  assert.equal(storedAvatar(), "", "Cancel stored nothing");
});

test("c: a failed upload keeps the old picture and the crop open", async () => {
  const page = await open();
  await openRoom(page, h, s);
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await page.getByTestId("owner-avatar").waitFor({ state: "visible" });

  // an old picture
  await page.getByTestId("owner-file").setInputFiles(PIC1);
  await page.getByTestId("owner-crop").waitFor({ state: "visible" });
  await page.getByTestId("owner-crop-save").click();
  await waitUntil("the old picture to be stored", () => /^[0-9a-f]{16}$/.test(storedAvatar()), 20_000);
  const old = storedAvatar();
  await page.getByTestId("owner-crop").waitFor({ state: "detached" });
  await waitUntil("the old picture in Settings", async () => (await settingsImg(page).getAttribute("src")) === `/api/bg?v=${old}`, 10_000);

  // the next upload fails with a 500
  const failedUploads: string[] = [];
  await page.route("**/api/background", async (route) => {
    failedUploads.push(route.request().method());
    await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  try {
    await page.getByTestId("owner-file").setInputFiles(PIC2);
    await page.getByTestId("owner-crop").waitFor({ state: "visible" });
    await page.getByTestId("owner-zoom").fill("2");
    await page.getByTestId("owner-crop-save").click();
    await waitUntil("the failed upload request", () => failedUploads.length === 1, 15_000);
    assert.deepEqual(failedUploads, ["PUT"], "the upload really went out and was answered with 500");
    await waitUntil("the error to show", async () => (await page.getByTestId("owner-status").getAttribute("data-kind")) === "error", 10_000);
    assert.match(await page.getByTestId("owner-status").innerText(), /upload failed/i, "the failed upload is reported");
    assert.equal(await page.getByTestId("owner-crop").isVisible(), true, "the crop stays open");
    assert.equal(await page.getByTestId("owner-zoom").inputValue(), "2", "the crop keeps its state");
    assert.equal(storedAvatar(), old, "the old picture stays stored");
    await waitUntil("the Account button to keep the old picture", async () => (await accountImg(page).getAttribute("src")) === `/api/bg?v=${old}`, 10_000);
    assert.equal(await page.getByTestId("owner-crop-save").isEnabled(), true, "Save is offered again");
  } finally {
    await page.unroute("**/api/background");
  }
});

test("d: Edit profile opens Settings with the avatar focused, from the desktop Account menu and from phone More > Account", async () => {
  // desktop: the sidebar's Account menu
  const page = await open();
  await openRoom(page, h, s);
  await page.getByTestId("side-account").click();
  await page.getByTestId("side-edit-profile").waitFor({ state: "visible" });
  await page.getByTestId("side-edit-profile").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await waitUntil("the avatar to take the focus (desktop)", async () => (await focused(page)) === "owner-avatar", 10_000);
  assert.equal(await page.getByTestId("owner-avatar").isVisible(), true, "the profile card is shown");
  assert.equal(await page.locator(".ui-menu").count(), 0, "the Account menu closed");

  // phone: More > Account > Edit profile
  const phone = await open(PHONE);
  await openRoom(phone, h, s);
  await phone.getByTestId("drawer-toggle").click();
  await phone.getByTestId("more-sheet").waitFor({ state: "visible" });
  await phone.getByTestId("more-account").click();
  await phone.getByTestId("more-edit-profile").waitFor({ state: "visible" });
  await phone.getByTestId("more-edit-profile").click();
  await phone.getByTestId("settings-panel").waitFor({ state: "visible" });
  await waitUntil("the avatar to take the focus (phone)", async () => (await focused(phone)) === "owner-avatar", 10_000);
  assert.equal(await phone.getByTestId("owner-avatar").isVisible(), true, "the profile card is shown on the phone");
  assert.equal(await phone.getByTestId("more-sheet").count(), 0, "the More sheet closed");
});

const openSettingsProfile = async (page: Page): Promise<void> => {
  await page.getByTestId("settings-open").click();
  await page.getByTestId("settings-panel").waitFor({ state: "visible" });
  await page.getByTestId("owner-avatar").waitFor({ state: "visible" });
};
/** Picks a file in the open profile card, saves the crop and returns the new stored avatar. */
async function saveThroughCrop(page: Page, file: { name: string; mimeType: string; buffer: Buffer }): Promise<string> {
  const old = storedAvatar();
  await page.getByTestId("owner-file").setInputFiles(file);
  await page.getByTestId("owner-crop").waitFor({ state: "visible" });
  await page.getByTestId("owner-crop-save").click();
  // failed once without a cause [lc91]: say what the page showed if it happens again
  await waitUntil(`${file.name} to be stored`, () => /^[0-9a-f]{16}$/.test(storedAvatar()) && storedAvatar() !== old, 20_000).catch(async (e: Error) => {
    const status = await page.getByTestId("owner-status").evaluate((n) => `${n.getAttribute("data-kind")}: ${n.textContent}`).catch(() => "no status line");
    throw new Error(`${e.message}; status line "${status}", stored "${storedAvatar()}", before "${old}"`);
  });
  await page.getByTestId("owner-crop").waitFor({ state: "detached" });
  return storedAvatar();
}
/** A picture of the given type, encoded by the browser itself (node has no JPEG or WebP encoder). */
async function encoded(page: Page, type: "image/jpeg" | "image/webp", colour: string): Promise<Buffer> {
  const url = await page.evaluate(([t, c]) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = c!;
    ctx.fillRect(0, 0, 640, 480);
    ctx.fillStyle = "white";
    ctx.fillRect(200, 150, 240, 180);
    return canvas.toDataURL(t);
  }, [type, colour]);
  assert.ok(url.startsWith(`data:${type};base64,`), `the browser encodes ${type}`);
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}

test("e: a JPEG and a WebP go through the crop to a saved avatar", async () => {
  h.invalidateState(); // the server takes 6 picture uploads a minute per login: e to h save five, on a login of their own
  const page = await open();
  await openRoom(page, h, s);
  await openSettingsProfile(page);
  const jpeg = await encoded(page, "image/jpeg", "teal");
  const webp = await encoded(page, "image/webp", "purple");
  assert.equal(jpeg.subarray(0, 3).toString("hex"), "ffd8ff", "the first file really is a JPEG");
  assert.equal(webp.toString("ascii", 0, 4) + webp.toString("ascii", 8, 12), "RIFFWEBP", "the second file really is a WebP");
  for (const file of [{ name: "me.jpg", mimeType: "image/jpeg", buffer: jpeg }, { name: "me.webp", mimeType: "image/webp", buffer: webp }]) {
    const avatar = await saveThroughCrop(page, file);
    await waitUntil(`${file.name}: the saved picture to load in Settings`, async () => (await settingsImg(page).getAttribute("src")) === `/api/bg?v=${avatar}` && settingsImg(page).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 10_000);
  }
});

test("f: a text file named .png shows the error text and sends nothing", async () => {
  const page = await open();
  const requests: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/background") requests.push(`${r.method()} ${r.url()}`); });
  await openRoom(page, h, s);
  await openSettingsProfile(page);
  await page.getByTestId("owner-file").setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("these are notes, not a picture\n") });
  await waitUntil("the error to show", async () => (await page.getByTestId("owner-status").getAttribute("data-kind")) === "error", 10_000);
  assert.equal(await page.getByTestId("owner-status").innerText(), "This browser cannot read that picture. Try a JPEG or PNG.");
  assert.equal(await page.getByTestId("owner-crop").count(), 0, "no crop step");
  await sleep(300); // a late request would show up by now
  assert.deepEqual(requests, [], "nothing was sent to /api/background");
  assert.equal(storedAvatar(), "", "nothing was stored");
});

test("g: an avatar changed in a second browser updates an open decision request and the Activity tab without a reload", async () => {
  const t = await askTeam(h, fx);
  fx.sessionFile("rt-lead.jsonl", userLine("please ship the release") + asstLine("working on it"));
  plantQueue(h, t, [askLine(t, "Which database should the release use?", ["Use Postgres"], "p5-db", Date.now() - 60_000)]);
  const page = await open();
  await page.goto(`${roomUrl(h, t.s)}/decisions`);
  await page.getByTestId("decision-0").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("decision-open-0").click();
  await page.getByTestId("room-drawer-tab-activity").click();
  const inbox = page.getByTestId("decision-0").locator("img.owner-av");
  const activity = page.locator('[data-testid^="activity-event-"]').filter({ hasText: "Message from you" }).locator("img.owner-av");
  await activity.first().waitFor({ state: "visible", timeout: 30_000 });
  assert.match((await inbox.getAttribute("src")) ?? "", /avatars\/owner\.webp$/, "the decision starts with the default art");
  assert.match((await activity.first().getAttribute("src")) ?? "", /avatars\/owner\.webp$/, "the activity entry starts with the default art");
  await page.evaluate(() => { (window as unknown as { __same: boolean }).__same = true; });

  const other = await open();
  await openRoom(other, h, s);
  await openSettingsProfile(other);
  const avatar = await saveThroughCrop(other, PIC1);

  await waitUntil("the decision request to show the new picture", async () => (await inbox.getAttribute("src")) === `/api/bg?v=${avatar}`, 15_000);
  await waitUntil("the Activity tab to show the new picture", async () => (await activity.first().getAttribute("src")) === `/api/bg?v=${avatar}`, 15_000);
  assert.equal(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same), true, "the page was not reloaded");
});

/** Routes the page's websocket so that it can be taken down and held down (guardStreams' drop-only sibling lets the page reconnect at once). This route replaces the
 *  harness's stream guard for the page, so it is stricter: NO term.open passes at all. */
async function holdableWs(page: Page): Promise<{ down(): Promise<void>; up(): void }> {
  let isDown = false;
  const live: { page: WebSocketRoute; server: WebSocketRoute }[] = [];
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    if (isDown) { void ws.close(); return; }
    const server = ws.connectToServer();
    live.push({ page: ws, server });
    ws.onMessage((m) => { if (!String(m).includes('"term.open"')) server.send(m); });
    server.onMessage((m) => ws.send(m));
  });
  return {
    down: async () => {
      isDown = true;
      for (const { page: p, server } of live.splice(0)) { await server.close(); await p.close(); }
    },
    up: () => { isDown = false; },
  };
}

test("h: after a dropped and restored connection the avatar is the one saved while it was down", async () => {
  const page = await open();
  const ws = await holdableWs(page); // before the first navigation
  await openRoom(page, h, s);
  const conn = page.getByTestId("sidebar-conn");
  await waitUntil("the connection to be up", async () => (await conn.innerText()).includes("Connected"), 15_000);
  const other = await open();
  await openRoom(other, h, s);
  await openSettingsProfile(other);
  const first = await saveThroughCrop(other, PIC1);
  await waitUntil("the first picture", async () => (await accountImg(page).getAttribute("src")) === `/api/bg?v=${first}`, 15_000);

  await ws.down();
  await waitUntil("the page to see the drop", async () => (await conn.innerText()).includes("Reconnecting"), 15_000);
  const second = await saveThroughCrop(other, PIC2);
  await sleep(500); // a push that still reached the page would show by now
  assert.equal(await accountImg(page).getAttribute("src"), `/api/bg?v=${first}`, "the change was missed while down");
  ws.up();
  await waitUntil("the picture saved while down", async () => (await accountImg(page).getAttribute("src")) === `/api/bg?v=${second}`, 30_000);
  await waitUntil("the picture to load", () => accountImg(page).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 10_000);
});
