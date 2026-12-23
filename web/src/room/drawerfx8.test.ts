// [lc74 fx8] The acceptance findings of the drawer: the page behind it, the short phone, the duplicate strip and Terminal link.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import { roomCssSource } from "../csssource.ts";
import type { Card } from "./roomview.ts";

const HOOKS = "data:text/javascript,export const useState=(v)=>[typeof v==='function'?v():v,()=>{}];export const useRef=(v)=>({current:v});export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;";
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /useSignal\.ts|DrawerFoot\.tsx/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const { DrawerFoot } = await import("./DrawerFoot.tsx");

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = roomCssSource().replace(/\/\*[\s\S]*?\*\//g, "");
/** The bodies of every rule with exactly this selector, joined. */
const body = (sel: string): string => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(",").some((s) => s.trim() === sel)).map((m) => m[2]!).join(";");

test("the room scroller is the containing block of its hidden texts: they cannot stretch the page behind the drawer", () => {
  assert.match(body(".r-main"), /position: relative/);
});

test("a short phone: the draft leaves room, the model is its mark, no queued hint, two columns of quick replies", () => {
  assert.match(body(".r-drawer[data-short] .r-reply-text"), /max-height: calc\(var\(--vvh, 100dvh\) \* 0\.2\)/);
  assert.match(body(".r-drawer[data-short] .r-dh-model .ui-mark:not(.ui-mark-letter) + .r-mdl-nm"), /display: none/, "only beside a mark: without one the name is all there is");
  assert.match(body(".r-drawer[data-short] .r-working"), /display: none/);
  assert.match(read("RoomComposer.tsx"), /<p class="hint r-working" data-testid="reply-working">/);
  assert.match(read("DrawerHeader.tsx"), /label=\{`Model: /, "the model popover trigger keeps its name");
  assert.doesNotMatch(body(".r-drawer[data-short] .r-dquick-pop"), /grid-template-columns/);
  assert.match(css, /@media \(max-height: 600px\) and \(min-width: 720px\) \{ \.r-dquick-pop \{ grid-template-columns: repeat\(3,/);
  assert.match(body(".r-drawer[data-short] .r-dquick-pop:has(> :nth-child(9))"), /repeat\(3,/, "more than 8 would leave the screen in two columns");
});

test("no strip on Overview; a tap on the strip keeps the keyboard focus in the drawer", () => {
  const drawer = read("AgentDrawer.tsx");
  assert.match(drawer, /\{tab !== "overview" && <TaskStrip [^\n]*onOpen=\{toOverview\} \/>\}/);
  assert.match(drawer, /const toOverview = [^\n]*show\("overview"\);[^\n]*#r-tab-overview[^\n]*focus\(\)/);
});

/** The `href`s of the foot's links. */
function links(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) links(n, out);
  else if (node !== null && typeof node === "object") {
    const { type, props } = node as { type: unknown; props: Record<string, unknown> };
    if (type === "a") out.push(String(props.href));
    links(props.children, out);
  }
  return out;
}

test("one Terminal link: the strip has it for a blocked agent, the foot only where there is no strip", () => {
  const card: Card = { paneId: "p1", session: "s", persona: { file: "ada", name: "Ada" } as Card["persona"], role: "frontend", state: "blocked", label: "Ada", cs: { variant: "idle", line: "available", bucket: "idle" } };
  const foot = (tab: "conversation" | "overview" | "activity", state: Card["state"]) =>
    links(DrawerFoot({ card: { ...card, state }, session: "s", tabId: "t1", tab, canMsg: false, autoFocus: false, paneStatus: state === "blocked" ? "blocked" : "working", asks: [], pop: undefined, onPop: () => {}, onWrite: () => {}, onOverview: () => {} }));
  assert.equal(foot("conversation", "blocked").length, 0, "the strip above has it");
  assert.equal(foot("conversation", "working").length, 1);
  assert.equal(foot("overview", "blocked").length, 1, "no strip on Overview");
  assert.equal(foot("overview", "working").length, 0);
  assert.equal(foot("activity", "blocked").length, 0, "the strip is there");
});
