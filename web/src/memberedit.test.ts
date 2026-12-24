// [lc94-p10b] Editing, duplicating and the one-off team operations, over the real store and the server's own message parser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { membersStateOf } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import { parseClientMsg } from "../../src/shared/protocol.ts";
import { adding, closeAdd, discardAdd, editFields, openAdd, trySubmit, usedFaces } from "./memberadd.ts";
import { activate, closeEdit, discardEdit, dismissOp, editEdit, editing, openDuplicate, openEdit, orderFailed, patchOf, restart, retryMemberText, saveModel, sendOrder, teamOp, trySaveEdit, editProblems } from "./memberedit.ts";
import { members, resetMembers } from "./members.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: Record<string, any>[] = [];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  discardAdd();
  discardEdit();
  dismissOp();
  orderFailed.set(undefined);
  resetMembers();
  lastError.set(undefined);
  setConnection("up");
  setTransport({ send: (m) => { sent.push(m as never); return true; } });
});
const msg = (m: object) => applyServerMsg(m as never);
const list = { providers: [{ p: "anthropic", name: "Anthropic", n: 2 }], models: [{ p: "anthropic", id: "m", name: "M" }, { p: "anthropic", id: "n", name: "N" }] };
const member = (key: string, name: string, over: Record<string, unknown> = {}) => ({ key, name, avatar: "kit", role: "Backend developer", access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1, pane: "w1:p2", ...over });
function team(rev: number, members: Record<string, unknown>[] = [member("backend", "Kit")], manageable: true | string = true) {
  const r = parseRecord({ v: 1, session: "shop", dir: "/x", prefix: "shop", rev, order: members.map((m) => m.key), sort: "manual", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false }, members, former: [], history: [] })!;
  assert.ok(r, "a valid record");
  msg(membersStateOf(r, manageable as true));
}
const state = () => members.get().get("shop");
const e = () => editing.get()!;
const textReply = (key: string, text: string) => msg({ t: "member.text", session: "shop", key, ok: true, text });
const lastOf = (t: string) => sent.filter((m) => m.t === t).at(-1)!;
const opened = () => { team(3); openEdit("shop", "backend", state()); textReply("backend", "Build the API."); };
const save = () => trySaveEdit("inst-1", state(), list);

test("openEdit: prefilled from the record; the instructions are asked for and fill in when they arrive; nothing is changed yet", () => {
  team(3);
  assert.equal(openEdit("shop", "backend", state()), true);
  assert.deepEqual(lastOf("member.text"), { t: "member.text", session: "shop", key: "backend" });
  assert.equal(e().text, "loading");
  assert.equal(save(), "text", "not before the instructions are here");
  textReply("backend", "Build the API.");
  assert.deepEqual(e().fields, { name: "Kit", avatar: "kit", role: "Backend developer", description: "", model: "anthropic/m", text: "Build the API." });
  assert.equal(e().text, "ok");
  assert.deepEqual(patchOf(e()), {});
  assert.equal(closeEdit(), "closed");
  assert.equal(editing.get(), undefined);
  assert.equal(openEdit("shop", "nobody", state()), false, "no record entry, no editor");
});

test("save: only what changed, with the record rev; the server's parser accepts it; 'saved' says what was in it", () => {
  opened();
  editEdit({ name: " Kim ", text: "Build the API well." });
  assert.equal(closeEdit(), "ask");
  assert.equal(save(), undefined);
  const m = lastOf("member.edit");
  assert.deepEqual(m, { t: "member.edit", session: "shop", instance: "inst-1", op: m.op, key: "backend", rev: 3, patch: { name: "Kim", text: "Build the API well." } });
  assert.ok(parseClientMsg(JSON.stringify(m)));
  assert.equal(e().phase, "sending");
  editEdit({ name: "Other" });
  assert.equal(e().fields.name, " Kim ", "no edits while it runs");
  msg({ t: "member.result", op: m.op, ok: true, key: "backend" });
  assert.equal(e().phase, "saved");
  assert.deepEqual(e().applied, m.patch);
  assert.equal(closeEdit(), "closed");
});

test("save with nothing changed sends nothing and closes; only changed fields are checked", () => {
  team(3, [member("backend", "Kit", { model: "anthropic/gone" })]);
  openEdit("shop", "backend", state());
  msg({ t: "member.text", session: "shop", key: "backend", ok: false, code: "gone" });
  assert.equal(e().text, "failed");
  editEdit({ avatar: "rose" });
  assert.deepEqual(editProblems(e(), state(), list), {}, "an old model and unread instructions do not block an avatar change");
  assert.equal(save(), undefined);
  assert.deepEqual(lastOf("member.edit").patch, { avatar: "rose" });
  discardEdit();
  openEdit("shop", "backend", state());
  sent = [];
  assert.equal(save(), "text", "still loading");
  textReply("backend", "x");
  assert.equal(save(), undefined);
  assert.equal(sent.length, 0);
  assert.equal(editing.get(), undefined);
});

test("problems at the changed fields: a taken name, empty instructions, an unknown model", () => {
  team(3, [member("backend", "Kit"), member("reviewer", "Remy")]);
  openEdit("shop", "backend", state());
  textReply("backend", "Build.");
  editEdit({ name: "remy", text: "", model: "anthropic/gone" });
  assert.equal(save(), "name");
  assert.match(editProblems(e(), state(), list).name!, /already on the team/);
  assert.ok(editProblems(e(), state(), list).text);
  assert.ok(editProblems(e(), state(), list).model);
  editEdit({ name: "kit" });
  assert.equal(editProblems(e(), state(), list).name, undefined, "the own name in another case is no clash");
});

test("the text can be read again after a failure", () => {
  team(3);
  openEdit("shop", "backend", state());
  msg({ t: "member.text", session: "shop", key: "backend", ok: false, code: "failed" });
  sent = [];
  retryMemberText();
  assert.equal(sent.length, 1);
  assert.equal(e().text, "loading");
  textReply("backend", "Now.");
  assert.equal(e().fields.text, "Now.");
});

test("a refused read of the text (too many) is asked once more, never a banner", async () => {
  team(3);
  openEdit("shop", "backend", state());
  sent = [];
  msg({ t: "error", code: "limit", ref: "member.text" });
  assert.equal(lastError.get(), undefined);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(sent.filter((m) => m.t === "member.text").length, 1);
  msg({ t: "error", code: "limit", ref: "member.text" });
  assert.equal(e().text, "failed");
});

test("changed: when the edited fields are as they were, it is sent again with the new rev by itself (rev also rises for pane updates)", () => {
  opened();
  editEdit({ role: "API developer" });
  team(4, [member("backend", "Kit", { pane: "w1:p9" })]);
  save();
  assert.equal(lastOf("member.edit").rev, 4, "nothing of mine changed: the newest rev");
  const first = lastOf("member.edit");
  team(5, [member("backend", "Kit", { avatar: "rose" })]);
  msg({ t: "member.result", op: first.op, ok: false, code: "changed" });
  const again = lastOf("member.edit");
  assert.notEqual(again.op, first.op);
  assert.equal(again.rev, 5);
  assert.deepEqual(again.patch, { role: "API developer" });
  assert.equal(e().phase, "sending");
  assert.equal(e().fields.avatar, "rose", "an untouched field follows");
  // the newer record arrives after the refusal
  msg({ t: "member.result", op: again.op, ok: false, code: "changed" });
  assert.equal(e().phase, "sending", "waits for the record");
  team(6, [member("backend", "Kit", { avatar: "rose" })]);
  assert.equal(lastOf("member.edit").rev, 6);
});

test("changed: an edited field was changed somewhere else: the form is kept, said, and the next press saves it", () => {
  opened();
  editEdit({ role: "API developer", text: "Mine." });
  team(5, [member("backend", "Kim", { promptRev: 2 })]);
  save();
  const m = lastOf("member.edit");
  assert.equal(m.rev, 3, "a conflict: the server has to refuse");
  sent = [];
  msg({ t: "member.result", op: m.op, ok: false, code: "changed" });
  assert.equal(e().phase, "refused");
  assert.equal(e().code, "changed");
  assert.equal(sent.filter((x) => x.t === "member.edit").length, 0, "not by itself");
  assert.equal(e().fields.name, "Kim", "an untouched field follows");
  assert.equal(e().fields.role, "API developer");
  assert.equal(e().fields.text, "Mine.", "typed instructions stay");
  textReply("backend", "Theirs.");
  assert.equal(e().fields.text, "Mine.");
  assert.equal(e().base.text, "Theirs.");
  save();
  assert.equal(lastOf("member.edit").rev, 5);
  assert.deepEqual(lastOf("member.edit").patch, { role: "API developer", text: "Mine." });
});

test("a lead model change that failed after the name was saved says so and keeps only the model pending", () => {
  team(3);
  openEdit("shop", "lead", state(), "anthropic/m");
  editEdit({ name: "Mara", model: "anthropic/n" });
  save();
  const m = lastOf("member.edit");
  const r = parseRecord({ v: 1, session: "shop", dir: "/x", prefix: "shop", rev: 4, order: ["backend"], sort: "manual", lead: { name: "Mara", avatar: "milo", pane: "w1:p1", rules: false }, members: [member("backend", "Kit")], former: [], history: [] })!;
  msg(membersStateOf(r, true));
  msg({ t: "member.result", op: m.op, ok: false, code: "failed", key: "lead" });
  assert.equal(e().partly, true);
  assert.deepEqual(patchOf(e()), { model: "anthropic/n" });
});

test("a member the team script does not manage: name, avatar, role and description only", () => {
  team(3, [member("backend", "Kit", { foreign: true })]);
  openEdit("shop", "backend", state());
  assert.equal(e().foreign, true);
  assert.equal(e().text, "none");
  assert.equal(sent.filter((m) => m.t === "member.text").length, 0);
  editEdit({ role: "Helper", model: "anthropic/n", text: "No." });
  save();
  assert.deepEqual(lastOf("member.edit").patch, { role: "Helper" });
});

test("no answer: the unchanged request keeps its op; errors with a ref or a bare one are the editor's, not the banner's", () => {
  opened();
  editEdit({ name: "Kim" });
  save();
  const op = lastOf("member.edit").op;
  setConnection("down");
  assert.equal(e().phase, "lost");
  setConnection("up");
  save();
  assert.equal(lastOf("member.edit").op, op);
  msg({ t: "error", code: "limit", ref: "member.edit" });
  assert.equal(e().phase, "refused");
  assert.equal(e().code, "rate");
  save();
  assert.notEqual(lastOf("member.edit").op, op);
  msg({ t: "error", code: "bad_request" });
  assert.equal(e().phase, "refused");
  assert.equal(lastError.get(), undefined);
});

test("the lead: name, avatar and model only; no instructions are asked for; the model starts as the running one", () => {
  team(3);
  sent = [];
  assert.equal(openEdit("shop", "lead", state(), "anthropic/m"), true);
  assert.equal(sent.length, 0);
  assert.equal(e().lead, true);
  assert.equal(e().text, "none");
  assert.equal(e().fields.name, "Milo");
  assert.equal(save(), undefined);
  assert.equal(sent.length, 0, "nothing changed");
  openEdit("shop", "lead", state(), "anthropic/m");
  editEdit({ model: "anthropic/n", role: "Boss" });
  save();
  assert.deepEqual(lastOf("member.edit").patch, { model: "anthropic/n" });
  assert.equal(lastOf("member.edit").key, "lead");
});

test("duplicate: Add, prefilled with the configuration only; a free name, an unused face; the instructions are the member's own", () => {
  team(3, [member("backend", "Kit", { description: "Server code", access: "read", thinking: "high", template: "backend" })]);
  openDuplicate("shop", state()!.members[0]!, usedFaces(state()));
  const a = adding.get()!;
  assert.equal(a.fields.name, "Kit 2");
  assert.notEqual(a.fields.avatar, "kit");
  assert.equal(a.fields.role, "Backend developer");
  assert.equal(a.fields.description, "Server code");
  assert.equal(a.fields.model, "anthropic/m");
  assert.equal(a.copy!.loading, true);
  assert.equal(trySubmit("inst-1", state(), list), "text", "not before the instructions are here");
  textReply("backend", "Build the API.");
  assert.equal(adding.get()!.fields.text, "Build the API.");
  assert.equal(closeAdd(), "closed", "an untouched copy closes without a question");
  openDuplicate("shop", state()!.members[0]!, usedFaces(state()));
  textReply("backend", "Build the API.");
  sent = [];
  assert.equal(trySubmit("inst-1", state(), list), undefined);
  const m = lastOf("member.add");
  assert.deepEqual({ copyOf: m.form.copyOf, access: m.form.access, thinking: m.form.thinking, template: m.form.template }, { copyOf: "backend", access: "read", thinking: "high", template: undefined });
  assert.equal(m.form.name, "Kit 2");
});

test("duplicate: a started form is not thrown away for it", () => {
  team(3);
  openAdd("shop", []);
  editFields({ name: "Half done" });
  sent = [];
  openDuplicate("shop", state()!.members[0]!, usedFaces(state()));
  assert.equal(adding.get()!.fields.name, "Half done");
  assert.equal(adding.get()!.kept, true);
  assert.equal(sent.length, 0);
});

test("activate and restart: one op, its answer, and the words for who waits", () => {
  team(3);
  activate("shop", "inst-1");
  const a = lastOf("member.activate");
  assert.ok(parseClientMsg(JSON.stringify(a)));
  assert.equal(teamOp.get()!.phase, "sending");
  msg({ t: "member.result", op: a.op, ok: true, activated: ["lead"], waiting: ["backend"] });
  assert.equal(teamOp.get()!.phase, "done");
  assert.deepEqual(teamOp.get()!.waiting, ["backend"]);
  restart("shop", "inst-1", "backend");
  const r = lastOf("member.restart");
  assert.ok(parseClientMsg(JSON.stringify(r)));
  msg({ t: "member.result", op: r.op, ok: false, code: "working", key: "backend" });
  assert.equal(teamOp.get()!.phase, "refused");
  assert.equal(teamOp.get()!.code, "working");
  restart("shop", "inst-1", "backend");
  setConnection("down");
  assert.equal(teamOp.get()!.phase, "lost");
  dismissOp();
  assert.equal(teamOp.get(), undefined);
});

test("keep the running model: a member.edit of the model alone", () => {
  team(3);
  saveModel("shop", "inst-1", "backend", 3, "anthropic/n");
  const m = lastOf("member.edit");
  assert.deepEqual(m.patch, { model: "anthropic/n" });
  assert.ok(parseClientMsg(JSON.stringify(m)));
  msg({ t: "member.result", op: m.op, ok: true, key: "backend" });
  assert.equal(teamOp.get()!.phase, "done");
  assert.equal(teamOp.get()!.kind, "model");
});

test("order: the sent message parses; a refusal is noted and the team read again, never the banner", () => {
  team(3, [member("backend", "Kit"), member("reviewer", "Remy")]);
  assert.equal(sendOrder("shop", 3, "name", ["reviewer", "backend"]), true);
  assert.ok(parseClientMsg(JSON.stringify(lastOf("team.order"))));
  sent = [];
  msg({ t: "error", code: "failed", ref: "team.order" });
  assert.equal(orderFailed.get(), "shop");
  assert.equal(lastError.get(), undefined);
  assert.equal(sent.filter((m) => m.t === "members.get").length, 1);
  sendOrder("shop", 3, "name", ["reviewer", "backend"]);
  assert.equal(orderFailed.get(), undefined);
});
