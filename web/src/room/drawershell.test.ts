// The drawer shell [lc74 T1]: one vertical scroller, mounted beside the room scroller, everything behind it inert.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roomCssSource } from "../csssource.ts";
import { lockBehind } from "./useModalLock.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = `${roomCssSource()}\n${read("../markdown.css")}`.replace(/\/\*[\s\S]*?\*\//g, "");
/** [selector, body] of every rule; an @media head is dropped, its rules are read like the others. */
const rules: Array<[string, string]> = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => m[1]!.split(",").map((s): [string, string] => [s.trim(), m[2]!]));
const sources = ["AgentDrawer.tsx", "DrawerHeader.tsx", "DrawerFoot.tsx", "TaskStrip.tsx", "ConversationView.tsx", "RoomComposer.tsx", "../Markdown.tsx", "../mdrender.ts"];
const used = new Set(sources.flatMap((f) => read(f).match(/(?<![\w-])(?:r|md)-[a-z0-9-]+/g) ?? []));
const decl = (body: string, prop: string): string | undefined => [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`, "g"))].pop()?.[1]?.trim();
/** Does the rule make a box that can scroll down? `overflow-x: auto` alone computes overflow-y to auto. */
const scrollsY = (body: string): boolean => {
  const y = decl(body, "overflow-y") ?? decl(body, "overflow")?.split(/\s+/).pop();
  return /auto|scroll/.test(y ?? "") || (y === undefined && /auto|scroll/.test(decl(body, "overflow-x") ?? ""));
};

test("CSS that applies to the drawer: only .r-body scrolls vertically (the textarea edits its own text)", () => {
  const bad = rules.filter(([sel, body]) => {
    const last = sel.split(/[\s>+~]+/).pop()!;
    if (!(last.match(/(?:r|md)-[a-z0-9-]+/g) ?? []).some((c) => used.has(c)) || !scrollsY(body)) return false;
    if (last === ".r-body" || last === ".r-reply-text") return false;
    return !rules.some(([s, b]) => s === `.r-drawer ${sel}` && /hidden|visible/.test(decl(b, "overflow-y") ?? decl(b, "overflow") ?? "")); // neutralised inside the drawer
  }).map(([sel]) => sel);
  assert.deepEqual(bad, []);
  const body = rules.filter(([s]) => s === ".r-body").map(([, b]) => b).join(";");
  assert.equal(decl(body, "overflow-y"), "auto");
  assert.equal(decl(body, "min-height"), "0");
  assert.equal(decl(body, "overscroll-behavior"), "contain");
});

test("the drawer is a sibling after the room scroller, not a child of it; the room keeps its place under the lock", () => {
  assert.doesNotMatch(read("Roster.tsx"), /AgentDrawer/);
  const page = read("RoomPage.tsx");
  assert.ok(page.indexOf("<AgentDrawer") > page.indexOf("</main>"), "after </main>");
  assert.match(css, /\.r-main\s*\{[^}]*scrollbar-gutter:\s*stable/);
  assert.match(css, /\.r-main\[inert\]\s*\{[^}]*overflow:\s*hidden/);
});

test("lockBehind: everything beside the drawer up to .shell is inert, never the scrim; release undoes only its own", () => {
  type El = { name: string; classList: { contains: (c: string) => boolean }; parentElement: El | null; children: El[]; attrs: Set<string>; hasAttribute: (a: string) => boolean; setAttribute: (a: string) => void; removeAttribute: (a: string) => void };
  const el = (name: string, ...children: El[]): El => {
    const attrs = new Set<string>();
    const e: El = { name, classList: { contains: (c) => name === c }, parentElement: null, children, attrs, hasAttribute: (a) => attrs.has(a), setAttribute: (a) => void attrs.add(a), removeAttribute: (a) => void attrs.delete(a) };
    for (const c of children) c.parentElement = e;
    return e;
  };
  const drawer = el("r-drawer"), scrim = el("r-scrim"), main = el("r-main"), side = el("sidebar"), already = el("banner"), top = el("top"), outside = el("settings");
  already.attrs.add("inert");
  const shell = el("shell", side, el("work", top, already, el("room", main, scrim, drawer)));
  el("app", shell, outside);
  const release = lockBehind(drawer as unknown as HTMLElement);
  const inert = () => [main, side, already, top, scrim, drawer, shell, outside].filter((e) => e.attrs.has("inert")).map((e) => e.name);
  assert.deepEqual(inert(), ["r-main", "sidebar", "banner", "top"]);
  release();
  assert.deepEqual(inert(), ["banner"]);
});

test("one hold site of the thread poll, taken by the drawer itself (a tab switch never reloads)", () => {
  assert.equal((sources.map(read).join("\n").match(/holdThread\(/g) ?? []).length, 1);
  assert.match(read("AgentDrawer.tsx"), /useThreadHold\(session, pane\)/);
});

test("tabs: a tablist with three tabs, arrow keys, aria-selected; the body is their tabpanel", () => {
  const d = read("AgentDrawer.tsx");
  for (const re of [/role="tablist"/, /role="tab"/, /aria-selected=\{/, /ArrowRight/, /ArrowLeft/, /role="tabpanel"/, /data-testid=\{`room-drawer-tab-\$\{/, /data-testid="room-drawer-body"/, /onWheel=\{/]) assert.match(d, re);
});
