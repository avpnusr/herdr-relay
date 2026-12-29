// [w99197bf0-f2] Steps 1-4 as vnode trees over the real stores, with a fake socket. Every server answer goes through the contract's strict parser.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, ev, mount, settle, text } = await import("./uiharness.ts");

const { connection, modelsState, sessions, setTransport, usage, UNKNOWN_USAGE } = await import("../store.ts");
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");
const { setup } = await import("./setupstore.ts");
const { StepSystem } = await import("./StepSystem.tsx");
const { StepHerdr } = await import("./StepHerdr.tsx");
const { StepNetwork } = await import("./StepNetwork.tsx");
const { StepProviders } = await import("./StepProviders.tsx");
const { Provider, Providers } = await import("../providers/Providers.tsx");
const { ApplyPanel } = await import("./ApplyPanel.tsx");
const { CheckList } = await import("./CheckList.tsx");
const { QuestionField } = await import("./QuestionField.tsx");
const { useRun } = await import("./asks.ts");
const { SetupPage } = await import("./SetupPage.tsx");

const sent: any[] = [];
setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
const of = (t: string) => sent.filter((m) => m.t === t);
const run = { start: (m: unknown) => { sent.push(m); }, job: undefined, interrupted: false, restore: false, busy: false, problem: undefined, done: "" };
const answer = (m: object) => setup.hooks.msg(m as never);
function start(over: { step?: number; answers?: object; features?: string[]; sessions?: object } = {}) {
  setup.hooks.reset();
  sent.length = 0;
  connection.set("up");
  sessions.set([]);
  modelsState.set(undefined);
  answer({ t: "setup.state", installed: [], draft: { v: 1, rev: 1, step: over.step ?? 1, features: over.features ?? ["core"], answers: over.answers ?? {} }, ...(over.sessions ? { sessions: over.sessions } : {}) });
}
const view = () => setup.view.get();
const checks = (...items: object[]) => answer({ t: "setup.check", items });
const item = (id: string, o: object = {}) => ({ id, state: "attention", text: id, ...o });
/** The server's answer to the last save: flush() waits for it. */
function echoSave() {
  const m = of("setup.save").at(-1);
  answer({ t: "setup.state", installed: [], draft: { v: 1, rev: m.rev + 1, step: m.step, features: m.features, answers: m.answers } });
}
/** What step 4 hands the shared provider rows. */
const providersProps = (items: object[] = []) => ({ items: items as never[], again: "", beforeSignIn: () => setup.flush(), open: (href: string) => { (globalThis as unknown as { location: { hash: string } }).location.hash = href; } });
/** The props a step gets from SetupPage, read anew on every render. */
const props = () => ({ get view() { return view(); }, run, finish: { pending: false, ask() {} } as never });

test("step 1: pi is named before any check, with what needs it and what works without; then the checks", () => {
  start();
  const ui = mount(StepSystem, props());
  assert.match(ui.text(), /pi is the agent needed to fully work with the web UI/);
  assert.match(ui.text(), /Needs pi:.*team.*assignments.*model.*quota/s);
  assert.match(ui.text(), /Works without pi:.*terminals/s);
  assert.equal(ui.of(CheckList)[0]!.props.note, "Checking…");
  assert.equal(of("setup.check").length, 1);
  checks(item("jq", { step: 1 }), item("linger", { step: 3 }));
  assert.deepEqual(ui.of(CheckList)[0]!.props.items.map((i: { id: string }) => i.id), ["jq"]);
});

test("step 1: only a systemd or HOME problem blocks Next, and says which", () => {
  start();
  const ui = mount(SetupPage, {});
  const nav = () => ui.find((n) => typeof n.props.onClose === "function")!;
  assert.equal(nav().props.blocked, undefined, "nothing read yet is not a problem");
  checks(item("jq", { step: 1 }), item("home-dir", { text: "HOME is group-writable" }));
  assert.match(nav().props.blocked, /HOME is group-writable/);
  checks(item("jq", { step: 1 }));
  assert.equal(nav().props.blocked, undefined);
  checks(item("systemd"));
  setup.update({ step: 2 });
  assert.equal(nav().props.blocked, undefined, "only step 1");
});

test("step 2: pi is said again above its row, which comes first with herdr's pi integration and their fixes", () => {
  start({ step: 2 });
  const ui = mount(StepHerdr, props());
  checks(item("herdr-found", { step: 2, state: "ok" }), item("herdr-integration-pi", { step: 2, fix: { kind: "fix", id: "herdr-integration-pi" } }), item("pi", { step: 2, fix: { kind: "fix", id: "install-pi" } }), item("jq", { step: 1 }));
  assert.match(ui.text(), /pi is the agent needed to fully work with the web UI/);
  assert.match(ui.text(), /pi integration/);
  assert.match(ui.text(), /0\.9\.5/);
  const list = ui.of(CheckList)[0]!;
  assert.deepEqual(list.props.items.map((i: { id: string }) => i.id), ["herdr-integration-pi", "pi", "herdr-found"]);
  list.props.onFix({ t: "setup.fix", id: "install-pi", confirm: true });
  assert.deepEqual(of("setup.fix"), [{ t: "setup.fix", id: "install-pi", confirm: true }]);
  assert.equal(ui.field("herdrVersionOk"), undefined);
  checks(item("herdr-version", { step: 2 }));
  assert.equal(ui.field("herdrVersionOk")!.props.value, undefined, "nothing pre-ticked");
  assert.equal(ui.of(ApplyPanel)[0]!.props.scope, "herdr", "Save and check applies only herdr and the tool folders");
});

test("step 2: questions are saved in the contract's shape; a wrong port or folder says why and is not saved", () => {
  start({ step: 2 });
  const ui = mount(StepHerdr, props());
  assert.match(ui.field("port")!.props.question.help, /Empty: keep the current port/, "[t1-r 2] an empty port keeps the config port");
  ui.field("port")!.props.onChange("80a");
  assert.match(ui.field("port")!.props.error, /1 to 65535/);
  assert.equal(ui.field("port")!.props.value, "80a");
  ui.field("port")!.props.onChange("9000");
  assert.equal(ui.field("port")!.props.error, undefined);
  ui.field("linger")!.props.onChange(true);
  ui.field("writeSessionPath")!.props.onChange(true);
  const folder = () => ui.find((n) => n.props.id === "setup-folder")!;
  folder().props.onInput(ev("bin"));
  ui.button("Add a folder")!.props.onClick(ev());
  assert.match(ui.text(), /absolute path/);
  folder().props.onInput(ev(" /home/u/.local/bin "));
  ui.button("Add a folder")!.props.onClick(ev());
  assert.deepEqual(view().answers, { port: 9000, "core.linger": true, "core.writeSessionPath": true, "core.sessionPath": ["/home/u/.local/bin"] });
  assert.match(ui.text(), /\/home\/u\/\.local\/bin/);
  ui.button("Remove")!.props.onClick(ev());
  assert.equal(view().answers["core.sessionPath"], undefined);
  for (const m of of("setup.save")) assert.ok(parseClientMsg(JSON.stringify(m)));
});

test("step 2: the engine replaces the whole tool path, so adding or removing keeps the found folders", () => {
  start({ step: 2 });
  const ui = mount(StepHerdr, props());
  ui.tree();
  answer({ t: "setup.check", items: [], folders: ["/usr/local/bin", "/home/u/.local/bin"] });
  assert.match(ui.text(), /\/usr\/local\/bin/);
  assert.equal("core.sessionPath" in view().answers, false, "found is not chosen");
  ui.find((n) => n.props.id === "setup-folder")!.props.onInput(ev("/opt/tools"));
  ui.button("Add a folder")!.props.onClick(ev());
  assert.deepEqual(view().answers["core.sessionPath"], ["/usr/local/bin", "/home/u/.local/bin", "/opt/tools"]);
  ui.button("Remove")!.props.onClick(ev());
  assert.deepEqual(view().answers["core.sessionPath"], ["/home/u/.local/bin", "/opt/tools"]);
});

test("Save and check: flushes, plans, ticks no consent, and applies only with all of them and the plan's hash", async () => {
  start({ step: 2 });
  const ui = mount(ApplyPanel, { run, label: "Save and check" });
  assert.equal(of("setup.plan").length, 0);
  ui.button("Save and check")!.props.onClick(ev());
  await settle();
  assert.equal(of("setup.plan").length, 1);
  const hash = "a".repeat(64);
  answer({ t: "setup.plan", plan: { hash, restart: true, steps: [{ id: "s", label: "write config.json", command: "x" }], config: [{ key: "port", old: null, new: "9000" }], consents: [{ token: "linger", risk: "keeps running" }], dropped: [{ feature: "quota", reason: "no pi" }] } });
  assert.match(ui.text(), /quota.*no pi.*write config\.json.*port.*not set.*9000/s);
  const consent = () => ui.of(QuestionField)[0]!;
  assert.equal(consent().props.value, false);
  assert.equal(consent().props.question.label, "keeps running");
  assert.equal(ui.button("Apply")!.props.disabled, true);
  consent().props.onChange(true);
  assert.equal(ui.button("Apply")!.props.disabled, false);
  ui.button("Apply")!.props.onClick(ev());
  assert.deepEqual(of("setup.apply"), [{ t: "setup.apply", plan: hash, consent: ["linger"] }]);
  // a new plan drops the ticks
  ui.button("Save and check")!.props.onClick(ev());
  await settle();
  answer({ t: "setup.plan", plan: { hash: "b".repeat(64), restart: false, steps: [{ id: "s", label: "again" }], config: [], consents: [{ token: "linger", risk: "keeps running" }], dropped: [] } });
  assert.equal(consent().props.value, false);
  answer({ t: "setup.error", code: "changed", ref: "setup.apply" });
  ui.button("Save and check")!.props.onClick(ev());
  await settle();
  answer({ t: "setup.error", code: "busy", ref: "setup.plan" });
  assert.match(ui.text(), /Another setup run/);
});

test("a run: setup.job once per second while it runs, never after; interrupted and refused stop it", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    start();
    const ui = mount(() => useRun(), {});
    const get = () => ui.tree() as ReturnType<typeof useRun>;
    get();
    assert.equal(of("setup.job").length, 1, "once on opening: a run may be going on");
    answer({ t: "setup.job", job: null });
    get().start({ t: "setup.fix", id: "install-pi", confirm: true });
    assert.equal(get().busy, true);
    mock.timers.tick(2000);
    assert.equal(of("setup.job").length, 3);
    const job = (state: string, over: object = {}) => ({ v: 1, id: "a".repeat(8), op: "fix", state, steps: [{ label: "install pi", state: "running" }], startedAt: 1, ...(state === "running" ? {} : { endedAt: 2 }), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 }, ...over });
    answer({ t: "setup.job", job: job("running") });
    assert.equal(get().job!.state, "running");
    connection.set("down"); // the service restarts
    get();
    connection.set("up");
    get();
    answer({ t: "setup.job", job: job("done") });
    const after = get();
    assert.deepEqual([after.busy, after.job!.state, after.done], [false, "done", "a".repeat(8)]);
    const n = of("setup.job").length;
    mock.timers.tick(5000);
    assert.equal(of("setup.job").length, n);
    get().start({ t: "setup.apply", plan: "a".repeat(64), consent: [] });
    answer({ t: "setup.error", code: "busy", ref: "setup.apply" });
    assert.deepEqual([get().busy, get().problem], [false, "busy"]);
    answer({ t: "setup.job", job: job("running", { restorable: true }), interrupted: true, restore: true });
    assert.deepEqual([get().busy, get().interrupted, get().restore], [false, true, true]);
  } finally { mock.timers.reset(); connection.set("up"); }
});

test("step 3: nothing is pre-ticked; another computer says before the apply what stops, with both ways back", () => {
  start({ step: 3, answers: { port: 9000 } });
  const ui = mount(StepNetwork, props());
  assert.match(ui.text(), /Administrator access: set up/);
  assert.equal(ui.field("access")!.props.value, undefined);
  assert.doesNotMatch(ui.text(), /Before you apply/);
  ui.field("access")!.props.onChange("other-machine");
  assert.deepEqual([view().features, view().answers["origin.proxy"]], [["core", "origin"], "other-machine"]);
  assert.match(ui.text(), /Before you apply:.*127\.0\.0\.1:9000 stops answering/s);
  const commands = () => ui.of(all(ui.tree()).find((n) => typeof n.props.text === "string")!.type).map((n) => n.props.text);
  assert.ok(commands().includes("deploy/setup.sh web --local"));
  assert.equal(commands().some((c) => c.startsWith("ssh ")), false, "no command with a made-up address to copy");
  ui.field("originUrl")!.props.onChange("https://hw.example.lan");
  ui.field("originHost")!.props.onChange("192.168.1.10");
  assert.ok(commands().includes("ssh -L 9000:192.168.1.10:9000 user@server"));
  assert.ok(commands().some((c) => c.includes("reverse_proxy 192.168.1.10:9000")));
  ui.field("originUrl")!.props.onChange("http://evil;rm");
  assert.match(ui.field("originUrl")!.props.error, /https/);
  assert.equal(commands().some((c) => c.includes("evil")), false);
});

test("step 3: Tailscale and a proxy on this computer go in two stages; local takes the address away again", () => {
  start({ step: 3, features: ["core", "origin"], answers: { "access.mode": "tailscale", "origin.url": "https://box.tail.ts.net" } });
  const ui = mount(StepNetwork, props());
  assert.match(ui.text(), /Finish securing/);
  assert.doesNotMatch(ui.text(), /stops answering/);
  ui.field("access")!.props.onChange("local");
  assert.deepEqual([view().features, view().answers], [["core"], { "access.mode": "local" }]);
  assert.doesNotMatch(ui.text(), /Finish securing/);
});

const rowsOf = (status: object = {}) => [
  { id: "anthropic", name: "Anthropic", kind: "builtin", status: "not_signed_in", models: [], test: "not_tested" },
  { id: "claude-bridge", name: "Claude bridge", kind: "extension", status: "no_models", signInProgram: "claude", models: [], test: "not_tested" },
  { id: "ollama-cloud", name: "Ollama Cloud", kind: "extension", status: "models_available", models: ["ollama-cloud/a", "ollama-cloud/b"], test: "not_tested", ...status },
];

test("step 4: asks the fixed providers plus those of the model list and another one typed; packages have their install rows", () => {
  start({ step: 4 });
  const ui = mount(Providers, providersProps());
  ui.tree();
  assert.deepEqual(of("setup.auth").at(-1).providers, ["anthropic", "openai-codex", "openai", "openrouter", "claude-bridge", "ollama-cloud"]);
  assert.deepEqual(of("models.list"), [{ t: "models.list", refresh: true }]);
  ui.find((n) => n.props.id === "setup-provider")!.props.onInput(ev("bad id"));
  ui.button("Add")!.props.onClick(ev());
  assert.match(ui.text(), /letters, digits/);
  ui.find((n) => n.props.id === "setup-provider")!.props.onInput(ev("groq"));
  ui.button("Add")!.props.onClick(ev());
  ui.tree();
  assert.equal(of("setup.auth").at(-1).providers.at(-1), "groq");
  const step = mount(StepProviders, props());
  step.tree();
  checks(item("pi-intercom", { step: 4, fix: { kind: "fix", id: "install-pi-intercom" } }), item("jq", { step: 1 }));
  assert.deepEqual(step.of(CheckList)[0]!.props.items.map((i: { id: string }) => i.id), ["pi-intercom"]);
});

test("step 4: Sign in only where the package is there, opens the terminal once the server's session is listed", async () => {
  start({ step: 4, sessions: { signIn: "setup-00000001" } });
  const place = { hash: "#/setup" };
  (globalThis as unknown as { location: unknown }).location = place;
  const given = providersProps();
  const ui = mount(Providers, given);
  ui.tree();
  answer({ t: "setup.auth", providers: rowsOf({ status: "no_models", models: [] }) });
  const row = (id: string) => ui.of(Provider).find((n) => n.props.row.id === id)!.props;
  assert.deepEqual([row("anthropic").signIn, row("claude-bridge").signIn, row("ollama-cloud").signIn], [true, false, false]);
  given.items = [item("pi-ollama-cloud", { step: 4, state: "ok" })] as never[];
  assert.equal(row("ollama-cloud").signIn, true);
  sessions.set([{ name: "setup-00000001", state: "running" }] as never);
  row("anthropic").onSignIn();
  await settle();
  assert.deepEqual(of("setup.signin"), [{ t: "setup.signin", provider: "anthropic" }]);
  assert.equal(row("anthropic").signingIn, true);
  ui.tree();
  assert.equal(place.hash, "#/setup", "the session of an earlier sign in is not opened before the server answered");
  answer({ t: "setup.state", installed: [], draft: { v: 1, rev: 1, step: 4, features: ["core"], answers: {} }, sessions: { signIn: "setup-00000001" } });
  ui.tree();
  assert.equal(place.hash, "#/s/setup-00000001/terminals");
  assert.match(ui.text(), /Finish in the terminal, then Check again/);
  assert.match(ui.text(), /paste the final address back/);
});

test("step 4: a row never says Signed in for an extension; Test costs money, so it confirms with the model first", () => {
  const got: string[] = [];
  const bare = { signingIn: false, testing: false, blocked: false, onSignIn() {}, onTest: (m: string) => { got.push(m); } };
  const ext = mount(Provider, { ...bare, row: rowsOf()[2] as never, signIn: true });
  assert.match(ext.text(), /Login not verified/);
  assert.doesNotMatch(ext.text(), /Signed in/);
  assert.match(ext.text(), /\/login ollama-cloud/);
  assert.match(ext.text(), /Not verified/);
  ext.find((n) => n.type === "select")!.props.onChange(ev("ollama-cloud/b"));
  ext.button("Test reply")!.props.onClick(ev());
  assert.match(ext.text(), /Sends one short message to ollama-cloud\/b\. It is a real request: it counts against your plan or costs a very small amount\./);
  assert.deepEqual(got, []);
  ext.button("Yes, send it")!.props.onClick(ev());
  assert.deepEqual(got, ["ollama-cloud/b"]);
  const bridge = mount(Provider, { ...bare, row: rowsOf()[1] as never, signIn: false });
  assert.match(bridge.text(), /run it in a terminal/);
  assert.equal(bridge.button("Sign in"), undefined);
  assert.equal(bridge.button("Test reply") ?? bridge.button("Test tools"), undefined, "no model, nothing to test");
});

test("step 4: one test at a time and its answer is shown in its row", () => {
  start({ step: 4 });
  const ui = mount(Providers, providersProps());
  ui.tree();
  answer({ t: "setup.auth", providers: rowsOf() });
  const row = () => ui.of(Provider).find((n) => n.props.row.id === "ollama-cloud")!.props;
  row().onTest("ollama-cloud/a", "reply");
  assert.deepEqual(of("setup.test"), [{ t: "setup.test", model: "ollama-cloud/a", kind: "reply", confirm: true }]);
  assert.deepEqual([row().testing, row().blocked], [true, true]);
  answer({ t: "setup.test", model: "ollama-cloud/a", result: "answered", ms: 1200 });
  ui.tree();
  assert.deepEqual([row().testing, row().blocked, row().row.reply.word, row().row.reply.ms], [false, false, "ok", 1200]);
  row().onTest("ollama-cloud/a", "reply");
  answer({ t: "setup.error", code: "limit", ref: "setup.test" });
  assert.equal(row().blocked, false);
  assert.match(row().problem, /Too soon/);
});

test("guard: steps 1-4 store nothing in the browser, write no style attribute and render no HTML", () => {
  for (const f of ["StepSystem.tsx", "Intents.tsx", "StepHerdr.tsx", "StepNetwork.tsx", "StepProviders.tsx", "../providers/Providers.tsx", "../providers/ModelChoice.tsx", "ApplyPanel.tsx", "RunView.tsx", "asks.ts", "steplogic.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /localStorage|sessionStorage|indexedDB|document\.cookie|\bstyle=|innerHTML|dangerouslySet/, f);
  }
});

test("the terminals page of the wizard's sign-in session has the way back; other sessions do not", () => {
  const page = readFileSync(new URL("../TerminalsPage.tsx", import.meta.url), "utf8");
  assert.match(page, /SETUP_SIGNIN_SESSION_RE\.test\(session\) && <SignInBar session=\{session\} \/>/); // [lc130-u3b] the way itself: signinway.test.ts
});

// ---- the F2 review (w99197bf0-f2-rev1) ----

const { RunView } = await import("./RunView.tsx");
const { CheckList: List, CheckRow } = await import("./CheckList.tsx");
const authRows = () => answer({ t: "setup.auth", providers: rowsOf() });

test("rev-f2 1: a test result names the model that was tested, not the one now picked", () => {
  const bare = { signingIn: false, testing: false, blocked: false, signIn: false, onSignIn() {}, onTest() {} };
  const ui = mount(Provider, { ...bare, row: { ...rowsOf()[2], reply: { model: "ollama-cloud/a", word: "ok", at: 1, ms: 1200 } } as never });
  ui.find((n) => n.type === "select")!.props.onChange(ev("ollama-cloud/b"));
  assert.match(ui.text(), /Answered in 1\.2 s · ollama-cloud\/a/);
});

test("rev-f2 2: a dropped connection ends an open request, and one request's refusal is not forgotten by another's", () => {
  start({ step: 4 });
  const ui = mount(Providers, providersProps());
  ui.tree();
  authRows();
  const row = () => ui.of(Provider).find((n) => n.props.row.id === "ollama-cloud")!.props;
  row().onTest("ollama-cloud/a", "reply");
  assert.equal(row().blocked, true);
  connection.set("down");
  ui.tree();
  assert.equal(row().blocked, false);
  assert.match(row().problem, /Not connected/);
  connection.set("up");
  row().onTest("ollama-cloud/a", "reply");
  answer({ t: "setup.error", code: "limit", ref: "setup.test" });
  answer({ t: "setup.error", code: "busy", ref: "setup.check" });
  assert.equal(row().blocked, false, "still refused");
  assert.match(row().problem, /Too soon/);

  const r = mount(() => useRun(), {});
  const get = () => r.tree() as ReturnType<typeof useRun>;
  get().start({ t: "setup.apply", plan: "a".repeat(64), consent: [] });
  answer({ t: "setup.error", code: "changed", ref: "setup.apply", why: "config.json was edited" });
  answer({ t: "setup.error", code: "busy", ref: "setup.check" });
  assert.deepEqual([get().busy, get().problem, get().why], [false, "changed", "config.json was edited"]);
});

test("rev-f2 why: the server's reason for a refusal is shown", async () => {
  start({ step: 2 });
  const ui = mount(ApplyPanel, { run, label: "Save and check" });
  ui.button("Save and check")!.props.onClick(ev());
  await settle();
  answer({ t: "setup.error", code: "failed", ref: "setup.plan", why: "the tool folder /x is not a trusted directory" });
  assert.match(ui.text(), /It failed on the server\. the tool folder \/x is not a trusted directory/);
});

test("rev-f2 3: an empty tool folder list is no answer", () => {
  start({ step: 2, answers: { "core.sessionPath": ["/opt/tools"] } });
  const ui = mount(StepHerdr, props());
  ui.button("Remove")!.props.onClick(ev());
  assert.equal("core.sessionPath" in view().answers, false);
});

test("rev-f2 5: a plan that moves the service says what stops answering instead of 'reconnects by itself'", async () => {
  start({ step: 7 });
  const ui = mount(ApplyPanel, { run, label: "Review" });
  const planned = async (config: object[]) => {
    ui.button("Review")!.props.onClick(ev());
    await settle();
    answer({ t: "setup.plan", plan: { hash: "a".repeat(64), restart: true, steps: [{ id: "s", label: "write" }], config, consents: [], dropped: [] } });
    return ui.text();
  };
  const port = await planned([{ key: "port", old: "8787", new: "9000" }]);
  assert.match(port, /127\.0\.0\.1:8787 stops answering.*127\.0\.0\.1:9000.*ssh -L 9000:127\.0\.0\.1:9000 user@server/s);
  assert.doesNotMatch(port, /reconnects by itself/);
  const host = await planned([{ key: "host", old: null, new: "192.168.1.10" }]);
  assert.match(host, /127\.0\.0\.1:8787 stops answering.*ssh -L 8787:192\.168\.1\.10:8787 user@server/s);
  assert.match(await planned([{ key: "cookieSecure", old: "false", new: "true" }]), /reconnects by itself/);
});

test("rev-f2 6: old results say so: while checking, after a failed check and after an edit", () => {
  start({ step: 2 });
  const ui = mount(StepHerdr, props());
  const note = () => ui.of(List)[0]!.props.note;
  assert.equal(note(), "Checking…");
  checks(item("pi", { step: 2, state: "ok" }));
  assert.equal(note(), undefined);
  ui.field("herdrBin")!.props.onChange("/opt/herdr");
  assert.match(note(), /Result from before/);
  echoSave();
  ui.of(List)[0]!.props.onRecheck();
  return settle().then(() => {
    assert.equal(note(), "Checking…");
    answer({ t: "setup.error", code: "busy", ref: "setup.check" });
    assert.match(note(), /Result from before/);
  });
});

test("rev-f2 7: an older job on record is no news; no recheck while a run is going on", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    start();
    const r = mount(() => useRun(), {});
    const get = () => r.tree() as ReturnType<typeof useRun>;
    const job = (id: string, state: string) => ({ v: 1, id: id.repeat(8), op: "fix", state, steps: [], startedAt: 1, ...(state === "running" ? {} : { endedAt: 2 }), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 } });
    get();
    answer({ t: "setup.job", job: job("a", "done") });
    assert.equal(get().done, "");
    get().start({ t: "setup.fix", id: "install-pi", confirm: true });
    assert.equal(get().done, "");
    answer({ t: "setup.job", job: job("b", "running") });
    assert.equal(get().done, "");
    answer({ t: "setup.job", job: job("b", "done") });
    assert.equal(get().done, "b".repeat(8));
    let n = 0;
    const l = mount(List, { items: [{ id: "jq", state: "attention", text: "jq", fix: { kind: "command", text: "x" } }] as never, busy: true, onFix() {}, onRecheck: () => { n++; } });
    l.tree();
    mock.timers.tick(30_000);
    assert.equal(n, 0);
  } finally { mock.timers.reset(); }
});

test("rev-f2 8: a refused sign in does not send the user to the old terminal later", async () => {
  start({ step: 4, sessions: { signIn: "setup-00000001" } });
  const place = { hash: "#/setup" };
  (globalThis as unknown as { location: unknown }).location = place;
  sessions.set([{ name: "setup-00000001", state: "running" }] as never);
  const ui = mount(Providers, providersProps());
  ui.tree();
  authRows();
  ui.of(Provider).find((n) => n.props.row.id === "anthropic")!.props.onSignIn();
  await settle();
  answer({ t: "setup.error", code: "busy", ref: "setup.signin" });
  ui.tree();
  answer({ t: "setup.state", installed: [], draft: { v: 1, rev: 1, step: 4, features: ["core"], answers: {} }, sessions: { signIn: "setup-00000001" } });
  ui.tree();
  assert.equal(place.hash, "#/setup");
});

test("rev-f2 9: an edit or an ended run drops the plan and its ticks; left-out features show even when nothing else is planned", async () => {
  start({ step: 7 });
  const props9 = { run: { ...run }, label: "Review" };
  const ui = mount(ApplyPanel, props9);
  const plan = async (steps: object[], dropped: object[] = []) => {
    ui.button("Review")!.props.onClick(ev());
    await settle();
    answer({ t: "setup.plan", plan: { hash: "a".repeat(64), restart: false, steps, config: [], consents: [], dropped } });
  };
  await plan([{ id: "s", label: "write" }]);
  assert.ok(ui.button("Apply"));
  setup.update({ answers: { port: 9000 } });
  assert.equal(ui.button("Apply"), undefined);
  echoSave();
  await plan([{ id: "s", label: "write" }]);
  props9.run.done = "b".repeat(8);
  assert.equal(ui.button("Apply"), undefined);
  await plan([], [{ feature: "quota", reason: "no pi" }]);
  assert.match(ui.text(), /Nothing to apply.*quota.*no pi/s);
});

test("rev-f2 10: a wrong port stays in the draft view, so nothing goes on as if it were saved", async () => {
  start({ step: 2 });
  const ui = mount(StepHerdr, props());
  ui.field("port")!.props.onChange("80a");
  assert.equal(ui.field("port")!.props.value, "80a");
  assert.match(ui.field("port")!.props.error, /1 to 65535/);
  assert.equal(await setup.flush(), false);
  for (const m of of("setup.save")) assert.equal("port" in m.answers, false);
});

test("rev-f2 11: taking the https address away is said; texts that guess the port say so", () => {
  start({ step: 3, features: ["core", "origin"], answers: { "access.mode": "local" } });
  answer({ t: "setup.state", installed: ["origin"], draft: { v: 1, rev: 2, step: 3, features: ["core"], answers: { "access.mode": "local" } } });
  const ui = mount(StepNetwork, props());
  assert.match(ui.text(), /address that is set up now stops answering/);
  (globalThis as unknown as { location: unknown }).location = { hostname: "hw.example.lan", port: "" };
  setup.update({ features: ["core", "origin"], answers: { "access.mode": "same-host", "origin.url": "https://hw.example.lan" } });
  assert.match(ui.text(), /assume port 8787/);
  setup.update({ answers: { port: 9000 } });
  assert.doesNotMatch(ui.text(), /assume port/);
});

test("rev-f2 12/15: the progress of each job state; a run that failed while the page was away is still shown", () => {
  const job = (state: string, over: object = {}) => ({ v: 1, id: "c".repeat(8), op: "apply", state, steps: [{ label: "write config", state: "done" }], startedAt: 1, ...(state === "running" ? {} : { endedAt: 2 }), report: { done: [], warnings: ["w1"], failed: [{ feature: "core", why: "boom" }], manual: ["do x"], secretsShown: 0 }, ...over });
  const seen = (m: object) => {
    start();
    const host = mount(() => useRun(), {});
    host.tree();
    answer({ t: "setup.job", ...m });
    return host.tree() as ReturnType<typeof useRun>;
  };
  const view12 = (r: unknown) => mount(RunView, { run: r as never }).text();
  for (const state of ["failed", "rolled_back"]) assert.ok(seen({ job: job(state) }).job, `${state} is shown after a reload`);
  assert.equal(seen({ job: job("done") }).job, undefined);
  assert.match(view12(seen({ job: job("running") })), /Working….*write config: Done.*core: boom.*w1.*By hand: do x/s);
  assert.match(view12(seen({ job: job("failed") })), /Failed/);
  assert.match(view12(seen({ job: job("rolled_back") })), /previous configuration was put back/);
  assert.match(view12(seen({ job: job("running"), interrupted: true })), /Interrupted/);
  assert.equal(mount(RunView, { run: seen({ job: job("rolled_back"), restore: false }) as never }).of(CheckRow).length, 0, "no restore flag, no restore row");
  const rest = mount(RunView, { run: seen({ job: job("rolled_back"), restore: true }) as never });
  assert.equal(rest.of(CheckRow).length, 1, "[r2 11] restore is offered whenever the server says restore");
  assert.equal(rest.of(CheckRow)[0]!.props.item.text, "The last Apply did not finish.");
  const noJob = mount(RunView, { run: seen({ job: null, restore: true }) as never });
  assert.equal(noJob.of(CheckRow).length, 1, "[r2 5a] a replace job.json does not hide the restore offer");
  const running = seen({ job: job("running") });
  connection.set("down");
  assert.match(view12(running), /service restarts.*if its address stays the same/);
  assert.match(view12({ ...running, job: { ...running.job!, op: "fix" } }), /Connection lost; this page reconnects by itself/);
  connection.set("up");
});

test("rev-f2 14: the focus does not fall to the page after Test is cancelled or a folder is removed", () => {
  const focused: string[] = [];
  const dom = (n: any) => ({ focus: () => focused.push(n.type === "li" ? "row" : n.props.id ?? text(n)) });
  const bare = { signingIn: false, testing: false, blocked: false, signIn: false, onSignIn() {}, onTest() {} };
  const p = mount(Provider, { ...bare, row: rowsOf()[2] as never }, dom);
  p.button("Test reply")!.props.onClick(ev()); p.tree();
  p.button("Cancel")!.props.onClick(ev()); p.tree();
  p.button("Test reply")!.props.onClick(ev()); p.tree();
  p.button("Yes, send it")!.props.onClick(ev()); p.tree();
  assert.deepEqual(focused, ["Yes, send it", "Test reply", "Yes, send it", "row"]);
  focused.length = 0;
  start({ step: 2, answers: { "core.sessionPath": ["/a", "/b"] } });
  const h2 = mount(StepHerdr, props(), dom);
  h2.button("Remove")!.props.onClick(ev());
  assert.deepEqual(focused, ["setup-folder"]);
});

test("[r2 10] setup.state carries the real config port; step 3 uses it instead of guessing 8787", () => {
  start();
  answer({ t: "setup.state", installed: ["core"], draft: { v: 1, rev: 1, step: 3, features: ["core", "origin"], answers: { "access.mode": "other-machine", "origin.url": "https://hw.example.lan", "origin.host": "192.168.1.10" } }, port: 9000 } as never);
  assert.equal(view().port, 9000, "the real port is kept in the store");
  const ui = mount(StepNetwork, props());
  assert.doesNotMatch(ui.text(), /assume port 8787/, "no 8787 warning when the real port is known");
  assert.match(ui.text(), /127\.0\.0\.1:9000 stops answering/);
  const commands = ui.of(all(ui.tree()).find((n) => typeof n.props.text === "string")!.type).map((n) => n.props.text);
  assert.ok(commands.includes("ssh -L 9000:192.168.1.10:9000 user@server"));
});

test("[r2 page] pressing Apply hides the previous failed job card until the new job arrives", () => {
  start();
  const host = mount(() => useRun(), {});
  host.tree();
  const job = (id: string, state: string) => ({ v: 1, id, op: "apply", state, steps: [{ label: "write config", state: "done" }], startedAt: 1, ...(state === "running" ? {} : { endedAt: 2 }), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 } });
  answer({ t: "setup.job", job: job("a".repeat(8), "failed") });
  const get = () => host.tree() as ReturnType<typeof useRun>;
  assert.equal(get().job?.state, "failed");
  get().start({ t: "setup.apply", plan: "a".repeat(64), consent: [] });
  assert.equal(get().job, undefined, "the old failed card is hidden as soon as Apply is pressed");
  answer({ t: "setup.job", job: job("b".repeat(8), "running") });
  assert.equal(get().job?.state, "running", "the new job is shown when it arrives");
});

test("[lc130-u2c] step 4 of a new install (setup.sh web records core) offers no 'keep'; leaving it saves Pi's default, a rerun saves nothing", async () => {
  const { pendings } = await import("../pendingsetting.ts");
  const { ModelChoice } = await import("../providers/ModelChoice.tsx");
  const { StepNav } = await import("./StepNav.tsx");
  const enter = (rerun: boolean) => {
    start({ step: 4 });
    answer({ t: "setup.state", installed: ["core"], draft: { v: 1, rev: 2, step: 4, features: ["core"], answers: {}, ...(rerun ? { rerun: true } : {}) } });
    (pendings.get("quotaFailover") as unknown as { onReset(lost: boolean): void }).onReset(false);
    usage.set({ ...UNKNOWN_USAGE }); // a connected page has had its usage push
    for (const [k, v] of [["modelDefault", { mode: "unset" }], ["teamPresets", []]] as const) {
      const p = pendings.get(k) as unknown as { onReset(lost: boolean): void; onPush(v: unknown): void };
      p.onReset(false);
      p.onPush(v);
    }
    sent.length = 0;
  };
  const puts = () => of("settings.put").map((m) => m.value);
  const nav = () => mount(SetupPage, {}).of(StepNav)[0]!.props;
  enter(false);
  assert.equal(mount(StepProviders, props()).of(ModelChoice)[0]!.props.existing, false);
  // [lc130-u3e] step 4 says that switching is off, only where it is so
  const SAID = /does not switch agents to another provider/;
  assert.match(mount(StepProviders, props()).text(), SAID);
  usage.set({ ...UNKNOWN_USAGE, radius: { state: "ok" } } as never);
  assert.doesNotMatch(mount(StepProviders, props()).text(), SAID, "Radius in use: it stays on");
  for (const leave of [(n: any) => n.onStep(5), (n: any) => n.onStep(3), (n: any) => n.onClose()]) {
    enter(false);
    leave(nav());
    assert.deepEqual(puts(), [{ mode: "pi" }, "off"]); // [lc130-u3b] provider switching starts off
  }
  enter(true);
  assert.equal(mount(StepProviders, props()).of(ModelChoice)[0]!.props.existing, true);
  assert.doesNotMatch(mount(StepProviders, props()).text(), SAID, "a rerun changes nothing by itself");
  nav().onStep(5);
  assert.deepEqual(puts(), []);
});
