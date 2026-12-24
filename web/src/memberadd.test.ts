// [lc94-p11a] "Add team member": the state behind MemberDialog.tsx, over the real store and the server's own message parser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MEMBER_CODES, membersStateOf } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import { MEMBER_OP_RE, parseClientMsg, type SessionTree } from "../../src/shared/protocol.ts";
import { adding, addShown, answerReplace, assignText, checkAdd, chooseTemplate, customized, restoreText, retryText, saveAgain, setSave, closeAdd, CODE_TEXT, discardAdd, editFields, formOf, freeName, refusalText, trySubmit, isDirty, leadPaneFor, openAdd, problemsOf, submitAdd, usedFaces } from "./memberadd.ts";
import { members, memberOf, membersUnsupported, requestMembers, resetMembers } from "./members.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: Record<string, any>[] = [];
beforeEach(() => {
  resetOnLogout(); // no templates.state of an earlier test
  sent = [];
  discardAdd();
  resetMembers();
  lastError.set(undefined);
  setConnection("up");
  setTransport({ send: (m) => { sent.push(m as never); return true; } });
});
const msg = (m: object) => applyServerMsg(m as never);
const list = { providers: [{ p: "anthropic", name: "Anthropic", n: 1 }], models: [{ p: "anthropic", id: "m", name: "M" }] };
const fill = () => editFields({ name: " Pixel ", role: "Frontend developer ", model: "anthropic/m", text: "Build the screens." });
const start = () => { openAdd("shop", []); fill(); submitAdd("inst-1", formOf(adding.get()!.fields, adding.get()!.fields.model!)); return sent.at(-1)!; };

test("openAdd: a fresh form with the first unused face; not dirty until something is typed", () => {
  openAdd("shop", [{ name: "Ada", avatar: "ada" }]);
  assert.equal(addShown.get(), true);
  assert.deepEqual(adding.get()!.fields, { name: "", avatar: "coral", role: "", description: "", text: "" });
  assert.equal(isDirty(adding.get()!), false);
  editFields({ name: "x" });
  assert.equal(isDirty(adding.get()!), true);
  editFields({ name: "" });
  assert.equal(isDirty(adding.get()!), false);
});

test("the sent message is one the server's parser accepts: trimmed, an empty description left out, a new 16-hex op", () => {
  const m = start();
  assert.match(m.op, MEMBER_OP_RE);
  assert.deepEqual(m, { t: "member.add", session: "shop", instance: "inst-1", op: m.op, form: { name: "Pixel", avatar: "ada", role: "Frontend developer", model: "anthropic/m", text: "Build the screens." } });
  assert.ok(parseClientMsg(JSON.stringify(m)), "accepted by the server");
  assert.equal(adding.get()!.phase, "sending");
  editFields({ name: "Other" });
  assert.equal(adding.get()!.fields.name, " Pixel ", "no edits while it runs");
});

test("progress and result: steps of our op only; a refusal keeps the form, and Try again uses a NEW op (the server replays a finished refusal)", () => {
  const m = start();
  msg({ t: "member.progress", op: "ffffffffffffffff", step: "start", key: "x" });
  assert.equal(adding.get()!.step, undefined);
  msg({ t: "member.progress", op: m.op, step: "start", key: "frontend2" });
  assert.equal(adding.get()!.step, "start");
  msg({ t: "member.result", op: m.op, ok: false, code: "start_failed" });
  assert.equal(adding.get()!.phase, "refused");
  assert.equal(adding.get()!.code, "start_failed");
  assert.equal(adding.get()!.fields.name, " Pixel ");
  submitAdd("inst-1", sent[0]!.form);
  assert.notEqual(sent[1]!.op, m.op);
});

test("no result (connection lost, budget): the identical form retries with the SAME op, a changed one with a new op", () => {
  const m = start();
  setConnection("down");
  assert.equal(adding.get()!.phase, "lost");
  setConnection("up");
  submitAdd("inst-2", formOf(adding.get()!.fields, "anthropic/m"));
  assert.equal(sent.at(-1)!.op, m.op);
  assert.equal(sent.at(-1)!.instance, "inst-2");
  msg({ t: "error", code: "limit" });
  assert.equal(adding.get()!.phase, "lost");
  assert.equal(lastError.get(), undefined);
  editFields({ name: "Quill" });
  submitAdd("inst-2", formOf(adding.get()!.fields, "anthropic/m"));
  assert.notEqual(sent.at(-1)!.op, m.op);
});

test("not sent: the form stays as lost; a bare bad_request while it runs is a refusal and never the banner", () => {
  openAdd("shop", []); fill();
  setTransport(undefined);
  submitAdd("i", formOf(adding.get()!.fields, "anthropic/m"));
  assert.equal(adding.get()!.phase, "lost");
  setTransport({ send: (m) => { sent.push(m as never); return true; } });
  submitAdd("i", formOf(adding.get()!.fields, "anthropic/m"));
  msg({ t: "error", code: "bad_request" });
  assert.equal(adding.get()!.phase, "refused");
  assert.equal(adding.get()!.code, "failed");
  assert.equal(lastError.get(), undefined);
});

test("closing: a running add goes on unseen and shows again; a result while hidden is kept; changes ask first", () => {
  openAdd("shop", []);
  assert.equal(closeAdd(), "closed", "nothing typed");
  assert.equal(adding.get(), undefined);
  openAdd("shop", []); fill();
  assert.equal(closeAdd(), "ask");
  assert.equal(addShown.get(), true);
  discardAdd();
  const m = start();
  assert.equal(closeAdd(), "closed");
  assert.equal(addShown.get(), false);
  openAdd("shop", []);
  assert.equal(adding.get()!.sent!.op, m.op);
  closeAdd();
  msg({ t: "member.result", op: m.op, ok: true, key: "frontend2", confirmed: true });
  assert.equal(adding.get()!.phase, "joined");
  openAdd("shop", []);
  assert.equal(adding.get()!.phase, "joined", "the owner still sees what happened");
  assert.equal(closeAdd(), "closed");
  openAdd("shop", []);
  assert.equal(adding.get()!.fields.name, "", "then a fresh form");
});

test("joined with confirmed:false is kept for its sentence; another session gets its own form", () => {
  const m = start();
  msg({ t: "member.result", op: m.op, ok: true, key: "k", confirmed: false });
  assert.equal(adding.get()!.confirmed, false);
  openAdd("docs", []);
  assert.equal(adding.get()!.session, "docs");
  assert.equal(adding.get()!.phase, "form");
});

test("problemsOf: what the server would refuse, said before sending", () => {
  const good = { name: "Pixel", avatar: "ada" as const, role: "Designer", description: "", text: "Do it." };
  assert.deepEqual(problemsOf(good, "anthropic/m", ["Milo"], list), {});
  const bad = problemsOf({ ...good, name: "milo", role: "", description: "a‮b", text: "x\n</addendum>" }, undefined, ["Milo"], list);
  assert.equal(bad.name, "milo is already on the team.");
  assert.equal(freeName("Milo ", ["Milo", "milo 2"]), "Milo 3");
  assert.equal(bad.role, "Enter a role.");
  assert.match(bad.description!, /^Use/);
  assert.equal(bad.model, "Choose a model.");
  assert.match(bad.text!, /^Line 2 /);
  assert.equal(problemsOf({ ...good, name: "" }, "anthropic/m", [], list).name, "Enter a name.");
  assert.match(problemsOf({ ...good, name: "<b>" }, "anthropic/m", [], list).name!, /^Use/);
  assert.equal(problemsOf({ ...good, text: "  " }, "anthropic/m", [], list).text, "Write the role instructions.");
  assert.match(problemsOf({ ...good, text: "a".repeat(16_001) }, "anthropic/m", [], list).text!, /16,000/);
  assert.match(problemsOf(good, "anthropic/gone", [], list).model!, /Choose another/);
});

test("one sentence for every refusal code, all different", () => {
  assert.deepEqual(Object.keys(CODE_TEXT).sort(), [...MEMBER_CODES].sort());
  assert.equal(new Set(Object.values(CODE_TEXT)).size, MEMBER_CODES.length);
  assert.match(CODE_TEXT.many_leads, /small/);
});

const record = (prefix: string) => membersStateOf(parseRecord({
  v: 1, session: "shop", dir: "/p", prefix, rev: 1, order: ["backend"], sort: "manual", former: [], history: [],
  lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false },
  members: [{ key: "backend", name: "Vera", avatar: "rose", role: "Backend developer", access: "write", model: "anthropic/m", thinking: "high", prompt: { from: "own" }, promptRev: 0, pane: "w1:p2", state: "active", joinedAt: 1 }],
})!);

test("members.get is sent and members.state is taken; a prefix that differs from the session finds the same members (B28), and none is fine", () => {
  requestMembers("shop");
  assert.deepEqual(sent, [{ t: "members.get", session: "shop" }]);
  assert.ok(parseClientMsg(JSON.stringify(sent[0])));
  msg(record("sh"));
  assert.equal(memberOf("shop", "backend")!.name, "Vera");
  assert.equal(memberOf("sh", "backend")!.name, "Vera");
  assert.equal(memberOf("other", "backend"), undefined);
  const { prefix: _p, ...older } = record("sh");
  msg(older);
  assert.equal(memberOf("shop", "backend")!.name, "Vera");
  assert.deepEqual(usedFaces(members.get().get("shop")), [{ name: "Milo", avatar: "milo" }, { name: "Vera", avatar: "rose" }]);
  assert.deepEqual(usedFaces(undefined), [{ name: "Milo", avatar: "milo" }], "no record yet: the lead still has its face");
  resetOnLogout();
  assert.equal(members.get().size, 0);
});

test("an old server (bare bad_request) and the subscription limit: never the banner", () => {
  requestMembers("shop");
  msg({ t: "error", code: "bad_request" });
  assert.equal(membersUnsupported.get(), true);
  assert.equal(lastError.get(), undefined);
  msg(record("shop"));
  assert.equal(membersUnsupported.get(), false);
  msg({ t: "error", code: "limit", ref: "members:shop" });
  assert.equal(lastError.get(), undefined);
});

test("logout forgets the form", () => {
  openAdd("shop", []);
  resetOnLogout();
  assert.equal(adding.get(), undefined);
  assert.equal(addShown.get(), false);
});

test("the lead pane for the draft: <session>.lead, else the one pi pane that is no member; never a guess", () => {
  const tree = (panes: Record<string, string | undefined>): SessionTree => ({ name: "shop", instance: "i", workspaces: [], panes: Object.fromEntries(Object.entries(panes).map(([paneId, agentName]) => [paneId, { paneId, tabId: "t", workspaceId: "w", agent: "pi", ...(agentName !== undefined ? { agentName } : {}), cwd: "/p", title: "" }])) });
  const st = record("shop");
  assert.equal(leadPaneFor(tree({ "w1:p1": "lead", "w1:p2": "backend" }), "shop", st), "w1:p1");
  assert.equal(leadPaneFor(tree({ "w1:p1": "solo", "w1:p2": "backend" }), "shop", st), "w1:p1");
  assert.equal(leadPaneFor(tree({ "w1:p1": "solo", "w1:p3": "other", "w1:p2": "backend" }), "shop", st), undefined);
  assert.equal(leadPaneFor(undefined, "shop", st), undefined);
  assert.equal(assignText("Pixel", "Frontend developer"), "Give Pixel (Frontend developer) a first task.");
});

// ---- [lc94-r7fix] the review findings ----
/** The team as the server pushes it while (or after) Pixel is being added. */
const withPixel = () => {
  const st = record("shop");
  return { ...st, rev: 2, order: ["backend", "frontend2"], members: [...st.members, { ...st.members[0]!, key: "frontend2", name: "Pixel", avatar: "ada" as const, pane: undefined, state: "joining" as const }].map(({ pane, ...m }) => (pane === undefined ? m : { ...m, pane })) };
};
const team = () => members.get().get("shop");
const relink = () => { setConnection("down"); setConnection("up"); };
const verdict = () => checkAdd(adding.get()!, team(), list);

test("the team lists the new member while it is added or after a lost connection: the unchanged form is not checked again and goes out with the SAME op", () => {
  const m = start();
  msg(withPixel());
  assert.equal(team()!.members.length, 2, "the state with Pixel is taken");
  assert.deepEqual([verdict().sent, verdict().taken, verdict().problems], [true, false, {}], "a running add never turns its own name red");
  relink();
  assert.deepEqual([verdict().sent, verdict().taken, verdict().problems], [true, false, {}]);
  assert.equal(trySubmit("inst-2", team(), list), undefined);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.op, m.op);
  assert.deepEqual(sent[1]!.form, m.form);
});

test("a changed form after a lost connection is checked again: the new name is taken, another name is a new op", () => {
  const m = start();
  msg(withPixel());
  relink();
  editFields({ role: "Designer" });
  assert.deepEqual([verdict().sent, verdict().taken], [false, true]);
  assert.equal(trySubmit("inst-1", team(), list), "name", "the field to focus");
  assert.equal(sent.length, 1, "nothing sent");
  editFields({ name: "Quill" });
  assert.equal(trySubmit("inst-1", team(), list), undefined);
  assert.notEqual(sent[1]!.op, m.op);
});

test("the default model is pinned when sent, so a retry is the same request even without a model list", () => {
  openAdd("shop", []);
  editFields({ name: "Pixel", role: "Designer", text: "Do it." });
  assert.equal(trySubmit("i", undefined, { ...list, default: { p: "anthropic", id: "m" } }), undefined);
  relink();
  assert.equal(checkAdd(adding.get()!, team(), undefined).sent, true);
  assert.equal(trySubmit("i", team(), undefined), undefined);
  assert.equal(sent[1]!.op, sent[0]!.op);
  assert.equal(trySubmit("i", team(), undefined), undefined, "already on its way");
  assert.equal(sent.length, 2);
});

test("+ in another session never drops an unfinished form; an untouched one is replaced", () => {
  openAdd("shop", []); fill();
  addShown.set(false);
  openAdd("docs", []);
  assert.equal(adding.get()!.session, "shop");
  assert.equal(adding.get()!.fields.name, " Pixel ");
  discardAdd();
  openAdd("shop", []);
  openAdd("docs", []);
  assert.equal(adding.get()!.session, "docs");
});

test("after the first member.progress a bare bad_request or limit is not about the add any more", () => {
  const m = start();
  msg({ t: "member.progress", op: m.op, step: "check", key: "frontend2" });
  msg({ t: "error", code: "bad_request" });
  msg({ t: "error", code: "limit" });
  assert.equal(adding.get()!.phase, "sending");
});

test("start_failed and not_confirmed say Nothing was added only when the team no longer lists the sent name", () => {
  assert.equal(refusalText("start_failed", "Pixel", record("shop")), "The new agent could not be started. Nothing was added.");
  assert.equal(refusalText("start_failed", "pixel", withPixel()), "The new agent could not be started. pixel is still listed as joining.");
  assert.equal(refusalText("not_confirmed", "Pixel", withPixel()), "The new agent did not appear within 20 seconds. Pixel is still listed as joining.");
  assert.equal(refusalText("not_confirmed", "Pixel", undefined), "The new agent did not appear within 20 seconds.", "no team state: no claim");
  assert.equal(refusalText("cap", "Pixel", withPixel()), CODE_TEXT.cap);
});

// ---- [lc94-p11b] role templates ----
const tpl = { id: "frontend", name: "Ada", avatar: "ada" as const, role: "Frontend developer", description: "Builds the interface", model: "anthropic/m", thinking: "high" as const, access: "write" as const };
const scout = { id: "explorer", name: "Scout", avatar: "kit" as const, role: "Explorer", description: "Reads", access: "read" as const };
const arrives = (id: string, text: string) => msg({ t: "template.text", id, ok: true, text });
const f = () => adding.get()!.fields;

test("choosing a template fills the untouched fields, with a free name and face, and fetches its text; that alone is nothing to lose", () => {
  openAdd("shop", [{ name: "Ada", avatar: "ada" }]);
  chooseTemplate(tpl, [{ name: "Ada", avatar: "ada" }]);
  assert.deepEqual(sent.at(-1), { t: "template.text", id: "frontend" });
  assert.deepEqual(f(), { name: "Ada 2", avatar: "coral", role: "Frontend developer", description: "Builds the interface", model: "anthropic/m", text: "" });
  assert.equal(adding.get()!.pick!.text, undefined, "loading");
  arrives("frontend", "Build the screens.");
  assert.equal(f().text, "Build the screens.");
  assert.equal(isDirty(adding.get()!), false);
  assert.equal(customized(adding.get()!), false);
  chooseTemplate(undefined, []);
  assert.deepEqual(f(), { name: "", avatar: "coral", role: "", description: "", model: undefined, text: "" }, "custom: an empty form again");
  assert.equal(adding.get()!.pick, undefined);
});

test("another template keeps what the owner typed; changed instructions are asked about: Keep or Replace", () => {
  openAdd("shop", []);
  chooseTemplate(tpl, []);
  arrives("frontend", "Build.");
  editFields({ name: "Pixel", text: "My own words." });
  assert.equal(customized(adding.get()!), true);
  chooseTemplate(scout, []);
  assert.deepEqual([f().name, f().role, f().avatar, f().model, f().text], ["Pixel", "Explorer", "kit", undefined, "My own words."]);
  assert.equal(adding.get()!.ask, undefined);
  arrives("explorer", "Look.");
  assert.equal(adding.get()!.ask, true);
  answerReplace(false);
  assert.deepEqual([adding.get()!.ask, f().text, customized(adding.get()!)], [undefined, "My own words.", true]);
  restoreText();
  assert.equal(adding.get()!.ask, true, "restoring asks too");
  answerReplace(true);
  assert.deepEqual([f().text, customized(adding.get()!)], ["Look.", false]);
  assert.equal(f().name, "Pixel");
});

test("member.add carries the template id with its access and thinking (medium when it lists none); a late text of another choice is ignored", () => {
  openAdd("shop", []);
  chooseTemplate(tpl, []);
  chooseTemplate(scout, []);
  arrives("frontend", "Build.");
  assert.equal(f().text, "");
  assert.equal(trySubmit("i", undefined, list), "text", "not while the instructions are on their way");
  arrives("explorer", "Look.");
  assert.equal(trySubmit("i", undefined, { ...list, default: { p: "anthropic", id: "m" } }), undefined);
  const m = sent.at(-1)!;
  assert.ok(parseClientMsg(JSON.stringify(m)));
  assert.deepEqual([m.form.template, m.form.access, m.form.thinking, m.form.model], ["explorer", "read", "medium", "anthropic/m"]);
  relink();
  assert.equal(checkAdd(adding.get()!, undefined, undefined).sent, true, "the retry is the same request");
});

test("the pinned model of an unanswered or refused request is not the owner's own choice: the next template sets its model", () => {
  openAdd("shop", []);
  editFields({ name: "Pixel", role: "Designer", text: "Do it." });
  trySubmit("i", undefined, { ...list, default: { p: "anthropic", id: "m" } });
  msg({ t: "member.result", op: sent.at(-1)!.op, ok: false, code: "model" });
  assert.equal(f().model, undefined);
  chooseTemplate({ ...tpl, model: "anthropic/other" }, []);
  assert.equal(f().model, "anthropic/other");
});

test("a text that cannot be read is said and can be asked again; a personal template changed meanwhile is read again", () => {
  openAdd("shop", []);
  chooseTemplate({ ...tpl, id: "mine", rev: 1 }, []);
  msg({ t: "template.text", id: "mine", ok: false, code: "failed" });
  assert.equal(adding.get()!.pick!.failed, "failed");
  retryText();
  assert.equal(adding.get()!.pick!.failed, undefined);
  arrives("mine", "Old.");
  sent = [];
  msg({ t: "templates.state", builtins: [], personal: [{ id: "mine", name: "Ada", avatar: "ada", role: "Frontend developer", model: "anthropic/m", thinking: "high", access: "write", rev: 2 }] });
  assert.deepEqual(sent.map((m) => m.t), ["template.text"]);
  arrives("mine", "New.");
  assert.deepEqual([f().text, adding.get()!.ask], ["New.", undefined]);
});

test("a template changed elsewhere never rewrites a request whose result is unknown", () => {
  openAdd("shop", []);
  chooseTemplate({ ...tpl, id: "mine", rev: 1 }, []);
  arrives("mine", "Old.");
  editFields({ name: "Pixel" });
  trySubmit("i", undefined, list);
  relink();
  msg({ t: "templates.state", builtins: [], personal: [{ id: "mine", name: "Ada", avatar: "ada", role: "Frontend developer", model: "anthropic/m", thinking: "high", access: "write", rev: 2 }] });
  arrives("mine", "New.");
  assert.equal(f().text, "Old.");
  assert.equal(checkAdd(adding.get()!, undefined, list).sent, true);
});

test("Save as reusable template: sent only after the add succeeded; a refusal keeps the form and can be tried again", () => {
  openAdd("shop", []);
  chooseTemplate(scout, []);
  arrives("explorer", "Look.");
  editFields({ name: "Pixel", model: "anthropic/m" });
  setSave(true);
  trySubmit("i", undefined, list);
  const add = sent.at(-1)!;
  assert.equal(sent.filter((m) => m.t === "template.save").length, 0);
  msg({ t: "member.result", op: add.op, ok: true, key: "explorer2" });
  const save = sent.at(-1)!;
  assert.ok(parseClientMsg(JSON.stringify(save)));
  assert.deepEqual(save.template, { name: "Pixel", avatar: "kit", role: "Explorer", description: "Reads", text: "Look.", model: "anthropic/m", thinking: "medium", access: "read" });
  assert.equal(adding.get()!.saved!.state, "sending");
  msg({ t: "template.result", op: save.op, ok: false, code: "full" });
  assert.deepEqual([adding.get()!.phase, adding.get()!.saved!.state, adding.get()!.saved!.code, adding.get()!.fields.name], ["joined", "failed", "full", "Pixel"]);
  saveAgain();
  const again = sent.at(-1)!;
  assert.notEqual(again.op, save.op, "an answered op is spent");
  setConnection("down");
  assert.equal(adding.get()!.saved!.state, "lost");
  setConnection("up");
  saveAgain();
  assert.equal(sent.at(-1)!.op, again.op);
  msg({ t: "template.result", op: again.op, ok: true, id: "pixel", rev: 1 });
  assert.equal(adding.get()!.saved!.state, "ok");
});

test("a refused add saves no template", () => {
  openAdd("shop", []); fill(); setSave(true);
  trySubmit("i", undefined, list);
  msg({ t: "member.result", op: sent.at(-1)!.op, ok: false, code: "cap" });
  assert.equal(sent.filter((m) => m.t === "template.save").length, 0);
});

test("[lc94-r9] a chosen template that is not offered any more stops the add, and is never silently dropped", () => {
  msg({ t: "templates.state", builtins: [], personal: [{ id: "mine", name: "Ada", avatar: "ada", role: "Frontend developer", model: "anthropic/m", thinking: "high", access: "write", rev: 1 }] });
  openAdd("shop", []);
  chooseTemplate({ ...tpl, id: "mine", rev: 1 }, []);
  arrives("mine", "Mine.");
  editFields({ name: "Pixel" });
  assert.equal(checkAdd(adding.get()!, undefined, list).problems.template, undefined);
  msg({ t: "templates.state", builtins: [], personal: [] });
  assert.equal(checkAdd(adding.get()!, undefined, list).problems.template, "This template no longer exists. Choose another one or Custom worker.");
  sent = [];
  assert.equal(trySubmit("i", undefined, list), "template");
  assert.equal(sent.filter((m) => m.t === "member.add").length, 0);
  chooseTemplate(undefined, []);
  assert.equal(checkAdd(adding.get()!, undefined, list).problems.template, undefined);
});

test("p20 B4: a refused removal says what is in the way, with the name", () => {
  assert.equal(refusalText("pane_busy", "Kit", undefined), "A program is still running in Kit's terminal. End it, then remove again.");
  assert.equal(refusalText("pane_text", "Kit $&", undefined), "There is unsent text in Kit $&'s terminal. Send or clear it, then remove again.");
});
