// [lc130-u2a] Provider rows and the one model choice, as vnode trees over the real stores. Every server answer goes through the contract's strict parser.
import { test } from "node:test";
import assert from "node:assert/strict";

const { all, ev, mount, settle, text } = await import("../setup/uiharness.ts");

const store = await import("../store.ts");
const { connection, modelsState, setTransport, teamCatalog, teamMeta } = store;
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");
const { pendings } = await import("../pendingsetting.ts");
const { setup } = await import("../setup/setupstore.ts");
const { nowMs } = await import("../clock.ts");
const { Provider, Providers } = await import("./Providers.tsx");
const { ModelChoice, savePiIfUnchosen } = await import("./ModelChoice.tsx");
const { canSignIn } = await import("../setup/steplogic.ts");
const { affectedPresets, envKeyHelp, loginText, listedText, markText } = await import("./providerlogic.ts");

const sent: any[] = [];
setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
const of = (t: string) => sent.filter((m) => m.t === t);
const answer = (m: object) => setup.hooks.msg(m as never);
const push = (key: string, v: unknown) => (pendings.get(key) as { onPush(v: unknown): void }).onPush(v);
const row = (o: object = {}) => ({ id: "anthropic", name: "Anthropic", kind: "builtin", owner: "pi", login: "key", listed: 2, status: "signed_in", models: ["anthropic/a", "anthropic/b"], test: "not_tested", ...o });
const LIST = { default: { p: "anthropic", id: "a" }, providers: [{ p: "anthropic", name: "Anthropic" }], models: [{ p: "anthropic", id: "a", name: "A" }, { p: "anthropic", id: "b", name: "B" }] };
const CATALOG = [{ key: "backend", lane: "l", model: "anthropic/b", available: true }, { key: "reviewer", lane: "l", model: "anthropic/a", available: true }];
function start(def: object = { mode: "unset" }, presets: object[] = []) {
  setup.hooks.reset();
  for (const k of ["modelDefault", "teamPresets"]) (pendings.get(k) as { onReset(lost: boolean): void }).onReset(false);
  sent.length = 0;
  connection.set("up");
  modelsState.set({ phase: "ok", list: LIST } as never);
  teamCatalog.set(CATALOG as never);
  teamMeta.set({ lead: "anthropic/a" });
  push("teamPresets", presets);
  push("modelDefault", def);
}
const bare = { signingIn: false, testing: false, blocked: false, signIn: false, onSignIn() {}, onTest() {} };
const radios = (ui: ReturnType<typeof mount>) => all(ui.tree()).filter((n) => n.type === "input" && n.props.type === "radio");
const radio = (ui: ReturnType<typeof mount>, v: string) => radios(ui).find((n) => n.props.value === v)!;

test("login: a stored login is only 'saved', never 'signed in' or working; a refused test says so without claiming the login is still dead", () => {
  assert.equal(loginText(row() as never), "Login saved (API key)");
  assert.equal(loginText(row({ login: "subscription" }) as never), "Login saved (subscription)");
  assert.equal(loginText(row({ login: "none", status: "not_signed_in" }) as never), "No login saved");
  assert.equal(loginText(row({ login: "unknown", status: "could_not_check" }) as never), "Login not verified");
  assert.equal(loginText(row({ kind: "custom", login: "key", status: "models_available" }) as never), "Set up in pi");
  assert.equal(loginText(row({ kind: "extension", login: "unknown", status: "models_available" }) as never), "Login not verified");
  const at = nowMs();
  assert.equal(loginText(row({ reply: { model: "anthropic/a", word: "login", at } }) as never), "The last test was refused: sign in, then test again");
  assert.equal(loginText(row({ reply: { model: "anthropic/a", word: "login", at: at - 1000 }, tools: { model: "anthropic/a", word: "ok", at } }) as never), "Login saved (API key)", "a later test that passed counts");
});

test("listed models and marks: nothing tested is 'Not verified'; every failure word names a next step", () => {
  assert.deepEqual([listedText(row() as never), listedText(row({ listed: 1 }) as never), listedText(row({ listed: 0 }) as never), listedText(row({ listed: null }) as never)],
    ["2 models listed", "1 model listed", "No models listed", "Model list not read"]);
  assert.equal(markText(undefined, "reply"), "Not verified");
  const at = Date.UTC(2026, 11, 29, 12);
  const when = new Date(at).toLocaleString();
  assert.equal(markText({ model: "p/m", word: "ok", at, ms: 1200 }, "reply", at), `Answered in 1.2 s · p/m · ${when}`);
  assert.equal(markText({ model: "p/m", word: "ok", at }, "tools", at), `Tool call worked · p/m · ${when}`);
  for (const word of ["no_answer", "login", "model_missing", "offline", "no_tools", "failed"] as const) {
    assert.match(markText({ model: "p/m", word, at }, "tools"), /^[^:]+: \S.* · p\/m · /, word);
  }
});

test("row: both tests apart, neutral mark for an unknown provider, one confirm per test that says it costs a real request", () => {
  const got: unknown[] = [];
  const ui = mount(Provider, { ...bare, row: row({ id: "my-box", name: "My box", kind: "custom", login: "key", status: "models_available", models: ["my-box/m"] }) as never, onTest: (m: string, k: string) => got.push([m, k]) });
  assert.equal(all(ui.tree()).find((n) => typeof n.type === "function" && n.props.provider === "my-box") !== undefined, true);
  assert.match(ui.text(), /Reply testNot verified.*Tool testNot verified/s);
  ui.button("Test reply")!.props.onClick(ev());
  assert.match(ui.text(), /one short message to my-box\/m\. It is a real request: it counts against your plan or costs a very small amount\./);
  ui.button("Yes, send it")!.props.onClick(ev());
  ui.button("Test tools")!.props.onClick(ev());
  assert.match(ui.text(), /call one harmless test tool.*It is a real request: it counts against your plan or costs a very small amount\./);
  assert.equal(got.length, 1, "nothing is sent before the confirm");
  ui.button("Yes, send it")!.props.onClick(ev());
  assert.deepEqual(got, [["my-box/m", "reply"], ["my-box/m", "tools"]]);
});

test("row: a key only in the environment is explained, with how to save it in pi", () => {
  const ui = mount(Provider, { ...bare, row: row({ login: "none", status: "not_signed_in", envKey: true }) as never });
  assert.ok(ui.text().includes(envKeyHelp("anthropic")));
  assert.match(envKeyHelp("anthropic"), /environment variable.*does not use it.*\/login anthropic/s);
  assert.doesNotMatch(mount(Provider, { ...bare, row: row() as never }).text(), /environment/);
});

test("providers: the tool test sends kind tools; its answer shows in its row with a date; a refusal shows in that row", async () => {
  start();
  const ui = mount(Providers, { items: [], again: "", beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  answer({ t: "setup.auth", providers: [row(), row({ id: "openai", name: "OpenAI", models: ["openai/x"] })] });
  const rows = () => ui.of(Provider).map((n) => n.props);
  rows()[0]!.onTest("anthropic/b", "tools");
  assert.deepEqual(of("setup.test"), [{ t: "setup.test", model: "anthropic/b", kind: "tools", confirm: true }]);
  assert.ok(parseClientMsg(JSON.stringify(of("setup.test")[0])) !== undefined);
  assert.deepEqual(rows().map((r) => [r.testing, r.blocked]), [[true, true], [false, true]]);
  answer({ t: "setup.test", model: "anthropic/b", kind: "tools", word: "no_tools", result: "failed" });
  ui.tree();
  assert.deepEqual([rows()[0]!.row.tools.word, rows()[0]!.row.tools.model, typeof rows()[0]!.row.tools.at, rows()[0]!.row.reply], ["no_tools", "anthropic/b", "number", undefined]);
  rows()[1]!.onTest("openai/x", "reply");
  answer({ t: "setup.error", code: "limit", ref: "setup.test" });
  ui.tree();
  assert.match(rows()[1]!.problem, /Too soon/);
  assert.equal(rows()[0]!.problem, undefined);
});

test("providers: a broken models.json is said; Check again only where the page has none of its own", () => {
  start();
  const ui = mount(Providers, { items: [], again: "", recheck: true, beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  answer({ t: "setup.auth", providers: [row()], problem: "models_json" });
  assert.match(ui.text(), /pi's models\.json could not be read/);
  const asked = of("setup.auth").length;
  ui.button("Check again")!.props.onClick(ev());
  ui.tree();
  assert.equal(of("setup.auth").length, asked + 1);
  assert.equal(mount(Providers, { items: [], again: "", beforeSignIn: () => Promise.resolve(true), open() {} }).button("Check again"), undefined);
});

test("affected presets: only open roles whose model would differ; a saved model keeps it; an unknown default lists all open roles", () => {
  const presets = [{ name: "a", roles: ["backend", "reviewer"] }, { name: "b", roles: ["reviewer"], models: { lead: "anthropic/b", reviewer: "anthropic/b" } }];
  assert.deepEqual(affectedPresets(presets, CATALOG as never, "anthropic/a", "anthropic/a"), [{ name: "a", roles: ["backend"] }]);
  assert.deepEqual(affectedPresets(presets, CATALOG as never, "anthropic/a", undefined), [{ name: "a", roles: ["lead", "backend", "reviewer"] }]);
  assert.deepEqual(affectedPresets(presets, undefined, undefined, "anthropic/a"), [{ name: "a", roles: ["lead", "backend", "reviewer"] }]);
});

test("model choice: a new install has two options, Pi's default preselected and named; picking it saves at once", () => {
  start();
  const ui = mount(ModelChoice, { existing: false, group: "t" });
  assert.deepEqual(radios(ui).map((n) => [n.props.value, n.props.checked]), [["pi", true], ["model", false]]);
  assert.match(ui.text(), /Use Pi's default \(usually anthropic\/a\)/);
  assert.equal(of("settings.put").length, 0, "showing it saves nothing");
  modelsState.set({ phase: "ok", list: { ...LIST, default: { p: "unknown", id: "unknown" } } } as never);
  assert.doesNotMatch(mount(ModelChoice, { existing: false, group: "t" }).text(), /usually/);
  radio(ui, "pi").props.onChange(ev());
  assert.deepEqual(of("settings.put"), [{ t: "settings.put", key: "modelDefault", value: { mode: "pi" } }]);
});

test("[lc130-u2c] leaving step 4 of a new install saves Pi's default only when nothing is chosen and nothing can change under it", () => {
  const puts = () => of("settings.put").map((m) => m.value);
  start();
  savePiIfUnchosen();
  assert.deepEqual(puts(), [{ mode: "pi" }]);
  savePiIfUnchosen();
  assert.equal(puts().length, 1, "once");
  start({ mode: "model", ref: "anthropic/b" });
  savePiIfUnchosen();
  start({ mode: "unset" }, [{ name: "mine", roles: ["backend"] }]);
  savePiIfUnchosen();
  start();
  (pendings.get("teamPresets") as { onReset(lost: boolean): void }).onReset(false); // the settings have not arrived
  savePiIfUnchosen();
  assert.deepEqual(puts(), []);
});

test("model choice: an existing install keeps its mix preselected; a model is saved as provider/id, pre-filled from the old draft", () => {
  start();
  const ui = mount(ModelChoice, { existing: true, group: "t" });
  assert.deepEqual(radios(ui).map((n) => [n.props.value, n.props.checked]), [["keep", true], ["pi", false], ["model", false]]);
  radio(ui, "model").props.onChange(ev());
  assert.equal(of("settings.put").length, 0, "nothing to save before a model is picked");
  const picker = () => all(ui.tree()).find((n) => typeof n.type === "function" && n.props.onPick !== undefined)!;
  picker().props.onPick({ p: "anthropic", id: "b", name: "B" });
  assert.deepEqual(of("settings.put").at(-1).value, { mode: "model", ref: "anthropic/b" });
  start();
  const pre = mount(ModelChoice, { existing: false, group: "t", prefill: "anthropic/b" });
  radio(pre, "model").props.onChange(ev());
  assert.deepEqual(of("settings.put").at(-1).value, { mode: "model", ref: "anthropic/b" });
});

test("model choice: without a model the button asks for one; a custom provider offers no sign in", () => {
  start();
  const ui = mount(ModelChoice, { existing: true, group: "t" });
  assert.equal(ui.find((n) => n.props["data-testid"] === "setup-model")?.type, "button");
  assert.ok(ui.button("Choose a model"));
  for (const kind of ["custom", "endpoint"]) assert.equal(canSignIn(row({ kind, status: "models_available" }) as never, []), false, kind);
});

test("model choice: leaving keep lists the presets whose open roles would change and asks first", () => {
  start({ mode: "unset" }, [{ name: "mine", roles: ["backend"] }]);
  const ui = mount(ModelChoice, { existing: true, group: "t" });
  radio(ui, "pi").props.onChange(ev());
  assert.equal(of("settings.put").length, 0);
  assert.match(ui.text(), /mine: backend/);
  ui.button("Cancel")!.props.onClick(ev());
  assert.equal(radio(ui, "keep").props.checked, true);
  radio(ui, "pi").props.onChange(ev());
  ui.button("Use it")!.props.onClick(ev());
  assert.deepEqual(of("settings.put").at(-1).value, { mode: "pi" });
  start({ mode: "pi" }, [{ name: "mine", roles: ["backend"] }]);
  const back = mount(ModelChoice, { existing: true, group: "t" });
  radio(back, "keep").props.onChange(ev());
  assert.deepEqual(of("settings.put").at(-1).value, { mode: "unset" }, "going back asks nothing");
});

test("model choice: nothing can be chosen before the server's settings are here", () => {
  start();
  (pendings.get("teamPresets") as { onReset(lost: boolean): void }).onReset(false);
  const ui = mount(ModelChoice, { existing: true, group: "t" });
  assert.equal(ui.find((n) => n.type === "fieldset")!.props.disabled, true);
});

test("[lc130-u2e] a test that loads extensions says so in the reply confirm; no tool test there, only that tool support is not verified", () => {
  const plain = mount(Provider, { ...bare, row: row() as never });
  plain.button("Test reply")!.props.onClick(ev());
  assert.doesNotMatch(plain.text(), /extensions/);
  const got: unknown[] = [];
  const ui = mount(Provider, { ...bare, row: row({ id: "my-box", name: "My box", kind: "extension", login: "unknown", models: ["my-box/m"], loadsExtensions: true }) as never, onTest: (m: string, k: string) => got.push([m, k]) });
  assert.equal(ui.button("Test tools"), undefined);
  assert.match(ui.text(), /Tool support not verified/);
  ui.button("Test reply")!.props.onClick(ev());
  assert.match(ui.text(), /one short message to my-box\/m\..*real request.* Pi loads your installed extensions for this test\./);
  ui.button("Yes, send it")!.props.onClick(ev());
  assert.deepEqual(got, [["my-box/m", "reply"]]);
});

test("[lc130-u2b] the endpoint form sits under the rows; after connecting the new provider and the model list are asked for", async () => {
  const { EndpointAdd } = await import("./EndpointAdd.tsx");
  start();
  const ui = mount(Providers, { items: [], again: "", beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  (await import("../store.ts")).applyServerMsg({ t: "models.list", state: "ok", at: nowMs(), ...LIST } as never); // the opening's model list has arrived
  sent.length = 0;
  ui.of(EndpointAdd)[0]!.props.onConnected("relay-box-0123abcd");
  ui.tree();
  assert.equal(of("setup.auth").at(-1).providers.includes("relay-box-0123abcd"), true);
  assert.equal(of("models.list").at(-1)?.refresh, true);
});

test("[lc130-u2f] a new model list asks the providers again, so a row without models gets its test buttons", () => {
  const { applyServerMsg } = store;
  start();
  const listAt = (at: number) => applyServerMsg({ t: "models.list", state: "ok", at, ...LIST } as never);
  const ui = mount(Providers, { items: [], again: "", beforeSignIn: () => Promise.resolve(true), open() {} });
  ui.tree();
  listAt(1000);
  ui.tree();
  answer({ t: "setup.auth", providers: [row({ models: [] })] });
  assert.equal(ui.of(Provider)[0]!.props.row.models.length, 0);
  sent.length = 0;
  listAt(2000); // the same providers, read again
  ui.tree();
  assert.equal(of("setup.auth").length, 1);
  answer({ t: "setup.auth", providers: [row()] });
  assert.equal(ui.of(Provider)[0]!.props.row.models.length, 2);
});

test("[lc130-u2f] an endpoint row says nothing about a login; it offers Sign in while pi lists no model or a test was refused", () => {
  const ep = (o: object = {}) => row({ id: "relay-box-0123abcd", name: "Box", kind: "endpoint", owner: "relay", login: "unknown", status: "models_available", models: ["relay-box-0123abcd/m"], listed: 1, ...o }) as never;
  assert.equal(loginText(ep()), "");
  assert.equal(loginText(ep({ login: "key" })), "");
  const at = nowMs();
  const refused = { model: "relay-box-0123abcd/m", word: "login", at };
  assert.equal(loginText(ep({ login: "key", reply: refused })), "The last test was refused: sign in, then test again");
  assert.equal(canSignIn(ep(), []), false);
  assert.equal(canSignIn(ep({ status: "no_models", models: [], listed: 0 }), []), true);
  assert.equal(canSignIn(ep({ reply: refused }), []), true);
  assert.equal(canSignIn(ep({ tools: refused }), []), true);
  assert.equal(canSignIn(row({ kind: "custom", status: "no_models" }) as never, []), false, "the owner's own provider is left alone");
  const ui = mount(Provider, { ...bare, row: ep() });
  assert.match(ui.text(), /1 model listed/);
  assert.doesNotMatch(ui.text(), /Login|· /);
});

test("[lc130-b1] rate limit and no credit have their own next step", () => {
  const at = Date.now();
  assert.match(markText({ model: "p/m", word: "rate_limited", at }, "reply"), /^Rate limit reached: wait, then test again · p\/m · /);
  assert.match(markText({ model: "p/m", word: "no_credit", at }, "reply"), /^No credit left: add credit or choose another provider · p\/m · /);
});

test("[lc130-u3b] a row says how it is billed and where prompts and code go, from the facts table and the measured login", async () => {
  const { billingText, destinationText } = await import("./providerlogic.ts");
  const say = (o: object) => [billingText(row(o) as never), destinationText(row(o) as never)];
  assert.deepEqual(say({}), ["Billed per use", "Prompts and code go to Anthropic."]);
  assert.deepEqual(say({ login: "none" }), ["Billed per use", "Prompts and code go to Anthropic."]);
  // [lc130-u3e] pi itself warns: an Anthropic subscription login is billed per token, not from the plan
  assert.deepEqual(say({ login: "subscription" }), ["Billed per use as extra usage, not from your Claude plan", "Prompts and code go to Anthropic."]);
  assert.equal(say({ id: "openai", name: "OpenAI", login: "subscription" })[0], "Uses your plan");
  assert.equal(say({ id: "openai", name: "OpenAI", login: "none" })[0], "Usually billed per use", "before a sign-in it could also be a plan");
  assert.equal(say({ id: "openai", name: "OpenAI", login: "key" })[0], "Billed per use");
  assert.equal(say({ id: "openrouter", name: "OpenRouter", login: "subscription" })[0], "Billed per use", "its sign-in only makes a key");
  assert.equal(say({ id: "radius", name: "Radius", login: "subscription" })[0], "Billing not known");
  // [lc130-u3e] pi's models.json can send a built-in provider through a proxy: its own name is then not the destination
  assert.equal(say({ ownBaseUrl: true })[1], "Prompts and code for some or all of its models go to an address set in pi's models.json.");
  assert.deepEqual(say({ id: "openai-codex", name: "OpenAI Codex", login: "none" }), ["Uses your plan", "Prompts and code go to OpenAI Codex."]);
  assert.deepEqual(say({ id: "claude-bridge", name: "Claude Code (claude-bridge)", kind: "extension", login: "unknown" }), ["Uses your plan", "Prompts and code go where the claude program sends them."]);
  assert.deepEqual(say({ id: "radius", name: "Radius", login: "key" }), ["Billing not known", "Prompts and code go to Radius."]);
  assert.deepEqual(say({ id: "mystery", name: "Mystery Lab", kind: "extension" }), ["Billing not known", "Prompts and code go to Mystery Lab."]);
  // a custom or local server: the table says nothing about it, also when it carries a known id
  assert.deepEqual(say({ kind: "custom", login: "key" }), ["Billing not known", "Prompts and code go to the server set up for this provider."]);
  assert.deepEqual(say({ id: "relay-lab-aaaa0001", name: "Lab", kind: "endpoint", address: "this_computer" }), ["Billing not known", "Prompts and code go to your server on this computer."]);
  assert.equal(say({ id: "relay-lab-aaaa0001", kind: "endpoint", address: "network" })[1], "Prompts and code go to the server on your network.");
  assert.equal(say({ id: "relay-lab-aaaa0001", kind: "endpoint", address: "public" })[1], "Prompts and code go to that server on the internet.");
  const ui = mount(Provider, { row: row() as never, ...bare });
  assert.match(ui.text(), /Billed per use\. Prompts and code go to Anthropic\./);
});

test("[lc130-u3b] a new install starts with provider switching off; a stored choice and one made here stay", async () => {
  const { saveNewInstallChoices } = await import("./ModelChoice.tsx");
  const { setQuotaFailover, quotaFailover } = await import("../quotaguard.ts");
  const puts = () => of("settings.put").filter((m) => m.key === "quotaFailover").map((m) => m.value);
  const fresh = (reading: object = {}) => { start(); (pendings.get("quotaFailover") as { onReset(lost: boolean): void }).onReset(false); store.usage.set({ ...store.UNKNOWN_USAGE, ...reading }); sent.length = 0; };
  fresh();
  saveNewInstallChoices();
  assert.deepEqual(puts(), ["off"]);
  assert.equal(quotaFailover.get(), "off");
  // [lc130-u3e] an install that already uses Radius (an unfinished first run from before) keeps switching
  fresh({ radius: { state: "ok" } }); saveNewInstallChoices();
  assert.deepEqual(puts(), [], "a Radius reading: already in use");
  fresh({ radiusPoll: { state: "ok", checkedAt: 1 } }); saveNewInstallChoices();
  assert.deepEqual(puts(), [], "a Radius key is configured");
  fresh(); store.usage.set(store.UNKNOWN_USAGE); saveNewInstallChoices();
  assert.deepEqual(puts(), [], "no reading yet: nothing is known, nothing is switched off");
  fresh({ radius: { state: "unconfigured" } }); saveNewInstallChoices();
  assert.deepEqual(puts(), ["off"]);
  fresh(); push("quotaFailover", "stay"); saveNewInstallChoices();
  assert.deepEqual(puts(), [], "a stored choice stays");
  fresh(); (pendings.get("teamPresets") as { onReset(lost: boolean): void }).onReset(false); saveNewInstallChoices();
  assert.deepEqual(puts(), [], "not before the settings arrived");
  fresh(); setQuotaFailover("return"); sent.length = 0; saveNewInstallChoices();
  assert.deepEqual(puts(), [], "chosen by hand, also when it is the built-in value");
});

test("[lc130-u3e] a test result older than seven days reads as old, whatever it said", async () => {
  const { TEST_MARK_OLD_MS } = await import("../../../src/shared/providers.ts");
  const at = Date.UTC(2026, 0, 1, 12);
  for (const word of ["ok", "login"] as const) {
    assert.doesNotMatch(markText({ model: "p/m", word, at }, "tools", at + TEST_MARK_OLD_MS), /Old result/);
    assert.match(markText({ model: "p/m", word, at }, "tools", at + TEST_MARK_OLD_MS + 1), / · Old result: test again$/);
  }
  assert.match(markText({ model: "p/m", word: "ok", at: 0 }, "reply"), /Old result/, "without a given time: now");
});
