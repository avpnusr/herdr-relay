import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Backgrounds, BgChoice } from "../../src/shared/background.ts";
import { bgView } from "./background.ts";
import { applyBgView, type BgTarget } from "./useBackground.ts";

const V = "0123456789abcdef";
interface Stub extends BgTarget { attrs: Map<string, string>; props: Map<string, string>; setProps: number }
const stub = (): Stub => {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  const s: Stub = {
    attrs, props, setProps: 0,
    setAttribute: (n, v) => { attrs.set(n, v); },
    removeAttribute: (n) => { attrs.delete(n); },
    style: { setProperty: (n, v) => { s.setProps++; props.set(n, v); }, removeProperty: (n) => { props.delete(n); } },
  };
  return s;
};
const snap = (s: Stub) => JSON.stringify([[...s.attrs].sort(), [...s.props].sort()]);

test("a preset view sets data-bg, data-bgp and data-dim and removes --bg-image", () => {
  const el = stub();
  el.props.set("--bg-image", 'url("/api/bg?v=' + V + '")'); // left over from an earlier picture
  applyBgView(el, { bg: "preset", preset: 3, dim: "strong" });
  assert.deepEqual([...el.attrs], [["data-bg", "preset"], ["data-dim", "strong"], ["data-bgp", "3"]]);
  assert.equal(el.props.size, 0);
});

test("an image view sets data-bg, data-dim and --bg-image as url(\"...\"), and removes data-bgp", () => {
  const el = stub();
  el.attrs.set("data-bgp", "2");
  applyBgView(el, { bg: "image", dim: "subtle", url: `/api/bg?v=${V}` });
  assert.deepEqual([...el.attrs].sort(), [["data-bg", "image"], ["data-dim", "subtle"]]);
  assert.equal(el.props.get("--bg-image"), `url("/api/bg?v=${V}")`);
});

test("NO stale --bg-image: the same element given {} has every attribute and the property removed (two devices race)", () => {
  const el = stub();
  applyBgView(el, { bg: "image", dim: "strong", url: `/api/bg?v=${V}` });
  applyBgView(el, {});
  assert.equal(el.attrs.size, 0);
  assert.equal(el.props.size, 0);
  applyBgView(el, { bg: "image", dim: "medium", url: `/api/bg?v=${V}` });
  applyBgView(el, { bg: "preset", preset: 1, dim: "medium" });
  assert.equal(el.props.size, 0, "a preset after a picture drops the picture");
});

test("applying twice equals applying once", () => {
  for (const v of [{ bg: "preset", preset: 4, dim: "medium" }, { bg: "image", dim: "subtle", url: `/api/bg?v=${V}` }, {}] as const) {
    const a = stub(); applyBgView(a, v);
    const b = stub(); applyBgView(b, v); applyBgView(b, v);
    assert.equal(snap(a), snap(b));
  }
});

test("a hostile or malformed view never reaches setProperty or an attribute (the apply re-checks)", () => {
  for (const url of ['/api/bg?v=0123456789abcdef"); x{', "/api/bg?v=../x", "https://evil.example/x.jpg", "/api/bg?v=0123456789ABCDEF", "javascript:1", "", undefined]) {
    const el = stub();
    applyBgView(el, { bg: "image", dim: "medium", url: url as string });
    assert.equal(el.setProps, 0, String(url));
    assert.equal(el.attrs.size, 0, String(url));
  }
  for (const v of [{ bg: "preset", preset: 9, dim: "medium" }, { bg: "preset", dim: "medium" }, { bg: "preset", preset: 1, dim: 'x" onload="' }, { bg: "preset", preset: 1 }, { bg: "other", preset: 1, dim: "medium" }]) {
    const el = stub();
    el.attrs.set("data-bg", "preset");
    applyBgView(el, v as never);
    assert.equal(el.attrs.size, 0, JSON.stringify(v));
  }
});

test("route change: the view follows the session (own entry vs default) and a craftable hash falls to the default", () => {
  const b: Backgrounds = { default: { kind: "preset", id: 1, dim: "medium" }, sessions: Object.assign(Object.create(null), { a: { kind: "image", v: V, dim: "strong" } as BgChoice }) };
  const el = stub();
  applyBgView(el, bgView(b, "a", false));
  assert.equal(el.attrs.get("data-bg"), "image");
  applyBgView(el, bgView(b, "b", false));
  assert.deepEqual([...el.attrs].sort(), [["data-bg", "preset"], ["data-bgp", "1"], ["data-dim", "medium"]]);
  assert.equal(el.props.size, 0);
  applyBgView(el, bgView(b, "../x", false));
  assert.equal(el.attrs.get("data-bgp"), "1");
});

test("source: MainArea calls useBackground once, ABOVE the early return, with the mounted flag; only .main gets the ref; no style=", () => {
  const src = readFileSync(new URL("MainArea.tsx", import.meta.url), "utf8");
  assert.equal(src.match(/useBackground\(/g)?.length, 1);
  assert.ok(src.indexOf("useBackground(mainRef, session, tabNode !== undefined)") > 0);
  assert.ok(src.indexOf("useBackground(") < src.indexOf("This tab no longer exists"), "the cold load: the hook runs before the early return");
  assert.deepEqual([...src.matchAll(/ref=\{mainRef\}/g)].length, 1);
  assert.match(src, /<div class="main" ref=\{mainRef\}>/);
  assert.doesNotMatch(src, /\sstyle=/);
});

test("source: the hook is a layout effect keyed on the mounted flag and the view (the session is in the view); its cleanup clears", () => {
  const src = readFileSync(new URL("useBackground.ts", import.meta.url), "utf8");
  assert.match(src, /useLayoutEffect\(/);
  assert.match(src, /\[mounted, view\.bg, view\.preset, view\.dim, view\.url\]/);
  assert.match(src, /return \(\) => clear\(el\)/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML|setAttribute\("style"/);
});
