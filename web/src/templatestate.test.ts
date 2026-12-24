// [lc94-p11b] Role templates as the web holds them, over the real store and the server's own parsers.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg } from "../../src/shared/protocol.ts";
import { TEMPLATE_BUILTIN_WHYS, TEMPLATE_CODES } from "../../src/shared/templates.ts";
import { BUILTINS_WHY_TEXT, deleteTemplate, onTemplates, requestTemplates, saveTemplate, TEMPLATE_CODE_TEXT, templates, templatesUnsupported, wantText, type TemplateEvent } from "./templatestate.ts";
import { requestMembers } from "./members.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: Record<string, any>[] = [];
let seen: TemplateEvent[] = [];
onTemplates((e) => seen.push(e));
const msg = (m: object) => applyServerMsg(m as never);
const state = { t: "templates.state", builtins: [{ id: "frontend", base: "frontend", role: "Frontend developer", name: "Ada", avatar: "ada", description: "Builds the interface", access: "write" }], personal: [] };
beforeEach(() => {
  resetOnLogout();
  sent = []; seen = [];
  setConnection("up");
  setTransport({ send: (m) => { sent.push(m as never); return true; } });
});

test("templates.get and template.text are what the server's parser accepts; a state the parser refuses keeps the last one", () => {
  requestTemplates();
  wantText("frontend");
  for (const m of sent) assert.ok(parseClientMsg(JSON.stringify(m)), m.t);
  assert.deepEqual(sent, [{ t: "templates.get" }, { t: "template.text", id: "frontend" }]);
  msg(state);
  assert.equal(templates.get()!.builtins[0]!.role, "Frontend developer");
  msg({ ...state, builtins: [{ ...state.builtins[0], text: "smuggled" }] });
  assert.equal(templates.get()!.builtins[0]!.description, "Builds the interface");
});

test("a text answer reaches the listeners; an unanswered one is asked again with the next templates.get (reconnect)", () => {
  wantText("frontend");
  setConnection("down");
  setConnection("up");
  requestTemplates();
  assert.deepEqual(sent.slice(1).map((m) => m.t), ["templates.get", "template.text"]);
  msg({ t: "template.text", id: "frontend", ok: true, text: "Do it." });
  assert.deepEqual(seen.at(-1), { kind: "text", id: "frontend", text: "Do it." });
  msg({ t: "template.text", id: "frontend", ok: false, code: "gone" });
  assert.deepEqual(seen.at(-1), { kind: "text", id: "frontend", code: "gone" });
  sent = [];
  requestTemplates();
  assert.deepEqual(sent.map((m) => m.t), ["templates.get"], "answered ones are not asked again");
});

test("a refused ask (limit) never reaches lastError: members.get, templates.get and template.text are asked once more after 1 s", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [ref, ask] of [["members.get", () => requestMembers("shop")], ["templates.get", () => requestTemplates()], ["template.text", () => wantText("frontend")]] as const) {
    sent = [];
    ask();
    msg({ t: "error", code: "limit", ref });
    msg({ t: "error", code: "limit", ref });
    assert.equal(sent.length, 1, ref);
    t.mock.timers.tick(1000);
    assert.deepEqual(sent.map((m) => m.t), [ref, ref]);
    msg({ t: "error", code: "limit", ref });
    t.mock.timers.tick(5000);
    assert.equal(sent.length, 2, `${ref}: only once`);
    assert.equal(lastError.get(), undefined, ref);
  }
  assert.deepEqual(seen.at(-1), { kind: "text", id: "frontend", code: "failed" }, "a text given up on can be asked for again");
});

test("only the newest two wanted texts are asked again after the limit", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const id of ["a", "b", "c", "a"]) wantText(id);
  msg({ t: "error", code: "limit", ref: "template.text" });
  sent = [];
  t.mock.timers.tick(1000);
  assert.deepEqual(sent.map((m) => m.id), ["c", "a"]);
});

test("save and delete: results, the limit and a lost connection come as events; a bare bad_request from an old server marks templates unsupported", () => {
  const template = { name: "Pixel", avatar: "ada" as const, role: "Designer", text: "Do it.", model: "anthropic/m", thinking: "medium" as const, access: "write" as const };
  assert.equal(saveTemplate("0123456789abcdef", template), true);
  assert.equal(deleteTemplate("mine", 2), true);
  for (const m of sent) assert.ok(parseClientMsg(JSON.stringify(m)), m.t);
  msg({ t: "template.result", op: "0123456789abcdef", ok: true, id: "mine", rev: 1 });
  assert.deepEqual(seen.at(-1), { kind: "result", op: "0123456789abcdef", ok: true, id: "mine" });
  msg({ t: "template.result", id: "mine", ok: false, code: "changed" });
  assert.deepEqual(seen.at(-1), { kind: "result", ok: false, id: "mine", code: "changed" });
  msg({ t: "error", code: "limit", ref: "template.save" });
  assert.deepEqual(seen.at(-1), { kind: "failed", of: "save", why: "limit" });
  msg({ t: "error", code: "limit", ref: "template.delete" });
  assert.deepEqual(seen.at(-1), { kind: "failed", of: "delete", why: "limit" });
  saveTemplate("0123456789abcdef", template);
  setConnection("down");
  assert.deepEqual(seen.at(-1), { kind: "failed", of: "all", why: "lost" });
  setConnection("up");
  requestTemplates();
  msg({ t: "error", code: "bad_request" });
  assert.equal(templatesUnsupported.get(), true);
  assert.equal(lastError.get(), undefined);
  msg(state);
  assert.equal(templatesUnsupported.get(), false);
});

test("every code and reason has its own sentence", () => {
  for (const c of TEMPLATE_CODES) assert.ok(TEMPLATE_CODE_TEXT[c], c);
  assert.ok(TEMPLATE_CODE_TEXT.limit && TEMPLATE_CODE_TEXT.lost);
  for (const w of TEMPLATE_BUILTIN_WHYS) assert.ok(BUILTINS_WHY_TEXT[w], w);
});
