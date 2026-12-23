import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { avatarUrl, PERSONAS, personaFor, SPARES } from "./personas.ts";

const TABLE: ReadonlyArray<[string, string, string, string]> = [
  ["lead", "Milo", "milo", "#FFF0DF"], ["frontend", "Ada", "ada", "#EAF0FF"], ["backend", "Kit", "kit", "#F1EBFF"], ["tests", "Pip", "pip", "#E4F6EC"],
  ["architect", "Nova", "indigo", "#E7E6FA"], ["planner", "Wren", "peach", "#FFEEE4"], ["explorer", "Scout", "teal", "#E1F3F1"], ["reviewer", "Remy", "sky", "#E4F2FD"],
  ["secrev", "Sable", "slate", "#ECEEF1"], ["debugger", "Buzz", "ruby", "#FDE7E7"], ["builder", "Kit", "kit", "#F1EBFF"], ["senior", "Sage", "pearl", "#F6F1E4"],
];
const SPARE_NAMES = ["Coral", "Sunny", "Lime", "Rose"];
const root = new URL("../../../", import.meta.url);

test("every fixed role gives its row, and the role is the key asked for", () => {
  for (const [role, name, file, tint] of TABLE) assert.deepEqual(personaFor(role), { role, name, file, tint }, role);
});
test("PERSONAS holds the 12 distinct people (builder is an alias), SPARES the 4", () => {
  assert.equal(PERSONAS.length, 12);
  assert.deepEqual(SPARES.map((s) => s.name), SPARE_NAMES);
  assert.ok(SPARES.every((s) => s.role === ""));
});
test("builder is Kit with role builder; matching is trimmed but case-sensitive", () => {
  const b = personaFor("builder");
  assert.deepEqual([b.name, b.file, b.role], ["Kit", "kit", "builder"]);
  assert.equal(personaFor(" lead ").name, "Milo");
  const up = personaFor("Lead");
  assert.equal(up.role, "Lead");
  assert.equal(up.name, "Lead");
  assert.ok(SPARES.some((s) => s.file === up.file), "Lead takes a spare avatar, not Milo");
});
test("the hash rule is stable: literal spares for three names", () => {
  assert.equal(personaFor("alice").file, "rose");
  assert.equal(personaFor("reviewer-2").file, "sunny");
  assert.equal(personaFor("zed").file, "coral");
  assert.equal(personaFor("alice").role, "alice");
  assert.equal(personaFor("alice").name, "alice");
});
test("taken: two different unknown names get different spares; five unknown names do not throw and the 5th reuses", () => {
  const taken = new Set<string>();
  const files: string[] = [];
  for (const n of ["u1", "u2", "u3", "u4", "u5"]) { const p = personaFor(n, taken); files.push(p.file); taken.add(p.file); }
  assert.equal(new Set(files.slice(0, 4)).size, 4, "the first four are distinct");
  assert.ok(files.slice(0, 4).includes(files[4]), "the fifth reuses a spare");
  assert.equal(files[4], personaFor("u5").file, "all taken: the hash one");
});
test("builder with kit taken falls back to a spare (and stays Kit when no spare is free)", () => {
  const p = personaFor("builder", new Set(["kit"]));
  assert.ok(SPARES.some((s) => s.file === p.file));
  assert.equal(p.role, "builder");
  const all = new Set(["kit", ...SPARES.map((s) => s.file)]);
  assert.equal(personaFor("builder", all).file, "kit");
});
test("hostile input never throws and gives clamped plain names", () => {
  for (const v of [undefined, "", "   ", "x".repeat(500), "\ud800", "a\udc00", "<img src=x>", "😀".repeat(100), "constructor", "__proto__", "toString"]) {
    const p = personaFor(v);
    assert.ok(p.name.length >= 1 && p.name.length <= 40, String(v).slice(0, 10));
    assert.ok(p.role.length >= 1 && p.role.length <= 40);
    assert.ok(SPARES.some((s) => s.file === p.file));
  }
  assert.deepEqual([personaFor(undefined).role, personaFor(undefined).name], ["agent", "Agent"]);
  assert.deepEqual([personaFor("   ").role, personaFor("   ").name], ["agent", "Agent"]);
  assert.equal(personaFor("<img src=x>").name, "<img src=x>", "plain text, escaping is the renderer's job");
  assert.equal(personaFor("x".repeat(500)).name.length, 40, "the card cuts the visible name with a CSS ellipsis [fx7]");
  assert.equal(personaFor("x".repeat(500)).role.length, 40);
  assert.equal([...personaFor("😀".repeat(100)).name].length, 20, "cut on a code-point boundary: 20 pairs, never half of one");
  assert.doesNotMatch(personaFor("😀".repeat(100)).name, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});
test("no duplicate file among the 15 distinct files, every file exists, every tint is #RRGGBB", () => {
  const all = [...PERSONAS, ...SPARES];
  assert.equal(new Set(all.map((p) => p.file)).size, 15, "gate shares the lime robot");
  for (const p of all) {
    assert.ok(existsSync(new URL(`web/public/avatars/${p.file}.webp`, root)), p.file);
    assert.match(p.tint, /^#[0-9A-F]{6}$/, p.file);
  }
  assert.equal(avatarUrl(personaFor("lead")), "./avatars/milo.webp");
});
test("the catalogue: every role key of the team scripts is a fixed person", () => {
  for (const f of ["team-setup/herdr-team-full.sh", "team-setup/herdr-team-small.sh"]) {
    const src = readFileSync(new URL(f, root), "utf8");
    const body = /HT_ROLES=\(([\s\S]*?)\n\)/.exec(src)?.[1] ?? "";
    const keys = [...body.matchAll(/^\s*"([^|"]+)\|/gm)].map((m) => m[1]);
    assert.ok(keys.length >= 4, `${f}: roles found`);
    for (const k of keys) {
      const p = personaFor(k);
      assert.equal(p.role, k, `${f} ${k}`);
      assert.ok(!SPARE_NAMES.includes(p.name), `${f} ${k} is not a spare`);
    }
  }
});
test("two names with the same hash slot (alice and dave both 3) get different spares when the first is taken; the next free one wraps", () => {
  assert.equal(personaFor("dave").file, "rose");
  assert.equal(personaFor("dave", new Set(["rose"])).file, "coral");
  assert.equal(personaFor("dave", new Set(["rose", "coral", "sunny"])).file, "lime");
  assert.equal(personaFor("dave", new Set(["rose", "coral", "sunny", "lime"])).file, "rose", "all taken: the hash one");
});

test("[lc84] gate is Vera with the lime robot; the spares stay four", () => {
  assert.deepEqual(personaFor("gate"), { role: "gate", name: "Vera", file: "lime", tint: "#EEF8D8" });
  assert.ok(!SPARE_NAMES.includes("Vera"));
});
