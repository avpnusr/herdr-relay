// [af1 A5-5] An answer from the work pages goes only to the lead the SERVER names (`work.decisions`), never to a lead guessed from the tree alone.
// The hook runs for real: .tsx compiled by rolldown, `preact/hooks` replaced by slots that survive a second call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

const HOOKS = "data:text/javascript,export const useState=(v)=>{const h=globalThis.hwHooks,k=h.i++;if(!(k in h.s))h.s[k]=typeof v==='function'?v():v;return [h.s[k],(n)=>{h.s[k]=typeof n==='function'?n(h.s[k]):n}]};export const useRef=(v)=>({current:v});export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useCallback=(f)=>f;";
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /useSignal\.ts|useRead\.ts|useRowActions\.tsx/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const slots = { i: 0, s: {} as Record<number, unknown> };
(globalThis as unknown as { hwHooks: typeof slots }).hwHooks = slots;
const { useRowActions } = await import("./useRowActions.tsx");
const { workReads, readKey } = await import("./workclient.ts");
const { draftOf, setDraft } = await import("../composer.ts");
const { applyServerMsg, setTransport, wantTree } = await import("../store.ts");
const { settingsLoaded } = await import("../sessionorder.ts");

const sent: { t: string; pane?: string; text?: string }[] = [];
setTransport({ send: (m: unknown) => { sent.push(m as (typeof sent)[number]); return true; } });
settingsLoaded.set(true);
(globalThis as unknown as { location: { hash: string } }).location = { hash: "" };

/** One session per case: a tree with one agent pane of that name, and what the server's `work.decisions` says (`undefined` = not answered). */
let n = 0;
function on(agentName: string, serverLead: string | undefined) {
  const session = `s${++n}`;
  wantTree(session);
  applyServerMsg({ t: "tree", tree: { name: session, instance: "i", workspaces: [], panes: { "w1:p2": { paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", gen: "aaaaaaaa", agentName } } } } as never);
  if (serverLead !== undefined) workReads.set(new Map(workReads.get()).set(readKey({ t: "work.decisions", session }), { phase: "ok", data: { t: "work.decisions", session, state: "ok", asks: [], results: [], leadPane: serverLead } } as never));
  slots.s = {};
  const render = () => { slots.i = 0; return useRowActions(session, { rows: [], missionOf: () => undefined }); };
  sent.length = 0;
  assert.equal(render().note, undefined);
  return { session, render };
}
const prompts = () => sent.filter((m) => m.t === "pane.prompt");
const REFUSED = "the lead is not running in this session.";
const UNCHECKED = "The lead could not be checked yet. Try again.";

test("[af1 A5-5] the lead pane is gone and one unnamed agent is left: an answer is refused, nothing is sent", () => {
  const t = on("", "w1:p1");
  t.render().onAnswer("aaaaaaaa", "Yes");
  assert.deepEqual(prompts(), []);
  assert.equal(t.render().note, REFUSED);
});

test("[af1 A5-5] \"in your own words\" leaves no draft in that agent's box either", () => {
  const t = on("", "w1:p1");
  t.render().onMessageLead("aaaaaaaa");
  assert.equal(draftOf(t.session, "w1:p2").text, "");
  assert.equal(t.render().note, REFUSED);
});

test("[af1-r P2-3] no `ok` answer from the server yet: the refusal does not claim the lead is not running", () => {
  for (const state of [undefined, "unreadable", "container"]) {
    for (const act of ["answer", "words"]) {
      const t = on("", undefined);
      if (state !== undefined) workReads.set(new Map(workReads.get()).set(readKey({ t: "work.decisions", session: t.session }), { phase: "ok", data: { t: "work.decisions", session: t.session, state } } as never));
      if (act === "answer") t.render().onAnswer("aaaaaaaa", "Yes"); else t.render().onMessageLead("aaaaaaaa");
      assert.deepEqual(prompts(), [], `${state} ${act}`);
      assert.equal(draftOf(t.session, "w1:p2").text, "", `${state} ${act}`);
      assert.equal(t.render().note, UNCHECKED, `${state} ${act}`);
    }
  }
});

test("guard: an unnamed pane that the server names as lead still gets the answer, and the draft", () => {
  const t = on("", "w1:p2");
  t.render().onAnswer("aaaaaaaa", "Yes");
  assert.deepEqual(prompts().map((m) => [m.pane, m.text]), [["w1:p2", "Answer to aaaaaaaa: Yes"]]);
  const d = on("", "w1:p2");
  setDraft(d.session, "w1:p2", "");
  d.render().onMessageLead("aaaaaaaa");
  assert.match(draftOf(d.session, "w1:p2").text, /aaaaaaaa/);
});

test("guard: \"Message the lead\" without a question keeps working without the server's answer", () => {
  const t = on("", undefined);
  t.render().onMessageLead();
  assert.equal(t.render().note, undefined);
});
