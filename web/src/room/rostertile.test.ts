// [lc76 1b] the roster tile and list row, rendered as vnode trees (.tsx through rolldown, no DOM), and the pins of room-roster.css. Real geometry is checked in a browser (tests/e2e/rostergeometry-ui).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Fragment } from "preact";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { colorLiterals, stripComments } from "../colortest.ts";
import { rosterCount } from "./cardview.ts";
import { modelFacts } from "./modelfacts.ts";
import type { Card } from "./roomview.ts";

registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { RosterTile } = await import("./RosterTile.tsx");
const { RosterList } = await import("./RosterList.tsx");

type El = { name: string; props: Record<string, any>; parents: El[] };
const RUN = new Set(["ProviderLogo", "ModelLine", "MessageButton", "RosterTile", "RosterRow"]);
/** Every element with its ancestors; Popover, Avatar, ProviderMark and Icon are recorded by name, not run (Popover's trigger and children are walked). */
function render(node: unknown, parents: El[] = [], out: { els: El[]; text: string } = { els: [], text: "" }): { els: El[]; text: string } {
  if (Array.isArray(node)) for (const n of node) render(n, parents, out);
  else if (typeof node === "string" || typeof node === "number") out.text += `${node}`;
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: any; props: Record<string, any> };
    if (typeof type === "function" && (type === Fragment || RUN.has(type.name))) { render(type === Fragment ? props.children : type(props), parents, out); return out; }
    const el: El = { name: typeof type === "function" ? type.name : String(type), props, parents };
    out.els.push(el);
    if (el.name === "Popover") { render(props.trigger, [...parents, el], out); render(props.children, [...parents, el], out); }
    else if (typeof type !== "function") render(props.children, [...parents, el], out);
  }
  return out;
}
const byId = (v: { els: El[] }, id: string): El | undefined => v.els.find((e) => e.props["data-testid"] === id);
const textOf = (e: El): string => render(e.props.children).text;
const cls = (e: El): string[] => String(e.props.class ?? "").split(" ");

const NOW = 1_000_000_000_000;
const card: Card = { paneId: "p1", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "frontend", state: "done", label: "Ada", status: "done", agent: "pi", cs: { variant: "finished", line: "available", bucket: "finished" } };
const facts = modelFacts({ pane: "p1", used: { provider: "claude-bridge", model: "claude-sonnet-5-5" } }, undefined);
const calls: unknown[][] = [];
const props = { card, now: NOW, running: true, showModels: false, facts, activity: { at: NOW - 44 * 60_000 }, onOpen: (...a: unknown[]) => { calls.push(["open", ...a]); }, onMessage: (...a: unknown[]) => { calls.push(["message", ...a]); } };
const tile = (more: object = {}) => render(RosterTile({ ...props, ...more }));

test("tile: one wrapper; the card button holds the fixed parts; logo and Message are SIBLINGS of it", () => {
  const v = tile();
  assert.deepEqual(cls(v.els[0]!), ["r-tile"]);
  const btn = byId(v, "room-card-p1")!;
  assert.equal(btn.name, "button");
  assert.ok(cls(btn).includes("r-card"));
  assert.equal(btn.props["data-av"], "ada");
  for (const id of ["tile-portrait", "tile-name", "tile-role", "tile-status", "tile-footer"]) assert.ok(byId(v, id)!.parents.includes(btn), `${id} is inside the card button`);
  for (const id of ["tile-logo", "room-card-message-p1"]) assert.ok(!byId(v, id)!.parents.includes(btn), `${id} is outside the card button`);
  assert.equal(v.els.filter((e) => e.name === "button").length, 2);
  assert.equal(textOf(byId(v, "tile-name")!), "Ada");
  assert.equal(textOf(byId(v, "tile-role")!), "Frontend developer");
  assert.equal(textOf(byId(v, "tile-status")!), "Finished");
  assert.equal(textOf(byId(v, "tile-footer")!), "Active 44 min ago");
  assert.equal(byId(v, "card-model"), undefined, "no model name on the tile unless Show models is on [L4]");
  assert.equal(byId(v, "card-task"), undefined);
  assert.equal(btn.props["aria-label"], "Ada, Frontend developer, Finished, Active 44 min ago. Open details.");
  calls.length = 0;
  btn.props.onClick({ target: null });
  byId(v, "room-card-message-p1")!.props.onClick();
  assert.deepEqual(calls, [["open", card, "conversation"], ["message", card]]);
});
test("tile: the model line only with Show models; a role that repeats the name leaves its row empty; no Message without permission", () => {
  assert.equal(textOf(byId(tile({ showModels: true }), "card-model")!), "Sonnet 5.5");
  assert.equal(byId(tile({ showModels: true }), "card-model")!.props.title, "claude-sonnet-5-5");
  const odd = tile({ card: { ...card, label: "mystery", role: "mystery" } });
  assert.equal(textOf(byId(odd, "tile-role")!), "");
  assert.ok(!cls(byId(odd, "tile-role")!).includes("r-card-role"));
  assert.equal(byId(tile({ running: false }), "room-card-message-p1"), undefined);
});
test("tile: paused: the chip says Blocked, the footer the reset, the accessible name the whole sentence", () => {
  const v = tile({ card: { ...card, state: "paused", cs: { variant: "paused", line: "available", bucket: "idle", paused: { until: NOW + 12 * 60_000, kind: "waiting" } } } });
  assert.equal(textOf(byId(v, "tile-status")!), "Blocked");
  assert.equal(textOf(byId(v, "tile-footer")!), "Resets in 12 min");
  assert.match(byId(v, "room-card-p1")!.props["aria-label"], /Waiting for quota reset in 12 min\. Open details\.$/);
});
test("logo: its popover names provider, the complete id and the agent; unconfirmed shows '?' and no logo", () => {
  const v = tile();
  const pop = v.els.find((e) => e.name === "Popover")!;
  assert.equal(pop.props.label, "Ada: claude-bridge claude-sonnet-5-5. Model details");
  const inPop = v.els.filter((e) => e.parents.includes(pop));
  const text = inPop.filter((e) => e.name === "p").map(textOf).join("|");
  assert.match(text, /claude-bridge/);
  assert.match(text, /claude-sonnet-5-5/);
  assert.match(text, /Agent: Ada/);
  assert.ok(cls(byId(v, "tile-logo")!).includes("r-prov-claude"));
  const u = tile({ facts: modelFacts(undefined, "claude-bridge/claude-opus-5-5", "claude-haiku-4-5") });
  assert.equal(u.els.find((e) => e.name === "ProviderMark")!.props.provider, "");
  assert.ok(cls(byId(u, "tile-logo")!).includes("r-prov-letter"));
  const t = u.els.filter((e) => e.name === "p").map(textOf).join("|");
  assert.match(t, /No model confirmed yet/);
  assert.match(t, /Configured: claude-bridge\/claude-opus-5-5/);
  assert.match(t, /Last used: claude-haiku-4-5/);
});
test("logo: a confirmed fallback carries a switch mark and says what is normal", () => {
  const v = tile({ facts: modelFacts({ pane: "p1", used: { provider: "radius", model: "claude-sonnet-5-5" }, home: { provider: "claude-bridge", model: "claude-sonnet-5-5", at: 1 } }, undefined) });
  assert.ok(v.els.some((e) => cls(e).includes("r-switch")));
  assert.match(v.els.find((e) => e.name === "Popover")!.props.label, /Fallback, normally Sonnet 5\.5 \(claude-bridge\)/);
});
test("[lc89] a confirmed model that is not the configured one is marked on the card face; the same model, a fallback or nothing confirmed is not", () => {
  const used = { pane: "p1", used: { provider: "claude-bridge", model: "claude-sonnet-5-5" } };
  const mark = (v: ReturnType<typeof tile>) => v.els.some((e) => e.props["data-testid"] === "tile-differs");
  const v = tile({ facts: modelFacts(used, "claude-bridge/claude-opus-5-5") });
  assert.ok(mark(v));
  assert.match(v.els.find((e) => e.name === "Popover")!.props.label, /Not the configured model/);
  assert.ok(!mark(tile({ facts: modelFacts(used, "claude-bridge/claude-sonnet-5-5") })));
  assert.ok(!mark(tile({ facts: modelFacts(undefined, "claude-bridge/claude-opus-5-5") })));
  assert.ok(!mark(tile({ facts: modelFacts({ ...used, home: { provider: "radius", model: "claude-sonnet-5-5", at: 1 } }, "claude-bridge/claude-opus-5-5") })), "the switch mark already says it");
});
test("list: the same ids on rows; the model cell is always there; rows keep the order they are given", () => {
  const v = render(RosterList({ rows: [{ ...props }, { ...props, card: { ...card, paneId: "p2", label: "Kit" } }] }));
  assert.equal(v.els.filter((e) => cls(e).includes("r-row")).length, 2);
  assert.deepEqual(v.els.filter((e) => /^room-card-p\d$/.test(e.props["data-testid"] ?? "")).map((e) => e.props["data-testid"]), ["room-card-p1", "room-card-p2"]);
  for (const id of ["tile-portrait", "tile-name", "tile-role", "tile-status", "tile-footer", "tile-logo", "card-model", "room-card-message-p1"]) assert.ok(byId(v, id), id);
});

test("count line of the section heading", () => {
  assert.equal(rosterCount(9, 11, 2), "9 of 11, 2 active above");
  assert.equal(rosterCount(3, 3, 0), "3 of 3");
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = stripComments(read("room-roster.css"));

test("room-roster.css: equal tiles: centred wrapping rows with a column class, one shared fixed height, two columns on a phone", () => {
  assert.match(css, /\.r-roster\.is-grid\s*{[^}]*--rc-h:\s*15\.5rem[^}]*display:\s*flex;\s*flex-wrap:\s*wrap;\s*justify-content:\s*center/);
  assert.match(css, /\.r-roster\.is-grid\.is-models\s*{[^}]*--rc-h:\s*17rem/);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.match(css, new RegExp(`\\.r-roster\\.is-grid\\.is-c${n}\\s*{\\s*--rg-n:\\s*${n};`));
  assert.match(css, /\.r-roster\.is-grid \.r-tile\s*{[^}]*block-size:\s*var\(--rc-h\)[^}]*inline-size:\s*min\(16rem, calc\(\(100% - \(var\(--rg-n\) - 1\) \* 1rem\) \/ var\(--rg-n\)\)\)/);
  assert.match(css, /@media \(max-width: 719px\)\s*{[^@]*\.r-roster\.is-grid \.r-tile\s*{\s*inline-size:\s*calc\(\(100% - 0\.75rem\) \/ 2\)/);
  assert.match(css, /grid-template-rows:\s*minmax\(0, 1fr\)/);
});
test("room-roster.css: compact cards have ONE height, with and without models; the model row only shows with Show models", () => {
  assert.match(css, /\.r-mini\s*{[^}]*block-size:\s*6\.75rem/);
  assert.doesNotMatch(css, /is-models[^{]*\.r-mini\s*{/);
  assert.match(css, /\.r-roster\.is-compact:not\(\.is-models\) \.r-mline\s*{\s*display:\s*none/);
  const v = render(RosterList({ rows: [{ ...props }], kind: "r-mini" }));
  assert.equal(v.els.filter((e) => cls(e).includes("r-mini")).length, 1);
  for (const id of ["tile-portrait", "tile-name", "tile-role", "tile-status", "tile-footer", "tile-logo", "room-card-message-p1"]) assert.ok(byId(v, id), id);
});
test("room-roster.css: the studio light in the persona tint; list rows 4rem without it; calm roster; 44 px corners", () => {
  assert.match(css, /\.r-card::before\s*{[^}]*pointer-events:\s*none[^}]*radial-gradient\(ellipse 75% 60% at 50% 32%, var\(--tint\) 0%, var\(--tint\) 25%, transparent 100%\)/);
  assert.match(css, /\.r-row-card::before\s*{[^}]*content:\s*none/);
  assert.match(css, /\.r-row\s*{[^}]*block-size:\s*4rem/);
  assert.match(css, /\.r-tile \.r-avl\.t-live\.l-idle:not\(\.is-paused,\.is-unknown\) \.r-avl-rig[^{]*{\s*animation:\s*none/);
  assert.match(css, /\.ui-pop-btn[^{]*{[^}]*width:\s*44px;\s*height:\s*44px/);
  assert.deepEqual(colorLiterals(css), []);
});

test("tile: unknown activity leaves the footer row empty and out of the accessible name [lc76]", () => {
  const v = tile({ activity: undefined });
  assert.equal(textOf(byId(v, "tile-footer")!), "\u00a0", "the row keeps its line, so the tiles stay alike");
  assert.equal(byId(v, "room-card-p1")!.props["aria-label"], "Ada, Frontend developer, Finished. Open details.");
});
