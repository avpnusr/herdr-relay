// [w114e39fb-f5] The preview is the owner's only check before a release: it says when a text holds characters nobody can see. The text stays as it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, mount, text } = await import("../setup/uiharness.ts");
const { Body } = await import("./DeliverableViewer.tsx");
const { HIDDEN_CHARACTERS } = await import("./viewlogic.ts");

const WARNING = "This file contains characters that cannot be seen here.";
const show = (body: string, type = "text", over: object = {}) => mount(Body, { file: { name: "a.txt", type }, content: { state: "ready", text: body, ...over }, url: "/f", download: "/f?d" } as never).tree();
const warned = (tree: unknown) => all(tree).filter((n) => n.props["data-testid"] === "deliverable-hidden");

test("zero width, direction and tag characters are said above the text, in every kind of text preview", () => {
  for (const ch of ["\u200B", "\u202E", "\u2060", "\u2066", "\u{E0041}", "\u{E0100}"]) {
    const name = `U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`;
    const [w] = warned(show(`pay${ch}load`));
    assert.equal(text(w), WARNING, name);
    assert.equal(w!.props.role, "alert");
  }
  for (const type of ["text", "markdown", "code", "diff"]) assert.equal(warned(show("a\u200Bb", type)).length, 1, type);
});

test("plain text has no line; a BOM and the joiners of ordinary writing are not hidden characters", () => {
  for (const body of ["", "plain text\n\ttabbed", "\uFEFFfrom an editor", "می\u200Cخواهم \u{1F468}\u200D\u{1F469}"]) assert.equal(warned(show(body)).length, 0, JSON.stringify(body));
});

test("the shown text is never changed", () => {
  const body = "pay\u200Bload\u{E0041}";
  const pre = all(show(body)).find((n) => n.type === "pre")!;
  assert.equal(text(pre), body);
});

test("a shortened preview is checked as far as it is shown", () => {
  assert.equal(warned(show("a\u200Bb", "text", { shortened: true })).length, 1);
});

test("the same set as the MCP adapter warns the assistant about", () => {
  const theirs = /const HIDDEN_CHARACTERS = \/(.+)\/u;/.exec(readFileSync(new URL("../../../deploy/agent-mcp/relay-mcp.ts", import.meta.url), "utf8"))![1];
  assert.equal(HIDDEN_CHARACTERS.source, theirs);
  assert.equal(HIDDEN_CHARACTERS.flags, "u");
});
