// [lc65 F1] A clipped message must not flip its code fences (the closing fence of a cut block would open a new one and the agent's words after the code would render as code),
// and an ordered list keeps its start number.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clipEnd, fenceAtCut, openFenceAfter, parseMd, type MdBlock } from "./md.ts";
import { viewOf, type LastMessage } from "./lastmessage.ts";

const E = (text: string, truncated = false): LastMessage => ({ key: "k", status: "ok", text, truncated });
const code = (n: number, tag = "c"): string[] => Array.from({ length: n }, (_, i) => `${tag}${i + 1}`);
const last = (b: MdBlock[]): MdBlock => b[b.length - 1]!;
const endsWithWords = (text: string, words: string): void => {
  const l = last(parseMd(text));
  assert.equal(l.t, "p", `the last block is a paragraph: ${JSON.stringify(parseMd(text))}`);
  assert.ok(JSON.stringify(l).includes(words));
};

test("a 10-line code block followed by words: the collapsed view (cut inside the block) still ends with a paragraph", () => {
  const text = ["intro", "```", ...code(10), "```", "Done?"].join("\n");
  const v = viewOf(E(text));
  assert.equal(v.fits, false);
  assert.ok(v.text.startsWith("…\n\n```\nc8\n"), v.text);
  endsWithWords(v.text, "Done?");
  assert.equal(parseMd(v.text).some((b) => b.t === "code"), true, "the kept lines of the block are still code");
});

test("the fence line repeats the opener: a ~~~ and a 4-backtick block are closed by their own kind; a cut that keeps the opener adds nothing", () => {
  for (const f of ["~~~", "````"]) {
    const v = viewOf(E(["intro", f, ...code(10), f, "Done?"].join("\n")));
    assert.ok(v.text.startsWith(`…\n\n${f}\nc8\n`), v.text);
    endsWithWords(v.text, "Done?");
  }
  const kept = viewOf(E(["a", "b", "c", "```", "x", "```", "Done?"].join("\n"))); // the cut drops a, b: the block is whole
  assert.equal(kept.text, "…\n\nc\n```\nx\n```\nDone?");
  const balanced = viewOf(E(["```", "x", "```", "m", "n", "o", "p", "Done?"].join("\n")));
  assert.equal(balanced.text.includes("```"), false, "a closed block in the dropped head adds no fence line");
});

test("the server cut the start (head unknown): an odd number of fence lines means we are inside a block", () => {
  const v = viewOf(E(["c8", "c9", "```", "Done?"].join("\n"), true));
  assert.equal(v.text, "…\n\n```\nc8\nc9\n```\nDone?");
  assert.equal(v.full, "…\n\n```\nc8\nc9\n```\nDone?");
  endsWithWords(v.full, "Done?");
  assert.equal(viewOf(E("```\nx\n```\nDone?", true)).full, "…\n\n```\nx\n```\nDone?", "an even number: nothing added");
  const both = viewOf(E(["c1", "c2", "c3", "c4", "c5", "c6", "```", "Done?"].join("\n"), true)); // server cut AND the preview cut: the head is unknown, then partly known
  assert.ok(both.text.startsWith("…\n\n```\nc4\n"), both.text);
  endsWithWords(both.text, "Done?");
});

test("an unclipped text is unchanged", () => {
  assert.deepEqual(viewOf(E("```\nx\n```\nDone?")), { text: "```\nx\n```\nDone?", fits: true, full: "```\nx\n```\nDone?" });
  assert.deepEqual(viewOf(E("hi")), { text: "hi", fits: true, full: "hi" });
});

test("openFenceAfter / fenceAtCut use the parser's own rules (indent <= 3, info word ignored, ```x``` is inline code)", () => {
  assert.deepEqual(openFenceAfter(["```js", "x"]), { ch: "`", n: 3 });
  assert.equal(openFenceAfter(["```js", "x", "```"]), undefined);
  assert.equal(openFenceAfter(["    ```", "x"]), undefined, "4 spaces of indent is not a fence");
  assert.equal(openFenceAfter(["```x```"]), undefined);
  assert.deepEqual(openFenceAfter(["````", "```"]), { ch: "`", n: 4 }, "a shorter fence does not close");
  assert.deepEqual(openFenceAfter(["x"], { ch: "~", n: 3 }), { ch: "~", n: 3 });
  assert.deepEqual(fenceAtCut(["x", "```", "y"]), { ch: "`", n: 3 });
  assert.equal(fenceAtCut(["```", "x", "```"]), undefined);
  assert.equal(fenceAtCut([]), undefined);
});

test("clipEnd: the end of a message cut by the server; an open block is closed before the ellipsis", () => {
  assert.equal(clipEnd("plain"), "plain…");
  assert.equal(clipEnd("```\nx\n```"), "```\nx\n```…");
  assert.equal(clipEnd("```\nx"), "```\nx\n```\n…");
  assert.equal(clipEnd("~~~~\nx"), "~~~~\nx\n~~~~\n…");
  const b = parseMd(clipEnd("```\nx"));
  assert.deepEqual(b.map((x) => x.t), ["code", "p"]);
});

test("ol keeps its start number (only when it is not 1); lists split by a block keep their own numbers", () => {
  const ol = (s: string): MdBlock => parseMd(s)[0]!;
  assert.deepEqual(ol("3. a\n4. b"), { t: "ol", start: 3, items: [[{ t: "p", c: [{ t: "text", v: "a" }] }], [{ t: "p", c: [{ t: "text", v: "b" }] }]] });
  assert.equal("start" in ol("1. a\n2. b"), false);
  assert.equal("start" in ol("01. a"), false, "01 is 1");
  assert.equal((ol("0. a") as { start?: number }).start, 0);
  assert.equal((ol("999999. a") as { start?: number }).start, 999999);
  assert.equal("start" in ol("1000000. a"), false, "larger numbers are plain lists");
  assert.equal("start" in ol("123456789. a"), false);
  const split = parseMd("3. a\n```\nx\n```\n4. b");
  assert.deepEqual(split.map((b) => b.t), ["ol", "code", "ol"]);
  assert.deepEqual([(split[0] as { start?: number }).start, (split[2] as { start?: number }).start], [3, 4]);
  assert.equal("start" in parseMd("- a")[0]!, false);
});

test("mdrender passes `start` to the <ol> (and nothing for 1)", async () => {
  const { renderMd } = await import("./mdrender.ts");
  const props = (t: string) => (renderMd(t)[0] as unknown as { type: string; props: { start?: number } });
  assert.deepEqual([props("3. a").type, props("3. a").props.start], ["ol", 3]);
  assert.equal("start" in props("1. a").props, false);
  assert.equal("start" in props("1000000. a").props, false);
});
