// [lc91-g] Leaving Settings while a chosen picture is still being decoded: the decoded work canvas is emptied at once (nobody else would). Vnode trees as in ownercrop.test.ts, no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

interface Runtime { cells: unknown[]; at: number; cleanups: (() => void)[] }
const g = globalThis as unknown as { hk: Runtime };
g.hk = { cells: [], at: 0, cleanups: [] };
const HOOKS = "data:text/javascript," + encodeURIComponent([
  "export const useState=(v)=>{const h=globalThis.hk;const i=h.at++;if(!(i in h.cells))h.cells[i]=typeof v==='function'?v():v;return [h.cells[i],(n)=>{h.cells[i]=typeof n==='function'?n(h.cells[i]):n}]};",
  "export const useRef=(v)=>{const h=globalThis.hk;const i=h.at++;return h.cells[i]??={current:v}};",
  "export const useLayoutEffect=(fn)=>{const h=globalThis.hk;const i=h.at++;if(i in h.cells)return;h.cells[i]=true;const c=fn();if(typeof c==='function')h.cleanups.push(c)};",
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

await import("./settingsstore.ts");
const { OwnerControl } = await import("./OwnerControl.tsx");

const find = (node: any, id: string): any => {
  if (Array.isArray(node)) { for (const n of node) { const hit = find(n, id); if (hit) return hit; } return undefined; }
  if (node === null || typeof node !== "object") return undefined;
  return node.props["data-testid"] === id ? node : find(node.props.children, id);
};

test("card: leaving while the picture is decoded empties its work canvas", async (t) => {
  const w = globalThis as Record<string, unknown>;
  const canvases: { width: number; height: number }[] = [];
  let decoded!: () => void;
  w.createImageBitmap = () => new Promise((ok) => { decoded = () => ok({ width: 800, height: 600, close() {} }); });
  w.document = { documentElement: {}, createElement: () => { const c = { width: 0, height: 0, getContext: () => ({ fillStyle: "", fillRect() {}, drawImage() {} }) }; canvases.push(c); return c; } };
  w.getComputedStyle = () => ({ getPropertyValue: () => "black" });
  t.after(() => { for (const k of ["createImageBitmap", "document", "getComputedStyle"]) Reflect.deleteProperty(globalThis, k); });

  find(OwnerControl(), "owner-file").props.onChange({ currentTarget: { files: [new File(["x"], "me.jpg")], value: "x" } });
  for (const c of g.hk.cleanups) c(); // settings closed while the decode is running
  decoded();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(canvases.map((c) => [c.width, c.height]), [[0, 0]]);
});
