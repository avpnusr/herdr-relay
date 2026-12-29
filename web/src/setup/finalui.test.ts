// [w99197bf0-f3] Steps 5-8 and the way back in. Every server answer goes through the contract's strict parser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, ev, mount, settle, text } = await import("./uiharness.ts");
const { connection, modelsState, sessions, sessionsLoaded, setTransport } = await import("../store.ts");
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");
const { parseModelList } = await import("../../../src/shared/models.ts");
const { setup } = await import("./setupstore.ts");
const { presets } = await import("../teampresets.ts");
const { pendings } = await import("../pendingsetting.ts");
const { teamState, withFallback, teamFeatures, DEFAULT_TEAM } = await import("./teamlogic.ts");
const { StepTeam } = await import("./StepTeam.tsx");
const { StepOptional } = await import("./StepOptional.tsx");
const { StepReview } = await import("./StepReview.tsx");
const { StepVerify } = await import("./StepVerify.tsx");
const { ApplyPanel } = await import("./ApplyPanel.tsx");
const { CheckList, CheckRow } = await import("./CheckList.tsx");
const { QuestionField } = await import("./QuestionField.tsx");
const { TeamPicker } = await import("../TeamPicker.tsx");
const { NotificationsControl, DelayControl } = await import("../SettingsPanel.tsx");
const { QuotaGuardControl } = await import("../QuotaGuardControl.tsx");
const { QuietHoursControl } = await import("../SnoozeControls.tsx");
const { UsageAlertControl } = await import("../UsageAlertControl.tsx");
const { BudgetLimitsControl } = await import("../BudgetLimits.tsx");

const sent: any[] = [];
setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
const of = (t: string) => sent.filter((m) => m.t === t);
const run = { start: (m: unknown) => { sent.push(m); }, job: undefined, interrupted: false, restore: false, busy: false, problem: undefined, done: "" };
const answer = (m: object) => setup.hooks.msg(m as never);
const place = { hash: "#/setup", origin: "http://127.0.0.1:8787", protocol: "http:" };
(globalThis as unknown as { location: unknown }).location = place;

const role = (key: string, model: string, available = true) => ({ key, persona: `${key}-developer`, model, thinking: "high", lane: `${key} work`, available, access: "write" });
const catalog = { leadModel: "anthropic/lead", roles: [role("backend", "anthropic/std"), role("tests", "gone/model"), role("reviewer", "anthropic/std"), role("frontend", "anthropic/std"), role("secrev", "anthropic/std")] };
const list = parseModelList({ providers: ["anthropic"], models: [{ p: "anthropic", id: "std", name: "Std" }, { p: "anthropic", id: "lead", name: "Lead" }, { p: "anthropic", id: "mine", name: "Mine" }] })!;

interface Over { workingDir?: string; step?: number; answers?: object; features?: string[]; installed?: string[]; sessions?: object; teamCatalog?: object | null; finished?: boolean }
const state = (o: Over, rev = 1) => answer({
  t: "setup.state", installed: o.installed ?? [], ...(o.sessions ? { sessions: o.sessions } : {}), ...(o.workingDir ? { workingDir: o.workingDir } : {}),
  ...(o.teamCatalog === null ? {} : { teamCatalog: o.teamCatalog ?? catalog }),
  draft: { v: 1, rev, step: o.step ?? 5, features: o.features ?? ["core"], answers: o.answers ?? {}, ...(o.finished ? { finished: true } : {}) },
});
function start(o: Over = {}) {
  setup.hooks.reset();
  sent.length = 0;
  Object.assign(place, { hash: "#/setup", origin: "http://127.0.0.1:8787", protocol: "http:" });
  connection.set("up");
  sessions.set([]);
  sessionsLoaded.set(true);
  presets.set([]);
  modelsState.set({ phase: "ready", list } as never);
  state(o);
}
const view = () => setup.view.get();
const item = (id: string, o: object = {}) => ({ id, state: "ok", text: id, ...o });
const checks = (...items: object[]) => answer({ t: "setup.check", items });
const ready = () => checks(item("pi", { step: 2 }), item("pi-intercom", { step: 4 }));
const props = () => ({ get view() { return view(); }, run });
const wire = () => { for (const m of sent.filter((x) => x.t === "setup.save" || x.t === "settings.put")) assert.ok(parseClientMsg(JSON.stringify(m)), JSON.stringify(m)); };

test("team rules: Small by default; a standard model that is not there gets the step 4 default and the row says so", () => {
  const s = teamState({}, catalog.roles as never);
  assert.deepEqual(s, { selected: ["backend", "tests", "reviewer"], models: {} });
  const f = withFallback(s, catalog.roles as never, "anthropic/lead", "anthropic/mine", list);
  assert.deepEqual(f.state.models, { tests: "anthropic/mine" });
  assert.equal(f.notes.tests, "standard model not available, using anthropic/mine");
  assert.deepEqual(Object.keys(f.notes), ["tests"]);
  const bare = withFallback(s, catalog.roles as never, "anthropic/lead", undefined, list);
  assert.deepEqual(bare.state.models, {});
  assert.match(bare.notes.tests!, /choose one/);
  assert.deepEqual(withFallback(s, catalog.roles as never, "gone/lead", "anthropic/mine", list).state.models.lead, "anthropic/mine");
  assert.deepEqual(withFallback(s, catalog.roles as never, "anthropic/lead", "anthropic/mine", undefined).notes, {}, "no list: nothing is claimed");
  // the owner's own choice wins and carries no note
  const own = withFallback({ selected: s.selected, models: { tests: "anthropic/lead" } }, catalog.roles as never, "anthropic/lead", "anthropic/mine", list);
  assert.deepEqual([own.state.models.tests, own.notes.tests], ["anthropic/lead", undefined]);
  assert.deepEqual(teamFeatures(true, ["core"], []), ["core", "team", "ideas", "quota"]);
  assert.deepEqual(teamFeatures(false, ["core", "team", "ideas", "quota"], []), ["core"]);
  assert.deepEqual(teamFeatures(false, ["core", "team", "ideas", "quota"], ["ideas", "quota"]), ["core", "ideas", "quota"], "installed ones have no uninstaller");
});

test("step 5: yes is taken by itself only when pi, pi-intercom and the catalogue (jq) are there", () => {
  start();
  const ui = mount(StepTeam, props());
  ui.tree();
  assert.equal(view().answers["team.enable"], undefined);
  checks(item("pi", { step: 2 }), item("pi-intercom", { step: 4, state: "attention" }));
  ui.tree();
  assert.equal(view().answers["team.enable"], undefined);
  ready();
  ui.tree();
  assert.deepEqual([view().answers["team.enable"], view().features], [true, ["core", "team", "ideas", "quota"]]);
  wire();
});

test("step 5: without jq the step shows the jq fix, not an empty picker", () => {
  start({ teamCatalog: null });
  const ui = mount(StepTeam, props());
  ui.tree();
  checks(item("pi", { step: 2 }), item("team.jq", { step: 5, state: "attention", text: "jq was not found", fix: { kind: "command", text: "sudo apt-get install jq" } }));
  assert.equal(ui.of(TeamPicker).length, 0);
  assert.match(ui.text(), /jq/);
  assert.match(ui.text(), /trust/, "the text does not claim jq is the only reason");
  const l = ui.of(CheckList)[0]!;
  assert.deepEqual(l.props.items.map((i: { id: string }) => i.id), ["team.jq"]);
  sent.length = 0;
  l.props.onRecheck();
  return settle().then(() => { assert.equal(of("setup.get").length, 1, "the catalogue comes with the state"); });
});

test("step 5: the picker gets the effective models and the notes; only the owner's choices are saved", () => {
  start({ answers: { "team.enable": true, defaultModel: "anthropic/mine" }, features: ["core", "team"] });
  const ui = mount(StepTeam, props());
  const picker = () => ui.of(TeamPicker)[0]!.props;
  assert.deepEqual(picker().state, { selected: ["backend", "tests", "reviewer"], models: { tests: "anthropic/mine" } });
  assert.equal(picker().note("tests"), "standard model not available, using anthropic/mine");
  assert.equal(picker().note("backend"), undefined);
  assert.equal(picker().lead, "anthropic/lead");
  picker().onChange({ selected: ["backend", "tests"], models: { tests: "anthropic/mine" } });
  assert.deepEqual([view().answers["team.roles"], view().answers["team.models"], view().answers["team.preset"]], [["backend", "tests"], {}, "custom"]);
  picker().onChange({ selected: ["backend", "tests"], models: { backend: "anthropic/lead", tests: "anthropic/mine" } });
  assert.deepEqual(view().answers["team.models"], { backend: "anthropic/lead" });
  assert.equal(ui.field("teamRun"), undefined, "containers are off");
  setup.update({ features: ["core", "team", "containers"] });
  ui.field("teamRun")!.props.onChange("container");
  assert.equal(view().answers["team.run"], "container");
  wire();
});

test("step 5: the preset 'Default team' is saved; one of that name is replaced only after asking", () => {
  start({ answers: { "team.enable": true, defaultModel: "anthropic/mine" }, features: ["core", "team"] });
  const ui = mount(StepTeam, props());
  ui.button(`Save as team preset "${DEFAULT_TEAM}"`)!.props.onClick(ev());
  assert.deepEqual(of("settings.put"), [{ t: "settings.put", key: "teamPresets", value: [{ name: DEFAULT_TEAM, roles: ["backend", "tests", "reviewer"], models: { tests: "anthropic/mine" } }] }]);
  wire();
  assert.match(ui.text(), /Saving the team preset/); // [lc130-u3f] sent is not saved
  (pendings.get("teamPresets") as { onPush(v: unknown): void }).onPush([{ name: DEFAULT_TEAM, roles: ["backend", "tests", "reviewer"], models: { tests: "anthropic/mine" } }]);
  assert.match(ui.text(), /is saved/);
  presets.set([{ name: "Mine", roles: ["backend"] }, { name: DEFAULT_TEAM, roles: ["backend"] }]);
  sent.length = 0;
  assert.match(ui.text(), /exists and differs/);
  assert.equal(of("settings.put").length, 0, "never by itself");
  ui.button(`Replace the preset "${DEFAULT_TEAM}"`)!.props.onClick(ev());
  assert.deepEqual(of("settings.put")[0].value.map((p: { name: string }) => p.name), ["Mine", DEFAULT_TEAM]);
  assert.equal(view().answers["team.replacePreset"], true);
});

test("step 6: all off and nothing pre-ticked; a feature is selected only by its box", () => {
  start({ step: 6 });
  const ui = mount(StepOptional, props());
  for (const id of ["containers", "ollama", "claude"]) assert.equal(ui.field(id)!.props.value, false, id);
  assert.equal(ui.field("containersSigning"), undefined);
  ui.field("containers")!.props.onChange(true);
  assert.deepEqual([view().features, view().answers["containers.enable"]], [["core", "containers"], true]);
  assert.equal(ui.field("containersSigning")!.props.value, undefined);
  ui.field("containersRoot")!.props.onChange("/home/u/containers");
  ui.field("containersGitHost")!.props.onChange("git.example.org");
  ui.field("containersGitPort")!.props.onChange("70000");
  assert.match(ui.field("containersGitPort")!.props.error, /65535/);
  ui.field("containersGitPort")!.props.onChange("2222");
  ui.field("ollama")!.props.onChange(true);
  ui.field("ollamaMode")!.props.onChange("existing");
  ui.field("ollamaPath")!.props.onChange("/home/u/key");
  ui.field("claude")!.props.onChange(true);
  assert.deepEqual(view().features, ["core", "containers", "ollama", "claude"]);
  assert.deepEqual(view().answers, { "containers.enable": true, "containers.roots": ["/home/u/containers"], "containers.gitHost": "git.example.org", "containers.gitHostPort": 2222, "ollama.mode": "existing", "ollama.path": "/home/u/key", "claude.enable": true });
  ui.field("containers")!.props.onChange(false);
  ui.field("ollama")!.props.onChange(false);
  assert.deepEqual([view().features, view().answers["containers.enable"], view().answers["ollama.mode"]], [["core", "claude"], false, undefined]);
  wire();
});

test("step 6: the existing controls, marked saved at once; push only on an https address", () => {
  start({ step: 6, installed: ["core", "quota"] });
  const ui = mount(StepOptional, props());
  for (const c of [DelayControl, QuietHoursControl, QuotaGuardControl, UsageAlertControl, BudgetLimitsControl]) assert.equal(ui.of(c).length, 1, c.name);
  assert.match(ui.text(), /saved at once/);
  assert.equal(ui.of(NotificationsControl).length, 0);
  assert.match(ui.text(), /https address/);
  assert.match(ui.text(), /quota guard cannot be removed/);
  place.protocol = "https:";
  assert.equal(ui.of(NotificationsControl).length, 1);
});

test("step 7: core is selected, the plan is asked for on arrival, and what is installed is named", async () => {
  start({ step: 7, features: ["quota"], installed: ["core"] });
  const ui = mount(StepReview, props());
  assert.match(ui.text(), /Installed now: core/);
  assert.match(ui.text(), /\/reload/);
  assert.deepEqual(view().features, ["core", "quota"]);
  assert.equal(ui.of(ApplyPanel)[0]!.props.auto, true);
  state({ step: 7, features: of("setup.save").at(-1).features, installed: ["core"] }, 2); // the save lands: the plan waits for it
  const panel = mount(ApplyPanel, { run, label: "Review again", auto: true });
  panel.tree();
  await settle();
  assert.deepEqual(of("setup.plan"), [{ t: "setup.plan" }]);
});

test("step 8: the engine's checks with Change this, the page's own facts, and the test session", () => {
  start({ step: 8, features: ["core", "team"], answers: { "team.enable": true, defaultModel: "anthropic/mine" }, sessions: { signIn: "setup-00000001" } });
  const ui = mount(StepVerify, props());
  ui.tree();
  checks(item("herdr", { step: 2 }), item("pi-intercom", { step: 4, state: "attention" }));
  const l = ui.of(CheckList)[0]!;
  l.props.onStep(4);
  assert.equal(view().step, 4);
  assert.deepEqual(of("setup.auth").at(-1).providers, ["anthropic"], "the providers of the models the team will use");
  const rows = () => ui.of(CheckRow).map((n) => n.props.item);
  const byId = (id: string) => rows().find((i) => i.id === id);
  assert.equal(byId("herdr-sessions")!.state, "ok");
  assert.equal(byId("catalogue")!.state, "ok");
  assert.equal(byId("provider-anthropic")!.state, "not_checked", "no answer yet: not claimed");
  answer({ t: "setup.auth", providers: [{ id: "anthropic", name: "Anthropic", kind: "builtin", status: "signed_in", models: ["anthropic/mine", "anthropic/lead", "anthropic/std"], test: "not_tested" }] });
  assert.equal(byId("provider-anthropic")!.state, "ok");
  assert.match(byId("provider-anthropic")!.text, /Login saved.*not tested/i);
  assert.deepEqual(byId("test-session")!.fix, { kind: "fix", id: "test-session" });
});

test("[lc130-u2d] step 8 without a team checks the provider of the saved choice: no old draft answer is needed", async () => {
  const { pendings } = await import("../pendingsetting.ts");
  const choose = (v: object) => (pendings.get("modelDefault") as unknown as { onPush(v: unknown): void }).onPush(v);
  const piList = (p: string, id: string) => ({ ...list, default: { p, id } });
  const cases: [object, object, string[]][] = [
    [{ mode: "model", ref: "anthropic/mine" }, list, ["anthropic"]],
    [{ mode: "pi" }, piList("openai", "x"), ["openai"]],
    [{ mode: "pi" }, piList("unknown", "unknown"), []],
    [{ mode: "unset" }, piList("openai", "x"), []],
  ];
  try {
    for (const [def, models, want] of cases) {
      start({ step: 8, features: ["core"] });
      choose(def);
      modelsState.set({ phase: "ok", list: models } as never);
      const ui = mount(StepVerify, props());
      ui.tree();
      assert.deepEqual(of("setup.auth").at(-1)?.providers ?? [], want, JSON.stringify(def));
      assert.deepEqual(ui.of(CheckRow).map((n) => n.props.item.id).filter((id: string) => id.startsWith("provider-")), want.map((p) => `provider-${p}`));
    }
  } finally { choose({ mode: "unset" }); }
});

test("step 8: Finish securing only at the new address, with the warning; it plans the scope 'secure'", () => {
  const answers = { "access.mode": "same-host", "origin.url": "https://hw.example.lan", "origin.proxy": "same-host" };
  start({ step: 8, features: ["core", "origin"], answers });
  const ui = mount(StepVerify, props());
  ui.tree();
  checks(item("access", { step: 3, state: "attention", text: "Not finished: the login cookie is not yet limited to https" }));
  const secure = () => ui.of(ApplyPanel).find((n) => n.props.scope === "secure");
  assert.equal(secure(), undefined);
  assert.match(ui.text(), /Open https:\/\/hw\.example\.lan.*sign in there/s);
  place.origin = "https://hw.example.lan";
  assert.ok(secure());
  assert.match(ui.text(), /everyone must sign in again with the token/i);
  checks(item("access", { step: 3, text: "limited to https" }));
  assert.equal(secure(), undefined);
});

test("step 8: Finish deletes the sign-in session unless unticked, and leaves only once the server says finished", () => {
  start({ step: 8, sessions: { signIn: "setup-00000001" } });
  const ui = mount(StepVerify, props());
  const box = () => ui.field("deleteSessions")!.props;
  assert.equal(box().value, true);
  ui.button("Finish")!.props.onClick(ev());
  assert.deepEqual(of("setup.finish"), [{ t: "setup.finish", deleteSessions: true }]);
  ui.tree();
  assert.equal(place.hash, "#/setup");
  answer({ t: "setup.error", code: "failed", ref: "setup.finish" });
  assert.match(ui.text(), /failed on the server/);
  box().onChange(false);
  ui.button("Finish")!.props.onClick(ev());
  assert.deepEqual(of("setup.finish").at(-1), { t: "setup.finish" });
  state({ step: 8, finished: true }, 2);
  ui.tree();
  assert.equal(place.hash, "#/");
});

test("step 8: a setup finished before does not send the rerun away by itself", () => {
  start({ step: 8, finished: true });
  const ui = mount(StepVerify, props());
  ui.tree();
  assert.equal(place.hash, "#/setup");
});

test("step 8: Create your first team saves a missing preset and opens the New session dialog filled in", () => {
  start({ step: 8, features: ["core", "team"], installed: ["core", "team"], answers: { "team.enable": true, workingDir: "/home/u/projects", defaultModel: "anthropic/mine" } });
  const ui = mount(StepVerify, props());
  ui.button("Create your first team")!.props.onClick(ev());
  assert.equal(of("settings.put").length, 1);
  const first = ui.find((n) => typeof n.props.dir === "string" && typeof n.props.onClose === "function")!;
  assert.deepEqual([first.props.dir, first.props.preset, first.props.container], ["/home/u/projects", DEFAULT_TEAM, false]);
});

test("the new files store nothing in the browser and write no style attribute", () => {
  for (const f of ["StepTeam.tsx", "StepOptional.tsx", "StepReview.tsx", "StepVerify.tsx", "FirstTeam.tsx", "teamlogic.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /localStorage|sessionStorage|indexedDB|document\.cookie|\bstyle=|innerHTML|dangerouslySet/, f);
  }
});

test("source: Settings offers 'Run setup again', the Team room shows the hint, the steps are wired", () => {
  const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  assert.match(src("../DiagnosticsTab.tsx"), /<DiagLink href=\{setupHref\} go=\{rerunSetup\}>/);
  assert.match(src("../room/RoomPage.tsx"), /<FirstTaskHint /);
  assert.match(src("./SetupPage.tsx"), /StepTeam[\s\S]*StepOptional[\s\S]*StepReview[\s\S]*StepVerify/);
});

// --- w99197bf0-f3-rev1: the review's findings -------------------------------------------------

const { FirstTeam } = await import("./FirstTeam.tsx");
const { FirstTaskHint } = await import("./FirstTaskHint.tsx");
const { StepHerdr } = await import("./StepHerdr.tsx");
const { StepSystem } = await import("./StepSystem.tsx");
const { SetupPage } = await import("./SetupPage.tsx");
const { rerunSetup } = await import("./setupstore.ts");
const { NewSessionDialog } = await import("../NewSessionDialog.tsx");
const { containersStatus, CONTAINER_MODEL_TEXT } = await import("../containers.ts");
const { teamCatalog, teamMeta } = await import("../store.ts");
const { assigning } = await import("../work/workclient.ts");

(globalThis as unknown as { document: unknown }).document = { activeElement: null, querySelector: () => null };
const cready = (ok: boolean, enabled = true) => containersStatus.set({ enabled, ok, ...(ok ? {} : { why: "podman" as const }), containerSessions: [] });
const rows = (ui: { of(t: unknown): { props: Record<string, any> }[] }) => ui.of(CheckRow).map((n) => n.props.item);
const job = (id: string, state: string, op = "apply") => ({ v: 1, id: id.repeat(8), op, state, steps: [], startedAt: 1, ...(state === "running" ? {} : { endedAt: 2 }), report: { done: [], warnings: [], failed: [], manual: [], secretsShown: 0 } });
const auth = (row: object) => answer({ t: "setup.auth", providers: [{ id: "anthropic", name: "Anthropic", kind: "builtin", status: "signed_in", models: ["anthropic/mine", "anthropic/lead", "anthropic/std"], test: "not_tested", ...row }] });

test("rev-f3 1: chosen but not installed is named; the first team is offered only when it is installed", () => {
  start({ step: 8, features: ["team", "containers"], installed: [], answers: { "team.enable": true, defaultModel: "anthropic/mine" } });
  const ui = mount(StepVerify, props());
  const missing = () => rows(ui).filter((i) => i.id.startsWith("installed-"));
  assert.deepEqual(missing().map((i) => [i.id, i.state, i.step]), [["installed-core", "attention", 7], ["installed-team", "attention", 7], ["installed-containers", "attention", 7]]);
  assert.match(missing()[1]!.text, /Team.*not installed.*step 7/);
  assert.equal(ui.button("Create your first team"), undefined);
  state({ step: 8, features: ["team"], installed: ["core", "team"], answers: { "team.enable": true } }, 2);
  assert.deepEqual(missing(), []);
  assert.ok(ui.button("Create your first team"));
});

test("rev-f3 1: the state is loaded again when a job ends", () => {
  start({ step: 7 });
  const ui = mount(SetupPage, {});
  ui.tree();
  answer({ t: "setup.job", job: job("a", "running") });
  ui.tree();
  sent.length = 0;
  answer({ t: "setup.job", job: job("a", "done") });
  ui.tree();
  assert.equal(of("setup.get").length, 1);
});

test("rev-f3 2: only 'Run setup again' asks for a rerun", () => {
  start({ step: 8, finished: true });
  setup.load();
  (setup.load as (e?: unknown) => void)({ type: "click" });
  assert.deepEqual(of("setup.get"), [{ t: "setup.get" }, { t: "setup.get" }]);
  sent.length = 0;
  rerunSetup();
  assert.deepEqual(of("setup.get"), [{ t: "setup.get", rerun: true }]);
  assert.ok(parseClientMsg(JSON.stringify(sent[0])));
  assert.equal(place.hash, "#/setup");
});

test("rev-f3 3, 13: step 2 adds a tool folder only when the found ones are there; Save and check plans only 'herdr'", () => {
  start({ step: 2 });
  const ui = mount(StepHerdr, props());
  assert.equal(ui.button("Add a folder")!.props.disabled, true);
  assert.match(ui.text(), /waiting for the check/i);
  answer({ t: "setup.check", items: [], folders: ["/usr/bin"] });
  assert.equal(ui.button("Add a folder")!.props.disabled, false);
  assert.equal(ui.of(ApplyPanel)[0]!.props.scope, "herdr");
  ui.find((n) => n.props.id === "setup-folder")!.props.onInput(ev("/opt/pi/bin"));
  ui.button("Add a folder")!.props.onClick(ev());
  assert.deepEqual(view().answers["core.sessionPath"], ["/usr/bin", "/opt/pi/bin"]);
});

test("rev-f3 4: a team asked for in containers does not start on this machine without asking", () => {
  start({ step: 8 });
  let closed = 0;
  const p = { dir: "/home/u/projects", preset: DEFAULT_TEAM, container: true, onClose: () => { closed++; } };
  for (const enabled of [false, true]) {
    cready(false, enabled);
    const ui = mount(FirstTeam, p);
    assert.equal(ui.of(NewSessionDialog).length, 0);
    assert.match(ui.text(), /Containers are not ready: this team would run on this machine/);
    ui.button("Cancel")!.props.onClick(ev());
    ui.button("Run on this machine")!.props.onClick(ev());
    assert.equal(ui.of(NewSessionDialog)[0]!.props.container, false);
    cready(true);
    assert.equal(ui.of(NewSessionDialog)[0]!.props.container, false, "what was agreed stays");
  }
  assert.equal(closed, 2);
  cready(true);
  assert.equal(mount(FirstTeam, p).of(NewSessionDialog)[0]!.props.container, true);
  cready(false);
  assert.equal(mount(FirstTeam, { ...p, container: false }).of(NewSessionDialog).length, 1);
});

test("rev-f3 5: a failed or unanswered test is attention, and the tested model is named", () => {
  start({ step: 8, features: ["core", "team"], answers: { "team.enable": true, defaultModel: "anthropic/mine" } });
  const ui = mount(StepVerify, props());
  ui.tree();
  const row = () => rows(ui).find((i) => i.id === "provider-anthropic")!;
  for (const [test_, said] of [["failed", "Failed"], ["no_answer", "No answer"]] as const) {
    auth({ test: test_, testModel: "anthropic/std" });
    assert.equal(row().state, "attention", test_);
    assert.match(row().text, new RegExp(`${said}.*anthropic/std`));
  }
  auth({ test: "answered", testModel: "anthropic/std", testMs: 1200 });
  assert.equal(row().state, "ok");
  assert.match(row().text, /Answered in 1\.2 s.*anthropic\/std/);
});

test("rev-f3 6: no check while a run goes on; a check refused as busy is repeated once", (t) => {
  start({ step: 1 });
  let r: any = { ...run, busy: true };
  const finish = { pending: false, ask() {} } as never;
  const ui = mount(StepSystem, { get view() { return setup.view.get(); }, get run() { return r; }, finish });
  ui.tree();
  assert.equal(of("setup.check").length, 0);
  r = { ...run };
  ui.tree();
  assert.equal(of("setup.check").length, 1);
  checks(item("os", { step: 1 }));
  r = { ...run, busy: true };
  ui.tree();
  r = { ...run };
  ui.tree();
  assert.equal(of("setup.check").length, 1, "a run that changed nothing asks nothing");
  r = { ...run, done: "j1" };
  ui.tree();
  assert.equal(of("setup.check").length, 2);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  answer({ t: "setup.error", code: "busy", ref: "setup.check" });
  ui.tree();
  t.mock.timers.tick(3000);
  assert.equal(of("setup.check").length, 3);
  ui.tree();
  answer({ t: "setup.error", code: "busy", ref: "setup.check" });
  ui.tree();
  t.mock.timers.tick(10_000);
  assert.equal(of("setup.check").length, 3, "only once");
});

test("rev-f3 6: the automatic plan waits for a run and does not follow a successful one", async () => {
  start({ step: 7 });
  let r: any = { ...run, busy: true };
  const ui = mount(ApplyPanel, { get run() { return r; }, label: "Review again", auto: true });
  const plans = async () => { ui.tree(); await settle(); return of("setup.plan").length; };
  assert.equal(await plans(), 0);
  r = { ...run };
  assert.equal(await plans(), 1);
  r = { ...run, done: "j1", job: job("a", "done") };
  assert.equal(await plans(), 1);
  r = { ...run, done: "j2", job: job("b", "failed") };
  assert.equal(await plans(), 2, "a failed run is planned again");
  connection.set("down");
  ui.tree();
  connection.set("up");
  r = { ...r, busy: true };
  assert.equal(await plans(), 2, "nothing while it still runs");
});

test("rev-f3 7: an older or unsaved preset is said; the dialog names what it did not take from it", () => {
  const answers = { "team.enable": true, defaultModel: "anthropic/mine" };
  const over = { step: 8, features: ["core", "team"], installed: ["core", "team"], answers };
  const open = (p: unknown) => {
    start(over);
    presets.set(p as never);
    const ui = mount(StepVerify, props());
    ui.button("Create your first team")!.props.onClick(ev());
    return ui.of(FirstTeam)[0]!.props.notice as string | undefined;
  };
  assert.equal(open([]), undefined);
  assert.match(open([{ name: DEFAULT_TEAM, roles: ["backend"] }])!, /saved team preset "Default team".*differs/);
  assert.match(open(undefined)!, /could not be saved/);
  assert.match(open(Array.from({ length: 20 }, (_, i) => ({ name: `p${i}`, roles: ["backend"] })))!, /could not be saved/);

  start(over);
  presets.set([{ name: DEFAULT_TEAM, roles: ["backend", "gone"], models: { backend: "gone/model" } }]);
  teamCatalog.set(catalog.roles as never);
  const ui = mount(NewSessionDialog, { existing: [], dirs: [], preset: DEFAULT_TEAM, notice: "This differs.", onSubmit: () => {}, onCancel: () => {} });
  assert.match(ui.text(), /This differs\./);
  assert.match(ui.text(), /Not taken from the preset "Default team": the role Gone\./);
  assert.match(ui.text(), /Choose another model for Backend developer: gone\/model cannot be used here/); // [lc130] the model stays in its slot
});

test("rev-f3 8: a container team gets no fallback model and no note, and step 8 checks the standard providers", () => {
  const answers = { "team.enable": true, "team.run": "container", defaultModel: "other/mine", "team.models": { backend: "third/model" } };
  start({ answers, features: ["core", "team", "containers"] });
  const ui = mount(StepTeam, props());
  const picker = ui.of(TeamPicker)[0]!.props;
  assert.deepEqual(picker.state.models, { backend: "third/model" }, "the choice is kept for a team on this machine");
  assert.equal(picker.note("tests"), undefined);
  assert.ok(ui.text().includes(CONTAINER_MODEL_TEXT));
  state({ step: 8, answers, features: ["core", "team", "containers"] }, 2);
  sent.length = 0;
  mount(StepVerify, props()).tree();
  assert.deepEqual(of("setup.auth").at(-1).providers, ["anthropic", "gone"]);
});

test("rev-f3 9: the first team starts in the effective working folder", () => {
  start({ step: 8, features: ["core", "team"], installed: ["core", "team"], workingDir: "/home/u/projects" });
  const ui = mount(StepVerify, props());
  ui.button("Create your first team")!.props.onClick(ev());
  assert.equal(ui.of(FirstTeam)[0]!.props.dir, "/home/u/projects");
  ui.tree();
  checks(item("service-version", { step: 8, state: "attention" }), item("herdr", { step: 2 }));
  assert.deepEqual(ui.of(CheckList)[0]!.props.items.map((i: { step?: number }) => i.step), [undefined, 2], "no 'Change this' that leads to this same step");
});

test("rev-f3 10: steps 5 and 6 show their own checks; a team can be switched off without a catalogue", () => {
  start({ teamCatalog: null, features: ["core", "team"], answers: { "team.enable": true } });
  const five = mount(StepTeam, props());
  assert.equal(five.field("team")!.props.value, true);
  five.field("team")!.props.onChange(false);
  assert.deepEqual(view().features, ["core"]);
  start({ features: ["core", "team"], answers: { "team.enable": true } });
  const with_ = mount(StepTeam, props());
  with_.tree();
  checks(item("team.git", { step: 5, state: "attention" }), item("jq", { step: 1, state: "attention" }), item("disk", { step: 1 }));
  assert.deepEqual(with_.of(CheckList)[0]!.props.items.map((i: { id: string }) => i.id), ["team.git", "jq"]);
  start({ step: 6, features: ["core", "containers"] });
  const six = mount(StepOptional, props());
  six.tree();
  checks(item("containers.cgroup", { step: 6, state: "attention" }), item("podman", { step: 1, state: "attention" }), item("herdr", { step: 2 }));
  assert.deepEqual(six.of(CheckList)[0]!.props.items.map((i: { id: string }) => i.id), ["containers.cgroup", "podman"]);
});

test("rev-f3 11: the signing key is required, the empty Git port is 443, other container folders are kept", () => {
  start({ step: 6, features: ["core", "containers"], answers: { "containers.roots": ["/home/u/a", "/home/u/b"] } });
  const ui = mount(StepOptional, props());
  assert.match(ui.field("containersSigning")!.props.question.label, /required/);
  assert.match(ui.field("containersGitPort")!.props.question.help, /Empty: 443/);
  assert.match(ui.text(), /Also kept: \/home\/u\/b/);
  ui.field("containersRoot")!.props.onChange("/home/u/c");
  assert.deepEqual(view().answers["containers.roots"], ["/home/u/c", "/home/u/b"]);
  ui.field("containersRoot")!.props.onChange(undefined);
  assert.deepEqual(view().answers["containers.roots"], ["/home/u/b"]);
});

test("rev-f3 12, 13: the first-task hint only for a team with no assignment, and it opens the form", () => {
  const p = { session: "shop", state: "ready", asked: "", qa: { session: "shop", a: { state: "ok", assignments: [] } }, agents: 3 };
  const shown = (o: object) => mount(FirstTaskHint, { ...p, ...o } as never).button("Give the team its first task");
  assert.equal(shown({ agents: 1 }), undefined, "a Solo session");
  assert.equal(shown({ asked: "noanswer" }), undefined);
  assert.equal(shown({ state: "empty" }), undefined);
  assert.equal(shown({ qa: undefined }), undefined);
  assert.equal(shown({ qa: { session: "docs", a: { state: "ok" } } }), undefined);
  assert.equal(shown({ qa: { session: "shop", a: { state: "ok", assignments: [{}] } } }), undefined);
  assert.ok(shown({ qa: { session: "shop", a: { state: "none" } } }));
  shown({})!.props.onClick(ev());
  assert.equal(assigning.get()?.session, "shop");
});

test("rev-f3 13: the New session dialog opens filled in", () => {
  start({ step: 8 });
  cready(true);
  teamCatalog.set(catalog.roles as never);
  teamMeta.set({ lead: "anthropic/lead" });
  presets.set([{ name: DEFAULT_TEAM, roles: ["backend", "tests"], models: { backend: "anthropic/mine" } }]);
  const ui = mount(NewSessionDialog, { existing: [], dirs: ["/home/u/other"], dir: "/home/u/projects", preset: DEFAULT_TEAM, container: true, onSubmit: () => {}, onCancel: () => {} });
  const by = (id: string) => ui.find((n) => n.props["data-testid"] === id)!.props;
  assert.equal(ui.find((n) => n.props.id === "new-dir")!.props.value, "/home/u/projects");
  assert.equal(ui.find((n) => n.props.id === "new-name")!.props.value, "projects");
  assert.equal(by("team-mode-team").checked, true);
  assert.deepEqual(ui.of(TeamPicker)[0]!.props.state.selected, ["backend", "tests"]);
  assert.equal(by("new-container").checked, true);
});

const noDraft = () => answer({ t: "setup.state", installed: ["core", "origin", "containers"], draft: null });
const fromInstalled = (o: object = {}) => state({ step: 1, features: ["core", "origin", "containers"], installed: ["core", "origin", "containers"], ...o });

test("rev-b4 1: without a draft nothing can be edited until the rerun draft is there; Next keeps what is installed", () => {
  start();
  setup.hooks.reset();
  sent.length = 0;
  noDraft(); // #/setup typed or bookmarked on an existing install
  const ui = mount(SetupPage, {});
  assert.equal(ui.find((n) => typeof n.props.onStep === "function"), undefined, "no Next, no step");
  assert.deepEqual(of("setup.get"), [{ t: "setup.get", rerun: true }]);
  fromInstalled();
  ui.find((n) => typeof n.props.onStep === "function")!.props.onStep(2);
  assert.deepEqual(of("setup.save").map((m) => m.features), [["core", "origin", "containers"]]);
});

test("rev-b4 1: an unanswered or refused rerun says so and offers another try", (t) => {
  start();
  setup.hooks.reset();
  noDraft();
  sent.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = mount(SetupPage, {});
  ui.tree();
  t.mock.timers.tick(10_000);
  assert.match(ui.text(), /No answer/);
  sent.length = 0;
  ui.button("Try again")!.props.onClick(ev());
  assert.deepEqual(of("setup.get"), [{ t: "setup.get", rerun: true }]);
  answer({ t: "setup.error", code: "failed", ref: "setup.get" });
  assert.match(ui.text(), /could not read/i);
  fromInstalled();
  assert.equal(view().notice, undefined);
});

test("rev-b4 1: 'Run setup again' tapped while offline is asked after the reconnect", () => {
  start({ step: 8, finished: true });
  setTransport({ send: () => false });
  rerunSetup();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  setup.load(); // the opener's get after the reconnect
  setup.load();
  assert.deepEqual(of("setup.get"), [{ t: "setup.get", rerun: true }, { t: "setup.get" }]);
  setTransport({ send: () => false });
  rerunSetup();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  setup.hooks.reset(); // logout: the wish does not carry over
  sent.length = 0;
  setup.load();
  assert.deepEqual(of("setup.get"), [{ t: "setup.get" }]);
});

test("rev-b4 9: a plan that changes addresses or the cookie names them and the new sign-in", async () => {
  const planOf = async (config: object[], answers: object = {}) => {
    start({ step: 7, answers });
    const ui = mount(ApplyPanel, { run, label: "Review again" });
    ui.button("Review again")!.props.onClick(ev());
    await settle();
    answer({ t: "setup.plan", plan: { hash: "a".repeat(64), restart: true, steps: [{ id: "c", label: "write config.json" }], config, consents: [], dropped: [] } });
    return ui.text();
  };
  const both = '["https://relay.example.lan"]';
  place.origin = "http://127.0.0.1:8787";
  let out = await planOf([{ key: "allowedOrigins", old: both, new: "" }, { key: "cookieSecure", old: "true", new: "false" }]);
  assert.match(out, /→ removed/);
  assert.match(out, /https:\/\/relay\.example\.lan stops answering/);
  assert.match(out, /Everyone signs in again/);
  out = await planOf([{ key: "allowedOrigins", old: null, new: both }]);
  assert.match(out, /also answer at https:\/\/relay\.example\.lan/);
  assert.match(out, /At https:\/\/relay\.example\.lan everyone signs in again/);
  out = await planOf([{ key: "cookieSecure", old: "false", new: "true" }], { "origin.url": "https://relay.example.lan" });
  assert.match(out, /https:\/\/relay\.example\.lan.*Everyone signs in again/s);
  out = await planOf([{ key: "cookieSecure", old: null, new: "true" }]); // unset is true already
  assert.doesNotMatch(out, /signs in again/);
  assert.match(out, /reconnects by itself/);
});

test("rev-b4 9: a page open on the removed address does not claim to reconnect", async () => {
  start({ step: 7, answers: { port: 9000 } });
  Object.assign(place, { origin: "https://relay.example.lan", protocol: "https:" });
  const ui = mount(ApplyPanel, { run, label: "Review again" });
  ui.button("Review again")!.props.onClick(ev());
  await settle();
  answer({ t: "setup.plan", plan: { hash: "a".repeat(64), restart: true, steps: [{ id: "c", label: "write config.json" }], config: [{ key: "allowedOrigins", old: '["https://relay.example.lan","https://other.example.lan"]', new: '["https://other.example.lan"]' }], consents: [], dropped: [] } });
  assert.doesNotMatch(ui.text(), /reconnects by itself/);
  assert.match(ui.text(), /cannot follow.*http:\/\/127\.0\.0\.1:9000.*ssh -L 9000:127\.0\.0\.1:9000 user@server/s);
});

test("rev-b4 1: a finished draft is made new on entry, never edited as it was; Finish on this page does not start another", (t) => {
  start({ step: 8, finished: true, features: ["core"] }); // installed from a terminal since: its list is old
  sent.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = mount(SetupPage, {});
  const nav = () => ui.find((n) => typeof n.props.onStep === "function");
  assert.equal(nav(), undefined);
  assert.deepEqual(of("setup.get"), [{ t: "setup.get", rerun: true }]);
  t.mock.timers.tick(10_000);
  assert.match(ui.text(), /No answer/);
  sent.length = 0;
  ui.button("Try again")!.props.onClick(ev());
  assert.deepEqual(of("setup.get"), [{ t: "setup.get", rerun: true }]);
  fromInstalled({ step: 8 });
  assert.ok(nav());
  assert.equal(view().notice, undefined);
  sent.length = 0;
  state({ step: 8, finished: true, features: ["core", "origin", "containers"] }, 2); // the answer to Finish
  assert.ok(nav(), "stays until the page is left");
  assert.deepEqual(of("setup.get"), []);
});

test("f4-2: the test session row shows what a finished test-session job said, else 'Not checked'", () => {
  start({ step: 8 });
  let r: any = { ...run };
  const ui = mount(StepVerify, { get view() { return view(); }, get run() { return r; } });
  const row = () => rows(ui).find((i) => i.id === "test-session")!;
  const shown = (over: object | undefined) => { r = { ...run, job: over === undefined ? undefined : { ...job("a", "done", "fix"), ...over } }; return row(); };
  assert.equal(shown(undefined).state, "not_checked");
  assert.equal(shown({ fix: "test-session" }).state, "ok");
  assert.match(row().text, /pi started.*deleted again/);
  assert.deepEqual(row().fix, { kind: "fix", id: "test-session" }, "it can be run again");
  assert.equal(shown({ fix: "test-session", state: "failed", report: { done: [], warnings: [], failed: [{ feature: "core", why: "pi did not become ready" }], manual: [], secretsShown: 0 } }).state, "attention");
  assert.match(row().text, /failed.*pi did not become ready/);
  assert.equal(shown({ fix: "test-session", state: "running" }).state, "not_checked");
  assert.equal(shown({ fix: "install-pi" }).state, "not_checked", "another fix says nothing about it");
  assert.equal(shown({ op: "apply" }).state, "not_checked");
});

test("[r2 page] step 5 names jq only when jq is the reason the team list could not be read", () => {
  start({ teamCatalog: null });
  const ui = mount(StepTeam, props());
  ui.tree();
  checks(item("team.trust", { step: 5, state: "attention", text: "the team folder is writable by others" }));
  assert.match(ui.text(), /The team roles could not be read\./);
  assert.doesNotMatch(ui.text(), /jq/, "a trust refusal does not blame jq");
  wire();
});

test("[lc130-u3b] where provider switching is chosen it says where prompts and code then go", () => {
  assert.match(readFileSync(new URL("../QuotaGuardControl.tsx", import.meta.url), "utf8"), /id="quota-failover-note"[^\n]*Your prompts and code then go to Radius\./);
});

test("[lc130-u3b] the room of the first Solo session offers the sample task until it is hidden; no other room does", async () => {
  const { firstSolo } = await import("../firstsolo.ts");
  const { SAMPLE_TASK } = await import("../team.ts");
  const { CopyButton } = await import("./CheckList.tsx");
  firstSolo.set("shop");
  const at = (session: string, agents = 1) => mount(FirstTaskHint, { session, state: "ready", asked: undefined, qa: undefined, agents } as never);
  const box = (ui: ReturnType<typeof at>) => ui.find((n) => n.props["data-testid"] === "solo-sample");
  assert.equal(box(at("docs")), undefined);
  assert.equal(box(at("shop", 3)), undefined, "a team has its own hint");
  const ui = at("shop");
  assert.match(text(box(ui)), /send it to pi yourself/);
  assert.ok(text(box(ui)).includes(SAMPLE_TASK));
  assert.equal(ui.of(CopyButton)[0]!.props.text, SAMPLE_TASK);
  ui.button("Hide")!.props.onClick(ev());
  assert.equal(box(ui), undefined);
});
