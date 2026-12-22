// E2E for the attach-picture feature (spec rev 2 + amendments A1).
//
// Real app, real chromium, throwaway herdr sessions only (the harness). The fixture pane runs a process literally named `pi` (a symlink `pi` -> `cat` in a temp
// dir, started with its full path as `<dir>/pi -v`, so the bytes are visible), marked with `herdr pane report-agent <pane> --source e2e-attach --agent pi --state idle`.
// The pattern is the one of tests/e2e/reply.test.ts (copied, that file is not edited).
//
// The status flips push nothing here: the harness app has NO pushSubject (no notifier at all) and the LIVE service ignores the `webui-test-*` sessions.
// The stored files are read from the HARNESS HOME (`<h.home>/.local/share/herdr-webui/uploads`), never the real home.
//
// Budget: the upload limiter is per LOGIN (2/s, 6/min), so every row that uploads runs in its OWN context (its own login) and uploads at most 3 times there.
// The prompts share the login too: `pace()` spaces them (1 per 1.5 s, 6 per minute).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { crc32, deflateSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright-core";
import { jpeg } from "../../src/server/jpegfixture.ts";
import { png as pngFixture } from "../../src/server/pngfixture.ts";
import {
  anonymousState, openPage, openPane, screenText, sleep, startHarness, waitTabKnown, waitUntil,
  type E2EPage, type Harness, type Throwaway, type WsLog,
} from "./harness.ts";

let h: Harness;
let PI = ""; // <dir>/pi, a symlink to cat
before(async () => {
  h = await startHarness();
  const dir = h.mkdir("attach-bin");
  PI = join(dir, "pi");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), PI);
});
after(async () => { await h?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- pacing (the prompts share one login: 1 per 1.5 s, 6 per minute) --------------------------------------------------------

const stamps: number[] = [];
async function pace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (stamps.length > 0 && now - stamps[0] > 62_000) stamps.shift();
    if (stamps.length < 6 && now - (stamps.at(-1) ?? 0) >= 1800) break;
    await sleep(250);
  }
  stamps.push(Date.now());
}

// ---- fixtures ---------------------------------------------------------------------------------------------------------------

type State = "idle" | "working" | "blocked";
const mark = (t: Throwaway, pane: string, state: State): string =>
  t.herdr("pane", "report-agent", pane, "--source", "e2e-attach", "--agent", "pi", "--state", state);

/** herdr's own test: is a process named `pi` in the pane's foreground? Read from /proc, not from the app. */
function foregroundIsPi(t: Throwaway, pane: string): boolean {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === "pi");
  } catch { return false; }
}

interface Fx { pane: string; tab: string }
/** A new tab with one pane running `<dir>/pi -v`, marked `idle`; the hub knows the tab and the agent status when this returns. */
async function agentPane(label: string): Promise<Fx> {
  const t = h.session;
  const created = JSON.parse(t.herdr("tab", "create", "--workspace", t.workspace, "--cwd", t.cwd, "--label", label)) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const fx = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  t.run(`${PI} -v`, fx.pane);
  await waitUntil(`a process named pi in the foreground of ${fx.pane}`, () => foregroundIsPi(t, fx.pane), 15_000);
  mark(t, fx.pane, "idle");
  await waitTabKnown(h, t.name, fx.tab);
  return fx;
}

/** A PNG of the given size (the browser re-encodes it; the server strips it again). */
function png(w: number, hgt: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, c]);
  };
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
      raw[off + 3 + x * 3] = 200;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The chunk names of a PNG (its structure, without inflating anything). */
function pngChunks(b: Buffer): string[] {
  const out: string[] = [];
  let i = 8;
  while (i + 8 <= b.length) {
    const len = b.readUInt32BE(i);
    out.push(b.toString("latin1", i + 4, i + 8));
    i += 12 + len; // length + type + data + crc
  }
  return out;
}

/** The markers of a JPEG (its segment list), walked without decoding a pixel. */
function jpegMarkers(b: Buffer): number[] {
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

/** The uploads of the HARNESS home: file name -> bytes. */
const uploadsDir = (): string => realpathSync(join(h.home, ".local", "share", "herdr-webui", "uploads"));
const storedUploads = (): Record<string, Buffer> => {
  const dir = join(h.home, ".local", "share", "herdr-webui", "uploads");
  if (!existsSync(dir)) return {};
  const out: Record<string, Buffer> = {};
  for (const n of readdirSync(dir)) out[n] = readFileSync(join(dir, n));
  return out;
};

/** The files that are NEW since the snapshot (the store is shared by the whole file). */
const newFiles = (before: string[]): string[] => Object.keys(storedUploads()).filter((n) => !before.includes(n));

async function open(opts: { fresh?: boolean; size?: { width: number; height: number } } = {}): Promise<E2EPage & { log: WsLog }> {
  if (opts.fresh === true) h.invalidateState(); // a login of its own: the upload budget is per login
  const p = await openPage(h, true, opts.size ?? { width: 1100, height: 800 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(20_000);
  return { ...p, log: { sent: [], received: [] } };
}

const replyBtn = (page: Page) => page.locator('[data-testid="pane-reply"]').first();
const dialog = (page: Page) => page.getByTestId("reply-dialog");
const textarea = (page: Page) => page.getByTestId("reply-text");
const sendBtn = (page: Page) => page.getByTestId("reply-send");
const attachInput = (page: Page) => page.locator('[data-testid="attach-input"]');
const attachStatus = (page: Page) => page.getByTestId("attach-status");

// ---- a: the UI PNG, the caret and Send ------------------------------------------------------------------------------------------

test("attach (a): a picked PNG is appended to the draft with `picture: `, the caret stays where it was, and Send delivers it", async () => {
  const fx = await agentPane("attach-a");
  const { page } = await open({ fresh: true });
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).fill("look at");
  await textarea(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3)); // the caret in the middle
  // NEVER click the label: setInputFiles keeps the focus (and the caret) in the textarea
  await attachInput(page).setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: png(1200, 800) });
  await waitUntil("the added status", async () => (await attachStatus(page).innerText()).startsWith("Added: pic.png, 1200x800"), 30_000);

  const value = await textarea(page).inputValue();
  assert.match(value, /^look at/, "the typed text is gone");
  assert.match(value, / picture: \//, `the path was not appended: "${value}"`);
  const caret = await textarea(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart);
  assert.equal(caret, 3, `the caret is at ${caret}, not 3`);

  // the stored file: the content address, 0600, and only the kept chunks
  const files = storedUploads();
  const names = Object.keys(files);
  assert.equal(names.length, 1, `the store holds ${names.length} files, not 1 (the store is shared by the whole file: only this row's file is new)`);
  assert.match(names[0]!, /^[0-9a-f]{16}\.png$/, `the file name is "${names[0]}", not the 16 hex content address`);
  assert.equal(statSync(join(uploadsDir(), names[0]!)).mode & 0o777, 0o600, "the stored file is not 0600");
  const chunks = pngChunks(files[names[0]!]!);
  assert.equal(chunks[0], "IHDR");
  assert.equal(chunks.at(-1), "IEND");
  assert.ok(chunks.slice(1, -1).every((c) => c === "IDAT"), `the stored PNG holds ${chunks.join(",")}`);

  // the same picture again: a second `picture: <path>` with the SAME path (the content address), one file on disk
  await attachInput(page).setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: png(1200, 800) });
  await waitUntil("the second added status", async () => (await attachStatus(page).innerText()).startsWith("Added: pic.png, 1200x800"), 30_000);
  const twice = await textarea(page).inputValue();
  assert.equal(twice.match(/picture: /g)?.length, 2, `the second path was not appended: "${twice}"`);
  assert.equal(Object.keys(storedUploads()).length, 1, "the same picture was stored twice");

  // Send: the pane shows the path (it wraps, so the hex is looked for without the whitespace). The wait is for the HEX itself: the frame with the
  // wrapped path can arrive after the first line of the prompt.
  await pace();
  await sendBtn(page).click();
  const hex = names[0]!.slice(0, 16);
  await waitUntil("the pane to show the file name", async () => (await screenText(page)).replace(/\s+/g, "").includes(hex), 20_000);
  const flat = (await screenText(page)).replace(/\s+/g, "");
  assert.ok(flat.includes(hex), `the pane does not show the file name: ${flat.slice(-120)}`);
  await dialog(page).waitFor({ state: "detached", timeout: 10_000 });
});

// ---- b: a JPEG made by the browser ----------------------------------------------------------------------------------------------

test("attach (b): a JPEG made in the page is stored as a .jpg without an APPn marker", async () => {
  const fx = await agentPane("attach-b");
  const { page } = await open({ fresh: true });
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  const before = Object.keys(storedUploads());
  const bytes = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 900; c.height = 700;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#3355ff";
    ctx.fillRect(0, 0, 900, 700);
    ctx.fillStyle = "#ffcc00";
    ctx.fillRect(100, 100, 300, 200);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.9));
    return Array.from(new Uint8Array(await blob!.arrayBuffer()));
  });
  await attachInput(page).setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(bytes) });
  await waitUntil("the added status", async () => (await attachStatus(page).innerText()).startsWith("Added: photo.jpg"), 30_000);

  const names = newFiles(before);
  assert.equal(names.length, 1, `the store gained ${names.length} files, not 1`);
  assert.match(names[0]!, /^[0-9a-f]{16}\.jpg$/, `the file name is "${names[0]}", not a .jpg`);
  const stored = storedUploads()[names[0]!]!;
  const size = jpegSize(stored);
  assert.ok(size !== undefined, "the stored file has no SOF");
  assert.ok(Math.max(size.w, size.h) <= 2000, `the stored JPEG is ${size.w}x${size.h}`);
  // no APPn marker (the stripper drops every APPn, including the JFIF one)
  const markers = jpegMarkers(stored);
  assert.ok(!markers.some((m) => m >= 0xe0 && m <= 0xef), `the stored JPEG holds an APPn marker: ${markers.map((m) => m.toString(16)).join(" ")}`);
});

// ---- c: the server strips the metadata (the raw endpoint) --------------------------------------------------------------------

test("attach (c): the raw endpoint strips the metadata of a JPEG and of a PNG", async () => {
  const { page } = await open({ fresh: true });
  const before = Object.keys(storedUploads());
  // a JPEG with an APP1 (GPS) and a second complete JPEG after the EOI
  const craftedJpeg = jpeg({
    app: [{ marker: 0xe1, payload: Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from("GPSLATITUDE")]) }],
    trailer: jpeg({ sof: { w: 32, h: 32 } }),
  });
  const resJpeg = await page.request.post(`${h.url}/api/upload`, { headers: { "Content-Type": "image/jpeg", Origin: h.url }, data: craftedJpeg });
  assert.equal(resJpeg.status(), 200, `the upload failed: ${resJpeg.status()} ${await resJpeg.text()}`);
  const jpegAnswer = (await resJpeg.json()) as { path: string };
  assert.match(jpegAnswer.path, /\/uploads\/[0-9a-f]{16}\.jpg$/, `the path is "${jpegAnswer.path}"`);
  assert.equal(jpegAnswer.path.includes(" "), false, "the path holds a space");

  // a PNG with a tEXt, an eXIf and 100 bytes after the IEND
  const craftedPng = pngFixture({
    extra: [
      { type: "tEXt", data: Buffer.from("GPSLATITUDE-47-11"), before: "idat" },
      { type: "eXIf", data: Buffer.from("Exif\0\0GPS"), before: "idat" },
    ],
    trailer: Buffer.alloc(100, 7),
  });
  const resPng = await page.request.post(`${h.url}/api/upload`, { headers: { "Content-Type": "image/png", Origin: h.url }, data: craftedPng });
  assert.equal(resPng.status(), 200, `the upload failed: ${resPng.status()} ${await resPng.text()}`);
  const pngAnswer = (await resPng.json()) as { path: string };
  assert.match(pngAnswer.path, /\/uploads\/[0-9a-f]{16}\.png$/, `the path is "${pngAnswer.path}"`);

  const files = storedUploads();
  const fresh = newFiles(before);
  const jpegs = fresh.filter((n) => n.endsWith(".jpg"));
  const pngs = fresh.filter((n) => n.endsWith(".png"));
  assert.equal(jpegs.length, 1, `the store gained ${jpegs.length} .jpg files, not 1`);
  assert.equal(pngs.length, 1, `the store gained ${pngs.length} .png files, not 1`);
  const jpegBytes = files[jpegs[0]!]!;
  assert.equal(jpegBytes.includes("GPSLATITUDE"), false, "the GPS payload survived");
  assert.equal(jpegBytes.includes("Exif"), false, "the Exif payload survived");
  let eois = 0;
  for (let i = 0; i < jpegBytes.length - 1; i++) if (jpegBytes[i] === 0xff && jpegBytes[i + 1] === 0xd9) eois++;
  assert.equal(eois, 1, `the stored JPEG holds ${eois} EOI markers`);
  const pngBytes = files[pngs[0]!]!;
  const chunks = pngChunks(pngBytes);
  assert.ok(chunks.every((c) => c === "IHDR" || c === "IDAT" || c === "IEND"), `the stored PNG holds ${chunks.join(",")}`);
  assert.equal(pngBytes.includes("GPSLATITUDE"), false, "the tEXt payload survived");
});

// ---- d: refused in the browser, nothing is sent ---------------------------------------------------------------------------------

test("attach (d): a too big and an unreadable file are refused in the browser: nothing is uploaded", async () => {
  const fx = await agentPane("attach-d");
  const { page } = await open({ fresh: true });
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  const uploads: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/upload")) uploads.push(r.url()); });
  const before = Object.keys(storedUploads());

  await attachInput(page).setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(30 * 1024 * 1024, 7) });
  await waitUntil("the too big text", async () => (await attachStatus(page).innerText()).includes("25 MB"), 30_000);
  assert.equal(uploads.length, 0, "the too big file was uploaded");

  await attachInput(page).setInputFiles({ name: "x.heic", mimeType: "image/heic", buffer: Buffer.from("not an image at all") });
  await waitUntil("the cannot read text", async () => (await attachStatus(page).innerText()).includes("cannot read"), 30_000);
  assert.equal(uploads.length, 0, "the unreadable file was uploaded");
  assert.equal(Object.keys(storedUploads()).length, before.length, "the uploads dir changed");
});

// ---- e: anonymous and the verbs -------------------------------------------------------------------------------------------------

// The "an anonymous client burns no budget" proof is the UNIT parity matrix: this row runs in a login of its own (its own budget) and cannot show it.
test("attach (e): an anonymous upload is 401; the wrong verbs are 405/404", async () => {
  const anonCtx = await h.browser.newContext({ storageState: anonymousState(h.url) }); // no cookie: an anonymous client
  contexts.push(anonCtx);
  const anonPage = await anonCtx.newPage();
  const res = await anonPage.request.post(`${h.url}/api/upload`, { headers: { "Content-Type": "image/png", Origin: h.url }, data: png(64, 64) });
  assert.equal(res.status(), 401, `an anonymous upload answered ${res.status()}`);
  // the anonymous probe burned no budget: an authenticated upload in ANOTHER context (its own login) is 200
  const auth = await open({ fresh: true });
  const ok = await auth.page.request.post(`${h.url}/api/upload`, { headers: { "Content-Type": "image/png", Origin: h.url }, data: png(64, 64) });
  assert.equal(ok.status(), 200, `the authenticated upload answered ${ok.status()}: ${await ok.text()}`);
  // the verbs
  const get = await auth.page.request.get(`${h.url}/api/upload`);
  assert.equal(get.status(), 405, `GET /api/upload answered ${get.status()}`);
  const other = await auth.page.request.get(`${h.url}/api/uploads/x`);
  assert.equal(other.status(), 404, `GET /api/uploads/x answered ${other.status()}`);
});

// ---- f: the late append (the dialog closed before the upload answered) ---------------------------------------------------------

test("attach (f): an upload that finishes after the dialog was closed still lands in the pane's draft", async () => {
  const fx = await agentPane("attach-f");
  const { page } = await open({ fresh: true });
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  const before = Object.keys(storedUploads());
  await page.route("**/api/upload", async (route) => { await sleep(1500); await route.continue(); }); // the answer is late
  await attachInput(page).setInputFiles({ name: "late.png", mimeType: "image/png", buffer: png(300, 200) });
  await waitUntil("the uploading status", async () => (await attachStatus(page).innerText()).includes("Uploading"), 20_000);
  await page.keyboard.press("Escape"); // the dialog is closed while the upload is out
  await dialog(page).waitFor({ state: "detached" });
  await waitUntil("the upload to be answered", async () => Object.keys(storedUploads()).length === before.length + 1, 30_000);
  await sleep(500); // the append happens after the answer
  await replyBtn(page).click(); // reopen the dialog of the SAME pane
  await dialog(page).waitFor({ state: "visible" });
  const value = await textarea(page).inputValue();
  assert.match(value, /^picture: \//, `the late path did not land in the draft: "${value}"`);
  assert.match(value, /\/uploads\/[0-9a-f]{16}\.png$/, `the draft holds "${value}"`);
});

// ---- g: while the upload is out: the picker is disabled, Send stays usable --------------------------------------------------------

test("attach (g): while the upload is out the picker is disabled and Send stays enabled", async () => {
  const fx = await agentPane("attach-g");
  const { page } = await open({ fresh: true });
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });
  await textarea(page).fill("hello"); // Send is disabled for an empty draft; the row is about the upload
  const before = Object.keys(storedUploads());
  await page.route("**/api/upload", async (route) => { await sleep(1500); await route.continue(); });
  await attachInput(page).setInputFiles({ name: "slow.png", mimeType: "image/png", buffer: png(320, 220) }); // its own bytes: a new content address
  await waitUntil("the uploading status", async () => (await attachStatus(page).innerText()).includes("Uploading"), 20_000);
  assert.equal(await attachInput(page).isDisabled(), true, "the picker is still enabled while the upload is out");
  assert.equal(await sendBtn(page).isDisabled(), false, "Send is disabled while the upload is out");
  await waitUntil("the upload to be answered", async () => Object.keys(storedUploads()).length === before.length + 1, 30_000);
});

// ---- h: the limits note beside "Attach picture" -----------------------------------------------------------

test("attach (h): the limits note is there before any pick, while the upload is out and after an error, and it fits the phone dialog", async () => {
  const fx = await agentPane("attach-h");
  const { page } = await open({ fresh: true });
  await openPane(h, page, { pane: fx.pane, fill: "off" });
  await replyBtn(page).click();
  await dialog(page).waitFor({ state: "visible" });

  // before any pick: the note is visible, it names the limits, and the input points at it
  const note = page.getByTestId("attach-note");
  await note.waitFor({ state: "visible" });
  const text = await note.innerText();
  assert.match(text, /25 MB/, `the note does not name the input limit: "${text}"`);
  assert.match(text, /2000 px/, `the note does not name the shrink: "${text}"`);
  assert.equal(await attachInput(page).getAttribute("aria-describedby"), "attach-note", "the input does not point at the note");

  // while the upload is out: the note is still there
  await page.route("**/api/upload", async (route) => { await sleep(1500); await route.continue(); });
  await attachInput(page).setInputFiles({ name: "note.png", mimeType: "image/png", buffer: png(310, 210) });
  await waitUntil("the uploading status", async () => (await attachStatus(page).innerText()).includes("Uploading"), 20_000);
  assert.equal(await note.isVisible(), true, "the note disappeared while the upload was out");
  await waitUntil("the upload to finish", async () => (await attachStatus(page).innerText()).startsWith("Added:"), 30_000);

  // after an error (a refused 30 MB file): the note is still there
  await attachInput(page).setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(30 * 1024 * 1024, 7) });
  await waitUntil("the too big text", async () => (await attachStatus(page).innerText()).includes("25 MB"), 30_000);
  assert.equal(await note.isVisible(), true, "the note disappeared after the error");

  // on a 390 px phone the note is fully inside the dialog and nothing scrolls sideways
  const phone = await open({ fresh: true, size: { width: 390, height: 844 } });
  await openPane(h, phone.page, { pane: fx.pane, fill: "off" });
  await replyBtn(phone.page).click();
  await phone.page.getByTestId("reply-dialog").waitFor({ state: "visible" });
  const boxes = await phone.page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="reply-dialog"]') as HTMLElement;
    const d = dlg.getBoundingClientRect();
    const n = (document.querySelector('[data-testid="attach-note"]') as HTMLElement).getBoundingClientRect();
    return { dLeft: d.left, dRight: d.right, nLeft: n.left, nRight: n.right, scroll: dlg.scrollWidth > dlg.clientWidth };
  });
  assert.ok(boxes.nRight <= boxes.dRight + 1, `the note sticks out of the dialog (${boxes.nRight} > ${boxes.dRight})`);
  assert.ok(boxes.nLeft >= boxes.dLeft - 1, `the note starts left of the dialog (${boxes.nLeft} < ${boxes.dLeft})`);
  assert.equal(boxes.scroll, false, "the dialog scrolls sideways");
});
