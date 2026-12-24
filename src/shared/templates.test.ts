// [lc94-p7] Shared personal-template model: types, limits and the strict parsers for the save
// request's template object and templates.json v1. Browser-safe.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TEMPLATES_FILE_MAX_BYTES, TEMPLATES_MAX, builtinListEntry, parseTemplateInput, parseTemplatesFile, templateListEntry,
  type BuiltinEntry, type PersonalTemplate,
} from "./templates.ts";

const fields = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  text: "# Identity\nYou build the server.", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write", ...over,
});
const personal = (over: Record<string, unknown> = {}): PersonalTemplate => ({
  id: "shop-builder", name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  text: "# Identity\nYou build the server.", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write", rev: 1, ...over,
});

test("lc94-p7 templates limits", () => {
  assert.equal(TEMPLATES_MAX, 40);
  assert.equal(TEMPLATES_FILE_MAX_BYTES, 1024 * 1024);
});

test("lc94-p7 parseTemplateInput accepts the save shape, description optional, fresh copy", () => {
  const input = fields();
  const got = parseTemplateInput(input);
  assert.deepEqual(got, input);
  assert.notEqual(got, input);
  const noDesc = fields();
  delete noDesc.description;
  assert.deepEqual(parseTemplateInput(noDesc), noDesc);
  assert.equal(parseTemplateInput(fields({ description: undefined })), undefined, "an explicit undefined is not a value");
});

test("lc94-p7 parseTemplateInput refuses bad fields, unknown and missing keys", () => {
  const bad: Array<[string, unknown]> = [
    ["null", null], ["string", "x"], ["array", []],
    ["unknown key", fields({ extra: 1 })], ["missing text", (() => { const f = fields(); delete f.text; return f; })()],
    ["missing access", (() => { const f = fields(); delete f.access; return f; })()],
    ["bad name", fields({ name: "A<b" })], ["name empty", fields({ name: "" })], ["name long", fields({ name: "a".repeat(41) })],
    ["bad role", fields({ role: "" })], ["role long", fields({ role: "a".repeat(41) })],
    ["bad description", fields({ description: "x".repeat(201) })], ["description null", fields({ description: null })],
    ["bad avatar", fields({ avatar: "owner" })], ["bad avatar long", fields({ avatar: "xyz" })],
    ["bad model", fields({ model: "bad model" })], ["model empty", fields({ model: "" })],
    ["bad thinking", fields({ thinking: "huge" })], ["bad access", fields({ access: "admin" })],
    ["empty text", fields({ text: "" })], ["long text", fields({ text: "x".repeat(16001) })],
    ["text CR", fields({ text: "a\r\nb" })], ["text bidi", fields({ text: "a\u202Eb" })],
    ["text lone surrogate", fields({ text: "a\uD800b" })], ["text closing tag", fields({ text: "x\n</addendum>" })],
    ["text too many controls", fields({ text: "a\u0000b" })],
  ];
  for (const [name, v] of bad) assert.equal(parseTemplateInput(v), undefined, name);
});

test("lc94-p7 parseTemplatesFile: strict v1 file, id/rev, unique ids, max 40", () => {
  assert.deepEqual(parseTemplatesFile(JSON.stringify({ v: 1, templates: [] })), { v: 1, templates: [] });
  const one = personal();
  assert.deepEqual(parseTemplatesFile(JSON.stringify({ v: 1, templates: [one] })), { v: 1, templates: [one] });
  const bad: Array<[string, string]> = [
    ["bad json", "{"], ["null", "null"], ["array", "[]"], ["wrong v", JSON.stringify({ v: 2, templates: [] })],
    ["missing templates", JSON.stringify({ v: 1 })], ["extra top key", JSON.stringify({ v: 1, templates: [], x: 1 })],
    ["templates not array", JSON.stringify({ v: 1, templates: {} })],
    ["41 templates", JSON.stringify({ v: 1, templates: Array.from({ length: 41 }, (_, i) => personal({ id: `t${i}`, name: `N${i}` })) })],
    ["bad id", JSON.stringify({ v: 1, templates: [personal({ id: "Bad Id" })] })],
    ["dup id", JSON.stringify({ v: 1, templates: [one, personal({ name: "Other" })] })],
    ["rev 0", JSON.stringify({ v: 1, templates: [personal({ rev: 0 })] })],
    ["rev float", JSON.stringify({ v: 1, templates: [personal({ rev: 1.5 })] })],
    ["rev missing", JSON.stringify({ v: 1, templates: [(() => { const p: any = personal(); delete p.rev; return p; })()] })],
    ["extra key", JSON.stringify({ v: 1, templates: [{ ...one, extra: true }] })],
    ["bad text", JSON.stringify({ v: 1, templates: [{ ...one, text: "" }] })],
  ];
  for (const [name, text] of bad) assert.equal(parseTemplatesFile(text), undefined, name);
});

test("lc94-p7 list entries never carry text; built-in entries are stripped the same way", () => {
  const t = personal();
  const e = templateListEntry(t);
  assert.deepEqual(e, { id: t.id, name: t.name, avatar: t.avatar, role: t.role, description: t.description, model: t.model, thinking: t.thinking, access: t.access, rev: t.rev });
  assert.equal("text" in e, false);
  assert.equal("text" in t, true);
  const b: BuiltinEntry = { id: "frontend", base: "frontend", role: "Frontend developer", name: "Ada", avatar: "ada", description: "Builds the UI", access: "write", model: "m", thinking: "high", text: "SECRET TEXT" };
  assert.deepEqual(builtinListEntry(b), { id: "frontend", base: "frontend", role: "Frontend developer", name: "Ada", avatar: "ada", description: "Builds the UI", access: "write", model: "m", thinking: "high" });
  assert.equal("text" in builtinListEntry(b), false);
});

// --- [lc94-p7w] templates.state shared parser and closed code/why lists ---------------------------
import {
  TEMPLATE_BUILTIN_WHYS, TEMPLATE_CODES, parseTemplatesState, type TemplatesState,
} from "./templates.ts";

const builtinView = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "frontend", base: "frontend", role: "Frontend developer", name: "Ada", avatar: "ada",
  description: "Builds the interface", access: "write", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", ...over,
});
const personalView = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "t00000001", name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write", rev: 1, ...over,
});
const stateView = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t: "templates.state", builtins: [builtinView()], personal: [personalView()], ...over,
});

test("lc94-p7w parseTemplatesState accepts the strict state shape, no texts", () => {
  const good: TemplatesState = { t: "templates.state", builtins: [builtinView() as any], personal: [personalView() as any] };
  assert.deepEqual(parseTemplatesState(JSON.parse(JSON.stringify(good))), good);
  const withWhy = stateView({ builtins: [], builtinsWhy: "dir", personal: [], personalWhy: "corrupt" });
  assert.deepEqual(parseTemplatesState(withWhy), withWhy);
  for (const w of TEMPLATE_BUILTIN_WHYS) assert.equal(parseTemplatesState(stateView({ builtins: [], builtinsWhy: w })) !== null, true, w);
  assert.deepEqual(TEMPLATE_CODES, ["off", "bad", "full", "changed", "gone", "corrupt", "failed"]);
});

test("lc94-p7w parseTemplatesState refuses texts, bad entries, unknown keys and bad whys", () => {
  const bad: Array<[string, unknown]> = [
    ["not object", null], ["array", []], ["wrong t", stateView({ t: "x" })],
    ["missing personal", { t: "templates.state", builtins: [] }],
    ["unknown key", stateView({ extra: 1 })],
    ["bad builtinsWhy", stateView({ builtinsWhy: "nope" })],
    ["bad personalWhy", stateView({ personalWhy: "gone" })],
    ["builtins with text", stateView({ builtins: [builtinView({ text: "SECRET" })] })],
    ["personal with text", stateView({ personal: [personalView({ text: "SECRET" })] })],
    ["bad builtin id", stateView({ builtins: [builtinView({ id: "Bad Id" })] })],
    ["bad builtin base", stateView({ builtins: [builtinView({ base: "lead" })] })],
    ["bad builtin role", stateView({ builtins: [builtinView({ role: "" })] })],
    ["bad builtin name", stateView({ builtins: [builtinView({ name: "A<b" })] })],
    ["bad builtin avatar", stateView({ builtins: [builtinView({ avatar: "owner" })] })],
    ["bad builtin description", stateView({ builtins: [builtinView({ description: "x".repeat(201) })] })],
    ["bad builtin model", stateView({ builtins: [builtinView({ model: "bad model" })] })],
    ["only thinking", stateView({ builtins: [builtinView({ model: undefined })] })],
    ["only model", stateView({ builtins: [builtinView({ thinking: undefined })] })],
    ["duplicate builtin", stateView({ builtins: [builtinView(), builtinView({ name: "Other" })] })],
    ["bad personal id", stateView({ personal: [personalView({ id: "Bad Id" })] })],
    ["bad personal rev", stateView({ personal: [personalView({ rev: 0 })] })],
    ["duplicate personal", stateView({ personal: [personalView(), personalView({ name: "Other" })] })],
    ["too many personal", stateView({ personal: Array.from({ length: 41 }, (_, i) => personalView({ id: `t${i}`, name: `N${i}` })) })],
    ["builtins not array", stateView({ builtins: {} })],
  ];
  for (const [name, v] of bad) assert.equal(parseTemplatesState(v), null, name);
});
