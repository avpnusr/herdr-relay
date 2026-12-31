// [lc90 t7] The owner's name and avatar: the client state, the avatar upload and every surface that shows the owner. Rendered as vnode trees (.tsx through rolldown, no DOM).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { DEFAULT_OWNER } from "../../src/shared/owner.ts";
import { settingsHooks } from "./store.ts";

interface Runtime { cells: unknown[]; at: number }
const g = globalThis as unknown as { hk: Runtime };
g.hk = { cells: [], at: 0 };
const HOOKS = "data:text/javascript," + [
  "export const useState=(v)=>{const h=globalThis.hk;const i=h.at++;if(!(i in h.cells))h.cells[i]=typeof v==='function'?v():v;return [h.cells[i],(n)=>{h.cells[i]=typeof n==='function'?n(h.cells[i]):n}]};",
  "export const useRef=(v)=>{const h=globalThis.hk;const i=h.at++;return h.cells[i]??={current:v}};",
  "export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;export const useId=()=>'id';",
].join("");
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
await import("./settingsstore.ts"); // wires the `settings` push
const { AVATAR_MAX_BYTES, loadPicture, owner, ownerName, ownerStatus, saveAvatar, saveOwner } = await import("./owner.ts");
const { setTransport } = await import("./store.ts");
const { BG_MAX_INPUT } = await import("./bgimage.ts");
const { OwnerAvatar } = await import("./OwnerAvatar.tsx");

type El = { name: string; props: Record<string, any> };
function walk(node: unknown, out: { els: El[]; text: string[] } = { els: [], text: [] }): { els: El[]; text: string[] } {
  if (Array.isArray(node)) for (const n of node) walk(n, out);
  else if (typeof node === "string" || typeof node === "number") out.text.push(`${node}`);
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, any> };
    if (type === Fragment) return walk(props.children, out);
    out.els.push({ name: typeof type === "function" ? type.name : String(type), props });
    if (typeof type !== "function") walk(props.children, out);
  }
  return out;
}
const render = (f: (p: any) => unknown, props: object) => { g.hk.at = 0; return walk(f(props)); };
const fresh = (): void => { g.hk = { cells: [], at: 0 }; };
const push = (o: unknown): void => settingsHooks.push!({ owner: o } as never);
const V = "0123456789abcdef";
const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("ownerName: the custom name, else 'You'; the pushed setting is validated", () => {
  assert.equal(ownerName(), "You");
  push({ name: "Sam", avatar: "" });
  assert.equal(ownerName(), "Sam");
  push({ name: "a‮b", avatar: "" }); // hostile: ignored
  assert.equal(ownerName(), "Sam");
  push(DEFAULT_OWNER);
  assert.equal(ownerName(), "You");
});

test("saveOwner: the whole value as settings.put; an invalid one is not sent; an unchanged one is not sent", () => {
  push(DEFAULT_OWNER);
  assert.equal(saveOwner({ name: "bad\nname", avatar: "" }), false);
  assert.equal(owner.get().name, "");
  assert.equal(saveOwner(DEFAULT_OWNER), true, "unchanged: nothing to send");
  assert.equal(ownerStatus.get().kind, "idle");
  assert.equal(saveOwner({ name: "Sam", avatar: "" }), false, "no socket in a test");
  assert.equal(ownerStatus.get().text, "Not connected.");
  assert.equal(owner.get().name, "", "back to the confirmed value");
});

interface Canvas { width: number; height: number; drawn: unknown[][] }
/** Stubbed browser globals for the picture pipeline: every canvas records its drawImage numbers; `sizes` are the JPEG sizes per encoder call. */
function browser(bitmap: { width: number; height: number }, sizes: number[] = [10]): { canvases: Canvas[]; closes: number; decodes: number } {
  const r = { canvases: [] as Canvas[], closes: 0, decodes: 0 };
  const w = globalThis as Record<string, unknown>;
  let n = 0;
  w.createImageBitmap = async () => { r.decodes++; return { ...bitmap, close: () => { r.closes++; } }; };
  w.document = {
    documentElement: {},
    createElement: () => {
      const c = { width: 0, height: 0, drawn: [] as unknown[][], getContext: () => ({ fillStyle: "", fillRect() {}, drawImage: (_i: unknown, ...a: number[]) => { c.drawn.push(a); } }), toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array(sizes[n++] ?? sizes.at(-1)!)])) };
      r.canvases.push(c);
      return c;
    },
  };
  w.getComputedStyle = () => ({ getPropertyValue: () => "black" });
  return r;
}
const unbrowser = (): void => { for (const k of ["createImageBitmap", "document", "getComputedStyle"]) Reflect.deleteProperty(globalThis, k); };

test("loadPicture: decoded once into a work canvas of at most 2048 px, the bitmap closed; a small picture is not upscaled", async (t) => {
  t.after(unbrowser);
  let r = browser({ width: 4000, height: 3000 });
  const big = await loadPicture(new File(["x"], "a.jpg"));
  assert.equal(typeof big, "object");
  assert.deepEqual([(big as unknown as Canvas).width, (big as unknown as Canvas).height, (big as unknown as Canvas).drawn, r.closes], [2048, 1536, [[0, 0, 2048, 1536]], 1]);
  r = browser({ width: 200, height: 100 });
  const small = await loadPicture(new File(["x"], "a.png")) as unknown as Canvas;
  assert.deepEqual([small.width, small.height], [200, 100]);
  r = browser({ width: 200, height: 100 });
  assert.equal(await loadPicture(new File(["<svg/>"], "a.svg")), "cannot_read");
  assert.equal(await loadPicture({ size: BG_MAX_INPUT + 1, type: "image/jpeg", name: "a.jpg" } as File), "too_big_input");
  assert.equal(r.decodes, 0, "neither is decoded");
});

const work = (): HTMLCanvasElement => ({ width: 1000, height: 800 }) as HTMLCanvasElement;
const rect = { x: 100, y: 50, side: 700 };
const live = (): AbortSignal => new AbortController().signal;

test("saveAvatar: the crop as a square of at most 512 px and 200 KiB, uploaded, then put with the current name", async (t) => {
  t.after(unbrowser);
  t.after(() => { setTransport(undefined); push(DEFAULT_OWNER); });
  assert.equal(AVATAR_MAX_BYTES, 200 * 1024);
  push({ name: "Sam", avatar: "" });
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  const r = browser({ width: 1, height: 1 }, [AVATAR_MAX_BYTES + 1, AVATAR_MAX_BYTES]);
  let uploaded: Blob | undefined;
  assert.equal(await saveAvatar(work(), rect, live(), async (b) => { uploaded = b; return { v: V }; }), "sent");
  assert.equal(uploaded?.size, AVATAR_MAX_BYTES, "the next quality step was taken");
  assert.deepEqual(r.canvases[0]!.drawn, [[100, 50, 700, 700, 0, 0, 512, 512]]);
  assert.deepEqual(sent, [{ t: "settings.put", key: "owner", value: { name: "Sam", avatar: V } }]);
  push({ name: "Sam", avatar: V });
  assert.equal(await saveAvatar(work(), rect, live(), async () => ({ v: V })), "same", "the server would not answer an unchanged put");
  assert.equal(sent.length, 1);
});

test("saveAvatar: a failure or a cancel changes nothing", async (t) => {
  t.after(unbrowser);
  t.after(() => { setTransport(undefined); push(DEFAULT_OWNER); });
  push({ name: "Sam", avatar: "" });
  const sent: unknown[] = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  browser({ width: 1, height: 1 });
  assert.equal(await saveAvatar(work(), rect, live(), async () => "full"), "full");
  assert.equal(await saveAvatar(work(), rect, AbortSignal.abort(), async () => { throw new Error("cancelled before the upload"); }), "dropped");
  const late = new AbortController();
  assert.equal(await saveAvatar(work(), rect, late.signal, async () => { late.abort(); return { v: V }; }), "dropped", "cancelled during the upload: no put");
  assert.deepEqual([sent, owner.get().avatar], [[], ""]);
  setTransport(undefined);
  assert.equal(await saveAvatar(work(), rect, live(), async () => ({ v: V })), "not_connected");
  assert.equal(owner.get().avatar, "", "the old picture stays");
  browser({ width: 1, height: 1 }, [AVATAR_MAX_BYTES + 1]);
  assert.equal(await saveAvatar(work(), rect, live(), async () => { throw new Error("not uploaded"); }), "too_big_output");
});

test("saveAvatar: the signal reaches the upload's fetch; an abort ends the request and is not an error", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { unbrowser(); globalThis.fetch = realFetch; });
  push(DEFAULT_OWNER);
  browser({ width: 1, height: 1 });
  const ac = new AbortController();
  let seen: AbortSignal | undefined;
  globalThis.fetch = ((_url: string, init: RequestInit) => new Promise<Response>((_ok, fail) => {
    seen = init.signal ?? undefined;
    seen?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError")));
    ac.abort();
  })) as never;
  assert.equal(await saveAvatar(work(), rect, ac.signal), "dropped");
  assert.equal(seen, ac.signal);
});

test("OwnerAvatar: the default art, a custom picture shown round, and the default art when it fails to load", () => {
  push(DEFAULT_OWNER);
  fresh();
  let img = render(OwnerAvatar, { size: 20 }).els[0]!;
  assert.equal(img.name, "img");
  assert.equal(img.props.src, "./avatars/owner.webp");
  assert.equal(img.props.alt, "");
  assert.equal(img.props.class, "owner-av is-20");
  assert.equal(img.props.width, 20);
  push({ name: "", avatar: V });
  fresh();
  img = render(OwnerAvatar, { size: 40 }).els[0]!;
  assert.equal(img.props.src, `/api/bg?v=${V}`);
  assert.equal(img.props.class, "owner-av is-40 is-custom");
  img.props.onError();
  img = render(OwnerAvatar, { size: 40 }).els[0]!;
  assert.equal(img.props.src, "./avatars/owner.webp");
  assert.equal(img.props.class, "owner-av is-40");
  push(DEFAULT_OWNER);
  fresh();
  assert.equal(render(OwnerAvatar, { size: 96 }).els[0]!.props.class, "owner-av is-96");
  assert.ok(existsSync(new URL("../public/avatars/owner.webp", import.meta.url)));
});

test("decision inbox: the agent, then 'to' the owner with their picture and name", async () => {
  const { DecisionInbox } = await import("./room/DecisionInbox.tsx");
  push({ name: "Sam", avatar: "" });
  fresh();
  const v = render(DecisionInbox, { session: "s", all: false, coverage: { state: "complete", head: "", lines: [], sessions: 1 }, others: 0, narrow: false, now: 2000, trees: new Map(), cards: [], assistants: { read: "read", rows: [] }, onOpen: () => {}, items: [{ key: "k", session: "s", pane: "p1", kind: "ask", since: 1000, ask: { id: "a", text: "Which?", since: 1000 } }] });
  assert.ok(v.els.some((e) => e.name === "OwnerAvatar" && e.props.size === 20));
  assert.match(v.text.join("|"), /→\|.*to.*\|Sam/);
  push(DEFAULT_OWNER);
});

test("activity: the owner's picture on 'Message from you' only; the sentence keeps 'you'", async () => {
  const { ActivityTab } = await import("./room/ActivityTab.tsx");
  push({ name: "Sam", avatar: "" });
  fresh();
  const entries = [
    { k: "you", at: 1000, text: "Go on" },
    { k: "tool", at: 2000, name: "read", gist: "a.ts" },
  ];
  const v = render(ActivityTab, { card: { paneId: "p1", role: "backend", label: "Kit" }, session: "s", cards: [], now: 3000, entries });
  assert.ok(v.text.join("|").includes("Message from you"));
  assert.equal(v.els.filter((e) => e.name === "OwnerAvatar").length, 1);
});

test("search: the sender label is the owner's name; 'you' stays the sender id", async () => {
  const { findRows } = await import("./room/convsearch.ts");
  const items = [{ kind: "bubble", who: "you", at: 1, text: "hi", truncated: false }] as never;
  assert.deepEqual(findRows(items, ["a"], "Milo", "Sam").map((r) => [r.from, r.who]), [["you", "Sam"]]);
  assert.deepEqual(findRows(items, ["a"], "Milo").map((r) => r.who), ["You"]);
});

test("sidebar foot and phone More: the picture instead of the 'You' disc", () => {
  for (const f of ["SidebarFoot.tsx", "MoreSheet.tsx"]) {
    assert.match(read(f), /<OwnerAvatar size=\{28\} \/><span>Account<\/span>/, f);
    assert.doesNotMatch(read(f), /side-me\b/, f);
  }
});

test("conversation: picture and name on the owner's bubbles and on the just-sent echo; the composer has the picture beside it", () => {
  const view = read("room/ConversationView.tsx");
  assert.match(view, /const you = <><OwnerAvatar size=\{28\} \/>\{ownerName\(me\)\}<\/>;/);
  assert.match(view, /data-testid="conv-echo">\s*\{i === 0 && <strong class="r-conv-who" dir="auto">\{you\}<\/strong>\}/);
  assert.match(view, /\{it\.who === "you" \? you : label\}/);
  assert.match(read("room/useConvSearch.ts"), /findRows\(items, keys, label, ownerName\(me\)\)/); // the search rows are built there [lc91 b]
  assert.match(read("room/RoomComposer.tsx"), /<div class="r-bar">\s*<OwnerAvatar size=\{28\} \/>/);
});
