// lc67 C2-T4: the slim frame above the terminals' tab strip: back to the Team Room (same drawer), the session name, the Spaces menu.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frameView, plainLeftClick, reopenPane } from "./terminalsframe.ts";
import { cssFile } from "./csssource.ts";
import type { SpaceRow } from "./shellstate.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const row = (o: Partial<SpaceRow> & { workspaceId: string }): SpaceRow => ({ label: o.workspaceId, tabCount: 1, selected: false, firstTab: "t1", ...o });

test("the back link goes to the room of the session and never to a terminals route", () => {
  const v = frameView("acme", []);
  assert.equal(v.backHref, "#/s/acme/room");
  assert.doesNotMatch(v.backHref, /terminals|\/t\//);
  assert.equal(frameView("a b/ü", []).backHref, "#/s/a%20b%2F%C3%BC/room");
});

test("each space links to the first tab of that space; a space without a tab is left out", () => {
  const v = frameView("acme", [row({ workspaceId: "w1", firstTab: "w1:t1", selected: true }), row({ workspaceId: "w2", firstTab: "w2:t5" }), row({ workspaceId: "w3", firstTab: undefined, tabCount: 0 })]);
  assert.deepEqual(v.spaces.map((s) => [s.workspaceId, s.href, s.selected]), [["w1", "#/s/acme/t/w1%3At1", true], ["w2", "#/s/acme/t/w2%3At5", false]]);
});

test("reopenPane: the recorded pane of THIS session, else nothing", () => {
  assert.equal(reopenPane("acme", { session: "acme", pane: "w1:p2" }), "w1:p2");
  assert.equal(reopenPane("acme", { session: "beta", pane: "w1:p2" }), undefined, "another session's drawer is not reopened");
  assert.equal(reopenPane("acme", { session: "acme", pane: undefined }), undefined);
  assert.equal(reopenPane("acme", undefined), undefined);
});

test("plainLeftClick: a modified or non-primary click opens nothing in this tab", () => {
  const e = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  assert.equal(plainLeftClick(e), true);
  for (const k of ["ctrlKey", "metaKey", "shiftKey", "altKey"] as const) assert.equal(plainLeftClick({ ...e, [k]: true }), false, k);
  assert.equal(plainLeftClick({ ...e, button: 1 }), false);
});

test("TerminalsFrame: a link (no preventDefault), openAgent on a plain click, text nodes, no style, no innerHTML", () => {
  const src = strip(read("./TerminalsFrame.tsx"));
  assert.match(src, /<a\s[^>]*data-testid="terminals-back"[^>]*href=\{v\.backHref\}/s);
  assert.match(src, /openAgent\(session, pane\)/);
  assert.match(src, /plainLeftClick\(e\)/);
  assert.doesNotMatch(/<a\s[\s\S]*?<\/a>/.exec(src)?.[0] ?? "preventDefault", /preventDefault/, "the back link's hash navigation is its own");
  assert.match(src, /<Icon name="chevron-left" \/>/);
  assert.match(src, /<span class="tframe-session" data-testid="terminals-session" dir="auto">\{session\}<\/span>/);
  assert.doesNotMatch(src, /style=|innerHTML|dangerouslySetInnerHTML/);
  assert.doesNotMatch(src, /terminalsHref/);
  assert.doesNotMatch(src, /localStorage|sessionStorage/);
});

test("the Spaces menu: disclosure button (aria-expanded), useDismiss, closes when the focus leaves it (so Escape in a terminal never reaches it)", () => {
  const src = strip(read("./TerminalsFrame.tsx"));
  assert.match(src, /data-testid="terminals-spaces"[^>]*aria-expanded=\{open\}/s);
  assert.match(src, /aria-haspopup=/);
  assert.match(src, /useDismiss\(open, wrap, close\)/);
  assert.match(src, /onFocusOut=\{\(e\) => \{ if \(open && !wrap\.current\?\.contains\(e\.relatedTarget as Node \| null\)\) close\(\); \}\}/, "the focus leaving the menu closes it");
  assert.match(src, /data-testid="terminals-space"/);
  assert.match(src, /aria-current=\{s\.selected \? "true" : undefined\}/);
  assert.match(src, /e\.key === "Escape"\) \{ e\.preventDefault\(\); close\(\); toggle\.current\?\.focus\(\); \}/, "Escape inside the menu closes it and gives the focus back to the button");
  assert.match(src, /\{s\.label\}/);
});

test("the frame has NO drawer toggle of its own (the tab strip's is the one)", () => {
  assert.doesNotMatch(read("./TerminalsFrame.tsx"), /drawer-toggle/);
  const page = read("./TerminalsPage.tsx");
  assert.match(page, /<TerminalsFrame session=\{session\} tree=\{tree\} sel=\{sel\} \/>\s*<TabStrip/);
  assert.equal((read("./TabStrip.tsx").match(/data-testid="drawer-toggle"/g) ?? []).length, 1);
});

test("the CSS is in shell.css, every frame selector starts .tframe, tokens only, no !important, no px font, no terminal token", () => {
  const css = strip(cssFile("shell.css"));
  const block = css.slice(css.indexOf(".tframe {"));
  assert.ok(block.length > 0 && css.includes(".tframe {"));
  const rules = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  assert.ok(rules.length >= 8, "several frame rules");
  for (const r of rules) if (!r.sel.startsWith("@")) for (const part of r.sel.split(",")) assert.match(part.trim(), /^\.tframe/, part);
  const all = rules.map((r) => r.body).join("\n");
  assert.doesNotMatch(all, /!important/);
  assert.doesNotMatch(all, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, "no colour literal");
  assert.doesNotMatch(all, /font-size:\s*[\d.]+px/);
  assert.doesNotMatch(all, /--term-/, "page chrome: no terminal tokens");
  assert.match(block.slice(0, block.indexOf("}")), /min-width:\s*0/);
  assert.match(rules.find((r) => r.sel === ".tframe-session")?.body ?? "", /min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*unicode-bidi:\s*isolate/, "a hostile long session name is clipped, never widens the row");
});

test("the frame row keeps the stage alone: it is a flex:none row, no rule here sets a stage, frame or cell property", () => {
  const css = strip(cssFile("shell.css"));
  const block = css.slice(css.indexOf(".tframe {"));
  assert.match(block, /\.tframe \{ flex: none;/);
  assert.doesNotMatch(block, /\.(term-frame|cell|cell-head|stage|main|grid)\b/);
});

test("the terminals look block of panes.css is untouched by the frame", () => {
  const panes = cssFile("panes.css");
  const a = panes.indexOf("/* terminals look [lc63 T4]");
  const b = panes.indexOf("/* end terminals look */");
  assert.ok(a >= 0 && b > a);
  assert.doesNotMatch(panes.slice(a, b), /tframe/);
});
