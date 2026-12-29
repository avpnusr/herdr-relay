// [lc130-u3b] The way back from the sign-in session: to Settings when it was opened there, with the offer to delete the session.
import { test } from "node:test";
import assert from "node:assert/strict";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { connection, resetOnLogout, sessions, setTransport } = await import("../store.ts");
const { setup } = await import("../setup/setupstore.ts");
const { initPanel, panelOpen, takePanelSection } = await import("../panelstate.ts");
const { SignInBar, signInFrom } = await import("./signinway.tsx");
const { SettingsProviders } = await import("./SettingsRows.tsx");
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");

const NAME = "setup-0a1b2c3d";
const sent: any[] = [];
const listeners: Record<string, (() => void)[]> = {};
const win = {
  history: { state: null as unknown, pushState(s: unknown) { this.state = s; }, replaceState(s: unknown) { this.state = s; }, back() {} },
  addEventListener(t: string, f: () => void) { (listeners[t] ??= []).push(f); },
  removeEventListener(t: string, f: () => void) { listeners[t] = (listeners[t] ?? []).filter((x) => x !== f); },
};
const place = { hash: "" };
(globalThis as unknown as { location: unknown }).location = place;
(globalThis as unknown as { window: unknown }).window = win;
initPanel(win as never);
const arrive = () => { win.history.state = null; for (const f of [...(listeners.hashchange ?? [])]) f(); };
const row = (state: string) => ({ name: NAME, state, agents: 0 });

function start(draft: object | null, from?: "setup" | "settings") {
  resetOnLogout();
  panelOpen.set(false);
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  setup.hooks.reset();
  sent.length = 0;
  place.hash = `#/s/${NAME}/terminals`;
  signInFrom.set(from);
  connection.set("up");
  sessions.set([row("running")] as never);
  setup.hooks.msg({ t: "setup.state", installed: ["core"], draft } as never);
  return mount(SignInBar, { session: NAME });
}
const open = { v: 1, rev: 1, step: 4, features: ["core"], answers: {} };
const back = (ui: ReturnType<typeof start>) => ui.find((n) => n.type === "a" && n.props.href === "#/setup");

test("during setup the way back is to setup, without a delete button (step 8 deletes it)", () => {
  for (const [draft, from] of [[open, "setup"], [open, undefined], [{ ...open, rerun: true }, "setup"]] as const) {
    const ui = start(draft, from);
    assert.equal(text(back(ui)), "Back to setup");
    assert.equal(ui.button("Back to Settings"), undefined);
    assert.equal(ui.button("Delete the sign-in session"), undefined);
  }
});

test("from Settings: back to Settings, no link that would start a setup run, and why to delete the session", () => {
  for (const [draft, from] of [[null, undefined], [{ ...open, finished: true }, undefined], [{ ...open, rerun: true }, "settings"]] as const) {
    const ui = start(draft, from);
    assert.equal(back(ui), undefined);
    assert.match(ui.text(), /delete this session.*pi in it keeps running/s);
    ui.button("Back to Settings")!.props.onClick(ev());
    assert.equal(panelOpen.get(), false, "after the route changed");
    assert.equal(place.hash, "#/");
    arrive();
    assert.equal(panelOpen.get(), true);
    assert.equal(takePanelSection(), "providers");
    assert.equal(sent.some((m) => String(m.t).startsWith("setup.")), false);
  }
});

const ask = (ui: ReturnType<typeof start>) => ui.button("Delete the sign-in session")!.props.onClick(ev());

test("delete asks first, leaves, stops, then deletes once the list says stopped, with the bar already gone", () => {
  const ui = start(null, "settings");
  ask(ui);
  assert.equal(sent.length, 0);
  ui.button("Cancel")!.props.onClick(ev());
  ask(ui);
  ui.button("Yes, delete it")!.props.onClick(ev());
  assert.deepEqual(sent, [{ t: "session.stop", name: NAME, typedName: NAME }]);
  assert.equal(place.hash, "#/", "leaves before the session is gone");
  sessions.set([row("running")] as never);
  assert.equal(sent.length, 1, "not while it runs");
  sessions.set([row("stopped")] as never); // no render: the page of a stopped session no longer holds the bar
  assert.deepEqual(sent[1], { t: "session.delete", name: NAME, typedName: NAME });
  assert.ok(parseClientMsg(JSON.stringify(sent[1])));
  sessions.set([row("stopped")] as never);
  assert.equal(sent.length, 2, "once");
});

test("a stop that never happens is forgotten: a later stop by hand deletes nothing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = start(null, "settings");
  ask(ui);
  ui.button("Yes, delete it")!.props.onClick(ev());
  t.mock.timers.tick(30_000);
  sessions.set([row("stopped")] as never);
  assert.equal(sent.length, 1);
});

test("a sign-in from Settings and one from setup are told apart", () => {
  signInFrom.set(undefined);
  const ui = mount(SettingsProviders, {});
  const props = ui.find((n) => typeof n.props.open === "function")!.props;
  props.open(`#/s/${NAME}/terminals`);
  assert.equal(signInFrom.get(), "settings");
});
