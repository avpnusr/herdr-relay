// [lc126-f2] "Change icon...": the save (128 px, 32 KiB, never a 65th entry), the dialog and its menu item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { all, mount, settle, type Node } from "./setup/uiharness.ts";
import { sessions, sessionsLoaded, setTransport, settingsHooks } from "./store.ts";

await import("./settingsstore.ts"); // wires the `settings` push
const { ICON_MAX_BYTES, iconDialog, saveSessionPicture, sessionIcons } = await import("./sessionicons.ts");
const { IconDialog } = await import("./SessionIconDialog.tsx");
const { SessionIcon } = await import("./SessionIcon.tsx");
const { OwnerCrop } = await import("./OwnerCrop.tsx");
const { WorkDialog } = await import("./work/dialog.tsx");

const V = "0123456789abcdef", W = "f".repeat(16);
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const push = (v: unknown): void => settingsHooks.push!({ sessionIcons: v } as never);
const full = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`s${i}`, W]));
const work = (): HTMLCanvasElement => ({ width: 1000, height: 800 }) as HTMLCanvasElement;
const rect = { x: 100, y: 50, side: 700 };
const live = (): AbortSignal => new AbortController().signal;

function browser(t: { after(f: () => void): void }, sizes: number[] = [10]): { drawn: unknown[][]; sent: any[] } {
  const r = { drawn: [] as unknown[][], sent: [] as any[] };
  const g = globalThis as Record<string, unknown>;
  let n = 0;
  g.document = { documentElement: {}, createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillStyle: "", fillRect() {}, drawImage: (_i: unknown, ...a: number[]) => { r.drawn.push(a); } }), toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array(sizes[n++] ?? sizes.at(-1)!)])) }) };
  g.getComputedStyle = () => ({ getPropertyValue: () => "black" });
  setTransport({ send: (m) => { r.sent.push(m); return true; } });
  push({});
  t.after(() => { setTransport(undefined); push({}); sessions.set([]); sessionsLoaded.set(false); iconDialog.set(undefined); delete g.document; delete g.getComputedStyle; });
  return r;
}

test("saveSessionPicture: 128 x 128 and at most 32 KiB, uploaded, then put beside the other entries", async (t) => {
  const r = browser(t, [32 * 1024 + 1, 32 * 1024]);
  assert.equal(ICON_MAX_BYTES, 32 * 1024);
  push({ docs: W });
  let size = 0;
  assert.equal(await saveSessionPicture("shop", work(), rect, ["shop", "docs"], live(), async (b) => { size = b.size; return { v: V }; }), "sent");
  assert.equal(size, ICON_MAX_BYTES, "the next quality step was taken");
  assert.deepEqual(r.drawn, [[100, 50, 700, 700, 0, 0, 128, 128]]);
  assert.deepEqual(r.sent.map((m) => [m.t, m.key, { ...m.value }]), [["settings.put", "sessionIcons", { docs: W, shop: V }]]);
  push({ docs: W, shop: V });
  assert.equal(await saveSessionPicture("shop", work(), rect, ["shop"], live(), async () => ({ v: V })), "same");
  assert.equal(r.sent.length, 1);
});

test("saveSessionPicture: 64 pictures in use = nothing is uploaded; a cancel, an upload error and a list that filled meanwhile put nothing", async (t) => {
  const r = browser(t);
  push(full);
  let uploads = 0;
  const upload = async () => { uploads++; return { v: V }; };
  assert.equal(await saveSessionPicture("new", work(), rect, [...Object.keys(full), "new"], live(), upload), "limit");
  assert.equal(uploads, 0);
  push({});
  const ac = new AbortController();
  assert.equal(await saveSessionPicture("new", work(), rect, ["new"], ac.signal, async () => { ac.abort(); return { v: V }; }), "dropped");
  assert.equal(await saveSessionPicture("new", work(), rect, ["new"], live(), async () => "upload_failed"), "upload_failed");
  assert.equal(await saveSessionPicture("new", work(), rect, [...Object.keys(full), "new"], live(), async () => { push(full); return { v: V }; }), "limit");
  assert.equal(r.sent.length, 0);
});

const listed = (name: string) => ({ name, state: "running" as const, directory: "/x", counts: { blocked: 0, working: 0, done: 0, idle: 0, unknown: 0 } });
const byId = (n: unknown, id: string): Node | undefined => all(n).find((x) => x.props["data-testid"] === id);
/** The dialog's own tree; WorkDialog and OwnerCrop stay vnodes, the footer is a prop. */
function open(name: string) {
  sessions.set([listed(name), listed("other")]); sessionsLoaded.set(true); iconDialog.set(name);
  const ui = mount(IconDialog, { name });
  const dialog = () => ui.find((n) => n.type === WorkDialog)!;
  return { ui, dialog, get: (id: string) => byId(ui.tree(), id) ?? byId(dialog().props.footer, id), crop: () => ui.find((n) => n.type === OwnerCrop) };
}

test("the dialog: titled by the session; 'Use automatic icon' only with a picture, sent once and closed when the server confirms", async (t) => {
  const r = browser(t);
  const d = open("shop");
  assert.equal(d.dialog().props.testid, "session-icon-dialog");
  assert.match(d.dialog().props.title, /shop/);
  assert.equal(d.get("session-icon-remove"), undefined);
  assert.ok(d.get("session-icon-file"));
  push({ shop: V, docs: W });
  d.get("session-icon-remove")!.props.onClick();
  assert.deepEqual({ ...r.sent[0].value }, { docs: W });
  assert.equal(iconDialog.get(), "shop", "not closed before the answer");
  d.ui.tree();
  push({ docs: W });
  d.ui.tree();
  assert.equal(iconDialog.get(), undefined);
});

test("the dialog: a refused put stays open with the error; Escape and Close close it; a deleted session closes it and sends nothing", async (t) => {
  const r = browser(t);
  push({ shop: V });
  const d = open("shop");
  d.get("session-icon-remove")!.props.onClick();
  d.ui.tree();
  settingsHooks.error!("bad_request", "sessionIcons");
  assert.equal(iconDialog.get(), "shop");
  assert.match(d.ui.text(), /Could not save the session icon/);
  d.dialog().props.onEscape();
  assert.equal(iconDialog.get(), undefined);
  iconDialog.set("shop");
  d.get("session-icon-close")!.props.onClick();
  assert.equal(iconDialog.get(), undefined);
  const e = open("shop");
  sessions.set([listed("other")]);
  e.ui.tree();
  assert.equal(iconDialog.get(), undefined);
  assert.equal(r.sent.length, 1);
});

test("the dialog: a chosen file is cropped square; Save uploads 128 px, Cancel goes back without a request", async (t) => {
  const r = browser(t);
  const g = globalThis as Record<string, unknown>;
  g.createImageBitmap = async () => ({ width: 300, height: 200, close() {} });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ v: V }))) as typeof fetch;
  t.after(() => { delete g.createImageBitmap; globalThis.fetch = realFetch; });
  const d = open("shop");
  d.get("session-icon-file")!.props.onChange({ currentTarget: { files: [new File(["x"], "a.png")], value: "" } });
  await settle();
  assert.equal(d.crop()!.props.square, true);
  d.crop()!.props.onCancel();
  assert.equal(d.crop(), undefined);
  d.get("session-icon-file")!.props.onChange({ currentTarget: { files: [new File(["x"], "a.png")], value: "" } });
  await settle();
  d.crop()!.props.onSave({ x: 0, y: 0, side: 200 });
  await settle();
  assert.deepEqual({ ...r.sent[0].value }, { shop: V });
  d.ui.tree();
  push({ shop: V });
  d.ui.tree();
  assert.equal(iconDialog.get(), undefined);
  assert.equal(sessionIcons.get().shop, V);
});

/** An open dialog with a chosen file; every upload answers when `answer` is called. */
async function cropping(t: { after(f: () => void): void }) {
  const r = browser(t);
  const g = globalThis as Record<string, unknown>;
  g.createImageBitmap = async () => ({ width: 300, height: 200, close() {} });
  const realFetch = globalThis.fetch;
  let answer = (): void => {};
  globalThis.fetch = (() => new Promise<Response>((done) => { answer = () => done(new Response(JSON.stringify({ v: V }))); })) as typeof fetch;
  t.after(() => { delete g.createImageBitmap; globalThis.fetch = realFetch; });
  const d = open("shop");
  d.get("session-icon-file")!.props.onChange({ currentTarget: { files: [new File(["x"], "a.png")], value: "" } });
  await settle();
  d.crop()!.props.onSave({ x: 0, y: 0, side: 200 });
  await settle();
  return { r, d, answer: async () => { answer(); await settle(); } };
}

test("the dialog: Escape in the crop changes nothing once the put is sent", async (t) => {
  const { r, d, answer } = await cropping(t);
  await answer();
  assert.equal(r.sent.length, 1);
  d.crop()!.props.onCancel(); // OwnerCrop calls it on Escape, also when locked
  assert.ok(d.crop(), "still waiting for the server");
  push({ shop: V });
  d.ui.tree();
  assert.equal(iconDialog.get(), undefined);
});

test("the dialog: Cancel during the upload ends it; the late answer puts nothing", async (t) => {
  const { r, d, answer } = await cropping(t);
  d.crop()!.props.onCancel();
  assert.equal(d.crop(), undefined);
  await answer();
  assert.equal(r.sent.length, 0);
});

test("SessionIcon: a picture that did not load is tried again after an upload, also under the same id", async (t) => {
  browser(t);
  push({ shop: V });
  const ui = mount(SessionIcon, { name: "shop", size: "row" });
  const kind = () => ui.find((n) => n.props["data-testid"] === "session-icon")!.props["data-kind"];
  ui.find((n) => n.type === "img")!.props.onError();
  assert.equal(kind(), "auto");
  assert.equal(await saveSessionPicture("shop", work(), rect, ["shop"], live(), async () => "upload_failed"), "upload_failed");
  assert.equal(kind(), "auto");
  assert.equal(await saveSessionPicture("shop", work(), rect, ["shop"], live(), async () => ({ v: V })), "same");
  assert.equal(kind(), "picture");
});

test("the menu item, the Shell host and the square crop", () => {
  const list = read("SessionList.tsx");
  assert.match(list, /\{!starting && \(\s*<button type="button" class="row-menu"/, "every listed session that is not starting has the menu");
  assert.match(list, /data-testid="session-icon-change" onClick=\{\(\) => \{ setMenu\(false\); toggle\.current\?\.focus\(\); iconDialog\.set\(s\.name\); \}\}>Change icon…</);
  assert.match(read("ShellDialogs.tsx"), /<SessionIconDialog \/>/);
  const crop = read("OwnerCrop.tsx");
  assert.match(crop, /label = "Your picture"/);
  assert.match(crop, /square \? "owner-crop is-square" : "owner-crop"/);
});
