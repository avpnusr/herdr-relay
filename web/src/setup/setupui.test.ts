// [w99197bf0-f1] The wizard's components as vnode trees: .tsx compiled by rolldown, `preact/hooks` replaced by one slot list per rendered component.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

const h = { slots: [] as unknown[], i: 0, effects: [] as (() => unknown)[] };
(globalThis as unknown as { hwUi: typeof h }).hwUi = h;
const HOOKS = `data:text/javascript,${encodeURIComponent("const h=globalThis.hwUi;export const useState=(v)=>{const k=h.i++;if(!(k in h.slots))h.slots[k]=typeof v==='function'?v():v;return [h.slots[k],(n)=>{h.slots[k]=typeof n==='function'?n(h.slots[k]):n}]};export const useRef=(v)=>{const k=h.i++;if(!(k in h.slots))h.slots[k]={current:v};return h.slots[k]};export const useEffect=(f)=>{h.effects.push(f)};export const useLayoutEffect=useEffect")}`;
registerHooks({
  resolve(spec, context, next) {
    if (spec.endsWith(".css")) return { url: "data:text/javascript,", shortCircuit: true };
    return spec === "preact/hooks" && (context.parentURL?.includes("/setup/") || context.parentURL?.endsWith("/useSignal.ts")) ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", source: transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } }).code, shortCircuit: true };
  },
});
const { SetupGate } = await import("./SetupGate.tsx");
const { CheckList, CheckRow } = await import("./CheckList.tsx");
const { QuestionField } = await import("./QuestionField.tsx");
const { StepNav } = await import("./StepNav.tsx");

type Node = { type: unknown; props: Record<string, any> };
const all = (n: unknown): Node[] => Array.isArray(n) ? n.flatMap(all) : typeof n === "object" && n !== null && "props" in n ? [n as Node, ...all((n as Node).props.children)] : [];
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null ? text((n as Node).props.children) : "";
/** A component instance: render() keeps its state between calls. */
function mount<P>(C: (p: P) => unknown, props: P) {
  const slots: unknown[] = [];
  const render = () => { h.slots = slots; h.i = 0; h.effects = []; return C(props); };
  const find = (test: (n: Node) => boolean): Node | undefined => all(render()).find(test);
  const byId = (id: string) => find((n) => n.props["data-testid"] === id);
  const button = (label: string) => find((n) => (n.type === "button") && text(n).trim() === label);
  return { render, find, byId, button, text: () => text(render()) };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const ev = (value?: string, checked?: boolean) => ({ preventDefault() {}, target: { value, checked }, currentTarget: { value, checked } });

const TOKEN = "b".repeat(43);
const calls: { url: string; body?: unknown }[] = [];
let answers: Record<string, Response> = {};
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
  return (answers[url] ?? new Response("", { status: 500 })).clone();
}) as typeof fetch;
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

async function enterCode(ui: ReturnType<typeof mount>, typed: string) {
  ui.byId("setup-code")!.props.onInput(ev(typed));
  ui.find((n) => n.type === "form")!.props.onSubmit(ev());
  await settle();
}

test("unlock: the code takes spaces and lower case; the token shows once; Continue waits for 'I saved it', then confirms and logs in", async () => {
  calls.length = 0;
  answers = { "/api/setup/claim": ok({ token: TOKEN }), "/api/setup/confirm": ok({ ok: true }), "/api/login": ok({}) };
  const done: boolean[] = [];
  const ui = mount(SetupGate, { expired: false, onDone: (a: boolean) => done.push(a) });
  await enterCode(ui, " abcde fghij-klmnopqrst ");
  assert.deepEqual(calls, [{ url: "/api/setup/claim", body: { code: "ABCDE-FGHIJ-KLMNO-PQRST" } }]);
  assert.equal(text(ui.byId("setup-token")), TOKEN);
  assert.equal(ui.byId("setup-continue")!.props.disabled, true);
  assert.equal(ui.byId("setup-saved")!.props.checked, false);
  ui.byId("setup-saved")!.props.onChange(ev(undefined, true));
  assert.equal(ui.byId("setup-continue")!.props.disabled, false);
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  assert.deepEqual(calls.slice(1), [{ url: "/api/setup/confirm", body: { code: "ABCDE-FGHIJ-KLMNO-PQRST", token: TOKEN } }, { url: "/api/login", body: { token: TOKEN } }]);
  assert.deepEqual(done, [true]);
});

test("unlock: a malformed code is not sent; a wrong one is refused; an expired one says to run setup.sh web again", async () => {
  calls.length = 0;
  answers = { "/api/setup/claim": new Response("", { status: 401 }), "/api/setup": ok({ mode: "gate", expired: false }) };
  const ui = mount(SetupGate, { expired: false, onDone() {} });
  await enterCode(ui, "abc");
  assert.equal(calls.length, 0);
  assert.match(ui.text(), /20 letters and digits/);
  await enterCode(ui, "a".repeat(20));
  assert.match(ui.text(), /did not work/);
  answers["/api/setup"] = ok({ mode: "gate", expired: true });
  await enterCode(ui, "a".repeat(20));
  assert.match(ui.text(), /expired/);
  assert.match(ui.text(), /deploy\/setup\.sh web/);
  assert.equal(ui.byId("setup-code"), undefined);
  assert.match(mount(SetupGate, { expired: true, onDone() {} }).text(), /deploy\/setup\.sh web/);
});

test("unlock: a token that already exists gets the rotate hint; a server that left setup mode goes to the login", async () => {
  answers = { "/api/setup/claim": ok({ token: TOKEN }), "/api/setup/confirm": new Response("", { status: 409 }) };
  const done: boolean[] = [];
  const ui = mount(SetupGate, { expired: false, onDone: (a: boolean) => done.push(a) });
  await enterCode(ui, "a".repeat(20));
  ui.byId("setup-saved")!.props.onChange(ev(undefined, true));
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  assert.match(ui.text(), /If that was not you/);
  assert.match(ui.text(), /main\.ts rotate/);
  assert.equal(ui.byId("setup-token"), undefined, "a token that was not stored is not shown any more");
  ui.button("Sign in")!.props.onClick(ev());
  assert.deepEqual(done, [false]);
  answers = { "/api/setup/claim": new Response("", { status: 404 }), "/api/setup": new Response("", { status: 404 }) };
  const gone = mount(SetupGate, { expired: false, onDone: (a: boolean) => done.push(a) });
  await enterCode(gone, "a".repeat(20));
  assert.deepEqual(done, [false, false]);
});

const items = [
  { id: "a", state: "ok" as const, text: "node is new enough" },
  { id: "b", state: "attention" as const, text: "jq is missing", fix: { kind: "command" as const, text: "sudo apt install jq" } },
  { id: "c", state: "not_checked" as const, text: "herdr" },
  { id: "d", state: "unknown" as const, text: "podman", fix: { kind: "link" as const, href: "https://herdr.dev/", label: "Get herdr" } },
];

test("CheckList: each state has words, 'Check again' asks, and it rechecks by itself only while something is open outside", () => {
  let asked = 0;
  const list = mount(CheckList, { items, onFix() {}, onRecheck: () => asked++ });
  const rows = all(list.render()).filter((n) => n.type === CheckRow);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => /OK|Needs attention|Not checked|Could not check/.exec(mount(CheckRow, r.props as any).text())![0]), ["OK", "Needs attention", "Not checked", "Could not check"]);
  list.button("Check again")!.props.onClick(ev());
  assert.equal(asked, 1);
  const recheck = (its: typeof items) => { mount(CheckList, { items: its, onFix() {}, onRecheck() {} }).render(); return h.effects.map((f) => f()).find((r) => typeof r === "function") as (() => void) | undefined; };
  const stop = recheck(items);
  assert.equal(typeof stop, "function");
  stop!();
  assert.equal(recheck([items[0]!, items[2]!]), undefined);
});

test("CheckRow: a command is copied, a link is a link; a fix runs only after a confirm that names the package, version and source", () => {
  const cmd = mount(CheckRow, { item: items[1]!, onFix() {} });
  assert.equal(text(cmd.find((n) => n.type === "code")), "sudo apt install jq");
  assert.ok(cmd.find((n) => n.props.text === "sudo apt install jq"), "a Copy button");
  const link = mount(CheckRow, { item: items[3]!, onFix() {} }).find((n) => n.type === "a")!;
  assert.deepEqual([link.props.href, link.props.rel, link.props.target], ["https://herdr.dev/", "noopener noreferrer", "_blank"]);
  const sent: unknown[] = [];
  const row = mount(CheckRow, { item: { id: "p", state: "attention" as const, text: "pi is missing", fix: { kind: "fix" as const, id: "install-pi" as const } }, onFix: (m) => { sent.push(m); } });
  row.button("Install pi")!.props.onClick(ev());
  assert.equal(sent.length, 0);
  assert.match(row.text(), /@earendil-works\/pi-coding-agent@1\.12\.0/);
  assert.match(row.text(), /registry\.npmjs\.org/);
  assert.match(row.text(), /pi is the agent needed to fully work with Herdr Relay/);
  row.button("Cancel")!.props.onClick(ev());
  row.button("Install pi")!.props.onClick(ev());
  row.button("Yes, continue")!.props.onClick(ev());
  assert.deepEqual(sent, [{ t: "setup.fix", id: "install-pi", confirm: true }]);
  const other: unknown[] = [];
  const perm = mount(CheckRow, { item: { id: "q", state: "attention" as const, text: "writable", fix: { kind: "permissions" as const, index: 2 } }, onFix: (m) => { other.push(m); } });
  perm.button("Fix permissions")!.props.onClick(ev());
  perm.button("Yes, continue")!.props.onClick(ev());
  assert.deepEqual(other, [{ t: "setup.fix", id: "permissions", index: 2, confirm: true }]);
});

test("QuestionField: nothing is pre-ticked, choices report their value, a bad path says why", () => {
  const got: unknown[] = [];
  const onChange = (v: unknown) => got.push(v);
  const inputs = (ui: ReturnType<typeof mount>) => all(ui.render()).filter((n) => n.type === "input");
  const consent = mount(QuestionField, { question: { id: "c", kind: "consent" as const, label: "I accept" }, onChange });
  assert.deepEqual(inputs(consent).map((n) => n.props.checked), [false]);
  inputs(consent)[0]!.props.onChange(ev(undefined, true));
  const yesno = mount(QuestionField, { question: { id: "y", kind: "yesno" as const, label: "Keep running?" }, onChange });
  assert.deepEqual(inputs(yesno).map((n) => n.props.checked), [false, false]);
  inputs(yesno)[1]!.props.onChange(ev());
  const choice = mount(QuestionField, { question: { id: "m", kind: "choice" as const, label: "Where?", options: [{ value: "local", label: "Here" }, { value: "tailscale", label: "Tailscale" }] }, value: "local", onChange });
  assert.deepEqual(inputs(choice).map((n) => n.props.checked), [true, false]);
  inputs(choice)[1]!.props.onChange(ev());
  const path = mount(QuestionField, { question: { id: "w", kind: "path" as const, label: "Folder" }, value: "projects", onChange });
  assert.equal(inputs(path)[0]!.props["aria-invalid"], true);
  assert.match(path.text(), /absolute path/);
  inputs(path)[0]!.props.onChange(ev("  /home/u/p "));
  inputs(path)[0]!.props.onChange(ev(""));
  assert.deepEqual(got, [true, false, "tailscale", "/home/u/p", undefined]);
  assert.match(mount(QuestionField, { question: { id: "t", kind: "text" as const, label: "Address" }, error: "Needs https", onChange }).text(), /Needs https/);
});

test("StepNav: 'Step 3 of 8', Back and Next move by one, the ends are closed, Save and close", () => {
  const moves: number[] = [];
  let closed = 0;
  const nav = (step: 1 | 3 | 8) => mount(StepNav, { step, onStep: (n: number) => moves.push(n), onClose: () => closed++ });
  const mid = nav(3);
  mid.button("Back")!.props.onClick(ev());
  mid.button("Next")!.props.onClick(ev());
  mid.button("Save and close")!.props.onClick(ev());
  assert.deepEqual([moves, closed], [[2, 4], 1]);
  assert.equal(nav(1).button("Back")!.props.disabled, true);
  assert.equal(nav(8).button("Next")!.props.disabled, true);
});

test("guard: the wizard stores nothing in the browser and writes no style attribute", () => {
  for (const f of ["gate.ts", "setupstore.ts", "recheck.ts", "steps.ts", "SetupGate.tsx", "SetupPage.tsx", "StepNav.tsx", "CheckList.tsx", "QuestionField.tsx"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie|\bstyle=|innerHTML|dangerouslySet/, f);
  }
});

test("the wizard is asked for once the socket is up, and opens by itself only once, after the login with the setup code, for an unfinished first-run draft entered at home", async () => {
  const { openSetupOnce, useSetupOpener } = await import("./SetupPage.tsx");
  const { setup } = await import("./setupstore.ts");
  const replaced: string[] = [];
  (globalThis as unknown as { location: unknown }).location = { replace: (x: string) => replaced.push(x) };
  const run = (route: "home" | "room", draft: "open" | "finished" | null, installed: string[] = [], rerun = false) => {
    setup.hooks.reset();
    if (draft !== null) setup.hooks.msg({ t: "setup.state", installed: installed as never, draft: { v: 1, rev: 1, step: 2, features: [], answers: {}, ...(rerun ? { rerun: true as const } : {}), ...(draft === "finished" ? { finished: true as const } : {}) } });
    else setup.hooks.msg({ t: "setup.state", installed: installed as never, draft: null });
    const slots: unknown[] = [];
    h.slots = slots; h.i = 0; h.effects = [];
    useSetupOpener("up", route);
    for (const f of h.effects) f();
  };
  run("home", "open");
  assert.deepEqual(replaced, [], "[lc130-u3a] a later visit of the root stays on Home");
  openSetupOnce();
  run("home", "open");
  assert.deepEqual(replaced, ["#/setup"]);
  run("home", "open");
  assert.equal(replaced.length, 1, "once: the next visit of the root stays on Home");
  openSetupOnce();
  run("home", "finished");
  run("home", null);
  run("room", "open");
  replaced.length = 0;
  // [t1-r 1] a first-run draft opens by itself even when install.json already lists core
  openSetupOnce();
  run("home", "open", ["core"]);
  assert.deepEqual(replaced, ["#/setup"]);
  replaced.length = 0;
  // [t1-r 1] a rerun draft carries the marker and never opens by itself
  openSetupOnce();
  run("home", "open", ["core"], true);
  assert.equal(replaced.length, 0, "a rerun draft never opens the wizard by itself");
});

// review w99197bf0-f1-rev1
test("rev1-2: a text field keeps what is being typed when the page renders again, and takes a new value over", () => {
  const got: unknown[] = [];
  const props = { question: { id: "w", kind: "path" as const, label: "Folder" }, value: "/a" as string | undefined, onChange: (v: unknown) => { got.push(v); } };
  const field = mount(QuestionField, props);
  const input = () => field.find((n) => n.type === "input")!;
  input().props.onInput(ev("/home/half-typ"));
  assert.equal(input().props.value, "/home/half-typ");
  assert.deepEqual(got, [], "not handed on before the field is left");
  props.value = "/b";
  assert.equal(input().props.value, "/b");
  input().props.onInput(ev("/c"));
  input().props.onChange(ev("/c"));
  props.value = "/c";
  assert.equal(input().props.value, "/c");
});

test("rev1-3/4: a token that was shown and not taken is called invalid; a limit says how many minutes", async () => {
  const INVALID = /token you just saved is not valid\. Delete it/;
  const run = async (confirmAnswer: Response, gate: Response) => {
    answers = { "/api/setup/claim": ok({ token: TOKEN }), "/api/setup/confirm": confirmAnswer, "/api/setup": gate, "/api/login": new Response("", { status: 401 }) };
    const done: boolean[] = [];
    const ui = mount(SetupGate, { expired: false, onDone: (a: boolean) => done.push(a) });
    await enterCode(ui, "a".repeat(20));
    ui.byId("setup-saved")!.props.onChange(ev(undefined, true));
    ui.byId("setup-continue")!.props.onClick(ev());
    await settle();
    return { ui, done };
  };
  const status = (s: number, h: Record<string, string> = {}) => new Response("", { status: s, headers: h });
  for (const gate of [ok({ mode: "gate", expired: false }), ok({ mode: "gate", expired: true })]) assert.match((await run(status(401), gate)).ui.text(), INVALID);
  assert.match((await run(status(409), status(404))).ui.text(), INVALID);
  const other = await run(status(401), status(404)); // another tab finished setup
  assert.match(other.ui.text(), INVALID);
  assert.deepEqual(other.done, [], "said before the login page takes over");
  const limited = await run(status(429, { "Retry-After": "600" }), ok({ mode: "gate", expired: false }));
  assert.match(limited.ui.text(), /Try again in 10 minutes/);
  assert.doesNotMatch(limited.ui.text(), INVALID, "the token may still be taken");
});

test("rev1-3: a confirm whose answer was lost does not call a token invalid that signs in", async () => {
  answers = { "/api/setup/claim": ok({ token: TOKEN }), "/api/setup/confirm": new Response("", { status: 500 }), "/api/login": ok({}) };
  const done: boolean[] = [];
  const ui = mount(SetupGate, { expired: false, onDone: (a: boolean) => done.push(a) });
  await enterCode(ui, "a".repeat(20));
  ui.byId("setup-saved")!.props.onChange(ev(undefined, true));
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  answers = { "/api/setup/confirm": new Response("", { status: 404 }), "/api/setup": new Response("", { status: 404 }), "/api/login": ok({}) };
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  assert.deepEqual(done, [true]);
});

test("rev1-3: no answer to the login is not a refusal: the token is not called invalid", async () => {
  answers = { "/api/setup/claim": ok({ token: TOKEN }), "/api/setup/confirm": new Response("", { status: 409 }) }; // no /api/login: the fake throws
  const done: boolean[] = [];
  const ui = mount(SetupGate, { expired: false, onDone: (a: boolean) => done.push(a) });
  await enterCode(ui, "a".repeat(20));
  answers["/api/setup/confirm"] = new Response("", { status: 500 });
  ui.byId("setup-saved")!.props.onChange(ev(undefined, true));
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  answers["/api/setup/confirm"] = new Response("", { status: 409 });
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  assert.doesNotMatch(ui.text(), /not valid/);
  assert.match(ui.text(), /Could not reach the server/);
  assert.ok(ui.byId("setup-continue"), "the token stays on screen");
  assert.deepEqual(done, []);
});

test("rev-f2 13: a lost confirm and then no answer about the gate keeps the token", async () => {
  answers = { "/api/setup/claim": ok({ token: TOKEN }), "/api/setup/confirm": new Response("", { status: 500 }) };
  const ui = mount(SetupGate, { expired: false, onDone() {} });
  await enterCode(ui, "a".repeat(20));
  ui.byId("setup-saved")!.props.onChange(ev(undefined, true));
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  answers = { "/api/setup/confirm": new Response("", { status: 404 }) }; // /api/setup: the fake throws
  ui.byId("setup-continue")!.props.onClick(ev());
  await settle();
  assert.doesNotMatch(ui.text(), /not valid/);
  assert.match(ui.text(), /Could not reach the server/);
  assert.ok(ui.byId("setup-continue"));
});

test("rev1-7: the focus goes back to the fix button after Cancel and to the row after Yes", () => {
  const row = mount(CheckRow, { item: { id: "p", state: "attention" as const, text: "pi is missing", fix: { kind: "fix" as const, id: "install-pi" as const } }, onFix() {} });
  const focused: string[] = [];
  const attach = () => {
    for (const n of all(row.render()) as (Node & { ref?: { current: unknown } })[]) {
      if (n.ref) n.ref.current = { focus: () => focused.push(n.type === "li" ? "row" : text(n)) };
    }
    for (const f of h.effects) f();
  };
  attach();
  assert.deepEqual(focused, [], "nothing is grabbed on the first render");
  row.button("Install pi")!.props.onClick(ev());
  attach();
  row.button("Cancel")!.props.onClick(ev());
  attach();
  row.button("Install pi")!.props.onClick(ev());
  attach();
  row.button("Yes, continue")!.props.onClick(ev());
  attach();
  assert.deepEqual(focused, ["Yes, continue", "Install pi", "Yes, continue", "row"]);
});

test("rev1-8: the wizard sends setup.get once the socket is up; 'Save and close' leaves only after a good save", async () => {
  const { useSetupOpener, SetupPage } = await import("./SetupPage.tsx");
  const { setup } = await import("./setupstore.ts");
  const { setTransport } = await import("../store.ts");
  const sent: { t: string }[] = [];
  setTransport({ send: (m: { t: string }) => { sent.push(m); return true; } });
  try {
    setup.hooks.reset();
    const open = (conn: "up" | "down") => { h.slots = []; h.i = 0; h.effects = []; useSetupOpener(conn, "home"); for (const f of h.effects) f(); };
    open("down");
    assert.equal(sent.length, 0);
    open("up");
    assert.deepEqual(sent, [{ t: "setup.get" }]);

    const place = { hash: "#/setup", replace() {} };
    (globalThis as unknown as { location: unknown }).location = place;
    const draft = (rev: number, step: 2 | 5) => ({ t: "setup.state" as const, installed: [], draft: { v: 1 as const, rev, step, features: [], answers: {} } });
    setup.hooks.msg(draft(1, 5));
    const nav = () => mount(SetupPage, {}).find((n) => typeof n.props.onClose === "function")!;
    setup.update({ step: 2 });
    nav().props.onClose();
    setup.hooks.msg({ t: "setup.error", code: "failed", ref: "setup.save" });
    await settle();
    assert.equal(place.hash, "#/setup", "not saved: stay");
    nav().props.onClose();
    setup.hooks.msg(draft(2, 2));
    await settle();
    assert.equal(place.hash, "#/");
  } finally { setTransport(undefined); setup.hooks.reset(); }
});

test("[lc130-b1] an optional package reads as optional, not as something to attend to, and keeps its install button", () => {
  const item = { id: "pi-ollama-cloud", state: "optional" as const, text: "pi-ollama-cloud is not installed (optional)", fix: { kind: "fix" as const, id: "install-pi-ollama-cloud" as const } };
  const row = mount(CheckRow, { item, onFix() {} });
  assert.match(row.text(), /Optional.*not installed \(optional\)/s);
  assert.doesNotMatch(row.text(), /Needs attention/);
  assert.ok(row.button("Install pi-ollama-cloud"));
});
