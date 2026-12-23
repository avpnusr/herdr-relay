// lc67 D3a: the role label of a card ("Security reviewer"). Closed map of the real role keys, capitalised fallback, never throws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { roleLabel, roleLine } from "./rolelabel.ts";
import { PERSONAS } from "./personas.ts";

test("every real persona role has a label, and they are the closed map", () => {
  const want: Record<string, string> = {
    lead: "Lead", frontend: "Frontend developer", backend: "Backend developer", tests: "Tester", secrev: "Security reviewer", reviewer: "Reviewer",
    architect: "Architect", planner: "Planner", explorer: "Explorer", debugger: "Debugger", senior: "Senior developer", gate: "Gate runner", builder: "Builder",
  };
  for (const p of PERSONAS) assert.equal(roleLabel(p.role), want[p.role], p.role);
  for (const [k, v] of Object.entries(want)) assert.equal(roleLabel(k), v, k);
});

test("an unknown role: first letter capitalised, the rest as it is", () => {
  assert.equal(roleLabel("devops"), "Devops");
  assert.equal(roleLabel("docWriter"), "DocWriter");
  assert.equal(roleLabel("Ünder"), "Ünder");
  assert.equal(roleLabel("x"), "X");
});

test("at most 40 characters (the CSS ellipsis does the visible cut), never half of a surrogate pair", () => {
  assert.equal(roleLabel("a".repeat(500)), "A" + "a".repeat(39));
  const cut = roleLabel("a".repeat(39) + "😀😀");
  assert.ok(cut.length <= 40);
  assert.doesNotMatch(cut, /[\ud800-\udbff]$/);
});

test("not a string, empty, only controls: 'Agent'", () => {
  for (const v of [undefined, null, 5, {}, [], "", "   ", "\u0000\u202E\u200F"]) assert.equal(roleLabel(v as unknown as string), "Agent", String(v));
});

test("hostile: control and bidi characters are stripped; prototype keys are not roles", () => {
  assert.equal(roleLabel("fron\u202Etend"), "Frontend developer", "bidi stripped, then the closed map");
  assert.equal(roleLabel("evil\u202E\u0007role"), "Evilrole");
  for (const k of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const l = roleLabel(k);
    assert.equal(typeof l, "string");
    assert.equal(l, k[0].toUpperCase() + k.slice(1), k);
  }
});

test("a key with surrounding blanks still finds its label", () => {
  assert.equal(roleLabel("  secrev "), "Security reviewer");
});

test("roleLine [fx7]: the role line of a card only when it says something the name does not (case-insensitive, a clamped name counts as the same)", () => {
  assert.equal(roleLine("Ada", "frontend"), "Frontend developer");
  assert.equal(roleLine("Zebra", "zebra"), undefined);
  assert.equal(roleLine("zebra", "Zebra"), undefined);
  assert.equal(roleLine("x".repeat(40), "x".repeat(500)), undefined);
  assert.equal(roleLine("😀".repeat(20), "😀".repeat(100)), undefined, "a clamped name is still the same text");
  assert.equal(roleLine("ab\u200Bcd", "abcd"), undefined, "invisible characters do not make it a different word");
  assert.equal(roleLine("lead", "lead"), undefined);
  assert.equal(roleLine("ZEBRA", "zebra"), undefined);
  assert.equal(roleLine("Kit", "lead"), "Lead");
  assert.equal(roleLine("Milo", "lead"), "Lead");
  assert.equal(roleLine("", "lead"), "Lead");
  assert.equal(roleLine("Ada", undefined as unknown as string), "Agent", "never throws");
});
