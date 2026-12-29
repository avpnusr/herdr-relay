// [lc130-u3d] The API key field: the key lives in the field, goes out once in a POST body, and every refusal names pi's /login.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, ev, mount, settle, text } = await import("../setup/uiharness.ts");
const { connection, resetOnLogout, setTransport } = await import("../store.ts");
const { setup } = await import("../setup/setupstore.ts");
const { Provider, Providers } = await import("./Providers.tsx");
const { KeyEntry } = await import("./KeyEntry.tsx");
const { KEY_WORDS } = await import("./keylogic.ts");
const { PROVIDER_KEY_REASONS } = await import("../../../src/shared/providers.ts");

const KEY = "sk-SENTINEL-lc130";
const row = { id: "openai", name: "OpenAI", kind: "builtin", status: "not_signed_in", models: [], test: "not_tested", login: "none" } as never;
const calls: { url: string; init: RequestInit }[] = [];
const stored: unknown[] = [];
let replies: ({ status?: number; body?: unknown } | "lost")[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  const r = replies.shift() ?? "lost";
  if (r === "lost") throw new Error("network");
  return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
};
for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: { setItem: (...a: unknown[]) => stored.push(a), getItem: () => null, removeItem() {} } });

/** The mounted field; `input()` is the element behind the password box. */
function start(...answers: typeof replies) {
  calls.length = 0; stored.length = 0; replies = answers;
  const el = { value: "", focus() {} };
  let saved = 0;
  const ui = mount(KeyEntry, { row, onSaved: () => { saved++; } }, (n) => (n.type === "input" ? el : { focus() {} }));
  return { ...ui, el, saved: () => saved };
}
type Ui = ReturnType<typeof start>;
const box = (ui: Ui) => ui.find((n) => n.type === "input");
const click = async (ui: Ui, label: string) => { const b = ui.button(label); assert.ok(b, `no button ${label}: ${ui.text()}`); b.props.onClick(ev()); await settle(); };
const submit = async (ui: Ui) => { ui.find((n) => n.type === "form")!.props.onSubmit(ev()); await settle(); };
const open = async (ui: Ui) => click(ui, "Enter API key");
const paste = async (ui: Ui, value = KEY) => { ui.tree(); ui.el.value = value; await submit(ui); };
const everywhere = (ui: Ui) => ui.text() + JSON.stringify(all(ui.tree()).map((n) => Object.values(n.props).filter((v) => typeof v === "string")));
const YES = { body: { available: true } };

test("only OpenAI, Anthropic, OpenRouter and Relay's own endpoints get a key field", () => {
  const has = (r: object) => mount(Provider, { row: { ...(row as object), ...r }, signIn: false, signingIn: false, testing: false, blocked: false, onSignIn() {}, onTest() {} } as never).of(KeyEntry).length === 1;
  for (const id of ["openai", "anthropic", "openrouter"]) assert.equal(has({ id }), true, id);
  assert.equal(has({ id: "relay-ollama-0123abcd", kind: "endpoint" }), true);
  for (const r of [{ id: "openai-codex" }, { id: "ollama-cloud", kind: "extension" }, { id: "claude-bridge", kind: "extension" }, { id: "openai", kind: "custom" }, { id: "my-box", kind: "custom" }]) assert.equal(has(r), false, JSON.stringify(r));
});

test("nothing is asked until the owner asks; then the server is asked first, and the field is a password that is in no URL", async () => {
  const ui = start(YES);
  ui.tree();
  assert.equal(calls.length, 0);
  assert.equal(box(ui), undefined);
  await open(ui);
  assert.equal(calls[0]!.url, "/api/provider-key?provider=openai");
  assert.equal(calls[0]!.init.credentials, "same-origin");
  const f = box(ui)!.props;
  assert.deepEqual([f.type, f.autocomplete, f.autocapitalize, f.spellcheck, f.name, f.value], ["password", "off", "off", false, undefined, undefined]);
});

test("switched off by the server: no field, the reason and the /login way", async () => {
  for (const reason of PROVIDER_KEY_REASONS) {
    const ui = start({ body: { available: false, reason } });
    await open(ui);
    assert.equal(box(ui), undefined, reason);
    assert.ok(ui.text().includes(KEY_WORDS[reason]), reason);
    if (reason === "moved" || reason === "models_json") assert.doesNotMatch(ui.text(), /\/login/, "[lc130-u3g/u3h] /login gives the key to the address in that file");
    else assert.match(ui.text(), /type \/login openai in pi/);
  }
  assert.equal(new Set(Object.values(KEY_WORDS)).size, PROVIDER_KEY_REASONS.length, "each word has its own text");
  for (const [answer, said] of [[{ status: 404 }, /does not offer key entry/], [{ status: 401 }, /login ended/], ["lost", /could not be asked/], [{ body: { available: false, reason: "SERVER-SENTENCE" } }, /could not do this/], [{ body: "<html>" }, /could not be asked/]] as const) {
    const ui = start(answer);
    await open(ui);
    assert.equal(box(ui), undefined);
    assert.match(ui.text(), said);
    assert.match(ui.text(), /\/login openai/);
    assert.doesNotMatch(ui.text(), /SERVER-SENTENCE/);
  }
});

test("save asks first; the key leaves the field and goes out once, in the body only", async () => {
  const ui = start(YES, { body: { ok: true } });
  await open(ui);
  await paste(ui, "");
  assert.equal(ui.button("Yes, save it"), undefined, "nothing to save");
  await paste(ui, ` ${KEY}\t`);
  assert.equal(calls.length, 1, "no send before the confirm");
  assert.match(ui.text(), /plain text.*auth\.json|auth\.json.*plain text/s);
  assert.match(ui.text(), /Prompts and code go to OpenAI\./);
  assert.match(ui.text(), /does not go into containers/);
  assert.equal(everywhere(ui).includes(KEY), false, "not in the page's own state");
  await click(ui, "Yes, save it");
  const post = calls[1]!;
  assert.equal(post.url, "/api/provider-key");
  assert.deepEqual([post.init.method, post.init.credentials, post.init.headers], ["POST", "same-origin", { "Content-Type": "application/json" }]);
  assert.deepEqual(JSON.parse(post.init.body as string), { provider: "openai", key: KEY, confirm: true });
  assert.equal(ui.el.value, "");
  assert.equal(box(ui), undefined);
  assert.match(ui.text(), /Key saved\. Use Test reply/);
  assert.equal(ui.saved(), 1);
  assert.equal(everywhere(ui).includes(KEY), false);
  assert.deepEqual(stored, []);
});

test("cancel, at either step, empties the field and sends nothing", async () => {
  for (const confirm of [false, true]) {
    const ui = start(YES);
    await open(ui);
    ui.tree();
    ui.el.value = KEY;
    if (confirm) await submit(ui);
    await click(ui, "Cancel");
    assert.equal(ui.el.value, "");
    assert.equal(calls.length, 1);
    assert.equal(box(ui), undefined);
  }
});

test("a saved credential is replaced only after the key is given and confirmed again", async () => {
  for (const [existing, named] of [["key", "key"], ["subscription", "subscription login"]] as const) {
    const ui = start(YES, { body: { ok: false, reason: "exists", existing } }, { body: { ok: true } });
    await open(ui);
    await paste(ui);
    await click(ui, "Yes, save it");
    assert.match(ui.text(), new RegExp(`${named} is already saved for OpenAI.*paste the new key again`, "is"));
    assert.equal(ui.el.value, "");
    assert.equal(calls.length, 2, "nothing is sent again by itself");
    await paste(ui);
    assert.match(ui.text(), new RegExp(`Replace the saved ${named}`));
    await click(ui, "Yes, replace it");
    assert.deepEqual(JSON.parse(calls[2]!.init.body as string), { provider: "openai", key: KEY, replace: existing, confirm: true });
  }
});

test("[lc130-s4c] a changed login asks again with the current type; a removed one asks to save fresh", async () => {
  const ui = start(YES, { body: { ok: false, reason: "exists", existing: "key" } }, { body: { ok: false, reason: "changed", existing: "subscription" } }, { body: { ok: true } });
  await open(ui);
  await paste(ui);
  await click(ui, "Yes, save it");
  await paste(ui);
  await click(ui, "Yes, replace it");
  assert.deepEqual(JSON.parse(calls[2]!.init.body as string), { provider: "openai", key: KEY, replace: "key", confirm: true });
  assert.match(ui.text(), /subscription login is already saved for OpenAI.*paste the new key again/is);
  assert.match(ui.text(), /saved login changed/);
  assert.equal(calls.length, 3, "nothing is sent again by itself");
  assert.equal(box(ui) !== undefined, true);
  await paste(ui);
  assert.match(ui.text(), /Replace the saved subscription login/);
  await click(ui, "Yes, replace it");
  assert.deepEqual(JSON.parse(calls[3]!.init.body as string), { provider: "openai", key: KEY, replace: "subscription", confirm: true });
  assert.equal(ui.saved(), 1);

  const gone = start(YES, { body: { ok: false, reason: "exists", existing: "subscription" } }, { body: { ok: false, reason: "changed" } }, { body: { ok: true } });
  await open(gone);
  await paste(gone);
  await click(gone, "Yes, save it");
  await paste(gone);
  await click(gone, "Yes, replace it");
  assert.match(gone.text(), /saved login changed/);
  assert.equal(gone.el.value, "");
  await paste(gone);
  assert.match(gone.text(), /Save this key for OpenAI\?/);
  await click(gone, "Yes, save it");
  assert.deepEqual(JSON.parse(calls[3]!.init.body as string), { provider: "openai", key: KEY, confirm: true });
  assert.equal(gone.saved(), 1);
});

test("every refusal of a save names /login; a later try is offered only where one can work", async () => {
  const cases = [
    [{ body: { ok: false, reason: "bad_key" } }, /no spaces/, true],
    [{ body: { ok: false, reason: "locked" } }, /Try again/, true],
    [{ body: { ok: false, reason: "failed" } }, /could not do this/, true],
    // refused before the body was read: nothing was saved, and the page must not say it may have been
    ...[400, 411, 413, 415].map((status) => [{ status, body: { error: "bad_request" } }, /did not accept the request/, true] as const),
    [{ status: 429 }, /Wait a minute/, true],
    [{ status: 503 }, /Another key is being saved/, true],
    [{ body: { ok: false, reason: "moved" } }, /another address/, false],
    [{ body: { ok: false, reason: "more_prompts" } }, /more than a key/, false],
    [{ body: { ok: false, reason: "unsure" } }, /may have been saved/, false],
    [{ status: 403 }, /not safe for a key/, false],
    [{ status: 401 }, /login ended/, false],
    ["lost", /may have been saved/, false],
    [{ body: "<html>" }, /may have been saved/, false],
  ] as const;
  for (const [answer, said, again] of cases) {
    const ui = start(YES, answer);
    await open(ui);
    await paste(ui);
    await click(ui, "Yes, save it");
    assert.match(ui.text(), said, JSON.stringify(answer));
    if ((answer as { body?: { reason?: string } }).body?.reason === "moved") {
      assert.doesNotMatch(ui.text(), /\/login/);
      assert.match(ui.text(), /Correct or remove that entry in models\.json first\./);
    } else assert.match(ui.text(), /\/login openai/, JSON.stringify(answer));
    assert.equal(box(ui) !== undefined, again, JSON.stringify(answer));
    assert.equal(ui.el.value, "");
    // [lc130-u3g] a key that may be saved: the rows are asked again, so the text's "Test reply" is there to use
    assert.equal(ui.saved(), said.source === "may have been saved" ? 1 : 0, JSON.stringify(answer));
    assert.equal(calls.length, 2, "never sent again by itself");
  }
});

test("OpenRouter is listed without knowing its id, and a saved key asks the rows again", () => {
  resetOnLogout();
  setup.hooks.reset();
  const sent: any[] = [];
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  connection.set("up");
  const ui = mount(Providers, { items: [], again: "", beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  const asks = () => sent.filter((m) => m.t === "setup.auth");
  assert.ok(asks().at(-1).providers.includes("openrouter"));
  setup.hooks.msg({ t: "setup.auth", providers: [row] } as never);
  const before = asks().length;
  ui.of(Provider)[0]!.props.onKeySaved!();
  ui.tree();
  assert.equal(asks().length, before + 1);
});

test("guard: the key is never put into page state, a signal, storage or the socket", () => {
  const src = ["KeyEntry.tsx", "keylogic.ts"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|signal\(|store\.ts|console\.|innerHTML|style=/);
});

test("[lc130-u3e] a page that is not a secure context never gets a field or sends a key (s4 P2-5: the server's refusal comes too late)", async () => {
  const { sendKey } = await import("./keylogic.ts");
  Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: false });
  try {
    const ui = start(YES, { body: { ok: true } });
    await open(ui);
    assert.equal(calls.length, 0, "not even asked");
    assert.equal(box(ui), undefined);
    assert.ok(ui.text().includes(KEY_WORDS.transport));
    assert.match(ui.text(), /type \/login openai in pi/);
    assert.deepEqual(await sendKey("openai", KEY, undefined), { ok: false, text: KEY_WORDS.transport, again: false });
    assert.equal(calls.length, 0, "no send from anywhere");
  } finally {
    delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
  }
});

test("[lc130-u3g] a moved connection: no /login; its entry may also be missing, which Change or repair fixes", async () => {
  const { KeyEntry } = await import("./KeyEntry.tsx");
  calls.length = 0; replies = [{ body: { available: false, reason: "moved" } }];
  const ui = mount(KeyEntry, { row: { ...(row as object), id: "relay-ollama-0123abcd", kind: "endpoint" } as never, onSaved() {} });
  ui.button("Enter API key")!.props.onClick(ev());
  await settle();
  assert.match(ui.text(), /Correct that entry in models\.json\. If it is missing, use Change or repair on this connection in Settings\./);
  assert.doesNotMatch(ui.text(), /\/login/);
});

test("[lc130-u3g] a saved key drops this page's test marks of that provider: they were the old key's", () => {
  resetOnLogout();
  setup.hooks.reset();
  setTransport({ send: () => true });
  connection.set("up");
  const ui = mount(Providers, { items: [], again: "", beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  const openai = { ...(row as object), status: "signed_in", login: "key", models: ["openai/a"], listed: 1 };
  const other = { ...openai, id: "anthropic", name: "Anthropic", models: ["anthropic/a"] };
  setup.hooks.msg({ t: "setup.auth", providers: [openai, other] } as never);
  const rows = () => ui.of(Provider).map((n) => n.props.row);
  for (const [i, model] of [[0, "openai/a"], [1, "anthropic/a"]] as const) {
    ui.of(Provider)[i]!.props.onTest(model, "reply");
    ui.tree();
    setup.hooks.msg({ t: "setup.test", model, result: "answered", ms: 5 } as never);
    ui.tree();
  }
  assert.deepEqual(rows().map((r) => r.reply?.word), ["ok", "ok"]);
  ui.of(Provider)[0]!.props.onKeySaved!();
  ui.tree();
  assert.deepEqual(rows().map((r) => r.reply?.word), [undefined, "ok"]);
});
