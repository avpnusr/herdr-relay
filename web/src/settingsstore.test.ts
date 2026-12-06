import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { PALETTES } from "../../src/shared/settings.ts";
import { readFileSync } from "node:fs";
import { pushSettings } from "./settingstest.ts";
import { createPending, pendings } from "./pendingsetting.ts";
import { orderDraft, orderStatus, sessionOrder, settingsLoaded, beginEdit, moveSession, doneEdit } from "./sessionorder.ts";
import { alertDelay, applyPalette, palette, setAlertDelay, readPalette, setPalette, settingsStatus, resetSettings } from "./settingsstore.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import type { AlertDelayId, PaletteId, Settings } from "../../src/shared/settings.ts";

// A minimal DOM: <html> with attributes and a head with theme-color metas (the static page has two media-query ones).
interface Fake { attrs: Map<string, string>; removed: boolean; setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void; remove(): void }
const fake = (attrs: Record<string, string> = {}): Fake => ({
  attrs: new Map(Object.entries(attrs)), removed: false,
  setAttribute(k, v) { this.attrs.set(k, v); }, getAttribute(k) { return this.attrs.get(k) ?? null; }, removeAttribute(k) { this.attrs.delete(k); }, remove() { this.removed = true; },
});
function installDom(metas: Fake[]) {
  const html = fake();
  const head = { appended: [] as Fake[], append(m: Fake) { this.appended.push(m); } };
  const doc = {
    documentElement: html, head,
    querySelectorAll: (sel: string) => (sel === 'meta[name="theme-color"]' ? metas.filter((m) => !m.removed) : []),
    createElement: (tag: string) => { assert.equal(tag, "meta"); return fake(); },
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  return { html, head };
}
afterEach(() => { Reflect.deleteProperty(globalThis, "document"); resetSettings(); resetOnLogout(); });

test("readPalette: a known id, otherwise teal (a missing or hostile attribute never gets through)", () => {
  assert.equal(readPalette("graphite"), "graphite");
  assert.equal(readPalette("contrast"), "contrast");
  for (const bad of [undefined, "", "pink", "TEAL", "teal ", "__proto__", "graphite\"><script>"]) assert.equal(readPalette(bad), "teal", String(bad));
});

test("applyPalette sets data-palette on <html>, keeps ONE theme-color meta with the palette's status-bar colour and drops the media variants", () => {
  const a = fake({ name: "theme-color", content: "#0f1218", media: "(prefers-color-scheme: dark)" });
  const b = fake({ name: "theme-color", content: "#f2f4f8", media: "(prefers-color-scheme: light)" });
  const { html } = installDom([a, b]);
  applyPalette("graphite");
  assert.equal(html.getAttribute("data-palette"), "graphite");
  assert.equal(a.getAttribute("content"), PALETTES.graphite.statusBar);
  assert.equal(a.getAttribute("media"), null);
  assert.equal(b.removed, true);
  applyPalette("contrast");
  assert.equal(html.getAttribute("data-palette"), "contrast");
  assert.equal(a.getAttribute("content"), PALETTES.contrast.statusBar);
});

test("applyPalette creates the meta when the page has none", () => {
  const { head } = installDom([]);
  applyPalette("teal");
  assert.equal(head.appended.length, 1);
  assert.equal(head.appended[0].getAttribute("name"), "theme-color");
  assert.equal(head.appended[0].getAttribute("content"), PALETTES.teal.statusBar);
});

test("the attribute is already set when the palette signal's subscribers run (a terminal re-themes from the computed style)", () => {
  const { html } = installDom([fake({ name: "theme-color", content: "x" })]);
  let seen: string | null = null;
  const off = palette.subscribe(() => { seen = html.getAttribute("data-palette"); });
  applyPalette("graphite");
  off();
  assert.equal(seen, "graphite");
  assert.equal(palette.get(), "graphite");
});

test("applyPalette outside a DOM only moves the signal (no throw)", () => {
  applyPalette("contrast");
  assert.equal(palette.get(), "contrast");
});

test("the palette is never stored client-side: localStorage is never touched", () => {
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  try { installDom([]); applyPalette("graphite"); readPalette("x"); } finally { Reflect.deleteProperty(globalThis, "localStorage"); }
  assert.equal(touched, 0);
});

// ---- the wire: optimistic set, confirmation, revert, live push ----
function wire(ok = true) {
  const sent: ClientMsg[] = [];
  setTransport({ send: (m) => { if (ok) sent.push(m); return ok; } });
  return sent;
}
const push = (p: string) => pushSettings({ palette: p });
const shown: string[] = [];
const watch = () => { shown.length = 0; return palette.subscribe(() => shown.push(palette.get())); };

test("a push on an empty queue (another device, or the answer to settings.sub) is applied silently: no 'Saved'", () => {
  push("graphite");
  assert.equal(palette.get(), "graphite");
  assert.deepEqual(settingsStatus.get(), { kind: "idle" });
});

test("an unknown palette in a push (version skew) is ignored: no throw, nothing changes", () => {
  push("graphite");
  for (const bad of ["pink", "", undefined, 5, "__proto__"]) assert.doesNotThrow(() => pushSettings({ palette: bad }));
  assert.doesNotThrow(() => applyServerMsg({ t: "settings", settings: undefined as unknown as Settings }));
  assert.equal(palette.get(), "graphite");
  const sent = wire();
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings" });
  assert.equal(palette.get(), "graphite", "the confirmed palette is still the last valid one");
  assert.deepEqual(sent, []);
});

test("setPalette applies at once, sends settings.set, and the push answering it marks it saved", () => {
  const sent = wire();
  setPalette("contrast");
  assert.equal(palette.get(), "contrast");
  assert.deepEqual(sent, [{ t: "settings.set", key: "palette", value: "contrast" }]);
  assert.equal(settingsStatus.get().kind, "idle");
  push("contrast");
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("choosing the palette the server already has sends nothing and says saved", () => {
  const sent = wire();
  setPalette("teal");
  assert.deepEqual(sent, []);
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("fast clicks A -> B -> C: the pushes B then C never flicker back to B, the end is C and saved", () => {
  const sent = wire();
  setPalette("graphite");
  setPalette("contrast");
  assert.equal(sent.length, 2);
  const off = watch();
  push("graphite"); // the answer to the first click arrives after the second one
  assert.equal(palette.get(), "contrast", "the older answer is not applied while a newer choice is in flight");
  assert.equal(settingsStatus.get().kind, "idle");
  push("contrast");
  off();
  assert.deepEqual(shown, [], "the page never left contrast");
  assert.equal(palette.get(), "contrast");
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("A -> B -> A before the answers: the pushes B then A end on A", () => {
  wire();
  setPalette("graphite");
  setPalette("teal");
  push("graphite");
  assert.equal(palette.get(), "teal");
  push("teal");
  assert.equal(palette.get(), "teal");
  assert.equal(settingsStatus.get().kind, "saved");
});

test("a settings error reverts to the last confirmed palette, says so and never reaches the page banner", () => {
  wire();
  push("graphite");
  setPalette("contrast");
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings" });
  assert.equal(palette.get(), "graphite");
  const st = settingsStatus.get();
  assert.equal(st.kind, "error");
  assert.match(st.text ?? "", /bad_request/);
  assert.equal(lastError.get(), undefined);
});

test("A -> B -> C where B's set fails: the revert is consistent and C's answer still wins", () => {
  wire();
  setPalette("graphite");
  setPalette("contrast");
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings" }); // B refused
  assert.equal(palette.get(), "teal");
  assert.equal(settingsStatus.get().kind, "error");
  push("contrast"); // C was accepted
  assert.equal(palette.get(), "contrast");
  assert.equal(settingsStatus.get().kind, "idle", "the error already told the user; this push confirms nothing of ours");
});

test("an unchanged set (the server pushes nothing) leaves no stuck state: the next push from another device is applied", () => {
  wire();
  push("graphite");
  setPalette("graphite"); // equals what the server has: not even sent
  push("contrast");
  assert.equal(palette.get(), "contrast");
});

test("offline: setPalette reverts and reports it (nothing is queued)", () => {
  wire(false);
  setPalette("graphite");
  assert.equal(palette.get(), "teal");
  assert.deepEqual(settingsStatus.get(), { kind: "error", text: "Not connected." });
});

test("a dropped connection ends the wait: the replayed subscription's answer is the truth", () => {
  wire();
  setPalette("graphite"); // sent, the socket dies before the answer
  setConnection("up");
  setConnection("down");
  push("teal"); // after the reconnect the server says it still has teal
  assert.equal(palette.get(), "teal");
});

test("logout resets the status and the wait (no error left for the next login)", () => {
  wire();
  setPalette("graphite");
  resetOnLogout();
  assert.deepEqual(settingsStatus.get(), { kind: "idle" });
  push("contrast");
  assert.equal(palette.get(), "contrast");
});

test("a set lost on a dying socket ends as 'Not confirmed', not a silent idle; with nothing in flight a disconnect is silent", () => {
  wire();
  setPalette("graphite");
  setConnection("up");
  setConnection("down"); // the socket died before any push
  assert.deepEqual(settingsStatus.get(), { kind: "error", text: "Not confirmed" });
  push("teal"); // the replayed settings.sub brings the server's value (it never got ours)
  assert.equal(palette.get(), "teal");
  assert.deepEqual(settingsStatus.get(), { kind: "idle" });
  setConnection("up");
  setConnection("down");
  assert.deepEqual(settingsStatus.get(), { kind: "idle" }, "an empty queue: nothing was lost");
});

test("a double tap on the selected card re-sends nothing: a later push from another device is still applied", () => {
  const sent = wire();
  setPalette("graphite");
  setPalette("graphite"); // the second tap: the value is the latest one we sent
  assert.equal(sent.length, 1);
  push("graphite");
  assert.equal(settingsStatus.get().kind, "saved");
  push("contrast"); // another device
  assert.equal(palette.get(), "contrast");
});

test("a double tap while the first set is in flight keeps the status idle and the queue drainable", () => {
  wire();
  setPalette("graphite");
  setPalette("graphite");
  assert.equal(settingsStatus.get().kind, "idle");
  push("graphite");
  push("teal");
  assert.equal(palette.get(), "teal");
});

test("safety net: a set that nobody answers within 5 s is given up (back to the confirmed palette, 'Not confirmed')", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    wire();
    setPalette("graphite");
    mock.timers.tick(4999);
    assert.equal(palette.get(), "graphite");
    mock.timers.tick(1);
    assert.equal(palette.get(), "teal");
    assert.deepEqual(settingsStatus.get(), { kind: "error", text: "Not confirmed" });
    push("contrast"); // the queue is empty again: another device's change is applied
    assert.equal(palette.get(), "contrast");
  } finally { mock.timers.reset(); }
});

test("the safety timer is re-armed by each send and stopped when the answers arrive", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    wire();
    setPalette("graphite");
    mock.timers.tick(3000);
    setPalette("contrast"); // re-arms: 5 s from now
    mock.timers.tick(3000);
    assert.equal(palette.get(), "contrast");
    push("graphite"); push("contrast");
    mock.timers.tick(10_000);
    assert.equal(palette.get(), "contrast");
    assert.equal(settingsStatus.get().kind, "saved", "a drained queue cancels the timer: no late 'Not confirmed'");
  } finally { mock.timers.reset(); }
});

// ---- the alert delay (same queue as the palette) ----
const pushBoth = (p: string, d: string) => pushSettings({ palette: p, alertDelay: d });

test("alertDelay is '2' until the first settings message, then follows it silently", () => {
  assert.equal(alertDelay.get(), "2");
  pushBoth("teal", "10");
  assert.equal(alertDelay.get(), "10");
  assert.deepEqual(settingsStatus.get(), { kind: "idle" });
});

test("an unknown delay in a push is ignored (the palette in the same message still applies)", () => {
  pushBoth("graphite", "15");
  pushBoth("contrast", "999");
  assert.equal(alertDelay.get(), "15");
  assert.equal(palette.get(), "contrast");
  assert.doesNotThrow(() => pushSettings({ alertDelay: 5 }));
  assert.equal(alertDelay.get(), "15");
});

test("setAlertDelay applies at once, sends settings.set with the key, and the push answering it says saved", () => {
  const sent = wire();
  setAlertDelay("5");
  assert.equal(alertDelay.get(), "5");
  assert.deepEqual(sent, [{ t: "settings.set", key: "alertDelay", value: "5" }]);
  assert.equal(settingsStatus.get().kind, "idle");
  pushBoth("teal", "5");
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("choosing the delay the server already has sends nothing and says saved", () => {
  const sent = wire();
  setAlertDelay("2");
  assert.deepEqual(sent, []);
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("fast clicks 5 -> 10: the older answer never flickers back, the end is 10 and saved", () => {
  wire();
  setAlertDelay("5");
  setAlertDelay("10");
  const seen: string[] = [];
  const off = alertDelay.subscribe(() => seen.push(alertDelay.get()));
  pushBoth("teal", "5");
  assert.equal(alertDelay.get(), "10");
  pushBoth("teal", "10");
  off();
  assert.deepEqual(seen, []);
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("a palette set and a delay set in flight together: both answers arrive in order, the end shows both choices", () => {
  const sent = wire();
  setPalette("graphite");
  setAlertDelay("1");
  assert.equal(sent.length, 2);
  pushBoth("graphite", "2"); // the answer to the palette set
  assert.equal(alertDelay.get(), "1", "the delay choice is still in flight");
  assert.equal(settingsStatus.get().kind, "idle");
  pushBoth("graphite", "1");
  assert.equal(palette.get(), "graphite");
  assert.equal(alertDelay.get(), "1");
  assert.deepEqual(settingsStatus.get(), { kind: "saved", text: "Saved" });
});

test("a settings error, an offline set and the safety net put the confirmed delay back", () => {
  wire();
  pushBoth("teal", "5");
  setAlertDelay("15");
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings" });
  assert.equal(alertDelay.get(), "5");
  assert.equal(settingsStatus.get().kind, "error");
  wire(false);
  setAlertDelay("1");
  assert.equal(alertDelay.get(), "5");
  assert.deepEqual(settingsStatus.get(), { kind: "error", text: "Not connected." });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    wire();
    setAlertDelay("10");
    mock.timers.tick(5000);
    assert.equal(alertDelay.get(), "5");
    assert.deepEqual(settingsStatus.get(), { kind: "error", text: "Not confirmed" });
  } finally { mock.timers.reset(); }
});

test("resetSettings puts the delay back to the default", () => {
  pushBoth("teal", "15");
  resetSettings();
  assert.equal(alertDelay.get(), "2");
});

// ---- the session order rides on the same settings message ----
const pushRaw = (settings: Record<string, unknown>) => applyServerMsg({ t: "settings", settings: settings as unknown as Settings });

test("a push with sessionOrder sets the order and settingsLoaded; a push with only a valid order marks loaded too", () => {
  assert.equal(settingsLoaded.get(), false);
  pushSettings({ palette: "graphite", alertDelay: "2", sessionOrder: ["b", "a"] });
  assert.deepEqual(sessionOrder.get(), ["b", "a"]);
  assert.equal(settingsLoaded.get(), true);
  resetSettings();
  assert.equal(settingsLoaded.get(), false);
  pushRaw({ sessionOrder: ["x"] });
  assert.equal(settingsLoaded.get(), true);
  assert.deepEqual(sessionOrder.get(), ["x"]);
});

test("an invalid order (a name with /, 201 names, a non-array, a duplicate) is ignored and a valid palette in the same push still applies", () => {
  pushSettings({ palette: "graphite", alertDelay: "2", sessionOrder: ["good"] });
  for (const bad of [["a/b"], Array.from({ length: 201 }, (_, i) => `s${i}`), "x", ["a", "a"], null, 5, ["../x"], [5]]) {
    pushSettings({ palette: "contrast", alertDelay: "5", sessionOrder: bad });
    assert.deepEqual(sessionOrder.get(), ["good"], JSON.stringify(bad).slice(0, 30));
    assert.equal(palette.get(), "contrast");
    assert.equal(alertDelay.get(), "5");
    pushSettings({ palette: "graphite", alertDelay: "2", sessionOrder: ["good"] });
  }
});

test("a push without an order never resets the order, the palette or the delay", () => {
  pushSettings({ palette: "graphite", alertDelay: "5", sessionOrder: ["b", "a"] });
  pushRaw({ palette: "contrast" });
  assert.deepEqual(sessionOrder.get(), ["b", "a"]);
  assert.equal(alertDelay.get(), "5");
});

test("reset(false) (logout) clears order and loaded; reset(true) (a dropped socket) keeps them", () => {
  pushSettings({ palette: "teal", alertDelay: "2", sessionOrder: ["b", "a"] });
  setConnection("up");
  setConnection("down");
  assert.deepEqual(sessionOrder.get(), ["b", "a"]);
  assert.equal(settingsLoaded.get(), true);
  resetOnLogout();
  assert.deepEqual(sessionOrder.get(), []);
  assert.equal(settingsLoaded.get(), false);
});

test("an error while a palette set is in flight goes to the palette status; the order's own error is the keyed settings:order one", () => {
  const sess = (n: string) => ({ name: n, state: "running" as const, directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
  applyServerMsg({ t: "list", sessions: [sess("a"), sess("b")] });
  pushSettings({ palette: "teal", alertDelay: "2", sessionOrder: [] }); // the first settings message: Reorder is available
  wire();
  setPalette("graphite");
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings" });
  assert.equal(settingsStatus.get().kind, "error", "the palette's flow consumed it");
  assert.equal(orderStatus.get().kind, "saving", "the order is still awaited");
  applyServerMsg({ t: "error", code: "limit", ref: "settings:order" });
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Could not save the order (limit)." });
  assert.equal(orderDraft.get(), undefined);
});

test("a settings push in which every key is invalid still marks the settings loaded (`#/` must not wait forever) and changes nothing else", () => {
  pushSettings({ palette: "graphite", alertDelay: "5", sessionOrder: ["keep"] });
  resetSettings();
  assert.equal(settingsLoaded.get(), false);
  pushSettings({ palette: "pink", alertDelay: "999", sessionOrder: "x" });
  assert.equal(settingsLoaded.get(), true);
  assert.equal(palette.get(), "teal");
  assert.equal(alertDelay.get(), "2");
  assert.deepEqual(sessionOrder.get(), []);
  resetSettings();
  applyServerMsg({ t: "settings", settings: undefined as unknown as Settings });
  assert.equal(settingsLoaded.get(), true);
});

// ---- the settings:<key> router and the pending helpers ----
const fakePending = (key: string) => createPending<{ n: number }>({ key, noun: "the fake", initial: { n: 0 }, encode: () => ({ t: "settings.order", order: [] }), equal: (a, b) => a.n === b.n });

test("an error `settings:<key>` reaches that registered pending and never lastError; an unknown key is ignored", () => {
  const f = fakePending("fake");
  try {
    wire();
    f.save({ n: 1 });
    applyServerMsg({ t: "error", code: "limit", ref: "settings:zzz" });
    assert.equal(f.status.get().kind, "saving", "an unknown key is ignored");
    applyServerMsg({ t: "error", code: "failed", ref: "settings:fake" });
    assert.deepEqual(f.status.get(), { kind: "error", text: "Could not save the fake (failed)." });
    assert.equal(lastError.get(), undefined);
    assert.deepEqual(settingsStatus.get(), { kind: "idle" }, "never the palette's line");
    applyServerMsg({ t: "error", code: "failed", ref: "settings:__proto__" });
    assert.equal(lastError.get(), undefined);
  } finally { pendings.delete("fake"); }
});

test("the bare `settings` ref goes to the palette line only; it never fails a pending ORDER save (that one has its own settings:order ref)", () => {
  const sess = (n: string) => ({ name: n, state: "running" as const, directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
  applyServerMsg({ t: "list", sessions: [sess("a"), sess("b")] });
  pushSettings();
  wire();
  setPalette("graphite");
  applyServerMsg({ t: "error", code: "bad_request", ref: "settings" });
  assert.equal(settingsStatus.get().kind, "error");
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  assert.equal(orderStatus.get().kind, "saving");
  applyServerMsg({ t: "error", code: "limit", ref: "settings" }); // e.g. a malformed settings.set: nothing to do with the order
  assert.equal(orderStatus.get().kind, "saving", "the order save is still awaited");
  assert.deepEqual(settingsStatus.get(), { kind: "error", text: "Could not save the setting (limit)." });
  applyServerMsg({ t: "error", code: "limit", ref: "settings:order" });
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Could not save the order (limit)." });
});

test("the order's own keyed error `settings:order` reaches the order flow", () => {
  const sess = (n: string) => ({ name: n, state: "running" as const, directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
  applyServerMsg({ t: "list", sessions: [sess("a"), sess("b")] });
  pushSettings();
  wire();
  beginEdit();
  moveSession("b", -1);
  doneEdit();
  applyServerMsg({ t: "error", code: "limit", ref: "settings:order" });
  assert.deepEqual(orderStatus.get(), { kind: "error", text: "Could not save the order (limit)." });
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(settingsStatus.get(), { kind: "idle" });
});

test("a settings push feeds registered pendings with VALIDATED values (undefined for an invalid or missing one); logout and a dropped socket reach them", () => {
  const f = createPending<{ readonly on: boolean }>({ key: "usageAlert", noun: "the usage alert", initial: { on: true }, encode: () => ({ t: "settings.order", order: [] }), equal: (a, b) => a.on === b.on });
  try {
    pushSettings({ usageAlert: { on: false } });
    assert.deepEqual(f.value.get(), { on: false });
    for (const bad of [{ on: "yes" }, {}, { on: true, x: 1 }, [], true, null, 5]) {
      pushSettings({ usageAlert: bad });
      assert.deepEqual(f.value.get(), { on: false }, JSON.stringify(bad));
    }
    pushRaw({ palette: "teal" }); // a push without the key
    assert.deepEqual(f.value.get(), { on: false });
    pushSettings({ usageAlert: { on: true } });
    assert.deepEqual(f.confirmed(), { on: true });
    wire();
    f.save({ on: false });
    setConnection("up");
    setConnection("down");
    assert.deepEqual(f.status.get(), { kind: "error", text: "Not confirmed" }, "a dropped socket reaches every pending");
    f.save({ on: false });
    resetOnLogout();
    assert.deepEqual([f.status.get(), f.value.get(), f.pendingValue()], [{ kind: "idle" }, { on: true }, undefined], "logout resets all");
  } finally { pendings.delete("usageAlert"); }
});

test("review 5: the settings store neither imports orderOnError nor keeps the bare-ref fallback; the order's reset runs once (through the pendings loop)", () => {
  const src = readFileSync(new URL("settingsstore.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /orderOnError/);
  const so = readFileSync(new URL("sessionorder.ts", import.meta.url), "utf8");
  const fn = so.slice(so.indexOf("export function orderOnReset"));
  assert.doesNotMatch(fn, /pending\.onReset/);
});
