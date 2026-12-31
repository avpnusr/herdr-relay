// [w114e39fb-f6] "Log out all browsers" says that assistants stay and offers to turn Integrations off with it (design 8.3).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentsStateMsg } from "../../../src/shared/agentui.ts";

const { all, mount, text } = await import("../setup/uiharness.ts");
const { connection } = await import("../store.ts");
const { agents, agentsIo, resetAgents } = await import("./agentsclient.ts");
const { assistantsMayStay } = await import("./agentslogic.ts");
const { askLogout, asking, LogoutAll, LogoutDialog } = await import("./LogoutAll.tsx");

const sent: unknown[] = [];
agentsIo.send = (m) => { sent.push(m); return true; };
const g = globalThis as unknown as { document: unknown; matchMedia: unknown };
g.document = { activeElement: null, querySelectorAll: () => [] };
beforeEach(() => { resetAgents(); asking.set(undefined); sent.length = 0; connection.set("up"); });

const state = (over: object = {}) => ({ t: "agents.state", limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, on: true, requests: [], ...over }) as unknown as AgentsStateMsg;
const gone: unknown[][] = [];
const go = (...a: unknown[]) => { gone.push(a); };
beforeEach(() => { gone.length = 0; });

test("assistants are spoken of unless Integrations was read as off on this connection", () => {
  assert.equal(assistantsMayStay({ state: state() }, true), true, "on");
  assert.equal(assistantsMayStay({ state: state({ on: false }) }, true), false, "off");
  assert.equal(assistantsMayStay({}, true), true, "not read");
  assert.equal(assistantsMayStay({ state: state({ on: false, paused: "files" }) }, true), true, "Relay cannot read its files");
  for (const paused of ["port_in_use", "proxy_unavailable"]) assert.equal(assistantsMayStay({ state: state({ on: false, paused }) }, true), true, `${paused}: they come back with the next good start`);
  assert.equal(assistantsMayStay({ state: state({ on: false }), unreadable: true }, true), true, "the last answer was unreadable");
  assert.equal(assistantsMayStay({ refused: { t: "agents.result", ok: false, code: "failed" } }, true), true, "refused");
  assert.equal(assistantsMayStay({ state: state({ on: false }) }, false), true, "an old answer");
});

test("off logs out at once, as before; on or unknown asks first; a single logout never asks", () => {
  agents.set({ state: state({ on: false }) });
  askLogout(true, go);
  assert.deepEqual(gone, [[true]]);
  assert.equal(asking.get(), undefined);
  for (const view of [{ state: state() }, {}]) {
    gone.length = 0; asking.set(undefined); agents.set(view);
    askLogout(true, go);
    assert.deepEqual(gone, []);
    assert.ok(asking.get() !== undefined);
    askLogout(false, go);
    assert.deepEqual(gone, [[false]]);
  }
});

test("mounted with the shell: it subscribes as Home does, shows nothing until asked, and takes the question with it when it goes", () => {
  const ui = mount(LogoutAll, {});
  assert.equal(ui.tree(), null);
  assert.deepEqual(sent, [{ t: "agents.sub" }]);
  askLogout(true, go);
  assert.equal(ui.of(LogoutDialog).length, 1);
  ui.unmount();
  assert.equal(asking.get(), undefined, "an expired login must not bring the dialog back after the next one");
});

const dialog = () => mount(LogoutDialog, { go }, () => ({ querySelector: () => null, contains: () => true, parentElement: null }));
const byId = (ui: ReturnType<typeof dialog>, id: string) => ui.find((n) => n.props["data-testid"] === id);
const box = (ui: ReturnType<typeof dialog>) => all(ui.tree()).find((n) => n.type === "input" && n.props.type === "checkbox");

test("says that assistants stay and offers to turn Integrations off, unticked", () => {
  agents.set({ state: state() });
  const ui = dialog();
  assert.match(ui.text(), /Connected assistants stay connected\./);
  assert.match(ui.text(), /Also turn off Integrations/);
  assert.equal(box(ui)!.props.checked, false);
  byId(ui, "logout-all-confirm")!.props.onClick();
  assert.deepEqual(gone, [[true, undefined]], "unticked: no agentsOff");
});

test("ticked, the confirm carries it, once", () => {
  const ui = dialog();
  box(ui)!.props.onChange({ currentTarget: { checked: true } });
  byId(ui, "logout-all-confirm")!.props.onClick();
  assert.deepEqual(gone, [[true, true]]);
  assert.equal(byId(ui, "logout-all-confirm")!.props.disabled, true);
  assert.equal(byId(ui, "logout-all-cancel")!.props.disabled, true, "it is on its way");
});

test("Integrations turns out to be off while the dialog is open: nothing about assistants, and no tick survives", () => {
  const ui = dialog();
  box(ui)!.props.onChange({ currentTarget: { checked: true } }); ui.tree();
  agents.set({ state: state({ on: false }) });
  assert.doesNotMatch(ui.text(), /assistants|Integrations/);
  assert.equal(box(ui), undefined);
  byId(ui, "logout-all-confirm")!.props.onClick();
  assert.deepEqual(gone, [[true, undefined]]);
});

test("Cancel and Escape close it and log nothing out", () => {
  for (const how of ["cancel", "escape"]) {
    asking.set({ go });
    const ui = dialog();
    if (how === "cancel") byId(ui, "logout-all-cancel")!.props.onClick();
    else (ui.tree() as { props: { onKeyDown(e: object): void } }).props.onKeyDown({ key: "Escape", stopPropagation() {} });
    assert.equal(asking.get(), undefined, how);
    assert.deepEqual(gone, [], how);
  }
  assert.match(text(dialog().tree()), /Log out all browsers\?/);
});

test("the shell asks through it, and the drawer makes room", () => {
  const shell = readFileSync(new URL("../Shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /onLogout: \(all\) => \{ setDrawer\(false\); askLogout\(all, onLogout\); \}/);
  assert.match(readFileSync(new URL("../ShellDialogs.tsx", import.meta.url), "utf8"), /<LogoutAll \/>/);
});

test("closed, the focus goes back to what can take it: the menu's own button is gone", () => {
  const doc = g.document as { activeElement: unknown; querySelectorAll(q: string): unknown[] };
  const seen: string[] = [];
  const el = (name: string, takes: boolean) => ({ focus() { seen.push(name); if (takes) doc.activeElement = this; } });
  doc.querySelectorAll = () => [el("hidden drawer toggle", false), el("account", true), el("later", true)];
  const ui = dialog(); ui.tree();
  ui.unmount();
  assert.deepEqual(seen, ["hidden drawer toggle", "account"]);
  doc.activeElement = null; doc.querySelectorAll = () => [];
});
