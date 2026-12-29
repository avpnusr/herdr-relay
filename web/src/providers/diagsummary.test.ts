// [lc130-u3b] System health: the server's redacted summary on screen, its copy, and where each failed requirement is repaired.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { applyServerMsg, connection, resetOnLogout, setTransport } = await import("../store.ts");
const { setup } = await import("../setup/setupstore.ts");
const { DiagSummary } = await import("./DiagSummary.tsx");
const { CopyButton } = await import("../setup/CheckList.tsx");
const { parseClientMsg } = await import("../../../src/shared/protocol.ts");

const sent: any[] = [];
const clicked: string[] = [];
const at = Date.UTC(2026, 11, 29, 12);
const summary = { relayVersion: "0.7.0", piVersion: "1.12.0", modelList: "ok", providers: [
  { label: "built-in provider 1", kind: "builtin", login: "key", status: "signed_in", reply: { word: "ok", at } },
  { label: "custom endpoint 1", kind: "endpoint", login: "unknown", address: "this_computer", reply: { word: "offline", at } },
] };
(globalThis as unknown as { document: unknown }).document = { getElementById: (id: string) => ({ focus() {}, click() { clicked.push(id); } }) };

function start() {
  resetOnLogout();
  setup.hooks.reset();
  setTransport({ send: (m: unknown) => { sent.push(m); return true; } });
  sent.length = 0; clicked.length = 0;
  connection.set("up");
  return mount(DiagSummary, {});
}
const checks = (...items: object[]) => setup.hooks.msg({ t: "setup.check", items } as never);
const ask = (ui: ReturnType<typeof start>) => ui.button("Show the summary")!.props.onClick(ev());

test("nothing is asked until the owner asks; then the summary and the checks", () => {
  const ui = start();
  ui.tree();
  assert.equal(sent.length, 0);
  ask(ui);
  assert.deepEqual(sent, [{ t: "providers.summary" }, { t: "setup.check" }]);
  for (const m of sent) assert.ok(parseClientMsg(JSON.stringify(m)), m.t);
});

test("the summary is shown and copied as fixed words; each failed requirement has its way to the repair", () => {
  const ui = start();
  ask(ui);
  applyServerMsg({ t: "providers.summary", summary } as never);
  checks({ id: "os", state: "ok", text: "/home/SENTINEL", step: 1 }, { id: "pi-intercom", state: "attention", text: "pi-intercom is missing", step: 4 }, { id: "pi-ollama-cloud", state: "optional", text: "pi-ollama-cloud is not installed (optional)", step: 4 });
  const shown = text(ui.find((n) => n.type === "pre"));
  assert.match(shown, /^Herdr Relay 0\.7\.0 · pi 1\.12\.0 · model list ok\n/);
  assert.match(shown, /built-in provider 1: status signed_in; login key; reply test ok \(2026-12-29\); tool test not run\n/);
  assert.match(shown, /custom endpoint 1 \(this computer\): login unknown; reply test offline \(2026-12-29\); tool test not run\n/);
  assert.match(shown, /Failed checks: pi-intercom$/);
  assert.doesNotMatch(shown, /SENTINEL|optional/);
  assert.equal(ui.of(CopyButton)[0]!.props.text, shown);
  const fails = all(ui.tree()).filter((n) => n.props["data-testid"] === "diag-fail");
  assert.deepEqual(fails.map((n) => text(n).replace(/(Providers & models|Fix in setup, step \d)$/, "").trim()), ["pi-intercom is missing", "custom endpoint 1: reply test offline"]);
  const link = (i: number) => all(fails[i]).find((n) => n.type === "button" || n.type === "a")!;
  assert.deepEqual([text(link(0)), link(0).props.href, text(link(1))], ["Fix in setup, step 4", "#/setup", "Providers & models"]);
  link(1).props.onClick(ev());
  assert.deepEqual(clicked, ["settings-tab-models"]);
});

test("nothing failed is said only when both answered; a refusal has fixed words", () => {
  const ui = start();
  ask(ui);
  applyServerMsg({ t: "providers.summary", summary: { ...summary, providers: [] } } as never);
  assert.doesNotMatch(ui.text(), /No failed/);
  checks({ id: "os", state: "ok", text: "ok", step: 1 });
  assert.match(ui.text(), /No failed check or test\./);
  const bad = start();
  ask(bad);
  applyServerMsg({ t: "providers.error", code: "limit", ref: "providers.summary", why: "SERVER-SENTENCE" } as never);
  assert.match(bad.text(), /The summary could not be made\. Try again in a moment\./);
  assert.doesNotMatch(bad.text(), /SERVER-SENTENCE/);
});

test("[lc130-u3e] checks that are running, refused or lost are named, on screen and in the copy", () => {
  const run = () => {
    const ui = start();
    ask(ui);
    applyServerMsg({ t: "providers.summary", summary: { ...summary, providers: [] } } as never);
    ui.tree();
    return ui;
  };
  const copied = (ui: ReturnType<typeof start>) => ui.of(CopyButton)[0]!.props.text as string;
  const running = run();
  assert.match(running.text(), /Checking…/);
  assert.match(copied(running), /\nChecks: not read$/);
  setup.hooks.msg({ t: "setup.error", code: "busy", ref: "setup.check" } as never);
  running.tree();
  assert.match(running.text(), /The checks could not be read\./);
  assert.doesNotMatch(running.text(), /Checking…/);
  assert.match(copied(running), /\nChecks: not read$/);
  const lost = run();
  connection.set("down");
  lost.tree();
  assert.match(lost.text(), /The checks could not be read\./);
  const read = run();
  checks({ id: "os", state: "ok", text: "ok", step: 1 });
  read.tree();
  assert.doesNotMatch(read.text() + copied(read), /Checking…|could not be read|Checks: not read/);
});

test("a model list pi could not give is a failure with its way to the repair", () => {
  for (const [modelList, said] of [["failed", "pi's model list could not be read"], ["models_json", "pi's models.json could not be read"]] as const) {
    const ui = start();
    ask(ui);
    applyServerMsg({ t: "providers.summary", summary: { ...summary, modelList, providers: [] } } as never);
    checks({ id: "os", state: "ok", text: "ok", step: 1 });
    const fail = ui.find((n) => n.props["data-testid"] === "diag-fail");
    assert.ok(text(fail).startsWith(said), modelList);
    assert.ok(all(fail).some((n) => n.type === "button" && text(n) === "Providers & models"));
    assert.doesNotMatch(ui.text(), /No failed/);
  }
});

test("guard: System health carries it", () => {
  assert.match(readFileSync(new URL("../DiagnosticsTab.tsx", import.meta.url), "utf8"), /<DiagSummary \/>/);
});
