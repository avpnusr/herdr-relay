// [lc94-p11b] "Manage templates": create, edit, duplicate, delete with a confirm.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg } from "../../src/shared/protocol.ts";
import { askDelete, cancelDraft, checkDraft, confirmDelete, discardDraft, duplicateDraft, editDraft, editDraftFields, keepDraft, manager, newDraft, openManager, templateBack, trySaveDraft } from "./templatedraft.ts";
import { applyServerMsg, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: Record<string, any>[] = [];
const msg = (m: object) => applyServerMsg(m as never);
const list = { providers: [{ p: "anthropic", name: "Anthropic", n: 1 }], models: [{ p: "anthropic", id: "m", name: "M" }], default: { p: "anthropic", id: "m" } };
const mine = { id: "mine", name: "Pixel", avatar: "kit" as const, role: "Designer", description: "Draws", model: "anthropic/m", thinking: "high" as const, access: "read" as const, rev: 3 };
const state = (personal: object[]) => ({ t: "templates.state", builtins: [], personal });
beforeEach(() => {
  resetOnLogout();
  sent = [];
  setConnection("up");
  setTransport({ send: (m) => { sent.push(m as never); return true; } });
  msg(state([mine]));
  openManager();
});
const d = () => manager.get().draft!;

test("a new template: its fields are checked; saved without id and rev, with write access and medium thinking", () => {
  newDraft();
  assert.equal(trySaveDraft(list), "name");
  editDraftFields({ name: " Quill ", role: "Writer ", text: "Write." });
  assert.equal(checkDraft(d(), list).model, "anthropic/m", "the default is shown and used");
  assert.equal(trySaveDraft(list), undefined);
  const m = sent.at(-1)!;
  assert.ok(parseClientMsg(JSON.stringify(m)));
  assert.deepEqual(m, { t: "template.save", op: m.op, template: { name: "Quill", avatar: "ada", role: "Writer", text: "Write.", model: "anthropic/m", thinking: "medium", access: "write" } });
  assert.equal(d().state, "saving");
  msg({ t: "template.result", op: m.op, ok: true, id: "quill", rev: 1 });
  assert.equal(manager.get().draft, undefined, "back to the list");
});

test("edit: the text is fetched; saved with id and rev, access and thinking kept; a refusal keeps the draft", () => {
  editDraft(mine);
  assert.deepEqual(sent.at(-1), { t: "template.text", id: "mine" });
  assert.equal(d().loading, "mine");
  msg({ t: "template.text", id: "mine", ok: true, text: "Draw it." });
  assert.equal(d().loading, undefined);
  assert.equal(d().fields.text, "Draw it.");
  editDraftFields({ text: "Draw it well." });
  trySaveDraft(list);
  const m = sent.at(-1)!;
  assert.deepEqual([m.id, m.rev, m.template.access, m.template.thinking, m.template.description], ["mine", 3, "read", "high", "Draws"]);
  msg({ t: "template.result", op: m.op, ok: false, id: "mine", code: "changed" });
  assert.deepEqual([d().state, d().code, d().fields.text], ["form", "changed", "Draw it well."]);
});

test("a lost connection keeps the draft; the unchanged one is saved again with the same op", () => {
  newDraft();
  editDraftFields({ name: "Quill", role: "Writer", text: "Write." });
  trySaveDraft(list);
  const op = sent.at(-1)!.op;
  setConnection("down");
  assert.equal(d().state, "lost");
  setConnection("up");
  trySaveDraft(list);
  assert.equal(sent.at(-1)!.op, op);
});

test("duplicate: a copy without id and rev under a free name; a built-in's copy takes the default model and medium thinking", () => {
  duplicateDraft(mine);
  msg({ t: "template.text", id: "mine", ok: true, text: "Draw it." });
  assert.deepEqual([d().id, d().rev, d().fields.name, d().access, d().thinking], [undefined, undefined, "Pixel 2", "read", "high"]);
  discardDraft();
  duplicateDraft({ id: "explorer", name: "Scout", avatar: "ada", role: "Explorer", description: "Reads", access: "read" });
  msg({ t: "template.text", id: "explorer", ok: true, text: "Look." });
  assert.deepEqual([d().fields.name, d().fields.model, d().thinking, d().fields.text], ["Scout", undefined, "medium", "Look."]);
  trySaveDraft(list);
  assert.equal(sent.at(-1)!.id, undefined);
});

test("cancel asks only when something changed; Escape steps back one level at a time", () => {
  newDraft();
  cancelDraft();
  assert.equal(manager.get().draft, undefined, "untouched: gone at once");
  newDraft();
  editDraftFields({ name: "x" });
  templateBack();
  assert.equal(manager.get().confirm?.kind, "discard");
  templateBack();
  assert.equal(manager.get().confirm, undefined);
  assert.equal(d().fields.name, "x");
  cancelDraft();
  discardDraft();
  assert.equal(manager.get().draft, undefined);
  templateBack();
  assert.equal(manager.get().open, false);
});

test("delete asks first; only the confirm sends id and rev; a refusal is kept for the list", () => {
  askDelete(mine);
  assert.equal(sent.length, 0);
  keepDraft();
  assert.equal(manager.get().confirm, undefined);
  askDelete(mine);
  confirmDelete();
  assert.deepEqual(sent.at(-1), { t: "template.delete", id: "mine", rev: 3 });
  assert.equal(manager.get().deleting, "mine");
  msg({ t: "template.result", id: "mine", ok: false, code: "changed" });
  assert.deepEqual([manager.get().deleting, manager.get().listError], [undefined, "changed"]);
  askDelete(mine);
  assert.equal(manager.get().listError, undefined);
  confirmDelete();
  msg({ t: "template.result", id: "mine", ok: true });
  assert.equal(manager.get().deleting, undefined);
});

test("[lc94-r9] Cancel and Escape while a save is on its way keep the draft until the answer", () => {
  newDraft();
  editDraftFields({ name: "Quill", role: "Writer", text: "Write." });
  trySaveDraft(list);
  const op = sent.at(-1)!.op;
  cancelDraft();
  templateBack();
  assert.equal(d().state, "saving");
  assert.equal(manager.get().confirm, undefined);
  assert.equal(manager.get().open, true);
  msg({ t: "template.result", op, ok: false, code: "full" });
  assert.equal(d().code, "full");
});
