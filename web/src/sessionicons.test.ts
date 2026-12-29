// [lc126-f1] Every session has its own icon: letters and a colour from its name, or the owner's picture; top left of the sidebar and in the rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mount } from "./setup/uiharness.ts";
import { blockOf, contrast, stripComments } from "./colortest.ts";
import { cssFile } from "./csssource.ts";
import { pendings } from "./pendingsetting.ts";

const { iconColour, iconLetters, saveSessionIcons, sessionIcons, sessionIconsStatus, withIcon, withoutIcon } = await import("./sessionicons.ts");
const { SessionIcon } = await import("./SessionIcon.tsx");

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const V = "a".repeat(16);
const full = (n = 64): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, V]));

test("iconLetters: first letters of the first two parts, else the first two characters; a name of separators still shows something", () => {
  const want: [string, string][] = [["shop-api", "SA"], ["shop", "SH"], ["my.shop_api", "MS"], ["_a", "A"], ["a", "A"], ["-.-", "-."], ["a--b", "AB"], ["x1-2", "X2"]];
  for (const [name, letters] of want) assert.equal(iconLetters(name), letters, name);
});

test("iconColour: 0..5, the same for the same name, and names spread over all six", () => {
  const seen = new Set<number>();
  for (let i = 0; i < 100; i++) {
    const c = iconColour(`session-${i}`);
    assert.ok(Number.isInteger(c) && c >= 0 && c < 6);
    assert.equal(iconColour(`session-${i}`), c);
    seen.add(c);
  }
  assert.equal(seen.size, 6);
});

test("withIcon: entries of gone sessions are dropped only when a 65th would be added and the session list is loaded", () => {
  assert.deepEqual({ ...(withIcon({ gone: V }, "a", V, ["a"]) as object) }, { gone: V, a: V }, "kept: there is room");
  assert.equal(withIcon(full(), "new", V, []), "full", "an empty list says nothing about what is gone");
  assert.equal(withIcon(full(), "new", V, [...Object.keys(full()), "new"]), "full");
  const pruned = withIcon(full(), "new", V, ["s1", "new"]) as Record<string, string>;
  assert.deepEqual(Object.keys(pruned).sort(), ["new", "s1"]);
  const replaced = withIcon(full(), "s0", "b".repeat(16), ["s0"]) as Record<string, string>;
  assert.equal(Object.keys(replaced).length, 64, "another picture for a session that has one needs no room");
  assert.equal(replaced.s0, "b".repeat(16));
});

test("names like __proto__ and constructor are normal entries", () => {
  for (const name of ["__proto__", "constructor"]) {
    const next = withIcon({}, name, V, []) as Record<string, string>;
    assert.deepEqual(Object.keys(next), [name]);
    assert.equal(Object.getPrototypeOf(next), Object.prototype);
    assert.deepEqual(Object.keys(withoutIcon(next, name)), []);
  }
  assert.deepEqual({ ...withoutIcon({ a: V, b: V }, "a") }, { b: V });
});

test("the setting: known to the settings push before anything renders; an invalid or unchanged value is not sent; offline says so", () => {
  const pending = pendings.get("sessionIcons");
  assert.ok(pending);
  assert.equal(saveSessionIcons({}), true, "unchanged");
  assert.equal(saveSessionIcons({ a: "nope" }), false);
  assert.equal(saveSessionIcons({ a: V }), false, "no socket");
  assert.equal(sessionIconsStatus.get().kind, "error");
});

test("SessionIcon: letters and a colour; the owner's picture instead; a picture that does not load shows the letters", () => {
  sessionIcons.set({});
  const ui = mount(SessionIcon, { name: "shop-api", size: "row" });
  const icon = () => ui.find((n) => n.props["data-testid"] === "session-icon")!;
  assert.equal(icon().type, "span");
  assert.equal(icon().props["data-kind"], "auto");
  assert.equal(icon().props["data-colour"], iconColour("shop-api"));
  assert.equal(icon().props["aria-hidden"], "true");
  assert.equal(ui.text(), "SA");
  sessionIcons.set({ "shop-api": V });
  assert.equal(icon().type, "img");
  assert.equal(icon().props["data-kind"], "picture");
  assert.equal(icon().props.src, `/api/bg?v=${V}`);
  assert.equal(icon().props.alt, "");
  icon().props.onError();
  assert.equal(icon().props["data-kind"], "auto");
  sessionIcons.set({ "shop-api": "b".repeat(16) });
  assert.equal(icon().props["data-kind"], "picture", "a new picture is tried again");
  sessionIcons.set({});
  assert.equal(mount(SessionIcon, { name: "constructor", size: "brand" }).find((n) => n.props["data-testid"] === "session-icon")!.props["data-kind"], "auto");
});

test("the sidebar shows the icon top left for the session it points at, and in every listed row, not in a starting one", () => {
  const side = read("Sidebar.tsx");
  assert.match(side, /p\.sessions\.some\(\(s\) => s\.name === session\) \? <SessionIcon name=\{session\} size="brand" \/> : <Logo \/>/);
  const list = read("SessionList.tsx");
  assert.equal([...list.matchAll(/<Dot state=\{[^\n]+?\/>\s*<SessionIcon name=\{s\.name\} size="row" \/>\s*<span class="row-main">/g)].length, 2, "the row and the order row");
  assert.doesNotMatch(list.slice(list.indexOf("pendingRows(progress, sessions)")), /SessionIcon/);
  assert.doesNotMatch(cssFile("shell.css"), /\.is-rail \.sidebar \.row \.dot/, "a starting row has no icon: its dot stays in the middle of the rail");
});

test("six colours in every palette, the letters at 4.5 : 1 on each", () => {
  const base = stripComments(cssFile("base.css"));
  const shell = stripComments(cssFile("shell.css"));
  for (const selector of [':root, [data-palette="light"], [data-palette="auto"]', '[data-palette="dark"]', '[data-palette="contrast"]']) {
    const p = blockOf(base, selector);
    for (let i = 0; i < 6; i++) {
      const r = contrast(p.get("--on-sicon")!, p.get(`--sicon-${i}`)!);
      assert.ok(r >= 4.5, `${selector} --sicon-${i}: ${r.toFixed(2)}`);
    }
    assert.equal(new Set(Array.from({ length: 6 }, (_, i) => p.get(`--sicon-${i}`))).size, 6, selector);
  }
  for (let i = 0; i < 6; i++) assert.match(shell, new RegExp(`\\.session-icon\\[data-colour="${i}"\\] \\{ background: var\\(--sicon-${i}\\); \\}`));
});
