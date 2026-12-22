// lc67 B3b1: parseFlags (pure, importless, Map-based).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFlags } from "./queueassign.ts";

test("parseFlags: allowed flags take the next token (even one starting with -); positionals keep order", () => {
  const p = parseFlags(["a", "--title", "Title", "b", "--summary", "S"], ["title", "summary"]);
  assert.ok(p);
  assert.deepEqual([...p.flags], [["title", "Title"], ["summary", "S"]]);
  assert.deepEqual(p.rest, ["a", "b"]);
  const dashVal = parseFlags(["--title", "-x", "--summary", "--title", "pos"], ["title", "summary"]);
  assert.ok(dashVal);
  assert.equal(dashVal.flags.get("title"), "-x");
  assert.equal(dashVal.flags.get("summary"), "--title");
  assert.deepEqual(dashVal.rest, ["pos"]);
  assert.deepEqual(parseFlags(["-x", "plain", ""], ["title"])!.rest, ["-x", "plain", ""]);
});

test("parseFlags: missing value, repeated flag, unknown --flag all undefined", () => {
  assert.equal(parseFlags(["--title"], ["title"]), undefined);
  assert.equal(parseFlags(["a", "--title"], ["title"]), undefined);
  assert.equal(parseFlags(["--title", "a", "--title", "b"], ["title"]), undefined);
  assert.equal(parseFlags(["--title", "a", "--bogus", "b"], ["title"]), undefined);
  assert.equal(parseFlags(["a", "--bogus"], ["title"]), undefined);
  assert.equal(parseFlags(["--"], ["title"]), undefined);
  assert.equal(parseFlags(["--title", "x"], []), undefined);
});

test("parseFlags: __proto__ safe via Map/allowed.includes (unknown refused; allowed name is a plain Map entry)", () => {
  assert.equal(parseFlags(["--__proto__", "x"], ["title"]), undefined);
  assert.equal(parseFlags(["--constructor", "x"], ["title"]), undefined);
  const own = parseFlags(["--__proto__", "value"], ["__proto__"]);
  assert.ok(own);
  assert.equal(own.flags.get("__proto__"), "value");
  assert.deepEqual(Object.keys(own.flags), []);
  assert.equal(({} as Record<string, unknown>).value, undefined);
});
