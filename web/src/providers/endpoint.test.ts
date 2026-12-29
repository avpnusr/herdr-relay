// [lc130-u2b] Connect a local or custom endpoint: the form, the preview, the two consents and the words for every refusal.
import { test } from "node:test";
import assert from "node:assert/strict";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { applyServerMsg, connection, resetOnLogout, setTransport } = await import("../store.ts");
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");
const { PROVIDERS_ERROR_CODES } = await import("../../../src/shared/providers.ts");
const { EndpointAdd } = await import("./EndpointAdd.tsx");
const { refusalText } = await import("./endpointlogic.ts");
const { providerBlockOf, renderBlock } = await import("../../../src/server/providers/modelsfile.ts");

const sent: any[] = [];
const last = () => sent.at(-1);
const connected: string[] = [];
const HASH = "a".repeat(64);
const ID = "relay-ollama-0123abcd";
const preview = (o: object = {}) => ({ t: "providers.preview", preview: { hash: HASH, id: ID, address: "this_computer", savedUrl: "http://127.0.0.1:11434/v1", block: renderBlock(ID, providerBlockOf({ label: "Ollama (local)", model: "qwen3:8b", contextWindow: 32768, savedUrl: "http://127.0.0.1:11434/v1", needsKey: false })), othersUnchanged: 2, ...o } });

function start() {
  resetOnLogout();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  connection.set("up");
  sent.length = 0;
  connected.length = 0;
  return mount(EndpointAdd, { onConnected: (id: string) => { connected.push(id); } });
}
type Ui = ReturnType<typeof start>;
const byId = (ui: Ui, id: string) => ui.find((n) => n.props.id === id)!;
const type = (ui: Ui, id: string, v: string) => byId(ui, id).props.onInput(ev(v));
const click = (ui: Ui, label: string) => { const b = ui.button(label); assert.ok(b, `button ${label}: ${ui.text()}`); b.props.onClick(ev()); };
const tick = (ui: Ui, id: string, v: boolean) => byId(ui, id).props.onChange({ target: { checked: v } });
function filled(): Ui {
  const ui = start();
  click(ui, "Add local Ollama");
  type(ui, "ep-model", "qwen3:8b");
  type(ui, "ep-context", "32768");
  return ui;
}

test("local Ollama and another server are offered apart; the form says whose localhost is meant and takes no key", () => {
  const ui = start();
  assert.match(ui.text(), /Ollama Cloud/);
  click(ui, "Add local Ollama");
  assert.deepEqual([byId(ui, "ep-label").props.value, byId(ui, "ep-url").props.value], ["Ollama (local)", "http://localhost:11434/v1"]);
  assert.match(ui.text(), /“localhost” means the computer Relay runs on/);
  assert.equal(all(ui.tree()).some((n) => n.type === "input" && n.props.type === "password"), false);
  tick(ui, "ep-key", true);
  assert.match(ui.text(), /After connecting, give it the key with “Enter API key” on its row, or with \/login in pi\./);
  assert.doesNotMatch(ui.text(), /takes no key/);
  click(ui, "Cancel");
  click(ui, "Add LM Studio, vLLM or another server");
  assert.deepEqual([byId(ui, "ep-label").props.value, byId(ui, "ep-url").props.value], ["", ""]);
});

test("models come from discovery or are typed; a server that wants a key says to type it", () => {
  const ui = start();
  click(ui, "Add local Ollama");
  click(ui, "Find models");
  assert.deepEqual(parseClientMsg(JSON.stringify(last())), { t: "providers.discover", url: "http://localhost:11434/v1" });
  assert.equal(ui.button("Find models")!.props.disabled, true, "one at a time");
  applyServerMsg({ t: "providers.discover", address: "this_computer", models: ["qwen3:8b", "llama3"] });
  byId(ui, "ep-found").props.onChange(ev("llama3"));
  assert.equal(byId(ui, "ep-model").props.value, "llama3");
  type(ui, "ep-url", "http://localhost:1234/v1");
  assert.equal(byId(ui, "ep-found"), undefined, "the list was for the other address");
  click(ui, "Find models");
  applyServerMsg({ t: "providers.error", code: "login", ref: "providers.discover", why: "SERVER-SENTENCE" });
  assert.match(ui.text(), /wants a key.*Type the model id/);
  assert.doesNotMatch(ui.text(), /SERVER-SENTENCE/);
});

test("a wrong form is not sent; each field says what it needs", () => {
  const ui = start();
  click(ui, "Add LM Studio, vLLM or another server");
  click(ui, "Preview");
  assert.equal(sent.length, 0);
  for (const id of ["ep-label", "ep-url", "ep-model", "ep-context"]) assert.equal(byId(ui, id).props["aria-invalid"], true, id);
  assert.match(ui.text(), /Give it a name/);
  assert.match(ui.text(), /1024 to 1000000/);
});

test("preview shows what is written and connects only after it; editing goes back and a late answer is ignored", () => {
  const ui = filled();
  click(ui, "Preview");
  assert.deepEqual(parseClientMsg(JSON.stringify(last())), { t: "providers.preview", form: { label: "Ollama (local)", url: "http://localhost:11434/v1", api: "openai-completions", needsKey: false, model: "qwen3:8b", contextWindow: 32768 } });
  applyServerMsg(preview() as never);
  assert.match(ui.text(), /this computer \(the server, not your phone\)/);
  assert.match(ui.text(), /http:\/\/127\.0\.0\.1:11434\/v1/);
  assert.match(ui.text(), /openai-completions/);
  assert.match(ui.text(), /2 other providers stay as they are/);
  assert.equal(all(ui.tree()).some((n) => n.props.id === "ep-consent"), false, "this computer needs no extra consent");
  assert.equal(sent.length, 1);
  click(ui, "Change");
  assert.equal(byId(ui, "ep-model").props.value, "qwen3:8b");
  click(ui, "Preview");
  click(ui, "Cancel");
  applyServerMsg(preview() as never);
  assert.equal(ui.button("Yes, connect"), undefined);
});

test("network and public addresses each need their own consent, never pre-ticked; only a network one sends network", () => {
  for (const [address, words, network] of [["network", /a computer on your network/, true], ["public", /a server on the internet/, false]] as const) {
    const ui = filled();
    click(ui, "Preview");
    applyServerMsg(preview({ address }) as never);
    assert.match(ui.text(), words);
    assert.equal(byId(ui, "ep-consent").props.checked, false);
    assert.equal(ui.button("Yes, connect")!.props.disabled, true);
    tick(ui, "ep-consent", true);
    click(ui, "Yes, connect");
    assert.deepEqual(parseClientMsg(JSON.stringify(last())), { t: "providers.connect", hash: HASH, confirm: true, ...(network ? { network: true } : {}) });
  }
});

test("a file Relay must not change: the block to paste and the way out, no dead connect button", () => {
  for (const [obstacle, words] of [["comments", /comments.*Add the entry/], ["invalid", /not valid JSON.*preview again/], ["symlink", /link.*Add the entry/], ["mode", /chmod 600.*preview again/]] as const) {
    const ui = filled();
    click(ui, "Preview");
    applyServerMsg(preview({ obstacle }) as never);
    assert.match(ui.text(), words, obstacle);
    assert.equal(ui.button("Yes, connect"), undefined, obstacle);
    assert.ok(all(ui.tree()).some((n) => n.type === "pre"));
  }
});

test("[lc130-u2f] the block pasted inside the braces of providers, after another entry, is valid JSON; the page says to do that", () => {
  const ui = filled();
  click(ui, "Preview");
  applyServerMsg(preview({ obstacle: "comments", othersUnchanged: 0 }) as never);
  const block = text(all(ui.tree()).find((n) => n.type === "pre"));
  const pasted = JSON.parse(`{ "providers": { "other": {}, ${block} } }`);
  assert.deepEqual(Object.keys(pasted.providers), ["other", ID]);
  for (const obstacle of ["comments", "symlink"]) {
    const each = filled();
    click(each, "Preview");
    applyServerMsg(preview({ obstacle, othersUnchanged: 0 }) as never);
    assert.match(each.text(), /inside the braces of "providers".*comma between entries/, obstacle);
  }
});

test("[lc130-u2f] with an obstacle the page claims no write and counts no providers", () => {
  for (const obstacle of ["comments", "invalid", "symlink", "mode"]) {
    const ui = filled();
    click(ui, "Preview");
    applyServerMsg(preview({ obstacle, othersUnchanged: 0 }) as never);
    assert.doesNotMatch(ui.text(), /writes this block|other provider/, obstacle);
  }
});

test("[lc130-u2f] while connecting neither Change nor Cancel can drop the card", () => {
  const ui = filled();
  click(ui, "Preview");
  applyServerMsg(preview() as never);
  assert.equal(ui.button("Cancel")!.props.disabled, false);
  click(ui, "Yes, connect");
  assert.deepEqual([ui.button("Change")!.props.disabled, ui.button("Cancel")!.props.disabled], [true, true]);
  applyServerMsg({ t: "providers.error", code: "busy", ref: "providers.connect" });
  assert.deepEqual([ui.button("Change")!.props.disabled, ui.button("Cancel")!.props.disabled], [false, false]);
});

test("connected: the list is asked again; a key is saved in pi", () => {
  const ui = filled();
  tick(ui, "ep-key", true);
  click(ui, "Preview");
  applyServerMsg(preview() as never);
  assert.match(ui.text(), new RegExp(`Then give it its key: “Enter API key” on its row, or type /login ${ID} in pi`));
  click(ui, "Yes, connect");
  applyServerMsg({ t: "providers.connect", id: ID, address: "this_computer", savedUrl: "http://127.0.0.1:11434/v1" });
  ui.tree();
  assert.deepEqual(connected, [ID]);
  assert.match(ui.text(), new RegExp(`Connected as ${ID}.*“Enter API key” on its row.*/login ${ID}.*Check again`));
  assert.doesNotMatch(ui.text(), /Sign in/); // [lc130-u3g] the key field is the easier way
  click(ui, "Done");
  assert.ok(ui.button("Add local Ollama"));
});

test("every refusal has fixed words with a next step, also a lost connection", () => {
  for (const ref of ["providers.discover", "providers.preview", "providers.connect"] as const) for (const code of [...PROVIDERS_ERROR_CODES, "lost" as const]) {
    assert.match(refusalText(code, ref), /(again|by hand|Change|Check|Use )/, `${ref} ${code}`);
  }
  const ui = filled();
  click(ui, "Preview");
  connection.set("down");
  ui.tree();
  assert.match(ui.text(), /connection was lost/i);
  assert.equal(ui.button("Preview")!.props.disabled, false);
});

test("[lc130-u3b] the preview says how the server is billed and where prompts and code go", () => {
  for (const [address, where] of [["this_computer", "your server on this computer"], ["public", "that server on the internet"]] as const) {
    const ui = filled();
    click(ui, "Preview");
    applyServerMsg(preview({ address }) as never);
    assert.ok(ui.text().includes(`Billing not known. Prompts and code go to ${where}.`), ui.text());
  }
});

test("[lc130-u3g] the page hears that a connect runs, and that it ended", () => {
  start();
  const said: boolean[] = [];
  const ui = mount(EndpointAdd, { onConnected() {}, onConnecting: (on: boolean) => said.push(on) });
  click(ui, "Add local Ollama");
  type(ui, "ep-model", "qwen3:8b");
  type(ui, "ep-context", "32768");
  click(ui, "Preview");
  applyServerMsg(preview() as never);
  ui.tree();
  assert.deepEqual(said, [], "a preview is not a connect");
  click(ui, "Yes, connect");
  ui.tree();
  assert.deepEqual(said, [true]);
  applyServerMsg({ t: "providers.error", code: "busy", ref: "providers.connect" });
  ui.tree();
  assert.deepEqual(said, [true, false]);
});
