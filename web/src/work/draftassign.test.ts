// [lc115] "Make this an assignment": the whole flow through the real host, composer and work client. No DOM: the two components run as functions on a small stand-in for the preact hooks.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";
import type { ClientMsg, ServerMsg } from "../../../src/shared/protocol.ts";

// encoded: a data URL with raw newlines is normalised on one import path only, which loads the stand-in twice
const HOOKS = "data:text/javascript," + encodeURIComponent(`
let slots = new Map(), at = "", i = 0;
export const run = (id, fn) => { at = id; i = 0; return fn(); };
export const reset = () => { slots = new Map(); };
const slot = (make) => { const k = at + ":" + i++; if (!slots.has(k)) slots.set(k, make()); return slots.get(k); };
export const useState = (v) => { const s = slot(() => ({ v: typeof v === "function" ? v() : v })); return [s.v, (n) => { s.v = typeof n === "function" ? n(s.v) : n; }]; };
export const useRef = (v) => slot(() => ({ current: v }));
export const useEffect = (fn, deps) => { const s = slot(() => ({})); const key = JSON.stringify(deps); if (deps === undefined || s.key !== key) { s.key = key; fn(); } };
export const useLayoutEffect = useEffect;
export const useMemo = (f) => f();
export const useCallback = (f) => f;`);
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && /useSignal\.ts|useRead\.ts|AssignHost\.tsx|DraftToAssignment\.tsx/.test(context.parentURL ?? "") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { code } = transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } });
    return { format: "module", source: code, shortCircuit: true };
  },
});
const hooks = (await import(HOOKS)) as { run<T>(id: string, fn: () => T): T; reset(): void };
const { AssignHost } = await import("./AssignHost.tsx");
const { assigning, openAssign, workWrites } = await import("./workclient.ts");
const { composerState, draftOf, resetComposer, sendPrompt, setDraft } = await import("../composer.ts");
const { applyServerMsg, resetOnLogout, setConnection, setTransport, wantTree } = await import("../store.ts");
const { initialForm, steerDraft } = await import("./assignlogic.ts");
const { DraftToAssignment } = await import("../room/DraftToAssignment.tsx");

const S = "shop", P = "w1:p1", TEXT = "Check the checkout\nand the cart";
const MAYBE = "This text may already be recorded as an assignment. Check Missions before you send it.";
let sent: ClientMsg[];
let online: boolean;
let backs: number;
beforeEach(() => {
  resetOnLogout();
  resetComposer();
  hooks.reset();
  sent = [];
  online = true;
  backs = 0;
  setTransport({ send: (m) => { if (!online) return false; sent.push(m); return true; } });
  setConnection("up");
});

type Node = { type: (p: object) => unknown; props: Record<string, unknown> };
const find = (n: unknown, has: string): Node | undefined => {
  if (Array.isArray(n)) return n.map((x) => find(x, has)).find((x) => x !== undefined);
  if (n === null || typeof n !== "object") return undefined;
  const v = n as Node;
  return has in v.props ? v : find(v.props.children, has);
};
/** One render of the host and its dialog owner: the dialog's props, or undefined when it is closed. */
function dialog(): { onClose(): void; onSubmit(d: object): void; draft?: boolean } | undefined {
  const assign = find(hooks.run("host", () => AssignHost()), "onRecorded");
  if (assign === undefined) return undefined;
  return (hooks.run(`assign${assign.props.n}`, () => assign.type(assign.props)) as Node).props as never;
}
const open = (): void => { setDraft(S, P, TEXT); openAssign(S, { text: TEXT }, { pane: P, text: TEXT, back: () => backs++ }); };
const submit = (): string => { dialog()!.onSubmit({ title: "t", text: TEXT, to: "lead", pri: "normal", start: "now", approval: true }); dialog(); return (sent.filter((m) => m.t === "assign.create").at(-1) as { op: string }).op; };
const answer = (op: string, o: object): void => { applyServerMsg({ t: "work.result", op, ...o } as unknown as ServerMsg); dialog(); };
const OK = { ok: true, perMember: [{ key: "lead", ok: true, id: "aaaaaaaa" }] };
const prompts = () => sent.filter((m) => m.t === "pane.prompt");
const note = () => draftOf(S, P).note;
const tick = () => new Promise<void>((r) => queueMicrotask(r));

test("Cancel, Escape and Discard (all the dialog's onClose): the draft stays byte for byte, the composer is brought back after the dialog", async () => {
  open();
  assert.equal(dialog()!.draft, true);
  dialog()!.onClose();
  assert.equal(backs, 0, "only after the dialog is gone");
  await tick();
  assert.equal(backs, 1);
  assert.equal(assigning.get(), undefined);
  assert.equal(draftOf(S, P).text, TEXT);
  assert.equal(note(), undefined);
});

test("every recipient recorded: the draft is gone, nothing was ever sent as a message, the composer is not reopened", async () => {
  open();
  const op = submit();
  answer(op, OK);
  await tick();
  assert.equal(draftOf(S, P).text, "");
  assert.equal(assigning.get(), undefined);
  assert.equal(prompts().length, 0);
  assert.equal(backs, 0);
  assert.equal(JSON.stringify(sent).includes(P), false, "the source of the draft never goes over the wire");
});

test("recorded but the draft changed meanwhile: the newer text stays, with a note", () => {
  open();
  const op = submit();
  setDraft(S, P, TEXT + " too");
  answer(op, OK);
  assert.equal(draftOf(S, P).text, TEXT + " too");
  assert.equal(note(), "Recorded as an assignment. Your newer text is kept.");
});

test("refused or offline: the draft stays, nothing is claimed", async () => {
  open();
  answer(submit(), { ok: false, code: "member" });
  dialog()!.onClose();
  await tick();
  assert.equal(draftOf(S, P).text, TEXT);
  assert.equal(note(), undefined);
  open();
  online = false;
  dialog()!.onSubmit({ title: "t", text: TEXT, to: "lead", pri: "normal", start: "now", approval: true });
  dialog()!.onClose();
  assert.equal(draftOf(S, P).text, TEXT);
  assert.equal(note(), undefined);
});

test("closed while the outcome is unknown (sending, no answer, partly recorded): the draft stays with a warning", () => {
  const unknown: Record<string, (op: string) => void> = {
    sending: () => {},
    partial: (op) => answer(op, { ok: false, perMember: [{ key: "lead", ok: true, id: "aaaaaaaa" }, { key: "tests", ok: false, code: "failed" }] }),
    noanswer: () => { setConnection("down"); dialog(); setConnection("up"); },
    "failed, which may have written": (op) => answer(op, { ok: false, code: "failed" }),
    "no answer, then refused": () => { setConnection("down"); dialog(); setConnection("up"); answer(submit(), { ok: false, code: "rate" }); },
  };
  for (const [name, then] of Object.entries(unknown)) {
    resetComposer();
    open();
    then(submit());
    dialog()!.onClose();
    assert.equal(draftOf(S, P).text, TEXT, name);
    assert.equal(note(), MAYBE, name);
    assert.equal(workWrites.get().size, 0, name);
  }
  assert.equal(prompts().length, 0);
});

test("the warning is on the draft even while a prompt to another pane is under way", () => {
  wantTree(S);
  applyServerMsg({ t: "tree", tree: { name: S, instance: "i1", workspaces: [], panes: { "w1:p2": { paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", gen: "bbbbbbbb" } } } });
  setDraft(S, "w1:p2", "go on");
  sendPrompt(S, "w1:p2");
  assert.equal(composerState.get().status, "sending");
  open();
  submit();
  dialog()!.onClose();
  assert.equal(note(), MAYBE);
  assert.equal(composerState.get().status, "sending", "the other flight is left alone");
});

test("a dialog that no draft opened: no draft flag, nothing touched", async () => {
  setDraft(S, P, TEXT);
  openAssign(S, { text: TEXT });
  assert.equal(dialog()!.draft, undefined);
  answer(submit(), OK);
  assert.equal(draftOf(S, P).text, TEXT);
});

test("a working lead: \"Queue instead\" sends no steerLead", () => {
  const d = steerDraft(initialForm({ text: TEXT }, []), [], { name: "Milo", avatar: "milo", working: true }, false);
  assert.equal(d.to, "lead");
  assert.equal("steerLead" in d, false);
});

test("the discard question says the message draft is kept, only for a draft", () => {
  const box = readFileSync(new URL("AssignmentDialog.tsx", import.meta.url), "utf8");
  assert.match(box, /draft \? "Discard your changes\? Your message draft is kept\." : "Discard what you entered\?"/);
});

// ---- the button --------------------------------------------------------------------------------
type Button = { disabled: boolean; "aria-label": string; "aria-describedby": string; onClick(): void };
const button = (back?: () => void, close?: () => void) => {
  const tree = hooks.run("button", () => DraftToAssignment({ session: S, pane: P, ...(back !== undefined ? { back } : {}), ...(close !== undefined ? { close } : {}) }));
  return { b: find(tree, "data-testid")!.props as unknown as Button, why: find(tree, "role")!.props as { id: string; children: unknown } };
};

test("the button: off while the draft is blank, with its reason once one applies; it has a name without its text", () => {
  setDraft(S, P, "");
  assert.equal(button().b.disabled, true);
  assert.equal(button().why.children, "");
  setDraft(S, P, "Answer to aaaaaaaa: yes");
  const { b, why } = button();
  assert.equal(b.disabled, true);
  assert.match(String(why.children), /answers a question/);
  assert.equal(b["aria-describedby"], why.id);
  assert.equal(b["aria-label"], "Make this an assignment");
});

test("the button only opens the form with the draft as text: nothing is sent, the source stays out of `initial`", () => {
  const back = () => {};
  setDraft(S, P, TEXT);
  const { b } = button(back);
  assert.equal(b.disabled, false);
  b.onClick();
  const open = assigning.get()!;
  assert.deepEqual(open.initial, { text: TEXT });
  assert.deepEqual(open.from, { pane: P, text: TEXT, back });
  assert.deepEqual(sent, []);
});

test("in the drawer: it closes first and the form opens after it, so the lock of the two never cross", async () => {
  setDraft(S, P, TEXT);
  const closed: boolean[] = [];
  button(() => {}, () => closed.push(assigning.get() === undefined)).b.onClick();
  assert.deepEqual(closed, [true]);
  assert.equal(assigning.get(), undefined, "not in the same commit");
  await tick();
  assert.deepEqual(assigning.get()!.initial, { text: TEXT });
});

test("where the button is: the lead's composer only, in the drawer's quick-reply row and under the hero's composer", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const foot = read("../room/DrawerFoot.tsx"), hero = read("../room/AttentionCard.tsx"), drawer = read("../room/AgentDrawer.tsx"), page = read("../room/RoomPage.tsx");
  assert.match(foot, /\{\(\(ready && chips\.length > 0\) \|\| onDraftBack !== undefined\) && \(/, "the lead gets the row even without quick replies");
  assert.match(foot, /\{onDraftBack !== undefined && <DraftToAssignment session=\{session\} pane=\{pane\} back=\{onDraftBack\} close=\{onClose\} \/>\}/);
  assert.match(drawer, /<DrawerFoot [^\n]*onDraftBack !== undefined \? \{ onDraftBack, onClose \}/);
  // the dialog can outlive a change of session, and pane ids repeat between sessions: no drawer then [lc115 review P2-4]
  assert.match(page, /const sessionNow = useLatest\(session\);/);
  assert.match(page, /const draftBack = drawer !== undefined && open === leadPane \? \(\) => \{ if \(sessionNow\.current === session\) setOpen\(drawer\.pane, true, drawer\.back, "conversation"\); \} : undefined;/);
  assert.match(page, /<AgentDrawer [^\n]*draftBack !== undefined \? \{ onDraftBack: draftBack \}/);
  assert.match(page, /<AttentionCard [^\n]*leadPane !== undefined \? \{ leadPane \}/);
  assert.match(hero, /openId === undefined && item\.paneId === leadPane && <DraftToAssignment /);
  const css = read("../room/room-drawer.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.r-draft-why:empty \{ position: absolute;/);
  assert.match(css, /\.r-drawer\[data-short\] \.r-dquick \{ display: contents; \}/);
  assert.match(css, /\.r-drawer\[data-short\] \.r-dmsgbox:has\(\.r-draft\) \.r-bar \.owner-av \{ display: none; \}/, "360 px: two icons beside the composer must leave the field its width");
});
