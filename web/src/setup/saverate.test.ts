// [lc130-u3f] A fast owner: the wizard's writes meet the server's own limiter (2 settings writes a second per login), and none is lost or shown as saved too early.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

const { ev, mount } = await import("./uiharness.ts");
const store = await import("../store.ts");
const { createSettingsLimiter } = await import("../../../src/server/settingslimits.ts");
const { DEFAULT_SETTINGS } = await import("../../../src/shared/settings.ts");
const { setup } = await import("./setupstore.ts");
await import("../settingsstore.ts"); // routes the pushes and the keyed refusals
const { saveNewInstallChoices } = await import("../providers/ModelChoice.tsx");
const { presets, presetStatus } = await import("../teampresets.ts");
const { pendings } = await import("../pendingsetting.ts");
const { StepTeam } = await import("./StepTeam.tsx");
const { DEFAULT_TEAM } = await import("./teamlogic.ts");
const { SetupPage } = await import("./SetupPage.tsx");
const { StepNav } = await import("./StepNav.tsx");

const role = (key: string) => ({ key, persona: `${key}-developer`, model: "p/std", thinking: "high", lane: "work", available: true, access: "write" });

test("leaving step 4 and saving the team preset at once: the refused write is sent again, and 'saved' is said only when the server has it", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  try {
    const limiter = createSettingsLimiter({ now: () => Date.now(), perSec: 2, perMin: 30 });
    const server: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    const wire: any[] = [];
    const push = () => store.applyServerMsg({ t: "settings", settings: { ...server } } as never);
    const deliver = () => {
      for (const m of wire.splice(0).filter((x) => x.t === "settings.put")) {
        if (!limiter.take("fp")) { store.applyServerMsg({ t: "error", code: "limit", ref: `settings:${m.key}` }); continue; }
        server[m.key] = m.value;
        push();
      }
    };
    store.setTransport({ send: (m: unknown) => { wire.push(m); return true; } });
    store.connection.set("up");
    store.usage.set({ ...store.UNKNOWN_USAGE });
    push();
    setup.hooks.msg({
      t: "setup.state", installed: [], teamCatalog: { leadModel: "p/std", roles: ["backend", "tests", "reviewer"].map(role) },
      draft: { v: 1, rev: 1, step: 5, features: ["core", "team"], answers: { "team.enable": true } },
    } as never);
    const run = { start() {}, job: undefined, interrupted: false, restore: false, busy: false, problem: undefined, done: "" };
    const ui = mount(StepTeam, { get view() { return setup.view.get(); }, run } as never);

    saveNewInstallChoices(); // Next on step 4: the default model and provider switching
    ui.button(`Save as team preset "${DEFAULT_TEAM}"`)!.props.onClick(ev()); // at once on step 5
    assert.doesNotMatch(ui.text(), /is saved/, "not before the server answered");
    deliver();
    assert.equal((server.teamPresets as unknown[]).length, 0, "the third write within a second was refused");
    assert.doesNotMatch(ui.text(), /is saved|Could not save/);
    assert.match(ui.text(), /Saving the team preset/);
    mock.timers.tick(1100);
    deliver();
    assert.deepEqual((server.teamPresets as { name: string }[]).map((p) => p.name), [DEFAULT_TEAM]);
    assert.deepEqual([server.modelDefault, server.quotaFailover], [{ mode: "pi" }, "off"]);
    assert.equal(presetStatus.get().kind, "saved");
    assert.match(ui.text(), /is saved/);

    // still refused after the wait: said, never shown as saved, and offered again
    for (const k of ["teamPresets"]) (pendings.get(k) as { onReset(lost: boolean): void }).onReset(false);
    server.teamPresets = [];
    push();
    ui.button(`Save as team preset "${DEFAULT_TEAM}"`)!.props.onClick(ev());
    wire.length = 0;
    store.applyServerMsg({ t: "error", code: "limit", ref: "settings:teamPresets" });
    mock.timers.tick(1100);
    assert.equal(wire.length, 1, "sent again once");
    store.applyServerMsg({ t: "error", code: "limit", ref: "settings:teamPresets" });
    assert.match(ui.text(), /Could not save the presets \(limit\)\./);
    assert.doesNotMatch(ui.text(), /is saved/);
    assert.ok(ui.button(`Save as team preset "${DEFAULT_TEAM}"`));
    assert.equal(presets.get()!.length, 0);
  } finally { mock.timers.reset(); }
});

test("[lc130-u3h] the two saves of leaving step 4 that fail for good are said on the steps after it", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 2_000_000 });
  try {
    for (const k of ["modelDefault", "quotaFailover", "teamPresets"]) (pendings.get(k) as { onReset(lost: boolean): void }).onReset(false);
    const wire: any[] = [];
    store.setTransport({ send: (m: unknown) => { wire.push(m); return true; } });
    store.connection.set("up");
    store.usage.set({ ...store.UNKNOWN_USAGE });
    store.applyServerMsg({ t: "settings", settings: { ...DEFAULT_SETTINGS } } as never);
    setup.hooks.msg({ t: "setup.state", installed: [], draft: { v: 1, rev: 9, step: 4, features: ["core"], answers: {} } } as never);
    const ui = mount(SetupPage, {} as never);
    const refuse = () => { for (const m of wire.splice(0).filter((x) => x.t === "settings.put")) store.applyServerMsg({ t: "error", code: "limit", ref: `settings:${m.key}` }); };
    ui.of(StepNav)[0]!.props.onStep(5);
    assert.equal(setup.view.get().step, 5);
    refuse(); // both are sent once more
    assert.doesNotMatch(ui.text(), /was not saved|not turned off/, "not while a resend waits");
    mock.timers.tick(1100);
    refuse();
    for (const step of [5, 8] as const) {
      setup.update({ step });
      assert.match(ui.text(), /The model for new sessions was not saved\. Go back to step 4 and choose it again\./, `step ${step}`);
      assert.match(ui.text(), /Switching to another provider was not turned off\. You can turn it off in Settings, under Quota\./, `step ${step}`);
    }
    setup.update({ step: 4 });
    assert.doesNotMatch(ui.text(), /was not saved|not turned off/, "step 4 has its own status line");
  } finally { mock.timers.reset(); }
});
