// [lc91 C] The profile card (Settings > Appearance) and its crop step: nothing is sent before Save, Cancel and a failure keep the stored picture. Rendered as vnode trees
// (.tsx through rolldown, no DOM); layout effects are run by flush() after the test has put fake elements into the refs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { DEFAULT_OWNER } from "../../src/shared/owner.ts";
import { settingsHooks } from "./store.ts";

interface Effect { fn: () => unknown; deps?: unknown[]; cleanup?: unknown; due: boolean }
interface Runtime { cells: unknown[]; at: number; effects: Map<number, Effect> }
const g = globalThis as unknown as { hk: Runtime };
const fresh = (): void => { g.hk = { cells: [], at: 0, effects: new Map() }; };
fresh();
const HOOKS = "data:text/javascript," + encodeURIComponent([
  "export const useState=(v)=>{const h=globalThis.hk;const i=h.at++;if(!(i in h.cells))h.cells[i]=typeof v==='function'?v():v;return [h.cells[i],(n)=>{h.cells[i]=typeof n==='function'?n(h.cells[i]):n}]};",
  "export const useRef=(v)=>{const h=globalThis.hk;const i=h.at++;return h.cells[i]??={current:v}};",
  "export const useLayoutEffect=(fn,deps)=>{const h=globalThis.hk;const i=h.at++;const o=h.effects.get(i);if(o&&deps&&o.deps&&deps.every((d,k)=>Object.is(d,o.deps[k])))return;h.effects.set(i,{fn,deps,cleanup:o?.cleanup,due:true})};",
  "export const useEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;export const useId=()=>'id';",
].join(""));
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const flush = (): void => {
  for (const e of g.hk.effects.values()) {
    if (!e.due) continue;
    e.due = false;
    if (typeof e.cleanup === "function") e.cleanup();
    e.cleanup = e.fn();
  }
};
const unmount = (): void => { for (const e of g.hk.effects.values()) if (typeof e.cleanup === "function") e.cleanup(); };

await import("./settingsstore.ts");
const { owner } = await import("./owner.ts");
const { setTransport } = await import("./store.ts");
const { OwnerCrop } = await import("./OwnerCrop.tsx");
const { OwnerControl } = await import("./OwnerControl.tsx");

type El = { name: string; props: Record<string, any> };
function walk(node: unknown, out: { els: El[]; text: string[] } = { els: [], text: [] }): { els: El[]; text: string[] } {
  if (Array.isArray(node)) for (const n of node) walk(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text.push(`${node}`);
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, any> };
    if (type === Fragment) return walk(props.children, out);
    const ref = (node as { ref?: unknown }).ref;
    out.els.push({ name: typeof type === "function" ? type.name : String(type), props: ref ? { ...props, ref } : props });
    if (typeof type !== "function") walk(props.children, out);
  }
  return out;
}
const render = (f: (p: any) => unknown, props: object) => { g.hk.at = 0; return walk(f(props)); };
const byId = (v: { els: El[] }, id: string): El | undefined => v.els.find((e) => e.props["data-testid"] === id);
const push = (o: unknown): void => settingsHooks.push!({ owner: o } as never);
const ticks = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const V = "0123456789abcdef";

// --- the crop step ---

function cropRig(over: Record<string, unknown> = {}) {
  fresh();
  const listeners: { type: string; fn: (e: any) => void; capture: unknown }[] = [];
  const w = globalThis as Record<string, unknown>;
  w.window = {
    addEventListener: (type: string, fn: (e: any) => void, capture: unknown) => listeners.push({ type, fn, capture }),
    removeEventListener: (_t: string, fn: (e: any) => void) => listeners.splice(listeners.findIndex((l) => l.fn === fn), 1),
  };
  const saved: unknown[] = [];
  let cancelled = 0;
  const picture = { width: 400, height: 200 };
  const props = { picture, busy: false, locked: false, onSave: (r: unknown) => saved.push(r), onCancel: () => { cancelled++; }, ...over };
  const drawn: unknown[][] = [];
  let focused = 0;
  const fake = () => ({ width: 512, height: 512, focus: () => { focused++; }, getContext: () => ({ drawImage: (_i: unknown, ...a: number[]) => drawn.push(a) }) });
  const draw = () => {
    const v = render(OwnerCrop, props);
    for (const e of v.els) if (e.name === "canvas" && e.props.ref) e.props.ref.current ??= fake();
    flush();
    return v;
  };
  const stage = () => draw().els.find((e) => e.name === "canvas" && e.props.onKeyDown)!;
  const save = () => { byId(draw(), "owner-crop-save")!.props.onClick(); return saved.at(-1); };
  return { draw, stage, save, listeners, drawn, picture, focused: () => focused, cancelled: () => cancelled };
}

test("crop step: a focusable canvas, a round preview, a zoom slider 1..4, Save and Cancel; both canvases show the same crop", (t) => {
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const r = cropRig();
  const v = r.draw();
  assert.ok(byId(v, "owner-crop"));
  const canvases = v.els.filter((e) => e.name === "canvas");
  assert.equal(canvases.length, 2);
  assert.equal(r.stage().props.tabIndex, 0);
  assert.match(r.stage().props["aria-label"], /arrow keys.*zoom/i);
  const zoom = byId(v, "owner-zoom")!;
  assert.deepEqual([zoom.props.type, zoom.props.min, zoom.props.max, zoom.props.value], ["range", 1, 4, 1]);
  assert.deepEqual(r.drawn.slice(0, 2), [[100, 0, 200, 200, 0, 0, 512, 512], [100, 0, 200, 200, 0, 0, 512, 512]]);
  assert.equal(r.focused(), 1, "the canvas takes the focus once");
  assert.deepEqual(r.save(), { x: 100, y: 0, side: 200 });
});

test("crop step: slider, keys, drag and pinch change what Save takes", (t) => {
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const r = cropRig();
  byId(r.draw(), "owner-zoom")!.props.onInput({ currentTarget: { value: "2" } });
  assert.deepEqual(r.save(), { x: 150, y: 50, side: 100 });
  let prevented = 0;
  r.stage().props.onKeyDown({ key: "ArrowRight", shiftKey: false, preventDefault: () => prevented++ });
  assert.deepEqual(r.save(), { x: 145, y: 50, side: 100 });
  r.stage().props.onKeyDown({ key: "Tab", shiftKey: false, preventDefault: () => prevented++ });
  r.stage().props.onKeyDown({ key: "-", ctrlKey: true, shiftKey: false, preventDefault: () => prevented++ });
  assert.equal(prevented, 1, "other keys and Ctrl with minus keep their meaning");
  const captured: number[] = [];
  const el = { getBoundingClientRect: () => ({ width: 200 }), setPointerCapture: (id: number) => captured.push(id) };
  const at = (pointerId: number, clientX: number, clientY: number) => ({ pointerId, clientX, clientY, button: 0, pointerType: "touch", currentTarget: el });
  r.stage().props.onPointerDown(at(1, 10, 10));
  r.stage().props.onPointerMove(at(1, 30, 10)); // 20 view px = 10 picture px: the window goes left
  assert.deepEqual(r.save(), { x: 135, y: 50, side: 100 });
  r.stage().props.onPointerDown(at(2, 130, 10));
  r.stage().props.onPointerMove(at(2, 230, 10)); // the fingers go from 100 to 200 apart: twice the zoom
  assert.equal((r.save() as { side: number }).side, 50);
  r.stage().props.onPointerUp(at(1, 30, 10));
  r.stage().props.onPointerUp(at(2, 230, 10));
  const before = r.save();
  r.stage().props.onPointerMove(at(1, 90, 90));
  assert.deepEqual(r.save(), before, "a lifted pointer moves nothing");
  assert.deepEqual(captured, [1, 2]);
  r.stage().props.onPointerDown({ ...at(3, 0, 0), pointerType: "mouse", button: 2 });
  assert.deepEqual(captured, [1, 2], "the right button does not drag");
});

test("crop step: busy disables Save, locked disables Cancel too", (t) => {
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  let v = cropRig({ busy: true }).draw();
  assert.equal(byId(v, "owner-crop-save")!.props.disabled, true);
  assert.equal(byId(v, "owner-crop-cancel")!.props.disabled, false);
  v = cropRig({ busy: true, locked: true }).draw();
  assert.equal(byId(v, "owner-crop-cancel")!.props.disabled, true);
});

test("crop step: Escape cancels in the window capture phase (before the settings panel closes); leaving frees the picture", (t) => {
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const r = cropRig();
  r.draw();
  assert.equal(r.listeners.length, 1);
  const [l] = r.listeners;
  assert.deepEqual([l!.type, l!.capture], ["keydown", true]);
  let stopped = 0;
  l!.fn({ key: "a", stopPropagation: () => stopped++, preventDefault() {} });
  assert.deepEqual([stopped, r.cancelled()], [0, 0]);
  l!.fn({ key: "Escape", stopPropagation: () => stopped++, preventDefault() {} });
  assert.deepEqual([stopped, r.cancelled()], [1, 1]);
  unmount();
  assert.equal(r.listeners.length, 0);
  assert.deepEqual([r.picture.width, r.picture.height], [0, 0]);
});

// --- the card ---

function cardRig(status = 200) {
  fresh();
  push(DEFAULT_OWNER);
  const sent: any[] = [];
  const uploads: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  const w = globalThis as Record<string, unknown>;
  const realFetch = globalThis.fetch;
  w.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
  w.document = { documentElement: {}, createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillStyle: "", fillRect() {}, drawImage() {} }), toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array(9)])) }) };
  w.getComputedStyle = () => ({ getPropertyValue: () => "black" });
  const rig = {
    sent, uploads, status,
    draw: () => { const v = render(OwnerControl, {}); flush(); return v; },
    crop: () => rig.draw().els.find((e) => e.name === "OwnerCrop"),
    pick: async (name = "me.jpg") => {
      byId(rig.draw(), "owner-file")!.props.onChange({ currentTarget: { files: [new File(["x"], name)], value: "x" } });
      await ticks();
    },
    save: async () => { rig.crop()!.props.onSave({ x: 0, y: 0, side: 600 }); await ticks(); },
    line: () => { const s = byId(rig.draw(), "owner-status")!; return [s.props["data-kind"], walk(s.props.children).text.join("")]; },
    done: () => { unmount(); setTransport(undefined); push(DEFAULT_OWNER); globalThis.fetch = realFetch; for (const k of ["createImageBitmap", "document", "getComputedStyle"]) Reflect.deleteProperty(globalThis, k); },
  };
  globalThis.fetch = (async (url: string) => { uploads.push(url); return new Response(`{"v":"${V}"}`, { status: rig.status }); }) as never;
  return rig;
}

test("card: the avatar is a button (first focus), one file input for it and for Upload, Restore default only with a custom picture", (t) => {
  const r = cardRig();
  t.after(r.done);
  let v = r.draw();
  const avatar = byId(v, "owner-avatar")!;
  assert.equal(avatar.name, "button");
  assert.equal(avatar.props["data-first-focus"], true);
  assert.ok(avatar.props["aria-label"]);
  const inputs = v.els.filter((e) => e.name === "input" && e.props.type === "file");
  assert.equal(inputs.length, 1);
  assert.deepEqual([inputs[0]!.props["data-testid"], inputs[0]!.props.accept, inputs[0]!.props.capture], ["owner-file", "image/jpeg,image/png,image/webp", undefined]);
  let clicks = 0;
  inputs[0]!.props.ref.current = { click: () => clicks++ };
  byId(r.draw(), "owner-avatar")!.props.onClick();
  assert.equal(clicks, 1);
  assert.ok(byId(v, "owner-pick"));
  assert.ok(byId(v, "owner-name"));
  assert.equal(byId(v, "owner-default"), undefined);
  assert.match(v.text.join("|"), /Display name.*Upload picture/);
  push({ name: "", avatar: V });
  v = r.draw();
  assert.match(v.text.join("|"), /Restore default/);
  byId(v, "owner-default")!.props.onClick();
  assert.deepEqual(r.sent, [{ t: "settings.put", key: "owner", value: { name: "", avatar: "" } }]);
  push(DEFAULT_OWNER);
});

test("card: choosing a picture opens the crop step and sends nothing; Cancel drops it", async (t) => {
  const r = cardRig();
  t.after(r.done);
  await r.pick();
  assert.ok(r.crop(), "the crop step replaces the card");
  assert.equal(byId(r.draw(), "owner-avatar"), undefined);
  assert.deepEqual([r.uploads, r.sent], [[], []]);
  r.crop()!.props.onCancel();
  assert.equal(r.crop(), undefined);
  assert.ok(byId(r.draw(), "owner-avatar"));
  assert.deepEqual([r.uploads, r.sent], [[], []]);
});

test("card: a picture the browser cannot read says so and stays on the card", async (t) => {
  const r = cardRig();
  t.after(r.done);
  await r.pick("bad.svg");
  assert.equal(r.crop(), undefined);
  assert.deepEqual(r.line(), ["error", "This browser cannot read that picture. Try a JPEG or PNG."]);
});

test("card: Save uploads, puts, and closes the crop step when the server confirms", async (t) => {
  const r = cardRig();
  t.after(r.done);
  await r.pick();
  await r.save();
  assert.deepEqual(r.uploads, ["/api/background"]);
  assert.deepEqual(r.sent, [{ t: "settings.put", key: "owner", value: { name: "", avatar: V } }]);
  assert.deepEqual([r.crop()!.props.busy, r.crop()!.props.locked], [true, true], "sent: nothing left to cancel");
  assert.deepEqual(r.line(), ["saving", "Saving…"]);
  push({ name: "", avatar: V });
  r.draw(); // the effect sees "saved"
  assert.equal(r.crop(), undefined);
  assert.deepEqual(r.line(), ["saved", "Saved"]);
});

test("card: a failed upload or a refused put keeps the crop step, the stored picture and a working Save", async (t) => {
  const r = cardRig(500);
  t.after(r.done);
  await r.pick();
  await r.save();
  assert.equal(r.crop()!.props.busy, false);
  assert.deepEqual(r.line(), ["error", "The upload failed. Try again in a few minutes."]);
  assert.deepEqual([r.sent, owner.get().avatar], [[], ""]);
  r.status = 200;
  await r.save();
  assert.equal(r.sent.length, 1);
  settingsHooks.error!("internal" as never, "owner");
  r.draw();
  assert.equal(r.crop()!.props.busy, false);
  assert.equal(r.crop()!.props.locked, false);
  assert.deepEqual(r.line(), ["error", "Could not save your name and picture (internal)."]);
  assert.equal(owner.get().avatar, "", "the old picture is back");
  r.crop()!.props.onCancel();
});

test("card: the same picture again closes at once; Cancel or leaving during the upload sends no setting", async (t) => {
  const r = cardRig();
  t.after(r.done);
  push({ name: "", avatar: V });
  await r.pick();
  await r.save();
  assert.equal(r.crop(), undefined);
  assert.equal(r.sent.length, 0);
  push(DEFAULT_OWNER);
  await r.pick();
  r.crop()!.props.onSave({ x: 0, y: 0, side: 600 });
  r.crop()!.props.onCancel();
  await ticks();
  assert.equal(r.crop(), undefined);
  await r.pick();
  r.crop()!.props.onSave({ x: 0, y: 0, side: 600 });
  unmount(); // settings closed
  await ticks();
  assert.equal(r.sent.length, 0);
});

test("card: Cancel or leaving during the upload aborts the request; every Save gets its own signal", async (t) => {
  const r = cardRig();
  t.after(r.done);
  const signals: AbortSignal[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => new Promise<Response>((_ok, fail) => {
    signals.push(init.signal!);
    init.signal!.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError")));
  })) as never;
  await r.pick();
  await r.save();
  assert.deepEqual(signals.map((x) => x.aborted), [false]);
  r.crop()!.props.onCancel(); // the Cancel button and Escape both come here
  assert.equal(signals[0]!.aborted, true);
  await ticks();
  await r.pick();
  await r.save();
  assert.deepEqual(signals.map((x) => x.aborted), [true, false]);
  unmount(); // settings closed
  assert.equal(signals[1]!.aborted, true);
  await ticks();
  assert.equal(r.sent.length, 0);
});

test("card: a dropped file opens the crop step; a dropped link is not touched", async (t) => {
  const r = cardRig();
  t.after(r.done);
  const zone = () => r.draw().els.find((e) => e.props.onDrop)!;
  let prevented = 0;
  const ev = (types: string[], files: File[]) => ({ preventDefault: () => prevented++, dataTransfer: { types, files, getData: () => { throw new Error("never read a URL"); } } });
  zone().props.onDragOver(ev(["text/uri-list"], []));
  zone().props.onDrop(ev(["text/uri-list"], []));
  await ticks();
  assert.equal(prevented, 0);
  assert.equal(r.crop(), undefined);
  zone().props.onDragOver(ev(["Files"], []));
  zone().props.onDrop(ev(["Files"], [new File(["x"], "a.png"), new File(["y"], "b.png")]));
  await ticks();
  assert.equal(prevented, 2);
  assert.ok(r.crop());
  r.crop()!.props.onCancel();
});

test("profile CSS: the 6rem avatar, no touch scrolling on the crop canvas only, 44px targets and a stacked card on a phone, tokens only", async () => {
  const { cssFile } = await import("./csssource.ts");
  const raw = cssFile("pages.css");
  const css = raw.slice(raw.indexOf("/* Settings > Appearance > Your profile")).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.owner-av\.is-96\s*{[^}]*width:\s*6rem;[^}]*height:\s*6rem/);
  assert.deepEqual([...css.matchAll(/([^{}]+){[^}]*touch-action:\s*none/g)].map((m) => m[1]!.trim()), [".owner-stage canvas"]);
  const phone = css.slice(css.indexOf("@media (max-width: 719px)"));
  assert.match(phone, /\.owner-card, \.owner-crop\s*{[^}]*flex-direction:\s*column/);
  assert.match(phone, /min-height:\s*2\.75rem/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|!important|transition|animation/);
});

test("profile CSS: the empty status line takes no room, the section keeps a gap above it when scrolled to, the phone card is centred [lc91-f P2-3..5]", async () => {
  const { cssFile } = await import("./csssource.ts");
  const css = cssFile("pages.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.settings-section\s*\{[^}]*scroll-margin-top:\s*var\(--space-4\)/);
  assert.match(css, /\.owner-control \.bg-status:empty\s*\{[^}]*position:\s*absolute/); // still the live region
  const phone = css.slice(css.indexOf("@media (max-width: 719px)", css.indexOf(".owner-stage")));
  assert.match(phone, /\.owner-name\s*\{[^}]*max-width:\s*none/);
  assert.match(phone, /\.owner-fields \.bg-picture\s*\{[^}]*justify-content:\s*center/);
});

test("profile CSS: Save and Cancel of the crop step have one width, stacked beside the picture and side by side on a phone [lc91-i]", async () => {
  const { cssFile } = await import("./csssource.ts");
  const css = cssFile("pages.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const at = css.indexOf("@media (max-width: 719px)", css.indexOf(".owner-stage"));
  assert.match(css.slice(0, at), /\.owner-crop \.bg-picture\s*\{\s*display:\s*grid;?\s*\}/);
  assert.match(css.slice(at), /\.owner-crop \.bg-picture\s*\{[^}]*grid-auto-flow:\s*column;[^}]*grid-auto-columns:\s*1fr/);
});
