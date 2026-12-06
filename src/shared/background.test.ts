// Terminal backgrounds (spec rev 2, T1): the shared choice model, its validator, the effective
// lookup and the URL builder. Every hostile shape here must be refused without a crash and
// without any client text reaching the result.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BG_DIMS,
  BG_MAX_SESSIONS,
  BG_PRESET_IDS,
  BG_V_RE,
  DEFAULT_BACKGROUNDS,
  effectiveChoice,
  bgImageUrl,
  bgReferenced,
  validBgChoice,
  validBackgrounds,
  type Backgrounds,
  type BgChoice,
} from "./background.ts";

// --- validBgChoice: exactly the keys of its kind, dim required -------------------------------------

test("validBgChoice accepts the three kinds and returns frozen copies", () => {
  const none = validBgChoice({ kind: "none" });
  assert.deepEqual(none, { kind: "none" });
  assert.throws(() => (none as { kind?: string }).kind = "evil", "none is frozen");
  for (const dim of BG_DIMS) {
    for (const id of BG_PRESET_IDS) {
      const p = validBgChoice({ kind: "preset", id, dim });
      assert.deepEqual(p, { kind: "preset", id, dim });
      assert.ok(Object.isFrozen(p), "preset is frozen");
    }
    const i = validBgChoice({ kind: "image", v: "0123456789abcdef", dim });
    assert.deepEqual(i, { kind: "image", v: "0123456789abcdef", dim });
    assert.ok(Object.isFrozen(i), "image is frozen");
  }
  assert.deepEqual(validBgChoice({ kind: "image", v: "0000000000000000", dim: "medium" }), { kind: "image", v: "0000000000000000", dim: "medium" }, "16 zeros are a valid v");
});

test("validBgChoice refuses extra keys, bad dims, bad ids and bad hex", () => {
  for (const bad of [
    { kind: "none", x: 1 }, // extra key on none
    { kind: "preset", id: 1 }, // missing dim
    { kind: "preset", id: 1, dim: "high" },
    { kind: "preset", id: 1, dim: "MEDIUM" },
    { kind: "image", v: "0123456789abcdef" }, // missing dim
    { kind: "preset", id: 5, dim: "medium" },
    { kind: "preset", id: "1", dim: "medium" },
    { kind: "preset", id: 1.5, dim: "medium" },
    { kind: "preset", id: NaN, dim: "medium" },
    { kind: "image", v: "0123456789abcde", dim: "medium" }, // 15 chars
    { kind: "image", v: "0123456789abcdef0", dim: "medium" }, // 17 chars
    { kind: "image", v: "0123456789ABCDEF", dim: "medium" }, // uppercase
    { kind: "image", v: "../x", dim: "medium" },
    { kind: "evil" },
    { kind: "preset", id: 1, dim: "medium", x: 1 },
    { kind: "image", v: "0123456789abcdef", dim: "medium", x: 1 },
  ]) {
    assert.equal(validBgChoice(bad), undefined, JSON.stringify(bad));
  }
  for (const bad of [null, undefined, 5, "none", [], true]) {
    assert.equal(validBgChoice(bad), undefined, JSON.stringify(bad));
  }
});

// --- validBackgrounds: shape, the cap FIRST, session keys, null prototype --------------------------

test("validBackgrounds accepts a full value; the output sessions map has a NULL prototype and is frozen", () => {
  const v = validBackgrounds({
    default: { kind: "preset", id: 2, dim: "strong" },
    sessions: { "sess-a": { kind: "none" }, constructor: { kind: "none" } },
  });
  assert.ok(v, "constructor is a valid session name");
  assert.equal(v!.default.kind, "preset");
  assert.equal(Object.getPrototypeOf(v!.sessions), null, "null prototype");
  assert.ok(Object.hasOwn(v!.sessions, "constructor"), "constructor is an OWN entry, never the prototype function");
  assert.deepEqual((v!.sessions as Record<string, unknown>).constructor, { kind: "none" }, "the OWN entry wins over Function.prototype.constructor");
  assert.ok(Object.isFrozen(v), "the value is frozen");
  assert.ok(Object.isFrozen(v!.sessions), "the map is frozen");
  const again = validBackgrounds(v); // a validated value revalidates (idempotent content)
  assert.ok(again);
  assert.deepEqual(JSON.parse(JSON.stringify(again)), JSON.parse(JSON.stringify(v)));
});

test("validBackgrounds refuses a missing default, an array or null sessions, extra keys and non-objects", () => {
  for (const bad of [
    null, undefined, 5, "x", [],
    { sessions: {} }, // no default
    { default: { kind: "none" } }, // no sessions
    { default: { kind: "none" }, sessions: [] },
    { default: { kind: "none" }, sessions: null },
    { default: { kind: "none" }, sessions: "x" },
    { default: { kind: "none" }, sessions: {}, x: 1 }, // top-level extra key
    { default: { kind: "evil" }, sessions: {} },
  ]) {
    assert.equal(validBackgrounds(bad), undefined, JSON.stringify(bad));
  }
});

test("validBackgrounds accepts constructor, toString and valueOf as session keys; refuses __proto__ and bad names", () => {
  for (const name of ["constructor", "toString", "valueOf"]) {
    const v = validBackgrounds({ default: { kind: "none" }, sessions: { [name]: { kind: "none" } } });
    assert.ok(v, `${name} is accepted`);
    assert.ok(Object.hasOwn(v!.sessions, name), `${name} is an own key`);
  }
  // JSON.parse keeps __proto__ as an OWN key: it must be refused by the name check, never assigned
  const protoOwn = JSON.parse('{"default":{"kind":"none"},"sessions":{"__proto__":{"kind":"none"}}}');
  assert.ok(Object.hasOwn(protoOwn.sessions, "__proto__"), "the own-key setup is honest");
  assert.equal(validBackgrounds(protoOwn), undefined, "__proto__ is no session name");
  for (const name of ["", "a/b", "a..b", "-a", "a b", "a".repeat(65)]) {
    assert.equal(validBackgrounds({ default: { kind: "none" }, sessions: { [name]: { kind: "none" } } }), undefined, JSON.stringify(name));
  }
  assert.equal(validBackgrounds({ default: { kind: "none" }, sessions: { ok: { kind: "none" }, "a/b": { kind: "none" } } }), undefined, "one bad key refuses the whole value");
});

test("the 64-entry cap is checked on Object.keys BEFORE any value is read", () => {
  const target: Record<string, unknown> = {};
  for (let i = 0; i < 65; i++) target[`s${i}`] = { kind: "none" };
  let gets = 0;
  const proxy = new Proxy(target, { get(t, k, r) { gets++; return Reflect.get(t, k, r); } });
  assert.equal(validBackgrounds({ default: { kind: "none" }, sessions: proxy }), undefined, "65 entries");
  assert.equal(gets, 0, "the cap refused the value without reading one entry");
  const sixtyFour: Record<string, unknown> = {};
  for (let i = 0; i < 64; i++) sixtyFour[`s${i}`] = { kind: "none" };
  const ok = validBackgrounds({ default: { kind: "none" }, sessions: sixtyFour });
  assert.ok(ok, "exactly 64 entries are fine");
  assert.equal(Object.keys(ok!.sessions).length, 64);
  assert.equal(validBackgrounds({ default: { kind: "none" }, sessions: { ...sixtyFour, s64: { kind: "none" } } }), undefined, "65 again");
});

test("DEFAULT_BACKGROUNDS is a plain empty map so a JSON round trip deepEquals it", () => {
  assert.deepEqual(DEFAULT_BACKGROUNDS, { default: { kind: "none" }, sessions: {} });
  assert.deepEqual(DEFAULT_BACKGROUNDS, JSON.parse(JSON.stringify(DEFAULT_BACKGROUNDS)));
  assert.ok(Object.isFrozen(DEFAULT_BACKGROUNDS) && Object.isFrozen(DEFAULT_BACKGROUNDS.sessions) && Object.isFrozen(DEFAULT_BACKGROUNDS.default));
  assert.equal(Object.getPrototypeOf(DEFAULT_BACKGROUNDS.sessions), Object.prototype, "a PLAIN object, not null-prototype");
  assert.ok(validBackgrounds(DEFAULT_BACKGROUNDS), "the default validates");
});

// --- effectiveChoice: own entry wins, never a prototype function ----------------------------------

test("effectiveChoice: an own entry wins; no entry, undefined session and prototype names fall to default", () => {
  const b: Backgrounds = {
    default: { kind: "preset", id: 1, dim: "medium" },
    sessions: Object.assign(Object.create(null), { "sess-a": { kind: "none" } as BgChoice, constructor: { kind: "image", v: "0123456789abcdef", dim: "strong" } as BgChoice }),
  };
  assert.equal(effectiveChoice(b, "sess-a").kind, "none", "the own entry wins");
  assert.equal(effectiveChoice(b, "other"), b.default, "no entry: the default");
  assert.equal(effectiveChoice(b, undefined), b.default, "the home screen (no session)");
  assert.equal(effectiveChoice(b, "constructor").kind, "image", "constructor has an entry and it wins");
  for (const name of ["toString", "valueOf"]) {
    assert.equal(effectiveChoice(b, name), b.default, `${name} without an entry: the default`);
  }
  const sparse: Backgrounds = { default: { kind: "none" }, sessions: Object.assign(Object.create(null), {}) };
  for (const name of ["constructor", "toString", "valueOf", "other"]) {
    assert.equal(effectiveChoice(sparse, name), sparse.default, `${name} without an entry: never a prototype function`);
    assert.equal(effectiveChoice(sparse, name).kind, "none", "and never Function.prototype.constructor either");
  }
});

// --- bgImageUrl and bgReferenced -------------------------------------------------------------------

test("bgImageUrl builds a root-absolute URL only for a valid v", () => {
  assert.equal(bgImageUrl("0123456789abcdef"), "/api/bg?v=0123456789abcdef");
  for (const bad of ["../x", "0123456789abcde", "0123456789ABCDEF", "0123456789abcdef.jpg", "", 5, null, undefined, ["/api/bg?v=x"]]) {
    assert.equal(bgImageUrl(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(BG_V_RE.test("0123456789abcdef"), true, "the regex is lowercase hex only");
  assert.equal(BG_V_RE.test("0123456789ABCDEF"), false);
});

test("bgReferenced collects the image vs of default and sessions; presets and none are ignored", () => {
  const b: Backgrounds = {
    default: { kind: "image", v: "aaaabbbbccccdddd", dim: "medium" },
    sessions: Object.assign(Object.create(null), {
      s1: { kind: "preset", id: 1, dim: "subtle" } as BgChoice,
      s2: { kind: "none" } as BgChoice,
      s3: { kind: "image", v: "eeeeffff00001111", dim: "strong" } as BgChoice,
      s4: { kind: "image", v: "aaaabbbbccccdddd", dim: "strong" } as BgChoice,
    }),
  };
  assert.deepEqual(new Set(bgReferenced(b)), new Set(["aaaabbbbccccdddd", "eeeeffff00001111"]), "deduped, presets and none ignored");
  assert.deepEqual(new Set(bgReferenced(DEFAULT_BACKGROUNDS)), new Set(), "the default references nothing");
});
