import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SESSION_ICONS, SESSION_ICONS_MAX, validSessionIcons } from "./sessionicons.ts";

const V = "0123456789abcdef";
const map = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`sess-${i}`, V]));

test("lc126: DEFAULT_SESSION_ICONS is a frozen empty map and SESSION_ICONS_MAX is 64", () => {
  assert.equal(SESSION_ICONS_MAX, 64);
  assert.deepEqual(DEFAULT_SESSION_ICONS, {});
  assert.ok(Object.isFrozen(DEFAULT_SESSION_ICONS));
  assert.deepEqual(DEFAULT_SESSION_ICONS, JSON.parse(JSON.stringify(DEFAULT_SESSION_ICONS)), "JSON round trips");
});

test("lc126: validSessionIcons accepts up to 64 entries and returns a frozen null-prototype copy", () => {
  const ok = validSessionIcons(map(64));
  assert.ok(ok, "64 entries are valid");
  assert.equal(Object.keys(ok!).length, 64);
  assert.equal(Object.getPrototypeOf(ok), null, "null prototype");
  assert.ok(Object.isFrozen(ok), "frozen");
  assert.equal(validSessionIcons(map(65)), undefined, "65 entries are refused");
});

test("lc126: validSessionIcons refuses bad names and bad ids, and keeps constructor as an own entry", () => {
  const own = JSON.parse(`{"sess-a":"${V}","constructor":"${V}"}`) as unknown;
  const ok = validSessionIcons(own);
  assert.ok(ok, "constructor is a valid session name");
  assert.ok(Object.hasOwn(ok!, "constructor"), "constructor is an OWN entry");
  assert.equal((ok as Record<string, unknown>).constructor, V);
  const protoOwn = JSON.parse(`{"__proto__":"${V}"}`);
  assert.ok(Object.hasOwn(protoOwn as object, "__proto__"), "the own-key setup is honest");
  assert.equal(validSessionIcons(protoOwn), undefined, "__proto__ is not a session name");
  for (const bad of [
    { "-lead": V },
    { "bad name": V },
    { "a/b": V },
    { "a..b": V },
    { "": V },
  ]) assert.equal(validSessionIcons(bad), undefined, `bad name ${JSON.stringify(bad)}`);
  for (const bad of [
    { "sess-a": "XYZ" },
    { "sess-a": "0123456789abcde" },
    { "sess-a": 5 },
    { "sess-a": null },
  ]) assert.equal(validSessionIcons(bad), undefined, `bad id ${JSON.stringify(bad)}`);
  for (const bad of [null, undefined, [], "x", 5, [{ n: V }]]) assert.equal(validSessionIcons(bad), undefined, `not an object ${JSON.stringify(bad)}`);
});
