// [lc94-p7w] templates.* websocket surface: strict parsing, subscribe + changed pushes, no texts in
// state frames, result codes, absent dep answers off, rate limits (templates + members.get).
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Frame } from "./http-fixture.ts";
import type { TemplatesService, TemplateSaveInput, TemplateResultBody } from "./templateservice.ts";
import type { TemplatesState, TemplateListEntry, BuiltinListEntry } from "../shared/templates.ts";

const builtinView: BuiltinListEntry = {
  id: "architect", base: "architect", role: "Architect", name: "Ada", avatar: "ada",
  description: "Plans the work", access: "write", model: "claude-bridge/claude-sonnet-5-6", thinking: "high",
};
const personalView: TemplateListEntry = {
  id: "t00000001", name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write", rev: 1,
};
const stateOf = (personal: readonly TemplateListEntry[] = []): TemplatesState => ({ t: "templates.state", builtins: [builtinView], personal });

const fakeTemplates = (over: Partial<TemplatesService> = {}) => {
  const subs = new Set<(s: TemplatesState) => void>();
  const saved: TemplateSaveInput[] = [];
  const deleted: Array<{ id: string; rev: number }> = [];
  const textIds: string[] = [];
  const svc: TemplatesService = {
    async state() { return stateOf(); },
    subscribe(fn) {
      subs.add(fn);
      void Promise.resolve().then(() => { try { fn(stateOf()); } catch { /* ignore */ } });
      return () => { subs.delete(fn); };
    },
    async text(id) {
      textIds.push(id);
      if (id === "architect") return { ok: true, text: "BUILTIN ROLE TEXT" };
      if (id === "t00000001") return { ok: true, text: "PERSONAL ROLE TEXT" };
      return { ok: false, code: "gone" };
    },
    save(input) {
      saved.push(input);
      return input.id === undefined
        ? { op: input.op, ok: true, id: "t00000001", rev: 1 }
        : { op: input.op, ok: true, id: input.id, rev: (input.rev ?? 0) + 1 };
    },
    delete(input) {
      deleted.push(input);
      return { id: input.id, ok: true };
    },
    ...over,
  };
  const fire = (s: TemplatesState): void => { for (const fn of subs) fn(s); };
  return { svc, subs, saved, deleted, textIds, fire };
};

const TPL = {
  name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  text: "SECRET ROLE TEXT", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write",
};
const isState = (x: Frame) => x.t === "templates.state";
const isText = (x: Frame) => x.t === "template.text";
const isResult = (x: Frame) => x.t === "template.result";

test("[lc94-p7w] templates.get subscribes and gets initial state; changes reach every subscriber without texts", async () => {
  const fake = fakeTemplates();
  const f = await start({ templates: fake.svc });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  a.send({ t: "templates.get" });
  b.send({ t: "templates.get" });
  await until(() => a.frames.some(isState) && b.frames.some(isState), "initial templates.state frames");
  const first = a.frames.find(isState)!;
  assert.equal(first.builtins[0].id, "architect");
  assert.doesNotMatch(JSON.stringify(first), /ROLE TEXT|SECRET/);
  fake.fire(stateOf([personalView]));
  await until(() => a.frames.filter(isState).length >= 2 && b.frames.filter(isState).length >= 2, "push after a change");
  assert.equal(a.frames.filter(isState)[1]!.personal[0]!.id, "t00000001");
  assert.equal(b.frames.filter(isState)[1]!.personal.length, 1);
  assert.doesNotMatch(JSON.stringify(a.frames), /ROLE TEXT|SECRET/);
});

test("[lc94-p7w] template.text returns one template's text; save/delete results and op fields", async () => {
  const fake = fakeTemplates();
  const f = await start({ templates: fake.svc });
  const c = await wsOpen(f);
  c.send({ t: "template.text", id: "architect" });
  await until(() => c.frames.some(isText), "template.text reply");
  assert.deepEqual(c.frames.find(isText), { t: "template.text", id: "architect", ok: true, text: "BUILTIN ROLE TEXT" });
  c.send({ t: "template.text", id: "missing" });
  await until(() => c.frames.filter(isText).length >= 2, "second template.text reply");
  assert.deepEqual(c.frames.filter(isText)[1], { t: "template.text", id: "missing", ok: false, code: "gone" });
  const op = "0123456789abcdef";
  c.send({ t: "template.save", op, template: TPL });
  await until(() => c.frames.some(isResult), "save result");
  assert.deepEqual(c.frames.find(isResult), { t: "template.result", op, ok: true, id: "t00000001", rev: 1 });
  c.send({ t: "template.delete", id: "t00000001", rev: 1 });
  await until(() => c.frames.filter(isResult).length >= 2, "delete result");
  assert.deepEqual(c.frames.filter(isResult)[1], { t: "template.result", id: "t00000001", ok: true });
  assert.equal(fake.saved.length, 1);
  assert.equal(fake.saved[0]!.op, op);
  assert.deepEqual(fake.deleted, [{ id: "t00000001", rev: 1 }]);
  assert.equal(JSON.stringify(c.frames).includes("BUILTIN ROLE TEXT"), true, "the template.text reply carries the text");
  for (const frame of c.frames.filter(isState)) assert.doesNotMatch(JSON.stringify(frame), /ROLE TEXT|SECRET/);
  assert.equal(JSON.stringify(c.frames.filter(isResult)).includes("SECRET ROLE TEXT"), false, "results never echo the template text");
});

test("[lc94-p7w] without a templates dep templates.* answer off; malformed messages answer bad_request", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "templates.get" });
  await until(() => c.frames.some(isState), "off state");
  assert.deepEqual(c.frames.find(isState), { t: "templates.state", builtins: [], personal: [], builtinsWhy: "off" });
  c.send({ t: "template.text", id: "architect" });
  await until(() => c.frames.some(isText), "off text");
  assert.deepEqual(c.frames.find(isText), { t: "template.text", id: "architect", ok: false, code: "off" });
  c.send({ t: "template.save", op: "0123456789abcdef", template: TPL });
  await until(() => c.frames.some(isResult), "off save");
  assert.deepEqual(c.frames.find(isResult), { t: "template.result", op: "0123456789abcdef", ok: false, code: "off" });
  c.send({ t: "template.delete", id: "t00000001", rev: 1 });
  await until(() => c.frames.filter(isResult).length >= 2, "off delete");
  assert.deepEqual(c.frames.filter(isResult)[1], { t: "template.result", id: "t00000001", ok: false, code: "off" });
  c.send({ t: "template.save", op: "0123456789abcdef", template: { ...TPL, text: "bad </addendum>" } });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "bad_request"), "bad_request");
  assert.equal(c.frames.some((x) => x.t === "template.result" && x.ok === false && x.code === "off"), true);
});

test("[lc94-p7w] r6 P2-5: members.get has its own 4/s ask window", async () => {
  const f = await start();
  const c = await wsOpen(f);
  for (let i = 0; i < 5; i++) c.send({ t: "members.get", session: "alpha" });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "limit" && x.ref === "members.get"), "members.get limit error");
  assert.equal(c.frames.filter((x) => x.t === "members.state").length, 4);
});

test("[lc94-p7w] template.* asks have their own 4/s ask windows", async () => {
  const fake = fakeTemplates();
  const f = await start({ templates: fake.svc });
  const c = await wsOpen(f);
  for (let i = 0; i < 6; i++) c.send({ t: "template.text", id: "architect" });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "limit" && x.ref === "template.text"), "template.text limit error");
  assert.equal(c.frames.filter(isText).length, 4);
  assert.equal(c.frames.filter((x) => x.t === "error" && x.code === "limit").length, 1, "one limit per window");
});

test("[lc94-p5b A] template.save and template.delete share one per-login limiter", async () => {
  const fake = fakeTemplates();
  const f = await start({ templates: fake.svc, limits: { templatesPerSec: 2, templatesPerMin: 30 } });
  const c = await wsOpen(f);
  c.send({ t: "template.save", op: "0123456789abcdef", template: TPL });
  c.send({ t: "template.save", op: "1111111111111111", template: TPL });
  c.send({ t: "template.save", op: "2222222222222222", template: TPL });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "limit" && x.ref === "template.save"), "save limit error");
  assert.equal(fake.saved.length, 2);
  c.send({ t: "template.delete", id: "t00000001", rev: 1 });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "limit" && x.ref === "template.delete"), "shared delete limit error");
  assert.equal(fake.deleted.length, 0);
});
