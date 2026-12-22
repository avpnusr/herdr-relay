// lc64 F1b: toolEntry closed whitelist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toolEntry } from "./threadtool.ts";

const block = (name: string, args: unknown) => ({ type: "toolCall", name, arguments: args });

test("read/edit/write -> gist is the arguments.path only (no other argument ever appears)", () => {
  assert.deepEqual(toolEntry(block("read", { path: "/a/b.ts" })), { name: "read", gist: "/a/b.ts" });
  const edit = toolEntry(block("edit", { path: "/a/b.ts", edits: [{ oldText: "SECRET_OLD", newText: "SECRET_NEW" }] }));
  assert.deepEqual(edit, { name: "edit", gist: "/a/b.ts" });
  assert.equal(JSON.stringify(edit).includes("SECRET_OLD"), false);
  assert.equal(JSON.stringify(edit).includes("SECRET_NEW"), false);
  const write = toolEntry(block("write", { path: "/a/b.ts", content: "SECRET_BODY" }));
  assert.deepEqual(write, { name: "write", gist: "/a/b.ts" });
  assert.equal(JSON.stringify(write).includes("SECRET_BODY"), false);
});

test("bash -> first 120 units of the command, one line with no tabs/newlines", () => {
  const e = toolEntry(block("bash", { command: "x".repeat(300) }));
  assert.equal(e?.name, "bash");
  assert.equal(e?.gist, "x".repeat(120));
  assert.equal(e?.gist?.length, 120);
  const multi = toolEntry(block("bash", { command: "one\ntwo\tthree" }));
  assert.equal(multi?.gist, "one two three");
  assert.equal(/[\n\t]/.test(multi!.gist!), false);
});

test("bash command is cleaned (escape byte and bidi removed)", () => {
  const e = toolEntry(block("bash", { command: "a\u001b[31mb\u202ec" }));
  assert.equal(e?.gist, "a[31mbc");
  assert.equal(/[\u001b\u202e]/.test(e!.gist!), false);
});

test("an unknown tool gives only {name}, no gist key and no argument text", () => {
  const e = toolEntry(block("browser_navigate", { url: "http://x" }));
  assert.deepEqual(e, { name: "browser_navigate" });
  assert.equal(Object.hasOwn(e!, "gist"), false);
  assert.equal(JSON.stringify(e).includes("http://x"), false);
  assert.deepEqual(toolEntry(block("intercom", { path: "/x" })), undefined, "intercom toolCall yields no tool entry");
});

test("prototype-ish tool names give {name} only, no gist, no throw", () => {
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const b = JSON.parse(JSON.stringify({ type: "toolCall", name, arguments: { path: `/SECRET-${name}` } }));
    const e = toolEntry(b);
    assert.deepEqual(e, { name }, name);
    assert.equal(Object.hasOwn(e!, "gist"), false, name);
    assert.equal(JSON.stringify(e).includes("SECRET"), false, name);
  }
  // an own __proto__ key inside arguments is not a usable path
  const argsProto = JSON.parse('{"type":"toolCall","name":"read","arguments":{"__proto__":{"path":"/SECRET"}}}');
  assert.deepEqual(toolEntry(argsProto), { name: "read" });
  assert.equal(JSON.stringify(toolEntry(argsProto)).includes("SECRET"), false);
});

test("bad names and bad blocks are undefined; bad arguments give {name} only", () => {
  assert.equal(toolEntry(block("bad name", { path: "/x" })), undefined);
  assert.equal(toolEntry(block("a".repeat(65), { path: "/x" })), undefined);
  assert.equal(toolEntry(block("", { path: "/x" })), undefined);
  for (const args of [null, [], "string", 5]) assert.deepEqual(toolEntry(block("read", args)), { name: "read" });
  assert.deepEqual(toolEntry(block("bash", {})), { name: "bash" });
  assert.deepEqual(toolEntry(block("bash", { command: "   " })), { name: "bash" });
  assert.deepEqual(toolEntry(block("read", { path: 5 })), { name: "read" });
  for (const b of [null, undefined, [], "x", 5, { type: "text", text: "x", name: "read" }]) {
    assert.equal(toolEntry(b), undefined, JSON.stringify(b));
  }
});

test("gists clamp without leaving a lone high surrogate at the cut", () => {
  const longPath = "/" + "a".repeat(499);
  const e = toolEntry(block("read", { path: longPath }));
  assert.equal(e?.gist?.length, 160);
  const emojiPath = "a" + "\ud83d\ude00".repeat(200); // cut at 160 splits the pair at index 159
  const e2 = toolEntry(block("read", { path: emojiPath }));
  assert.equal(e2?.gist?.length, 159);
  assert.equal(/[\ud800-\udbff]$/.test(e2!.gist!), false);
});
