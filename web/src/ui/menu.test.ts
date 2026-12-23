// [lc91-a] The shared menu (ui/Menu.tsx): compiled by rolldown, `preact/hooks` replaced by recorders, a hand-made DOM. The top layer and real layout need a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { colorLiterals, stripComments } from "../colortest.ts";
import { cssFile } from "../csssource.ts";

type Fx = () => void | (() => void);
const fx: { layout: Fx[]; passive: Fx[] } = { layout: [], passive: [] };
(globalThis as any).__menufx = fx;
const HOOKS = "data:text/javascript,export const useRef=(v)=>({current:v});export const useLayoutEffect=(f)=>{globalThis.__menufx.layout.push(f)};export const useEffect=(f)=>{globalThis.__menufx.passive.push(f)};";
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /Menu\.tsx|useDismiss\.ts|useLatest\.ts/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { Menu, MenuItem, MenuSep } = await import("./Menu.tsx");

const listeners: Record<string, ((e: any) => void)[]> = {};
const target = (name: string) => ({
  addEventListener: (t: string, f: (e: any) => void) => { (listeners[`${name}:${t}`] ??= []).push(f); },
  removeEventListener: (t: string, f: (e: any) => void) => { listeners[`${name}:${t}`] = (listeners[`${name}:${t}`] ?? []).filter((x) => x !== f); },
});
const body = {};
const doc = { ...target("document"), body, activeElement: body as unknown, documentElement: { clientWidth: 390 } };
Object.assign(globalThis, { document: doc, window: { ...target("window"), innerHeight: 844, visualViewport: target("vv") }, Node: Object });

/** A menu row as the component sees it: `radio` rows are the choices under an `expanded` row. */
function row(attrs: Record<string, string> = {}, onClick: () => void = () => {}) {
  const el = { attrs, focus: () => { doc.activeElement = el; }, click: onClick, getAttribute: (n: string): string | null => attrs[n] ?? null };
  return el;
}
function open(rows: ReturnType<typeof row>[], more: { last?: boolean } = {}) {
  fx.layout = []; fx.passive = [];
  for (const k of Object.keys(listeners)) delete listeners[k];
  doc.activeElement = body;
  const log: string[] = [];
  const css: Record<string, string> = {};
  const anchor = { getBoundingClientRect: () => ({ left: 340, top: 10, bottom: 54, width: 44 }), focus: () => { log.push("anchor"); } };
  const el = {
    showPopover: () => { log.push("show"); },
    getBoundingClientRect: () => ({ width: 256, height: 200 }),
    style: { setProperty: (k: string, v: string) => { css[k] = v; } },
    querySelectorAll: (q: string) => { assert.equal(q, '[role="menuitem"], [role="menuitemradio"]'); return rows; },
    contains: (n: unknown) => rows.includes(n as never),
  };
  const within = { contains: () => false };
  const v = Menu({ id: "m", label: "More actions", anchor: { current: anchor as never }, within: { current: within as never }, onClose: () => { log.push("close"); }, children: null, ...more }) as any;
  v.ref.current = el;
  const clean = [...fx.layout, ...fx.passive].map((f) => f());
  const key = (k: string, at: number) => {
    const e = { key: k, target: rows[at], currentTarget: el, prevented: false, preventDefault: () => { e.prevented = true; } };
    v.props.onKeyDown(e);
    return e;
  };
  const rerender = () => { for (const f of fx.layout.slice(1)) f(); };
  const unmount = () => { for (const c of clean) if (typeof c === "function") c(); };
  return { v, log, css, key, rerender, unmount, at: () => rows.indexOf(doc.activeElement as never) };
}

test("panel: role menu, named, popover=manual, shown in the top layer and placed inside the view through the CSSOM", () => {
  const m = open([row(), row()]);
  assert.equal(m.v.type, "div");
  assert.equal(m.v.props.role, "menu");
  assert.equal(m.v.props.popover, "manual");
  assert.equal(m.v.props.id, "m");
  assert.equal(m.v.props["aria-label"], "More actions");
  assert.equal(m.v.props.style, undefined);
  assert.equal(m.log[0], "show");
  assert.deepEqual(m.css, { "--pop-x": "126px", "--pop-y": "62px" }); // 390 - 256 - 8; below the button
});

test("the first item takes the focus, the last with `last`", () => {
  const rows = [row(), row(), row()];
  assert.equal(open(rows).at(), 0);
  assert.equal(open(rows, { last: true }).at(), 2);
});

test("arrows wrap, Home and End, Tab closes without preventDefault", () => {
  const m = open([row(), row(), row()]);
  for (const [k, from, to] of [["ArrowDown", 0, 1], ["ArrowDown", 2, 0], ["ArrowUp", 0, 2], ["Home", 2, 0], ["End", 0, 2]] as const) {
    assert.equal(m.key(k, from).prevented, true, k);
    assert.equal(m.at(), to, `${k} from ${from}`);
  }
  assert.equal(m.key("a", 0).prevented, false);
  assert.ok(!m.log.includes("close"));
  assert.equal(m.key("Tab", 0).prevented, false);
  assert.ok(m.log.includes("close"));
});

test("ArrowRight opens the group and moves in after the render; ArrowLeft closes it and returns to its row", () => {
  let clicks = 0;
  const rows = [row({ "aria-expanded": "false" }), row({ role: "menuitemradio" }), row({ role: "menuitemradio" }), row()];
  rows[0]!.click = () => { clicks++; rows[0]!.attrs["aria-expanded"] = clicks % 2 === 1 ? "true" : "false"; };
  const m = open(rows);
  m.key("ArrowRight", 0);
  assert.equal(clicks, 1);
  m.rerender();
  assert.equal(m.at(), 1);
  m.key("ArrowRight", 0); // already open: just move in
  assert.equal(clicks, 1);
  assert.equal(m.at(), 1);
  m.key("ArrowLeft", 2);
  assert.equal(clicks, 2);
  assert.equal(m.at(), 0);
  assert.equal(m.key("ArrowLeft", 3).prevented, false, "a plain row has no group");
  assert.equal(m.key("ArrowRight", 3).prevented, false);
  assert.equal(clicks, 2);
});

test("Escape and a press outside call onClose (useDismiss)", () => {
  const m = open([row()]);
  for (const f of listeners["document:keydown"]!) f({ type: "keydown", key: "Escape", target: {} });
  for (const f of listeners["document:pointerdown"]!) f({ type: "pointerdown", target: {} });
  assert.equal(m.log.filter((l) => l === "close").length, 2);
});

test("placed again on window, visual viewport and scroll; all listeners go on close", () => {
  const m = open([row()]);
  for (const k of ["window:resize", "vv:resize", "window:scroll"]) assert.equal(listeners[k]?.length, 1, k);
  m.unmount();
  for (const [k, l] of Object.entries(listeners)) assert.equal(l.length, 0, k);
});

test("closing gives the focus back to the button only from the menu or from nowhere", () => {
  const rows = [row()];
  const inMenu = open(rows);
  inMenu.unmount();
  assert.ok(inMenu.log.includes("anchor"));
  const nowhere = open(rows);
  doc.activeElement = body;
  nowhere.unmount();
  assert.ok(nowhere.log.includes("anchor"));
  const elsewhere = open(rows);
  doc.activeElement = {};
  elsewhere.unmount();
  assert.ok(!elsewhere.log.includes("anchor"));
});

const parts = (v: any) => (v.props.children as any[]).filter(Boolean);

test("MenuItem: a button or a link with the same row, a fixed icon cell, DOM prop names kept", () => {
  const onClick = () => {};
  const b = MenuItem({ icon: "info", onClick, "data-testid": "x", children: "Details" }) as any;
  assert.equal(b.type, "button");
  assert.equal(b.props.type, "button");
  const a = MenuItem({ href: "#/s/a", onClick, children: "Terminal" }) as any;
  assert.equal(a.type, "a");
  assert.equal(a.props.href, "#/s/a");
  assert.equal(a.props.type, undefined);
  for (const x of [a, b]) {
    assert.equal(x.props.class, "ui-menu-i");
    assert.equal(x.props.role, "menuitem");
    assert.equal(x.props.tabIndex, -1);
    assert.equal(x.props.onClick, onClick);
    assert.equal(x.props["aria-checked"], undefined);
    assert.equal(x.props["aria-expanded"], undefined);
    assert.deepEqual(parts(x).map((p) => p.props.class), ["ui-menu-ic", "ui-menu-tx"]);
  }
  assert.equal(b.props["data-testid"], "x");
  assert.equal(parts(b)[0].props.children.props.name, "info");
  assert.ok(!parts(a)[0].props.children, "no icon: the cell stays, empty");
});

test("MenuItem: checked makes a radio with a check in the icon cell; expanded adds the chevron after the trail", () => {
  const on = MenuItem({ checked: true, onClick: () => {}, children: "Clean" }) as any;
  assert.equal(on.props.role, "menuitemradio");
  assert.equal(on.props["aria-checked"], true);
  assert.equal(parts(on)[0].props.children.props.name, "check");
  const off = MenuItem({ checked: false, onClick: () => {}, children: "Detailed" }) as any;
  assert.equal(off.props["aria-checked"], false);
  assert.ok(!parts(off)[0].props.children);
  for (const [expanded, name] of [[false, "chevron-right"], [true, "chevron-down"]] as const) {
    const g = MenuItem({ icon: "sliders", trail: "Clean", expanded, onClick: () => {}, children: "Reading mode" }) as any;
    assert.equal(g.props["aria-expanded"], expanded);
    const tr = parts(g)[2];
    assert.equal(tr.props.class, "ui-menu-tr");
    assert.equal(tr.props.children[0], "Clean");
    assert.equal(tr.props.children[1].props.name, name);
  }
});

test("MenuSep is a separator", () => {
  assert.equal((MenuSep() as any).props.role, "separator");
});

test("menu.css: one left-aligned grid row for links and buttons, fixed icon column, popover defaults reset, 44px on a phone, tokens only", () => {
  const css = stripComments(cssFile("ui/menu.css"));
  const row = /\n\.ui-menu \.ui-menu-i \{([^}]*)\}/.exec(css)![1]!;
  for (const d of [/display:\s*grid/, /grid-template-columns:\s*1\.25rem minmax\(0, 1fr\) auto/, /justify-content:\s*flex-start/, /align-items:\s*center/, /text-align:\s*start/, /width:\s*100%/, /text-decoration:\s*none/, /border:\s*0/, /min-height:\s*2\.5rem/]) assert.match(row, d);
  const panel = /\n\.ui-menu \{([^}]*)\}/.exec(css)![1]!;
  for (const d of [/position:\s*fixed/, /inset:\s*auto/, /left:\s*var\(--pop-x/, /top:\s*var\(--pop-y/, /margin:\s*0/, /width:\s*min\(16rem,/, /max-height:\s*calc\(100dvh - 16px\)/, /overflow:\s*auto/]) assert.match(panel, d);
  assert.doesNotMatch(panel, /display:/, "display only while open, or the browser's hiding is overridden");
  assert.match(css, /\.ui-menu:popover-open \{[^}]*flex-direction:\s*column/);
  assert.match(css, /@media \(max-width: 719px\), \(pointer: coarse\) \{\s*\.ui-menu \.ui-menu-i \{[^}]*min-height:\s*max\(2\.75rem, var\(--tap\)\)/);
  assert.match(css, /\.ui-menu-i \.r-ico \{[^}]*width:\s*1\.125rem/);
  assert.deepEqual(colorLiterals(css), []);
  assert.doesNotMatch(css, /font-size:\s*[\d.]+px|!important|z-index/);
});
