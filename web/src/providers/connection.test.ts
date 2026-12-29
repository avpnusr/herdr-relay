// [lc130-u2g] Change, repair and disconnect a Relay connection in Settings: what uses it, a confirm, and no removal of what Relay did not make.
import { test } from "node:test";
import assert from "node:assert/strict";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { applyServerMsg, connection, resetOnLogout, setTransport } = await import("../store.ts");
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");
const { Connection } = await import("./Connection.tsx");
const { EndpointAdd } = await import("./EndpointAdd.tsx");
const { Providers, Provider } = await import("./Providers.tsx");
const { SettingsProviders } = await import("./SettingsRows.tsx");

const ID = "relay-ollama-0123abcd";
const HASH = "a".repeat(64);
const SAVED = Date.UTC(2026, 11, 20, 12);
const sent: any[] = [];
const got: unknown[] = [];
const of = (t: string) => sent.filter((m) => m.t === t);
const row = (o: object = {}) => ({ id: ID, name: "Ollama (local)", kind: "endpoint", owner: "relay", login: "unknown", status: "models_available", models: [`${ID}/qwen3:8b`], listed: 1, test: "not_tested", ...o });
const refs = (o: object = {}, r: object = {}) => ({ t: "providers.refs", id: ID, hash: HASH, canDetach: true, models: 1, refs: { isDefault: false, presets: [], templates: [], sessions: [], ...r }, ...o });
const USED = { isDefault: true, presets: ["night"], templates: ["Scribe"], sessions: [{ name: "shop", roles: ["lead", "backend"] }, { name: "docs", roles: [] }] };

function start() {
  resetOnLogout();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  connection.set("up");
  sent.length = 0;
  got.length = 0;
}
function panel(o: object = {}) {
  start();
  const ui = mount(Connection, {
    row: row() as never, open: false, blocked: false,
    onOpen: () => got.push("open"), onClose: () => got.push("close"), onChange: (c: unknown) => got.push(c),
    onGone: (left: boolean) => got.push({ left }), onWorking: (w: boolean) => got.push({ working: w }),
    ...o,
  });
  return ui;
}
type Ui = ReturnType<typeof panel>;
const click = (ui: Ui, label: string) => { const b = ui.button(label); assert.ok(b, `button ${label}: ${ui.text()}`); b.props.onClick(ev()); };
function opened(answer: unknown = refs(), o: object = {}) {
  const ui = panel({ open: true, ...o });
  ui.tree();
  applyServerMsg(answer as never);
  ui.tree();
  return ui;
}

test("nothing is asked until the owner opens it; then what uses the connection is listed", () => {
  const ui = panel();
  ui.tree();
  assert.equal(sent.length, 0);
  click(ui, "Manage connection");
  assert.deepEqual(got, ["open"]);
  ui.props.open = true;
  ui.tree();
  assert.deepEqual(sent, [{ t: "providers.refs", id: ID }]);
  assert.ok(parseClientMsg(JSON.stringify(sent[0])));
  applyServerMsg(refs({}, USED) as never);
  const t = ui.text();
  for (const re of [/default model for new sessions/, /Team presets: night/, /Templates: Scribe/, /Running sessions: shop \(lead, backend\), docs/]) assert.match(t, re);
  assert.match(t, /other providers and the logins pi manages stay/);
  assert.doesNotMatch(t, /do not report their model/);
  click(ui, "Disconnect…");
  assert.match(ui.text(), /may move it to another provider/);
  assert.match(ui.text(), /“Sign in” or \/login stays in pi: type \/logout there/);
  assert.equal(all(ui.tree()).some((n) => n.type === "input"), false, "no key removal without a key Relay saved");
});

test("nothing using it is said, and sessions that report no model are said to be missing from the list", () => {
  const ui = opened(refs({}, { sessionsWithoutReport: true }));
  assert.match(ui.text(), /No default, preset, template or running session listed here uses it\./);
  assert.match(ui.text(), /Agents that do not report their model are not listed\./); // [lc130-u3g] one silent agent of a listed session too
});

test("disconnect needs a confirm; then the hash of that list is sent", () => {
  const ui = opened();
  sent.length = 0;
  click(ui, "Disconnect…");
  assert.equal(sent.length, 0);
  click(ui, "Cancel");
  assert.equal(ui.button("Yes, disconnect"), undefined);
  click(ui, "Disconnect…");
  click(ui, "Yes, disconnect");
  assert.deepEqual(sent, [{ t: "providers.detach", id: ID, hash: HASH, confirm: true }]);
  assert.ok(parseClientMsg(JSON.stringify(sent[0])));
  ui.tree();
  assert.deepEqual(got.at(-1), { working: true });
  assert.match(ui.text(), /Disconnecting…/);
  applyServerMsg({ t: "providers.detach", id: ID, removed: true, keyLeft: true });
  ui.tree();
  assert.deepEqual(got.filter((g: any) => g.left !== undefined), [{ left: true }]);
  assert.deepEqual(got.filter((g: any) => g.working !== undefined).at(-1), { working: false });
});

test("key removal is offered only for a key Relay saved, and sent only when ticked", () => {
  const ui = opened(refs({ keySavedAt: SAVED }));
  sent.length = 0;
  click(ui, "Disconnect…");
  const box = () => all(ui.tree()).find((n) => n.type === "input" && n.props.type === "checkbox")!;
  assert.equal(box().props.checked, false);
  assert.match(ui.text(), /Also remove the key Relay saved for it/);
  assert.match(ui.text(), /does not cancel it at the provider/);
  box().props.onChange({ target: { checked: true } });
  click(ui, "Yes, disconnect");
  assert.deepEqual(sent, [{ t: "providers.detach", id: ID, hash: HASH, confirm: true, removeKey: true }]);
  assert.ok(parseClientMsg(JSON.stringify(sent[0])));
});

test("hand-added fields are said to go too", () => {
  assert.doesNotMatch(opened().text(), /added by hand/);
  assert.match(opened(refs({ models: 3, extraFields: true })).text(), /models\.json \(3 models\).*fields added by hand.*removed too/);
});

test("what Relay did not record offers no removal and says where pi keeps it", () => {
  const ui = opened(refs({ canDetach: false, unrecorded: true }));
  assert.match(ui.text(), /Added by hand\..*pi's models\.json/);
  for (const label of ["Disconnect…", "Change or repair"]) assert.equal(ui.button(label), undefined, label);
  const other = opened(refs({ canDetach: false, models: 0 }));
  assert.match(other.text(), /no record of this connection.*pi's models\.json/);
  assert.equal(other.button("Disconnect…"), undefined);
});

test("change or repair hands the connection to the endpoint form", () => {
  const ui = opened();
  click(ui, "Change or repair");
  assert.deepEqual(got.at(-1), { id: ID, label: "Ollama (local)" });
});

test("refusals are fixed words with a next step", () => {
  const ui = opened();
  click(ui, "Disconnect…");
  click(ui, "Yes, disconnect");
  applyServerMsg({ t: "providers.error", code: "changed", ref: "providers.detach", why: "SERVER-SENTENCE" });
  ui.tree();
  assert.match(ui.text(), /changed since this list was made/);
  assert.doesNotMatch(ui.text(), /SERVER-SENTENCE|preview/i);
  assert.equal(ui.button("Disconnect…"), undefined, "the old list cannot be acted on");
  sent.length = 0;
  click(ui, "Look again");
  assert.deepEqual(sent, [{ t: "providers.refs", id: ID }]);
  applyServerMsg(refs() as never);
  click(ui, "Disconnect…");
  click(ui, "Yes, disconnect");
  applyServerMsg({ t: "providers.error", code: "failed", ref: "providers.detach", why: "SERVER-SENTENCE" });
  ui.tree();
  assert.match(ui.text(), /Disconnecting failed\..*models\.json/);
  assert.doesNotMatch(ui.text(), /logout/, "no key was ticked");
  const gone = panel({ open: true });
  gone.tree();
  applyServerMsg({ t: "providers.error", code: "failed", ref: "providers.refs" });
  assert.match(gone.text(), /could not read what uses this connection/);
  const lost = panel({ open: true });
  lost.tree();
  connection.set("down");
  lost.tree();
  assert.match(lost.text(), /connection was lost/);
});

test("an answer for another connection is not taken; a later answer to someone else does not take the list away", () => {
  const ui = panel({ open: true });
  ui.tree();
  applyServerMsg(refs({ id: "relay-other-0123abcd" }) as never);
  assert.match(ui.text(), /Checking…/);
  applyServerMsg(refs() as never);
  ui.tree();
  applyServerMsg({ t: "providers.discover", address: "this_computer", models: [] });
  assert.ok(ui.button("Disconnect…"), ui.text());
  ui.props.open = false;
  ui.tree();
  assert.ok(ui.button("Manage connection"), "closed again: nothing stale is kept");
  ui.props.open = true;
  assert.match(ui.text(), /Checking…/);
});

test("Settings rows: a Relay connection can be managed, a custom one says where pi keeps it, setup offers neither", () => {
  const settings = mount(SettingsProviders, {});
  assert.equal(settings.of(Providers)[0]!.props.manage, true);
  for (const manage of [true, false]) {
    start();
    const ui = mount(Providers, { items: [], again: "", manage, beforeSignIn: () => Promise.resolve(true), open() {} });
    ui.tree();
    applyServerMsg({ t: "setup.auth", providers: [row(), row({ id: "mybox", name: "My box", kind: "custom", owner: "pi" })] } as never);
    const [ep, custom] = ui.of(Provider).map((n) => n.props);
    assert.equal(ep!.footer?.type, manage ? Connection : undefined);
    assert.equal(text(custom!.footer).includes("pi keeps it in its models.json"), manage);
  }
});

test("Settings rows: after a disconnect it says so, names a key left in pi and asks the rows and models again", () => {
  start();
  const ui = mount(Providers, { items: [], again: "", manage: true, beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  applyServerMsg({ t: "models.list", state: "ok", at: 1000, providers: [], models: [], truncated: false } as never);
  applyServerMsg({ t: "setup.auth", providers: [row()] } as never);
  ui.of(EndpointAdd)[0]!.props.onConnected(ID);
  ui.tree();
  applyServerMsg({ t: "models.list", state: "ok", at: 2000, providers: [], models: [], truncated: false } as never);
  ui.tree();
  applyServerMsg({ t: "setup.auth", providers: [row()] } as never);
  const manage = () => ui.of(Provider)[0]!.props.footer.props;
  manage().onOpen();
  assert.equal(manage().open, true);
  manage().onChange({ id: ID, label: "Ollama (local)" });
  assert.deepEqual([manage().open, ui.of(EndpointAdd)[0]!.props.change], [false, { id: ID, label: "Ollama (local)" }]);
  manage().onWorking(true);
  assert.equal(manage().blocked, true);
  sent.length = 0;
  manage().onGone(true);
  ui.tree();
  assert.match(ui.text(), /Disconnected Ollama \(local\)\..*\/logout.*relay-ollama-0123abcd/);
  assert.equal(of("setup.auth").at(-1).providers.includes(ID), false, "no longer asked for as a provider of this page");
  assert.equal(of("models.list").at(-1)?.refresh, true);
});

test("changing a connection: the form says what keeps it the same one, and the preview says whether it is", () => {
  start();
  const ui = mount(EndpointAdd, { onConnected() {}, change: { id: ID, label: "Ollama (local)" } });
  const byId = (id: string) => ui.find((n) => n.props.id === id)!;
  assert.equal(byId("ep-label").props.value, "Ollama (local)");
  assert.match(ui.text(), /server address again.*keeps its other models.*needs a key/);
  const preview = (id: string) => ({ t: "providers.preview", preview: { hash: HASH, id, address: "this_computer", savedUrl: "http://127.0.0.1:11434/v1", block: "\"x\": {}", othersUnchanged: 0 } });
  const send = () => {
    byId("ep-url").props.onInput(ev("http://localhost:11434/v1"));
    byId("ep-model").props.onInput(ev("qwen3:8b"));
    byId("ep-context").props.onInput(ev("32768"));
    ui.button("Preview")!.props.onClick(ev());
  };
  send();
  applyServerMsg(preview(ID) as never);
  assert.match(ui.text(), /Changes the connection relay-ollama-0123abcd\./);
  ui.button("Change")!.props.onClick(ev());
  send();
  applyServerMsg(preview("relay-other-0123abcd") as never);
  assert.match(ui.text(), /new connection.*leaves Ollama \(local\) as it is.*Disconnect the old one/);
  ui.button("Cancel")!.props.onClick(ev());
  ui.button("Add local Ollama")!.props.onClick(ev());
  assert.doesNotMatch(ui.text(), /server address again/);
});

test("the focus stays in the panel when its own buttons go away", () => {
  start();
  let focused = 0;
  const ui = mount(Connection, { row: row() as never, open: true, blocked: false, onOpen() {}, onClose() {}, onChange() {}, onGone() {}, onWorking() {} },
    (n) => ({ focus: () => { if (n.props.role === "group") focused++; } }));
  ui.tree();
  applyServerMsg(refs() as never);
  ui.tree();
  for (const label of ["Disconnect…", "Cancel", "Disconnect…", "Yes, disconnect"]) {
    const before = focused;
    ui.button(label)!.props.onClick(ev());
    ui.tree();
    assert.ok(focused > before, label);
  }
});

test("[lc130-u3g] while a connect runs, Change or repair is off: pressing it would drop the answer", () => {
  const ui = opened(refs(), { connecting: true });
  assert.equal(ui.button("Change or repair")!.props.disabled, true);
  start();
  const page = mount(Providers, { items: [], again: "", manage: true, beforeSignIn: () => Promise.resolve(true), open() {} });
  page.tree();
  applyServerMsg({ t: "setup.auth", providers: [row()] } as never);
  const connecting = () => page.of(Provider)[0]!.props.footer!.props.connecting;
  assert.equal(connecting(), false);
  page.of(EndpointAdd)[0]!.props.onConnecting!(true);
  page.tree();
  assert.equal(connecting(), true);
  page.of(EndpointAdd)[0]!.props.onConnecting!(false);
  page.tree();
  assert.equal(connecting(), false);
});

test("[lc130-u3g] a failed disconnect says what already happened to the key and the files, in fixed words", () => {
  const fail = (tick: boolean, answer: object | "lost") => {
    const ui = opened(refs({ keySavedAt: SAVED }));
    click(ui, "Disconnect…");
    if (tick) all(ui.tree()).find((n) => n.type === "input")!.props.onChange({ target: { checked: true } });
    click(ui, "Yes, disconnect");
    if (answer === "lost") connection.set("down");
    else applyServerMsg({ t: "providers.error", ref: "providers.detach", ...answer } as never);
    ui.tree();
    return ui.text();
  };
  // the server's fixed phrases (service.ts `withKey`, `detachRecordNoRestore`); its sentences are never shown
  const gone = "SERVER-SENTENCE; the key was already removed";
  for (const code of ["failed", "changed"]) {
    const t = fail(true, { code, why: gone });
    assert.match(t, /The key Relay saved is already removed\./, code);
    assert.doesNotMatch(t, /SERVER-SENTENCE|may already|unticked/, code);
  }
  const broken = fail(true, { code: "failed", why: "the provider record could not be saved; the files could not be rolled back; the key was already removed" });
  assert.match(broken, /could not be put back: the entry may already be gone\. Look again\. The key Relay saved is already removed\./);
  assert.match(fail(false, { code: "failed", why: "the provider record could not be saved; the files could not be rolled back" }), /entry may already be gone/);
  assert.match(fail(true, { code: "failed", why: "SERVER-SENTENCE" }), /Disconnecting failed\..*The key may already be removed\. If not, leave the box unticked and remove it with \/logout in pi\./);
  assert.match(fail(true, "lost"), /connection was lost.*The key may already be removed\./);
  for (const answer of [{ code: "failed", why: "SERVER-SENTENCE" }, "lost" as const]) assert.doesNotMatch(fail(false, answer), /key may|already removed|\/logout/);
  assert.doesNotMatch(fail(true, { code: "changed", why: "SERVER-SENTENCE" }), /removed/, "refused before anything was touched");
});

// [lc130-u3h] the trace of e3: the old model list still names the connection, and the answer to the ask made from it arrives last
test("[lc130-u3h] neither the old model list nor a late answer brings a disconnected row back; connecting it again does", () => {
  start();
  const ui = mount(Providers, { items: [], again: "", manage: true, beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  const list = (at: number, named: boolean) => { applyServerMsg({ t: "models.list", state: "ok", at, providers: named ? [{ p: ID, name: "Ollama (local)" }] : [], models: named ? [{ p: ID, id: "qwen3:8b", name: "q" }] : [], truncated: false } as never); ui.tree(); };
  const answer = (...providers: object[]) => { applyServerMsg({ t: "setup.auth", providers } as never); ui.tree(); };
  const rows = () => ui.of(Provider).map((n) => n.props.row.id);
  list(1000, true);
  answer(row(), row({ id: "openai", name: "OpenAI", kind: "builtin", owner: "pi", status: "not_signed_in" }));
  sent.length = 0;
  ui.of(Provider)[0]!.props.footer!.props.onGone(false);
  ui.tree();
  assert.deepEqual(rows(), ["openai"], "gone at once");
  assert.ok(of("setup.auth").length > 0);
  for (const m of of("setup.auth")) assert.equal(m.providers.includes(ID), false, "the old model list still names it");
  list(2000, false);
  answer(row({ listed: 0, models: [] })); // the older, slower answer
  assert.equal(rows().includes(ID), false);
  ui.of(EndpointAdd)[0]!.props.onConnected(ID);
  ui.tree();
  assert.equal(of("setup.auth").at(-1).providers.includes(ID), true);
  answer(row());
  assert.deepEqual(rows(), [ID]);
});
