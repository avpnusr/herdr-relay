// Test helper (not a test): components as vnode trees without a DOM. Import it before any .tsx.
import { readFileSync } from "node:fs";
import { afterEach } from "node:test";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

interface Slots { slots: unknown[]; i: number; effects: { k: number; f: () => unknown; deps?: unknown[] }[] }
const h: Slots = { slots: [], i: 0, effects: [] };
(globalThis as unknown as { hwSteps: Slots }).hwSteps = h;
// effects run after a render when their deps changed, as in preact
const HOOKS = `data:text/javascript,${encodeURIComponent("const h=globalThis.hwSteps;export const useState=(v)=>{const k=h.i++,s=h.slots;if(!(k in s))s[k]=typeof v==='function'?v():v;return [s[k],(n)=>{s[k]=typeof n==='function'?n(s[k]):n}]};export const useRef=(v)=>{const k=h.i++;if(!(k in h.slots))h.slots[k]={current:v};return h.slots[k]};export const useEffect=(f,deps)=>{h.effects.push({k:h.i++,f,deps})};export const useLayoutEffect=useEffect;export const useMemo=(f)=>f()")}`;
registerHooks({
  resolve(spec, context, next) {
    if (spec.endsWith(".css")) return { url: "data:text/javascript,", shortCircuit: true };
    return spec === "preact/hooks" && (context.parentURL?.includes("/setup/") || context.parentURL?.includes("/providers/") || context.parentURL?.includes("/agents/") || context.parentURL?.endsWith("/useSignal.ts") || context.parentURL?.endsWith("/useNow.ts") || context.parentURL?.endsWith("/NewSessionDialog.tsx") || context.parentURL?.endsWith("/SessionIcon.tsx") || context.parentURL?.endsWith("/SessionIconDialog.tsx") || context.parentURL?.endsWith("/HomePage.tsx") || context.parentURL?.endsWith("/HomeFacts.tsx") || context.parentURL?.endsWith("/work/AssignmentDialog.tsx") || context.parentURL?.endsWith("/work/AssignmentRow.tsx") || context.parentURL?.endsWith("/work/useRead.ts") || context.parentURL?.endsWith("/work/RowDialogs.tsx") || context.parentURL?.endsWith("/work/DeliverableViewer.tsx") || context.parentURL?.endsWith("/TodayUsage.tsx") || context.parentURL?.endsWith("/BudgetLimits.tsx")) ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", source: transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } }).code, shortCircuit: true };
  },
});

export type Node = { type: unknown; props: Record<string, any> };
export const all = (n: unknown): Node[] => Array.isArray(n) ? n.flatMap(all) : typeof n === "object" && n !== null && "props" in n ? [n as Node, ...all((n as Node).props.children)] : [];
export const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null ? text((n as Node).props.children) : "";

// what a test mounted is unmounted after it: a poll or recheck interval must not keep the process alive
const mounted = new Set<Map<number, { stop?: () => void }>>();
afterEach(() => {
  for (const ran of mounted) for (const e of ran.values()) e.stop?.();
  mounted.clear();
});

/** A component instance. Each render runs the effects whose deps changed. Child components stay vnodes. */
export function mount<P>(C: (p: P) => unknown, props: P, dom?: (n: Node) => unknown) {
  const slots: unknown[] = [];
  const ran = new Map<number, { deps?: unknown[]; stop?: () => void }>();
  mounted.add(ran);
  let out: unknown;
  const render = () => {
    h.slots = slots; h.i = 0; h.effects = [];
    out = C(props);
    // like preact: refs are set before the effects run
    if (dom) for (const n of all(out) as (Node & { ref?: { current: unknown } })[]) if (n.ref) n.ref.current = dom(n);
    for (const e of h.effects) {
      const was = ran.get(e.k);
      if (was !== undefined && e.deps !== undefined && was.deps?.every((d, i) => Object.is(d, e.deps![i]))) continue;
      was?.stop?.();
      const stop = e.f();
      ran.set(e.k, { deps: e.deps, ...(typeof stop === "function" ? { stop: stop as () => void } : {}) });
    }
    return out;
  };
  // two passes: an effect may set state
  const tree = () => { render(); return render(); };
  const find = (p: (n: Node) => boolean): Node | undefined => all(tree()).find(p);
  const of = (type: unknown) => all(tree()).filter((n) => n.type === type);
  const button = (label: string) => find((n) => n.type === "button" && text(n).trim() === label);
  const unmount = () => { for (const e of ran.values()) e.stop?.(); ran.clear(); };
  return { props, tree, find, of, button, unmount, text: () => text(tree()), field: (id: string) => all(tree()).find((n) => n.props.question?.id === id) };
}
export const settle = () => new Promise((r) => setTimeout(r, 5));
export const ev = (value?: string) => ({ preventDefault() {}, target: { value }, currentTarget: { value } });

