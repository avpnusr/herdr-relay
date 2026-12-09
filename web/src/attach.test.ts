import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { AgentStatus, ClientMsg, ErrorCode, PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { PROMPT_MAX_CHARS } from "../../src/shared/prompt.ts";
import { PROMPT_TIMEOUT_MS } from "./composer.ts";
import { ATT_ERROR_TEXT, NO_ROOM_TEXT, PICTURE_PREFIX, type AttError, type Prepared } from "./attachment.ts";
import { WAIT_TEXT, addedText, attachAppended, attachState, attachView, resetAttach, startAttach, type AttachDeps } from "./attach.ts";
import { closeComposer, composerSlot, composerState, draftOf, openComposer, sendPrompt, setDraft } from "./composer.ts";
import "./settingsstore.ts";
import { orderOnPush } from "./sessionorder.ts";
import { applyServerMsg, promptHooks, resetOnLogout, setTransport, wantTree } from "./store.ts";

const S = "webui-test-1";
const P = "w1:p1";
const P2 = "w1:p2";
const PATH = "/home/u/.local/share/herdr-webui/uploads/0123456789abcdef.png";
const node = (paneId: string, status: AgentStatus, gen: string): PaneNode => ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, gen });
const tree = (): SessionTree => ({ name: S, instance: "i1", workspaces: [], panes: { [P]: node(P, "idle", "aaaaaaaa"), [P2]: node(P2, "idle", "bbbbbbbb") } });
const file = (name = "shot.png") => new File([new Uint8Array(10)], name, { type: "image/png" });
const prepared: Prepared = { blob: new Blob([new Uint8Array(1536)]), type: "image/png", w: 800, h: 600 };
const key = `${S}/${P}`;

interface Deferred<T> { promise: Promise<T>; resolve(v: T): void }
const deferred = <T,>(): Deferred<T> => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise<void>((r) => setImmediate(r));
const flush = async () => { for (let i = 0; i < 5; i++) await tick(); };

/** Deps whose prepare is instant and whose upload resolves when the test says so. */
function deps(): { d: AttachDeps; finish(v: { path: string } | AttError): void } {
  const up = deferred<{ path: string } | AttError>();
  return { d: { prepare: async () => prepared, upload: () => up.promise }, finish: (v) => up.resolve(v) };
}

let sent: ClientMsg[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  setTransport({ send: (m) => { sent.push(m); return true; } });
  wantTree(S);
  applyServerMsg({ t: "tree", tree: tree() });
  orderOnPush(undefined);
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });
const type = (text: string, pane = P) => { openComposer(S, pane); setDraft(S, pane, text); };
const result = () => applyServerMsg({ t: "prompt.result", session: S, pane: P });
const error = (code: ErrorCode) => applyServerMsg({ t: "error", code, ref: `prompt:${S}/${P}` });

test("success appends at the END of the current draft: text typed DURING the upload is kept; the added line and the appended signal follow", async () => {
  type("see");
  const { d, finish } = deps();
  const before = attachAppended.get();
  assert.equal(startAttach(S, P, file(), d), true);
  assert.deepEqual(attachState.get().get(key), { kind: "preparing", text: "Preparing…" });
  await flush();
  assert.deepEqual(attachState.get().get(key), { kind: "uploading", text: "Uploading…" });
  setDraft(S, P, "see this error"); // typed while the upload runs
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, `see this error ${PICTURE_PREFIX}${PATH}`);
  assert.equal(attachAppended.get(), before + 1);
  assert.deepEqual(attachState.get().get(key), { kind: "added", text: "Added: shot.png, 800x600, 1.5 KB" });
});

test("a failed prepare or upload sets the fixed error text and leaves the draft alone; the pick is free again", async () => {
  type("keep");
  for (const e of ["cannot_read", "too_many", "store_full", "upload_failed"] as AttError[]) {
    const p = e === "cannot_read" ? { prepare: async () => e as AttError, upload: async () => ({ path: PATH }) } : { prepare: async () => prepared, upload: async () => e };
    startAttach(S, P, file(), p as AttachDeps);
    await flush();
    assert.deepEqual(attachState.get().get(key), { kind: "error", text: ATT_ERROR_TEXT[e] }, e);
    assert.equal(draftOf(S, P).text, "keep");
  }
});

test("a second startAttach for the same pane while one is in flight returns false; another pane is independent; the pick is free after it finishes", async () => {
  const a = deps();
  assert.equal(startAttach(S, P, file(), a.d), true);
  assert.equal(startAttach(S, P, file(), deps().d), false);
  assert.equal(startAttach(S, P2, file(), deps().d), true);
  a.finish({ path: PATH });
  await flush();
  assert.equal(startAttach(S, P, file(), deps().d), true);
});

test("attachView: preparing / uploading disable the pick with the fixed texts; added and error keep it enabled; none shows nothing; Send is not part of it", () => {
  assert.deepEqual(attachView(undefined), { pickDisabled: false });
  assert.deepEqual(attachView({ kind: "preparing", text: "Preparing…" }), { pickDisabled: true, status: "Preparing…", statusKind: "busy" });
  assert.deepEqual(attachView({ kind: "uploading", text: "Uploading…" }), { pickDisabled: true, status: "Uploading…", statusKind: "busy" });
  assert.deepEqual(attachView({ kind: "added", text: "Added: x" }), { pickDisabled: false, status: "Added: x", statusKind: "ok" });
  assert.deepEqual(attachView({ kind: "error", text: ATT_ERROR_TEXT.upload_failed }), { pickDisabled: false, status: ATT_ERROR_TEXT.upload_failed, statusKind: "error" });
  assert.deepEqual(attachView({ kind: "waiting", text: WAIT_TEXT }), { pickDisabled: false, status: WAIT_TEXT, statusKind: "busy" });
  assert.ok(!("sendDisabled" in attachView(undefined)));
});

// --- the late-append rule ---
test("late append (a): the dialog was closed before the upload finished -> the ORIGINAL pane's draft has the path", async () => {
  type("a");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  closeComposer();
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, `a ${PICTURE_PREFIX}${PATH}`);
});

test("late append (b): the slot shows ANOTHER pane -> only the original pane's draft changed", async () => {
  type("a");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  openComposer(S, P2);
  setDraft(S, P2, "other");
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, `a ${PICTURE_PREFIX}${PATH}`);
  assert.equal(draftOf(S, P2).text, "other");
  assert.deepEqual(composerSlot.get(), { session: S, pane: P2 });
});

test("late append (c): after a delivered Send (no draft) the path becomes a NEW draft holding exactly `picture: <path>`", async () => {
  type("hello");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  sendPrompt(S, P);
  result(); // delivered before the upload finishes: the draft is gone
  assert.equal(draftOf(S, P).text, "");
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH}`);
});

test("late append (d): no room left -> the draft is untouched and the error line is NO_ROOM_TEXT", async () => {
  type("a".repeat(PROMPT_MAX_CHARS - 5));
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, "a".repeat(PROMPT_MAX_CHARS - 5));
  assert.deepEqual(attachState.get().get(key), { kind: "error", text: NO_ROOM_TEXT });
});

// --- send while uploading (plan amendment A1: a real bug otherwise) ---
test("SEND WHILE UPLOADING: the upload finishes BEFORE the result -> nothing is appended while the send is in flight; after the delivery the draft is exactly `picture: <path>` (not the sent text), and a second Send would not repeat the text", async () => {
  type("hello");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  sendPrompt(S, P);
  assert.equal(composerState.get().status, "sending");
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, "hello", "not appended while the send is in flight");
  assert.deepEqual(attachState.get().get(key), { kind: "waiting", text: WAIT_TEXT }, "the upload is done; waiting for the send to settle");
  result();
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH}`, "the sent text is gone, the path is a new draft");
  assert.equal(attachState.get().get(key)?.kind, "added");
});

test("SEND WHILE UPLOADING: an UNCONFIRMED send (timeout) is not settled: nothing is appended; when the late result arrives the draft is exactly `picture: <path>` (no double-send risk through the unconfirmed door)", async () => {
  type("hello");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  sendPrompt(S, P);
  finish({ path: PATH });
  await flush();
  mock.timers.tick(PROMPT_TIMEOUT_MS + 1);
  assert.equal(composerState.get().status, "unconfirmed");
  await flush();
  assert.equal(draftOf(S, P).text, "hello", "still not appended: the send may have been delivered");
  assert.equal(attachState.get().get(key)?.text, WAIT_TEXT);
  result(); // the late result
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH}`);
  assert.equal(attachState.get().get(key)?.kind, "added");
});

test("an upload that finishes while the composer is ALREADY unconfirmed for that pane waits too", async () => {
  type("hello");
  sendPrompt(S, P);
  mock.timers.tick(PROMPT_TIMEOUT_MS + 1);
  assert.equal(composerState.get().status, "unconfirmed");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, "hello");
  result();
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH}`);
});

test("SEND WHILE UPLOADING: a FAILED send keeps the draft and the path is appended ONCE after it", async () => {
  type("hello");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  sendPrompt(S, P);
  finish({ path: PATH });
  await flush();
  error("failed");
  await flush();
  assert.equal(draftOf(S, P).text, `hello ${PICTURE_PREFIX}${PATH}`);
  assert.equal((draftOf(S, P).text.match(/picture:/g) ?? []).length, 1);
});

test("SEND WHILE UPLOADING: the logout epoch discards a waiting completion (no draft, no line) and unsubscribes it", async () => {
  type("hello");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  sendPrompt(S, P);
  finish({ path: PATH });
  await flush();
  resetOnLogout();
  await flush();
  assert.equal(draftOf(S, P).text, "");
  assert.equal(attachState.get().size, 0);
  setTransport({ send: () => true });
  composerState.set({ status: "idle" }); // a later composer change must not wake the discarded waiter
  composerState.set({ status: "sent", key });
  await flush();
  assert.equal(draftOf(S, P).text, "");
});

test("a chip flight of the same pane does not make the append wait (a chip never touches a draft)", async () => {
  type("hello");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  composerState.set({ status: "sending", key, source: "chip", chip: "yes" });
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, `hello ${PICTURE_PREFIX}${PATH}`);
});

// --- logout through the REAL chain ---
test("logout (resetOnLogout from store.ts): an upload in flight resolves AFTER it -> no draft, no line, attachState empty; a NEW startAttach works afterwards", async () => {
  type("a");
  const { d, finish } = deps();
  startAttach(S, P, file(), d);
  resetOnLogout();
  setTransport({ send: (m) => { sent.push(m); return true; } });
  finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, "", "no draft in the next login");
  assert.equal(attachState.get().size, 0);
  const again = deps();
  assert.equal(startAttach(S, P, file(), again.d), true);
  again.finish({ path: PATH });
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH}`);
});

test("promptHooks.reset runs resetComposer AND resetAttach (once each, through the one hook)", async () => {
  type("draft");
  const { d } = deps();
  startAttach(S, P, file(), d);
  assert.equal(attachState.get().size, 1);
  assert.equal(draftOf(S, P).text, "draft");
  promptHooks.reset!();
  assert.equal(draftOf(S, P).text, "", "resetComposer ran");
  assert.equal(attachState.get().size, 0, "resetAttach ran");
  resetAttach(); // idempotent
});

test("source: only composer.ts and attach.ts assign promptHooks.reset (a third assignment would silently unhook the logout wipe)", () => {
  const dir = new URL("./", import.meta.url);
  const writers = readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f)).filter((f) => /promptHooks\.reset\s*=[^=]/.test(readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(writers.sort(), ["attach.ts", "composer.ts"]);
});

test("addedText: control characters and a 300-char name are sanitized and cut to 40; sizes 1536 -> 1.5 KB, 3 MiB -> 3.0 MB, 500 -> 500 B", () => {
  const long = addedText("a".repeat(300), 10, 20, 3 * 1024 * 1024);
  assert.equal(long, `Added: ${"a".repeat(40)}, 10x20, 3.0 MB`);
  assert.equal(addedText("x\u202e\x07y\n.png", 1, 2, 1536), "Added: xy.png, 1x2, 1.5 KB");
  assert.equal(addedText("a", 1, 1, 500), "Added: a, 1x1, 500 B");
});

test("source: attach.ts has no style=, innerHTML, localStorage or createObjectURL, and the file name reaches the line only through addedText", () => {
  const src = readFileSync(new URL("attach.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\sstyle=|innerHTML|localStorage|createObjectURL/);
  assert.equal((src.match(/file\.name/g) ?? []).length, 1);
});

test("an unconfirmed send does not lock the picker: while a completion waits the pick is enabled and a second pick starts; both append IN ORDER once the send settles; no append while unconfirmed", async () => {
  type("hello");
  const a = deps();
  startAttach(S, P, file("a.png"), a.d);
  sendPrompt(S, P);
  a.finish({ path: PATH });
  await flush();
  mock.timers.tick(PROMPT_TIMEOUT_MS + 1);
  assert.equal(composerState.get().status, "unconfirmed");
  assert.equal(attachView(attachState.get().get(key)).pickDisabled, false, "the picker is usable");
  assert.equal(attachState.get().get(key)?.text, WAIT_TEXT);
  const PATH2 = PATH.replace("0123456789abcdef", "fedcba9876543210");
  const b = deps();
  assert.equal(startAttach(S, P, file("b.png"), b.d), true, "a second pick starts");
  b.finish({ path: PATH2 });
  await flush();
  assert.equal(draftOf(S, P).text, "hello", "still nothing appended: the send is in doubt");
  result(); // the late result: delivered, the draft is gone
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH} ${PICTURE_PREFIX}${PATH2}`, "both appended, first pick first");
});

test("the logout epoch discards BOTH waiting completions", async () => {
  type("hello");
  const a = deps();
  startAttach(S, P, file(), a.d);
  sendPrompt(S, P);
  a.finish({ path: PATH });
  await flush();
  mock.timers.tick(PROMPT_TIMEOUT_MS + 1);
  const b = deps();
  startAttach(S, P, file(), b.d);
  b.finish({ path: PATH });
  await flush();
  resetOnLogout();
  setTransport({ send: () => true });
  composerState.set({ status: "sent", key });
  await flush();
  assert.equal(draftOf(S, P).text, "");
  assert.equal(attachState.get().size, 0);
});

test("a finishing append does not overwrite the line of a newer pick that is still in flight", async () => {
  type("hello");
  const a = deps();
  startAttach(S, P, file(), a.d);
  sendPrompt(S, P);
  a.finish({ path: PATH });
  await flush();
  const b = deps(); // a newer pick: preparing/uploading
  startAttach(S, P, file(), b.d);
  await flush();
  assert.equal(attachState.get().get(key)?.kind, "uploading");
  result(); // the first completion appends now
  await flush();
  assert.equal(draftOf(S, P).text, `${PICTURE_PREFIX}${PATH}`);
  assert.equal(attachState.get().get(key)?.kind, "uploading", "the newer pick keeps its own status");
});
