// lc67 C1-T4a: the foot of the 2.0 sidebar, pinned as source text (node cannot import .tsx; the pure parts are tested in sidebarentries.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { Fragment } from "preact";
import { transformSync } from "rolldown/utils";
import { panelOpen, takePanelSection } from "./panelstate.ts";
import { tabFor } from "./settingstabs.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const src = read("SidebarFoot.tsx");
const HOOKS = "data:text/javascript," + encodeURIComponent("export const useState=(v)=>globalThis.hk.useState(v);export const useRef=(v)=>globalThis.hk.useRef(v);export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;export const useId=()=>'id';");

test("Usage & budget is a link to #/usage [lc67 C2-T1c]; Diagnostics opens the settings panel at a section that exists", () => {
  assert.match(src, /<a class=\{`side-i\$\{usageCurrent \? " is-on" : ""\}`\} data-testid="side-usage" href=\{usageHref\(\)\} aria-current=\{usageCurrent \? "page" : undefined\} onClick=\{onNavigate\}>/);
  assert.doesNotMatch(src, /panel\("usage"\)/);
  assert.match(read("Sidebar.tsx"), /usageCurrent=\{p\.sel\.usage === true\}/);
  assert.match(src, /onClick=\{panel\("diagnostics"\)\}/);
  assert.match(src, /\{ onNavigate\(\); openPanel\(section\); \}/);
  assert.equal(tabFor("usage"), "quota", "the section id stays valid for the guard and alert rows");
  assert.equal(tabFor("diagnostics"), "diagnostics");
  assert.match(read("SettingsPanel.tsx"), /\{ id: "diagnostics", title: "System health"/);
  assert.match(src, /data-testid="side-diagnostics"/);
});

test("Settings keeps its test id and the handler the shell gives it (the shell returns the focus to `settings-open` when the panel closes)", () => {
  assert.match(src, /<button type="button" class="side-i" data-testid="settings-open" onClick=\{onSettings\}>/);
  assert.match(read("Shell.tsx"), /\[data-testid="settings-open"\]/);
});

test("Terminals is the entry the old sidebar had: same test id, the href of terminalsEntry, closes the drawer", () => {
  assert.match(src, /data-testid=\{terminals\.testid\} href=\{terminals\.href\}/);
  assert.match(src, /aria-current=\{terminals\.current \? "page" : undefined\} onClick=\{onNavigate\}/);
  assert.match(src, /terminals !== undefined/, "no showable session, no entry");
});

test("the connection indicator is the old one: same source (store.connection), same test id, a live status region with the words", () => {
  assert.match(src, /import \{ connection \} from "\.\/store\.ts"/);
  assert.match(src, /useSignal\(connection\)/);
  assert.match(src, /role="status" data-testid="sidebar-conn"/);
  assert.match(src, /conn === "up" \? "Connected" : "Reconnecting…"/);
  assert.throws(() => read("StatusBar.tsx"), /ENOENT/, "the status bar is gone: the sidebar foot is the one connection indicator [T5]");
});

// [lc91 D] rendered as a vnode tree: the account menu is the shared Menu, and Edit profile opens Settings at the profile section.
const ran: unknown[] = [];
async function renderFoot() {
  const cells: unknown[] = [];
  let at = 0;
  (globalThis as { hk?: unknown }).hk = {
    useState: (v: unknown) => { const i = at++; if (!(i in cells)) cells[i] = v; return [cells[i], (n: unknown) => { cells[i] = typeof n === "function" ? n(cells[i]) : n; }]; },
    useRef: (v: unknown) => { const i = at++; return (cells[i] ??= { current: v }); },
  };
  registerHooks({
    resolve(spec, context, next) { return spec === "preact/hooks" ? { url: HOOKS, shortCircuit: true } : next(spec, context); },
    load(url, context, next) {
      if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
      if (!url.endsWith(".tsx")) return next(url, context);
      return { format: "module", source: transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } }).code, shortCircuit: true };
    },
  });
  const { SidebarFoot } = await import("./SidebarFoot.tsx");
  const props = { browsers: 2, usageCurrent: false, onSettings() {}, onNavigate: () => ran.push("navigate"), onLogout: (all: boolean) => ran.push(all) };
  return () => { at = 0; return walk(SidebarFoot(props as never)); };
}
type El = { name: string; props: Record<string, any> };
function walk(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) for (const n of node) walk(n, out);
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, any> };
    if (type !== Fragment) out.push({ name: typeof type === "function" ? type.name : String(type), props });
    walk(props.children, out);
  }
  return out;
}

test("the account menu: the shared Menu with Edit profile, a separator, Log out, Log out all browsers; a choice closes it; Edit profile opens Settings at the profile", async () => {
  const draw = await renderFoot();
  const id = (t: string): El | undefined => draw().find((e) => e.props["data-testid"] === t);
  const menu = (): El | undefined => draw().find((e) => e.name === "Menu");
  const open = (): void => { id("side-account")!.props.onClick(); };
  assert.equal(menu(), undefined);
  assert.deepEqual([id("side-account")!.props["aria-haspopup"], id("side-account")!.props["aria-expanded"], id("side-account")!.props["aria-controls"]], ["menu", false, undefined]);
  open();
  assert.equal(id("side-account")!.props["aria-expanded"], true);
  assert.equal(id("side-account")!.props["aria-controls"], menu()!.props.id);
  assert.equal(menu()!.props.label, "Account menu");
  assert.equal(menu()!.props.last, false);
  const rows = draw().filter((e) => e.name === "MenuItem" || e.name === "MenuSep").map((e) => e.props["data-testid"] ?? e.name);
  assert.deepEqual(rows, ["side-edit-profile", "MenuSep", "side-logout", "side-logout-all"]);
  assert.equal(id("side-edit-profile")!.props.icon, "user");

  menu()!.props.onClose();
  assert.equal(menu(), undefined);
  open();
  id("side-account")!.props.onClick(); // the button toggles
  assert.equal(menu(), undefined);

  for (const [key, last] of [["ArrowDown", false], ["ArrowUp", true]] as const) {
    let prevented = 0;
    id("side-account")!.props.onKeyDown({ key, preventDefault: () => prevented++ });
    assert.deepEqual([menu()!.props.last, prevented], [last, 1], key);
    menu()!.props.onClose();
  }
  id("side-account")!.props.onKeyDown({ key: "Tab", preventDefault: () => assert.fail("Tab keeps its meaning") });
  assert.equal(menu(), undefined);

  for (const [row, want] of [["side-logout", [false]], ["side-logout-all", [true]]] as const) {
    ran.length = 0;
    open();
    id(row)!.props.onClick();
    assert.deepEqual([ran, menu()], [[...want], undefined], row);
  }
  ran.length = 0;
  open();
  takePanelSection();
  id("side-edit-profile")!.props.onClick();
  assert.deepEqual([ran, menu(), panelOpen.get(), takePanelSection()], [["navigate"], undefined, true, "you"]);
});

test("the foot: text only, no style attribute, no innerHTML, under 200 lines, mounted once by the Sidebar", () => {
  assert.doesNotMatch(src, /\sstyle=|innerHTML/);
  assert.ok(src.split("\n").length < 200);
  assert.equal((read("Sidebar.tsx").match(/<SidebarFoot\b/g) ?? []).length, 1);
});
