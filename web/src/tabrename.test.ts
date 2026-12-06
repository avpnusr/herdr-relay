import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg, ErrorCode, SessionTree } from "../../src/shared/protocol.ts";
import { RENAME_NEEDS_FROM } from "../../src/shared/tablabel.ts";
import {
  cancelRename, closeRenameUnlessRoute, openRename, renameField, renameNotice, renameReason, renameView, RENAME_TIMEOUT_MS, setRenameDraft, submitRename, TAB_CHANGED, UNCONFIRMED_RENAME,
} from "./tabrename.ts";
import { applyServerMsg, lastError, progress, resetOnLogout, setConnection, setTransport, wantTree } from "./store.ts";

const S = "webui-test-1";
const T = "w1:t1";
const tree = (opts: { instance?: string; tabs?: { id: string; label: string }[]; session?: string } = {}): SessionTree => ({
  name: opts.session ?? S, instance: opts.instance ?? "i1",
  workspaces: [{ workspaceId: "w1", label: "ws", tabs: (opts.tabs ?? [{ id: T, label: "build" }, { id: "w1:t2", label: "docs" }]).map((t) => ({ tabId: t.id, label: t.label, paneIds: [] })) }],
  panes: {},
} as unknown as SessionTree);
const setTree = (t: SessionTree): void => applyServerMsg({ t: "tree", tree: t });

let sent: ClientMsg[];
let online: boolean;
let states: (string | undefined)[];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  online = true;
  states = [];
  setTransport({ send: (m) => { states.push(renameField.get()?.status); sent.push(m); return online; } });
  wantTree(S);
  wantTree("other");
  setTree(tree());
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => { mock.timers.reset(); resetOnLogout(); });

const renames = () => sent.filter((m) => m.t === "tab.rename");
const error = (ref: string | undefined, code: ErrorCode) => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) });
const result = (tab = T, session = S) => applyServerMsg({ t: "tab.rename.result", session, tab });
const REF = `tab:${S}/${T}`;
const edit = (text: string) => { openRename(S, T); setRenameDraft(text); };

test("open reads the instance and the label from the tree; a missing tab or an unknown session is a no-op", () => {
  openRename(S, T);
  assert.deepEqual(renameField.get(), { session: S, tab: T, instance: "i1", seed: "build", draft: "build", status: "editing" });
  cancelRename();
  openRename(S, "w9:t9");
  openRename("nope", T);
  setTree(tree({ instance: "", session: "other" }));
  openRename("other", T);
  assert.equal(renameField.get(), undefined);
});

test("a second open of the same tab changes nothing (a double click); another tab replaces the field", () => {
  openRename(S, T);
  setRenameDraft("typed");
  openRename(S, T);
  assert.equal(renameField.get()?.draft, "typed");
  openRename(S, "w1:t2");
  assert.deepEqual([renameField.get()?.tab, renameField.get()?.draft], ["w1:t2", "docs"]);
});

test("the state is `saving` BEFORE send() is called; a second submit while saving sends nothing", () => {
  edit("deploy");
  submitRename();
  assert.deepEqual(states, ["saving"]);
  submitRename();
  submitRename();
  assert.equal(renames().length, 1);
  assert.deepEqual(renames()[0], { t: "tab.rename", session: S, tab: T, instance: "i1", label: "deploy" });
});

test("the message carries NO from key unless the spike decision demands it", () => {
  edit("deploy");
  submitRename();
  assert.equal("from" in renames()[0], RENAME_NEEDS_FROM);
});

test("the raw draft is sent (the server normalises with the same module)", () => {
  edit("  a ​ b  ");
  submitRename();
  assert.equal((renames()[0] as { label: string }).label, "  a ​ b  ");
});

test("an unchanged draft closes without a send", () => {
  openRename(S, T);
  submitRename();
  assert.equal(renameField.get(), undefined);
  assert.deepEqual(sent, []);
});

test("an empty, 41-code-point or lone-surrogate draft sends nothing and stays editing with a problem", () => {
  for (const [text, re] of [["", /name/i], ["   ", /name/i], ["x".repeat(41), /40/], ["a\ud800b", /invalid/i]] as const) {
    edit(text);
    submitRename();
    assert.equal(renameField.get()?.status, "editing", JSON.stringify(text.slice(0, 5)));
    assert.match(renameField.get()?.reason ?? "", re);
    cancelRename();
  }
  assert.deepEqual(sent, []);
});

test("send() false -> failed 'Not connected.', no timer left", () => {
  online = false;
  edit("deploy");
  submitRename();
  assert.deepEqual([renameField.get()?.status, renameField.get()?.reason], ["failed", "Not connected."]);
  mock.timers.tick(RENAME_TIMEOUT_MS * 2);
  assert.equal(renameField.get()?.status, "failed");
});

test("a result for the open field closes it", () => {
  edit("deploy");
  submitRename();
  result("w1:t2");
  result(T, "other");
  assert.equal(renameField.get()?.status, "saving", "another tab's result is not ours");
  result();
  assert.equal(renameField.get(), undefined);
  mock.timers.tick(RENAME_TIMEOUT_MS * 2);
  assert.equal(renameField.get(), undefined);
});

test("each error code gives the exact reason and never touches lastError or an open lifecycle dialog", () => {
  const table: [ErrorCode, string][] = [
    ["not_found", "The tab changed, not renamed."], ["exists", "Another tab in this session already has that name."], ["bad_request", "That name is not allowed."],
    ["limit", "Too many renames. Wait a moment."], ["failed", "herdr could not rename it."], ["forbidden", "herdr could not rename it."],
  ];
  for (const [code, reason] of table) {
    cancelRename();
    progress.set(new Map([["x", { step: "server" as const }]]));
    edit("deploy");
    submitRename();
    error(REF, code);
    assert.deepEqual([renameField.get()?.status, renameField.get()?.reason], ["failed", reason], code);
    assert.equal(renameField.get()?.draft, "deploy", "the text stays");
    assert.equal(lastError.get(), undefined, code);
    assert.equal(progress.get().get("x")?.step, "server", `${code}: failInFlight was not called`);
    assert.equal(renameReason(code), reason);
  }
});

test("a bare ref 'tab' while saving -> failed; a ref of another tab and an error with nothing in flight are ignored; tree: refs are not ours", () => {
  error(REF, "failed");
  edit("deploy");
  error("tab", "bad_request");
  assert.equal(renameField.get()?.status, "editing", "nothing in flight");
  submitRename();
  error(`tab:${S}/w1:t2`, "failed");
  error(`tab:other/${T}`, "failed");
  error(`tree:${S}`, "failed");
  assert.equal(renameField.get()?.status, "saving");
  assert.equal(lastError.get()?.ref, `tree:${S}`, "a tree: ref still reaches the page error path");
  error("tab", "bad_request");
  assert.equal(renameField.get()?.status, "failed");
});

test("`down` while saving -> unconfirmed (the field stays open); with nothing in flight it changes nothing", () => {
  edit("deploy");
  setConnection("up");
  setConnection("down");
  assert.equal(renameField.get()?.status, "editing");
  setConnection("up");
  submitRename();
  setConnection("down");
  assert.deepEqual([renameField.get()?.status, renameField.get()?.reason], ["unconfirmed", UNCONFIRMED_RENAME]);
  assert.equal(renameField.get()?.draft, "deploy");
});

test("the 12 s timer -> unconfirmed, not at 11 999 ms", () => {
  edit("deploy");
  submitRename();
  mock.timers.tick(RENAME_TIMEOUT_MS - 1);
  assert.equal(renameField.get()?.status, "saving");
  mock.timers.tick(1);
  assert.equal(renameField.get()?.status, "unconfirmed");
});

test("a late result after unconfirmed closes the field; a late error is ignored", () => {
  edit("deploy");
  submitRename();
  mock.timers.tick(RENAME_TIMEOUT_MS);
  error(REF, "failed");
  assert.equal(renameField.get()?.status, "unconfirmed");
  result();
  assert.equal(renameField.get(), undefined);
});

test("Save works again after failed and after unconfirmed", () => {
  edit("deploy");
  submitRename();
  error(REF, "limit");
  submitRename();
  assert.equal(renames().length, 2);
  mock.timers.tick(RENAME_TIMEOUT_MS);
  assert.equal(renameField.get()?.status, "unconfirmed");
  submitRename();
  assert.equal(renames().length, 3);
  assert.equal(renameField.get()?.status, "saving");
});

test("a tree push with a new label and new statuses for the tab leaves the draft untouched", () => {
  edit("my own text");
  setTree(tree({ tabs: [{ id: T, label: "renamed elsewhere" }, { id: "w1:t2", label: "docs" }] }));
  assert.deepEqual([renameField.get()?.draft, renameField.get()?.seed], ["my own text", "build"]);
  setTree(tree());
  assert.equal(renameField.get()?.draft, "my own text");
});

test("the tab removed from the tree closes the field with the notice; an instance change too; an absent or unverified tree says nothing", () => {
  edit("deploy");
  setTree(tree({ tabs: [{ id: "w1:t2", label: "docs" }] }));
  assert.equal(renameField.get(), undefined);
  assert.equal(renameNotice.get(), TAB_CHANGED);

  setTree(tree());
  edit("deploy");
  setTree(tree({ instance: "i2" }));
  assert.equal(renameField.get(), undefined);
  assert.equal(renameNotice.get(), TAB_CHANGED);

  setTree(tree({ instance: "i2" }));
  edit("deploy");
  setTree(tree({ instance: "" }));
  assert.equal(renameField.get()?.draft, "deploy", "an unverified tree says nothing");
  applyServerMsg({ t: "tree", tree: tree({ session: "other" }) });
  assert.equal(renameField.get()?.draft, "deploy", "another session's tree is not ours");
});

test("the notice goes away by itself", () => {
  edit("deploy");
  setTree(tree({ tabs: [] }));
  assert.equal(renameNotice.get(), TAB_CHANGED);
  mock.timers.tick(7000);
  assert.equal(renameNotice.get(), undefined);
});

test("closeRenameUnlessRoute closes for another tab and keeps for the same", () => {
  edit("deploy");
  closeRenameUnlessRoute(S, T);
  assert.equal(renameField.get()?.draft, "deploy");
  closeRenameUnlessRoute(S, "w1:t2");
  assert.equal(renameField.get(), undefined);
  edit("deploy");
  closeRenameUnlessRoute(undefined, undefined);
  assert.equal(renameField.get(), undefined);
});

test("cancel closes; resetOnLogout clears field, notice and timer", () => {
  edit("deploy");
  cancelRename();
  assert.equal(renameField.get(), undefined);
  edit("deploy");
  submitRename();
  setTree(tree({ tabs: [] }));
  resetOnLogout();
  assert.equal(renameField.get(), undefined);
  assert.equal(renameNotice.get(), undefined);
  mock.timers.tick(RENAME_TIMEOUT_MS * 2);
  assert.equal(renameField.get(), undefined);
});

test("typing after a failure or an unconfirmed send goes back to editing without the old reason", () => {
  edit("deploy");
  submitRename();
  error(REF, "exists");
  setRenameDraft("deploy2");
  assert.deepEqual([renameField.get()?.status, renameField.get()?.reason], ["editing", undefined]);
});

test("renameView: Save is disabled for empty, over-long and ill-formed drafts; the counter is in code points", () => {
  assert.deepEqual(renameView("build"), { saveDisabled: false, count: "5 / 40" });
  assert.equal(renameView("").saveDisabled, true);
  assert.equal(renameView("  ").saveDisabled, true);
  assert.match(renameView("x".repeat(41)).problem ?? "", /40/);
  assert.equal(renameView("x".repeat(41)).count, "41 / 40");
  assert.equal(renameView("a\ud800").saveDisabled, true);
  assert.equal(renameView("😀".repeat(40)).saveDisabled, false, "40 emoji are 40 code points");
  assert.equal(renameView("😀".repeat(40)).count, "40 / 40");
});

test("no localStorage and no cookie access", () => {
  let touched = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { touched++; return undefined; } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { get cookie() { touched++; return ""; }, set cookie(_v: string) { touched++; } } });
  try {
    edit("deploy");
    submitRename();
    result();
    openRename(S, T);
    cancelRename();
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "document");
  }
  assert.equal(touched, 0);
});
