// [af2 A5-4] The Activity page keeps the last answer of a page only for the filters on screen, not for every set it ever showed.
// The page is rendered as a vnode tree: .tsx compiled by rolldown, `preact/hooks` replaced by slots; only useRead.ts's effects run, so the reads are really held and answered.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

const HOOKS = "data:text/javascript,const h=()=>globalThis.hwPage;const slot=(v)=>{const k=h().i++;if(!(k in h().s))h().s[k]=v();return k};export const useState=(v)=>{const k=slot(()=>typeof v==='function'?v():v);return [h().s[k],(n)=>{h().s[k]=typeof n==='function'?n(h().s[k]):n}]};export const useRef=(v)=>h().s[slot(()=>({current:v}))];export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;";
registerHooks({
  resolve(spec, context, next) {
    if (spec === "preact/hooks") return { url: context.parentURL?.endsWith("/useRead.ts") ? `${HOOKS.replace("export const useEffect=()=>{}", "export const useEffect=(f)=>{f()}")}//held` : HOOKS, shortCircuit: true };
    return next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", source: transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } }).code, shortCircuit: true };
  },
});
const page = { i: 0, s: {} as Record<number, unknown> };
(globalThis as unknown as { hwPage: typeof page }).hwPage = page;
const { ActivityPage } = await import("./ActivityPage.tsx");
const { workReads } = await import("./workclient.ts");
const { applyServerMsg, sessions, setTransport } = await import("../store.ts");

const count = (n: unknown): number => Array.isArray(n) ? n.reduce<number>((a, c) => a + count(c), 0)
  : typeof n !== "object" || n === null ? 0
  : ((n as { props?: { entry?: unknown } }).props?.entry !== undefined ? 1 : 0) + count((n as { props?: { children?: unknown } }).props?.children);

test("[af2 A5-4] the pages of filters that are no longer shown are dropped", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 11, 24, 15, 0).getTime() });
  const sent: { t: string }[] = [];
  setTransport({ send: (m: unknown) => { sent.push(m as { t: string }); return true; } });
  sessions.set([{ name: "shop", state: "running" }] as never);
  const show = (q: string) => { page.i = 0; return count(ActivityPage({ activity: true, query: `session=shop&q=${q}` })); };
  let done = 0;
  const answer = () => {
    for (let round = 0; round < 6; round++) {
      mock.timers.tick(1000);
      for (const m of sent.slice(done)) {
        done++;
        if (m.t === "work.journal") applyServerMsg({ t: "work.journal", session: "shop", events: [{ ts: Date.now() - 60_000, kind: "asked", actor: "Milo", title: "a b" }] } as never);
      }
    }
  };
  show("a");
  answer();
  assert.ok(show("a") > 0, "the first filter's answer is on screen");
  show("b");
  answer();
  workReads.set(new Map()); // a released read's data is gone from the client
  assert.equal(show("a"), 0, "back on the first filter: nothing kept from before the second");
});
