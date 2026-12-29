import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg, SessionSummary } from "../../src/shared/protocol.ts";
import { DEFAULT_BACKGROUNDS, type Backgrounds, type BgChoice } from "../../src/shared/background.ts";
import { pendings } from "./pendingsetting.ts";
import { pushSettings } from "./settingstest.ts";
import { settingsStatus } from "./settingsstore.ts";
import { backgrounds, backgroundsStatus, bgView, chooseFile, saveChoice, withDim } from "./background.ts";
import { applyServerMsg, lastError, resetOnLogout, setTransport } from "./store.ts";

const V = "0123456789abcdef";
const V2 = "fedcba9876543210";
const preset = (id: 1 | 2 | 3 | 4, dim: "subtle" | "medium" | "strong" = "medium"): BgChoice => ({ kind: "preset", id, dim });
const sum = (name: string): SessionSummary => ({ name, state: "running", directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } });
const list = (...names: string[]): void => applyServerMsg({ t: "list", sessions: names.map(sum) });
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)); // the null-prototype `sessions` of a validated value never deepEquals a literal
const bg = (def: BgChoice, sessions: Record<string, BgChoice> = {}): Backgrounds => ({ default: def, sessions });
const sentValue = (m: ClientMsg | undefined): unknown => (m as { value: unknown }).value;

let sent: ClientMsg[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  setTransport({ send: (m) => { sent.push(m); return true; } });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

test("registered as the pending `backgrounds`; the default is none with no entries until the first push", () => {
  assert.ok(pendings.has("backgrounds"));
  assert.deepEqual(plain(backgrounds.get()), { default: { kind: "none" }, sessions: {} });
  assert.deepEqual(backgroundsStatus.get(), { kind: "idle" });
});

test("saveChoice(session) sends the WHOLE value with the entry added and sessions pruned to the live list (the `sessions` signal, not a caller's copy)", () => {
  list("a", "b");
  pushSettings({ backgrounds: bg({ kind: "none" }, { a: preset(1), gone: preset(2) }) });
  assert.equal(saveChoice({ kind: "session", name: "b" }, preset(3, "strong")), true);
  assert.deepEqual(plain(sent.at(-1)), { t: "settings.put", key: "backgrounds", value: { default: { kind: "none" }, sessions: { a: preset(1), b: preset(3, "strong") } } });
  assert.deepEqual(backgroundsStatus.get(), { kind: "saving" });
});

test("the default scope changes only `default`; the sessions stay", () => {
  list("a");
  pushSettings({ backgrounds: bg({ kind: "none" }, { a: preset(1) }) });
  saveChoice({ kind: "default" }, { kind: "image", v: V, dim: "subtle" });
  assert.deepEqual(plain(sentValue(sent.at(-1))), { default: { kind: "image", v: V, dim: "subtle" }, sessions: { a: preset(1) } });
});

test("no prune while the session list is not loaded or is empty (a transient empty list must never wipe the entries)", () => {
  pushSettings({ backgrounds: bg({ kind: "none" }, { a: preset(1), b: preset(2) }) });
  saveChoice({ kind: "session", name: "c" }, preset(3)); // not loaded yet
  assert.deepEqual(Object.keys((sentValue(sent.at(-1)) as Backgrounds).sessions).sort(), ["a", "b", "c"]);
  list(); // loaded, but empty
  saveChoice({ kind: "session", name: "c" }, preset(4));
  assert.deepEqual(Object.keys((sentValue(sent.at(-1)) as Backgrounds).sessions).sort(), ["a", "b", "c"]);
});

test("saving a session that is not in the list yet keeps its own entry (the list may be older); the others are pruned", () => {
  list("a");
  pushSettings({ backgrounds: bg({ kind: "none" }, { a: preset(1), gone: preset(2) }) });
  saveChoice({ kind: "session", name: "fresh" }, preset(3));
  assert.deepEqual(Object.keys((sentValue(sent.at(-1)) as Backgrounds).sessions).sort(), ["a", "fresh"]);
});

test("session names that look like prototype members are valid entries; a bad name sends nothing", () => {
  saveChoice({ kind: "session", name: "constructor" }, preset(1));
  const v = sentValue(sent.at(-1)) as Backgrounds;
  assert.ok(Object.hasOwn(v.sessions, "constructor"));
  assert.equal(Object.getPrototypeOf(v.sessions), null);
  sent = [];
  assert.equal(saveChoice({ kind: "session", name: "a/b" }, preset(1)), false);
  assert.equal(saveChoice({ kind: "session", name: "__proto__" }, preset(1)), false);
  assert.deepEqual(sent, []);
});

test("a second device's change to another scope is not lost by our NEXT save", () => {
  list("a", "b");
  saveChoice({ kind: "session", name: "a" }, preset(1));
  pushSettings({ backgrounds: bg({ kind: "none" }, { a: preset(1) }) }); // our save, confirmed
  pushSettings({ backgrounds: bg(preset(4), { a: preset(1) }) }); // the other device sets the default
  assert.deepEqual(plain(backgrounds.get()).default, preset(4));
  sent = [];
  saveChoice({ kind: "session", name: "b" }, preset(2));
  assert.deepEqual(plain(sentValue(sent.at(-1))), { default: preset(4), sessions: { a: preset(1), b: preset(2) } });
});

test("a push that carries the value we sent confirms it, whatever the key order: sessions sent b,a and pushed a,b; a choice built dim,id,kind", () => {
  saveChoice({ kind: "session", name: "b" }, preset(2));
  saveChoice({ kind: "session", name: "a" }, preset(1)); // sent as sessions {b, a}
  pushSettings({ backgrounds: { default: { kind: "none" }, sessions: { a: preset(1), b: preset(2) } } });
  assert.deepEqual(backgroundsStatus.get(), { kind: "saved", text: "Saved" });
});

test("a choice built with reversed keys is sent in the canonical key order (kind, id|v, dim) and its push confirms it: no 'Not confirmed' revert", () => {
  saveChoice({ kind: "default" }, { dim: "strong", id: 3, kind: "preset" } as BgChoice);
  assert.equal(JSON.stringify(sentValue(sent.at(-1))), '{"default":{"kind":"preset","id":3,"dim":"strong"},"sessions":{}}');
  pushSettings({ backgrounds: { default: { kind: "preset", id: 3, dim: "strong" }, sessions: {} } });
  assert.deepEqual(backgroundsStatus.get(), { kind: "saved", text: "Saved" });
  saveChoice({ kind: "session", name: "a" }, { dim: "subtle", v: V, kind: "image" } as BgChoice);
  pushSettings({ backgrounds: { default: { kind: "preset", id: 3, dim: "strong" }, sessions: { a: { kind: "image", v: V, dim: "subtle" } } } });
  assert.deepEqual(backgroundsStatus.get(), { kind: "saved", text: "Saved" });
  mock.timers.tick(6000);
  assert.deepEqual(backgroundsStatus.get(), { kind: "saved", text: "Saved" }, "the safety net never fires");
});

test("a value the validator refuses (an invalid choice, 65 entries) is not sent", () => {
  for (let i = 0; i < 64; i++) saveChoice({ kind: "session", name: `s${i}` }, preset(1));
  assert.equal(Object.keys((sentValue(sent.at(-1)) as Backgrounds).sessions).length, 64);
  sent = [];
  assert.equal(saveChoice({ kind: "session", name: "one-too-many" }, preset(1)), false);
  assert.equal(saveChoice({ kind: "default" }, { kind: "preset", id: 9, dim: "medium" } as never), false);
  assert.deepEqual(sent, []);
  assert.deepEqual(backgroundsStatus.get(), { kind: "error", text: "Could not save the background." }, "a refusal is not a socket problem: never \"Not connected.\"");
});

test("re-tapping the SHOWN value sends nothing (the server answers nothing to an unchanged put: the 5 s net would show a false 'Not confirmed')", () => {
  pushSettings({ backgrounds: bg(preset(4, "medium"), { a: preset(1, "subtle") }) });
  assert.equal(saveChoice({ kind: "session", name: "a" }, preset(1, "subtle")), true);
  assert.equal(saveChoice({ kind: "default" }, { dim: "medium", id: 4, kind: "preset" } as BgChoice), true, "key order does not matter");
  assert.equal(saveChoice({ kind: "session", name: "zz" }, "inherit"), true, "inheriting without an own entry is unchanged too");
  assert.deepEqual(sent, []);
  assert.deepEqual(backgroundsStatus.get(), { kind: "idle" });
  mock.timers.tick(6000);
  assert.deepEqual(backgroundsStatus.get(), { kind: "idle" }, "no false 'Not confirmed'");
  saveChoice({ kind: "session", name: "a" }, preset(1, "strong")); // a real change still sends
  assert.equal(sent.length, 1);
});

test('"inherit" removes only that entry; on the default scope it does nothing (no message)', () => {
  pushSettings({ backgrounds: bg(preset(4), { a: preset(1), b: preset(2) }) });
  assert.equal(saveChoice({ kind: "session", name: "a" }, "inherit"), true);
  assert.deepEqual(plain(sentValue(sent.at(-1))), { default: preset(4), sessions: { b: preset(2) } });
  sent = [];
  assert.equal(saveChoice({ kind: "default" }, "inherit"), false);
  assert.deepEqual(sent, []);
});

test("an error with ref settings:backgrounds reverts with its own text, never the palette's line or lastError", () => {
  const before = settingsStatus.get();
  saveChoice({ kind: "session", name: "a" }, preset(1));
  applyServerMsg({ t: "error", code: "failed", ref: "settings:backgrounds" });
  assert.deepEqual(backgroundsStatus.get(), { kind: "error", text: "Could not save the background (failed)." });
  assert.deepEqual(plain(backgrounds.get()), plain(DEFAULT_BACKGROUNDS));
  assert.equal(lastError.get(), undefined);
  assert.deepEqual(settingsStatus.get(), before);
});

test("withDim changes preset and image, `none` stays none", () => {
  assert.deepEqual(withDim({ kind: "none" }, "strong"), { kind: "none" });
  assert.deepEqual(withDim(preset(2, "subtle"), "strong"), preset(2, "strong"));
  assert.deepEqual(withDim({ kind: "image", v: V, dim: "subtle" }, "medium"), { kind: "image", v: V, dim: "medium" });
});

// --- chooseFile (injected pipeline) ---
const file = new File(["x"], "p.png");
test("chooseFile: upload first, then exactly ONE put with { kind: image, v, dim }", async () => {
  const order: string[] = [];
  setTransport({ send: (m) => { order.push("put"); sent.push(m); return true; } });
  const err = await chooseFile({ kind: "session", name: "a" }, file, "strong", {
    prepare: async () => { order.push("prepare"); return new Blob(["j"]); },
    upload: async () => { order.push("upload"); return { v: V }; },
  });
  assert.equal(err, undefined);
  assert.deepEqual(order, ["prepare", "upload", "put"]);
  assert.equal(sent.length, 1);
  assert.deepEqual(plain(sentValue(sent[0])), { default: { kind: "none" }, sessions: { a: { kind: "image", v: V, dim: "strong" } } });
});

test("chooseFile: a failing prepare or upload sends NO put and returns the error", async () => {
  for (const [prepare, upload, want] of [
    [async () => "too_big_input" as const, async () => ({ v: V }), "too_big_input"],
    [async () => "cannot_read" as const, async () => ({ v: V }), "cannot_read"],
    [async () => new Blob(["j"]), async () => "upload_failed" as const, "upload_failed"],
    [async () => new Blob(["j"]), async () => "not_connected" as const, "not_connected"],
  ] as const) {
    assert.equal(await chooseFile({ kind: "default" }, file, "medium", { prepare, upload }), want);
    assert.deepEqual(sent, [], want);
  }
});

test("chooseFile: upload OK but the put cannot be sent (socket down) -> not_connected, no throw, the status line shows the error too, the orphan is left to the server GC", async () => {
  setTransport(undefined as never);
  const err = await chooseFile({ kind: "default" }, file, "medium", { prepare: async () => new Blob(["j"]), upload: async () => ({ v: V2 }) });
  assert.equal(err, "not_connected");
  assert.deepEqual(backgroundsStatus.get(), { kind: "error", text: "Not connected." });
  assert.deepEqual(plain(backgrounds.get()), plain(DEFAULT_BACKGROUNDS));
});

test("chooseFile: a value the validator refuses (65 sessions) is not_saved, not not_connected", async () => {
  for (let i = 0; i < 64; i++) saveChoice({ kind: "session", name: `s${i}` }, preset(1, "subtle"));
  const err = await chooseFile({ kind: "session", name: "one-too-many" }, file, "medium", { prepare: async () => new Blob(["j"]), upload: async () => ({ v: V }) });
  assert.equal(err, "not_saved");
});

// --- bgView ---
test("bgView: off and none give {}; a preset gives its attributes; an image gives the root-absolute url", () => {
  const b = bg(preset(3, "strong"), { i: { kind: "image", v: V, dim: "subtle" }, n: { kind: "none" } });
  assert.deepEqual(bgView(b, "a", true), {});
  assert.deepEqual(bgView(b, "n", false), {});
  assert.deepEqual(bgView(b, "a", false), { bg: "preset", preset: 3, dim: "strong" });
  assert.deepEqual(bgView(b, "i", false), { bg: "image", dim: "subtle", url: `/api/bg?v=${V}` });
});

test("bgView: `constructor` with no entry falls to the default; with an entry it wins", () => {
  const empty = Object.assign(Object.create(null) as Record<string, BgChoice>, {});
  assert.deepEqual(bgView({ default: preset(1), sessions: empty }, "constructor", false), { bg: "preset", preset: 1, dim: "medium" });
  assert.deepEqual(bgView({ default: preset(1), sessions: Object.assign(Object.create(null), { constructor: preset(2) }) }, "constructor", false), { bg: "preset", preset: 2, dim: "medium" });
  assert.deepEqual(bgView(bg(preset(1)), "toString", false), { bg: "preset", preset: 1, dim: "medium" });
});

test("bgView: a craftable route (`../x`, `a/b`, undefined) never does an entry lookup: the default's view", () => {
  const b = bg(preset(4), { "a": preset(1) });
  for (const s of ["../x", "a/b", "", undefined]) assert.deepEqual(bgView(b, s, false), { bg: "preset", preset: 4, dim: "medium" }, String(s));
  // an entry whose key is itself not a session name (a hand-made value) is unreachable through a bad name
  const evil = Object.assign(Object.create(null), { "../x": preset(1) }) as Record<string, BgChoice>;
  assert.deepEqual(bgView({ default: preset(4), sessions: evil }, "../x", false), { bg: "preset", preset: 4, dim: "medium" });
});

test("bgView: a poisoned v, id or dim in a hand-made value gives no url and no attribute", () => {
  for (const bad of [{ kind: "image", v: "../x", dim: "medium" }, { kind: "image", v: V.toUpperCase(), dim: "medium" }, { kind: "image", v: `${V}"); x{`, dim: "medium" },
    { kind: "preset", id: 9, dim: "medium" }, { kind: "preset", id: 1, dim: "x\" onload=\"" }] as unknown as BgChoice[]) {
    assert.deepEqual(bgView(bg(bad), undefined, false), {}, JSON.stringify(bad));
  }
});

test("source: no style= attribute and no direct storage access besides the switch", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /style=|document\.cookie|sessionStorage|indexedDB/);
  assert.equal((src.match(/localStorage/g) ?? []).length, 0, "storage goes through browserStore only");
});
