// [lc130-u3a] The four first-run choices on step 1, and the path that only monitors.
import { test } from "node:test";
import assert from "node:assert/strict";

const { all, ev, mount, settle, text } = await import("./uiharness.ts");
const { connection, resetOnLogout, setTransport } = await import("../store.ts");
const { setup } = await import("./setupstore.ts");
const { StepSystem } = await import("./StepSystem.tsx");
const { Intents } = await import("./Intents.tsx");
const { blockers } = await import("./steplogic.ts");
const finishAsks: any[] = [];
// what the page holds for step 1: here it only sends
const finish = { answer: undefined, fresh: false, pending: false, problem: undefined, why: undefined, changed: false, ask: (m: unknown) => { finishAsks.push(m); sent.push(m); } };

const sent: any[] = [];
const of = (t: string) => sent.filter((m) => m.t === t);
const answer = (m: object) => setup.hooks.msg(m as never);
const place = { hash: "#/setup", origin: "http://127.0.0.1:8787", protocol: "http:", replace() {} };
(globalThis as unknown as { location: unknown }).location = place;
(globalThis as unknown as { document: unknown }).document = { activeElement: null, querySelector: () => null, documentElement: { getAttribute: () => null, setAttribute() {}, toggleAttribute() {} } };
const run = { start: () => {}, job: undefined, interrupted: false, restore: false, busy: false, problem: undefined, done: "" };

const draft = (answers: object = {}, o: object = {}) => ({ v: 1, rev: 1, step: 1, features: ["core"], answers, ...o });
const state = (answers: object = {}, o: object = {}, more: object = {}) => answer({ t: "setup.state", installed: ["core"], draft: draft(answers, o), ...more });
const item = (id: string, step: number, s = "ok") => ({ id, step, state: s, text: id });

function start(answers: object = {}, o: object = {}, more: object = {}) {
  resetOnLogout();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  setup.hooks.reset();
  sent.length = 0;
  place.hash = "#/setup";
  connection.set("up");
  state(answers, o, more);
  const items = () => setup.answers.get()["setup.check"]?.items;
  // what step 1 hands it
  return mount(Intents, { get view() { return setup.view.get(); }, get items() { return items(); }, get blocked() { return blockers(items()).length > 0; }, finish });
}
const step1 = () => mount(StepSystem, { get view() { return setup.view.get(); }, run, finish });
const checked = (...items: object[]) => answer({ t: "setup.check", items });
const choice = (ui: ReturnType<typeof start>, v: string) => ui.find((n) => n.props["data-intent"] === v)!;
const LABELS: Record<string, RegExp> = { existing: /^Use my existing Pi setup/, provider: /^Connect a provider/, local: /^Run a local model/, monitor: /^Monitor existing sessions/ };

test("step 1 of a first run offers the four ways; a rerun does not", () => {
  const ui = start();
  for (const [v, label] of Object.entries(LABELS)) assert.match(text(choice(ui, v)), label, v);
  assert.equal(step1().of(Intents).length, 1);
  checked(item("systemd", 1, "attention"));
  assert.deepEqual([step1().of(Intents)[0]!.props.blocked, step1().of(Intents)[0]!.props.items.length], [true, 1]);
  start({}, { rerun: true });
  assert.equal(step1().of(Intents).length, 0);
});

test("a choice waits for the checks, then goes to step 4, or to step 2 while herdr or pi needs attention; it is saved in the draft", () => {
  for (const [items, step] of [[[item("os", 1), item("pi", 2), item("pi-intercom", 4, "attention")], 4], [[item("os", 1), item("pi", 2, "attention")], 2]] as const) {
    for (const v of ["existing", "provider", "local"]) {
      const ui = start();
      assert.equal(choice(ui, v).props.disabled, true, "nothing is known yet");
      checked(...items);
      assert.equal(choice(ui, v).props.disabled, false);
      choice(ui, v).props.onClick(ev());
      const save = of("setup.save").at(-1);
      assert.deepEqual([save.step, save.answers["setup.intent"]], [step, v]);
    }
  }
});

test("a blocking check closes the three model ways, not monitoring", () => {
  const ui = start();
  checked(item("systemd", 1, "attention"));
  assert.deepEqual(["existing", "provider", "local", "monitor"].map((v) => choice(ui, v).props.disabled), [true, true, true, false]);
});

test("monitoring: says how to add pi later, finishes only after a confirm, and keeps no choice in the finished draft", async () => {
  const ui = start({}, {}, { sessions: { signIn: "setup-0a1b2c3d" } });
  checked(item("pi", 2, "attention"));
  choice(ui, "monitor").props.onClick(ev());
  assert.match(ui.text(), /To add pi later: Settings, System health, Run setup again/);
  assert.match(ui.text(), /sign-in session is deleted/);
  assert.doesNotMatch(ui.text(), /herdr still needs attention/, "pi alone is not needed to monitor");
  assert.equal(of("setup.finish").length, 0, "nothing finished yet");
  const saveAnswered = () => { const s = of("setup.save").at(-1); state(s.answers, { rev: s.rev + 1 }, { sessions: { signIn: "setup-0a1b2c3d" } }); return s; };
  assert.equal(saveAnswered().answers["setup.intent"], "monitor", "remembered while the draft is open");
  ui.button("Finish without a model")!.props.onClick(ev());
  ui.button("Finish without a model")!.props.onClick(ev()); // a second click while the choice is still being taken out
  assert.equal(of("setup.finish").length, 0, "not before the server has the draft without the choice");
  assert.equal(saveAnswered().answers["setup.intent"], undefined);
  await settle();
  assert.deepEqual(of("setup.finish"), [{ t: "setup.finish", deleteSessions: true }]);
  assert.equal(of("settings.put").length, 0, "no model setting is touched");
});

test("monitoring with a broken herdr says so; Cancel keeps the draft open", () => {
  const ui = start();
  checked(item("herdr-version", 2, "attention"));
  choice(ui, "monitor").props.onClick(ev());
  assert.match(ui.text(), /herdr still needs attention \(step 2\)/);
  ui.button("Cancel")!.props.onClick(ev());
  assert.equal(ui.button("Finish without a model"), undefined);
  assert.equal(of("setup.finish").length, 0);
});

test("the local choice points to the local models card on step 4", async () => {
  const { StepProviders } = await import("./StepProviders.tsx");
  for (const [intent, want] of [["local", true], ["provider", false]] as const) {
    start({ "setup.intent": intent }, { step: 4 });
    const ui = mount(StepProviders, { get view() { return setup.view.get(); }, run });
    assert.equal(ui.button("Go to local models") !== undefined, want, intent);
  }
});

test("the page leaves for Home after that Finish, although the finished draft shows step 8", async () => {
  const { SetupPage } = await import("./SetupPage.tsx");
  start();
  const page = mount(SetupPage, {});
  const finish = page.of(StepSystem)[0]!.props.finish;
  finish.ask({ t: "setup.finish" });
  state({}, { finished: true, step: 8, rev: 2 });
  page.tree();
  assert.equal(place.hash, "#/");
});
