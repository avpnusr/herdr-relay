// [w613e382e-f1] "Load a text file…" in the New assignment dialog.
import { test } from "node:test";
import assert from "node:assert/strict";

const { ev, mount, settle } = await import("../setup/uiharness.ts");
const { TEXT_TOTAL_MAX, FILE_BYTES_MAX } = await import("./assignlogic.ts");
const { AssignmentDialog } = await import("./AssignmentDialog.tsx");

(globalThis as unknown as { document: unknown }).document = { activeElement: null, querySelector: () => null };
(globalThis as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });

function open(busy = false) {
  let picked = 0;
  const dom = () => ({ parentElement: null, classList: { contains: () => false }, contains: () => true, querySelector: () => null, click: () => { picked++; } });
  const sent: unknown[] = [];
  const ui = mount(AssignmentDialog, { members: [], lead: { name: "Lead", avatar: "milo", working: false }, missions: [], busy, onSubmit: (d: unknown) => sent.push(d), onClose() {} }, dom);
  const byId = (id: string) => ui.find((n) => n.props["data-testid"] === id);
  const field = () => byId("assign-text")!.props.value as string;
  const type = (value: string) => byId("assign-text")!.props.onInput(ev(value));
  const pick = async (body: string | Uint8Array, over: { size?: number; arrayBuffer?: () => Promise<ArrayBuffer> } = {}) => {
    const b = typeof body === "string" ? new TextEncoder().encode(body) : body;
    const input = { files: [{ name: "plan.md", size: b.length, arrayBuffer: async () => b.slice().buffer, ...over }], value: "C:\\fakepath\\plan.md" };
    byId("assign-file")!.props.onChange({ currentTarget: input });
    await settle();
    return input;
  };
  const error = () => { const n = byId("assign-file-error"); return n === undefined ? undefined : [n.props.role, n.props.children]; };
  return { ui, byId, field, type, pick, error, sent, picked: () => picked };
}

test("the button opens a hidden file input that takes Markdown and text; both are off while the caller is busy", () => {
  const d = open();
  const input = d.byId("assign-file")!;
  assert.deepEqual([input.type, input.props.type, input.props.hidden, input.props.accept], ["input", "file", true, ".md,.markdown,.txt,text/markdown,text/plain"]);
  d.ui.button("Load a text file…")!.props.onClick(ev());
  assert.equal(d.picked(), 1);
  const off = open(true);
  assert.equal(off.ui.button("Load a text file…")!.props.disabled, true);
  assert.equal(off.byId("assign-file")!.props.disabled, true);
});

test("a picked file fills the empty field, follows typed text, and can be picked again; nothing is sent", async () => {
  const d = open();
  const input = await d.pick("# Plan\r\nstep");
  assert.equal(d.field(), "# Plan\nstep");
  assert.equal(input.value, "", "the same file fires change again");
  await d.pick("more");
  assert.equal(d.field(), "# Plan\nstep\n\nmore");
  assert.equal(d.error(), undefined);
  assert.equal(d.sent.length, 0);
});

test("a refused file says why in an alert and leaves the text; typing or a good file clears it", async () => {
  const d = open();
  d.type("mine");
  await d.pick(new Uint8Array([0xff, 0xfe, 0x00]));
  assert.deepEqual(d.error(), ["alert", "The file is not UTF-8 text."]);
  assert.equal(d.field(), "mine");
  d.type("mine!");
  assert.equal(d.error(), undefined);
  await d.pick("");
  assert.deepEqual(d.error(), ["alert", "The file is empty."]);
  await d.pick("good");
  assert.equal(d.error(), undefined);
});

test("a file too big to fit is never read", async () => {
  const d = open();
  let read = 0;
  await d.pick("x", { size: FILE_BYTES_MAX + 1, arrayBuffer: async () => { read++; return new ArrayBuffer(0); } });
  assert.equal(read, 0);
  assert.match(String(d.error()?.[1]), new RegExp(`${FILE_BYTES_MAX + 1} bytes.*${TEXT_TOTAL_MAX} characters`));
  await d.pick("x", { arrayBuffer: () => Promise.reject(new Error("gone")) });
  assert.deepEqual(d.error(), ["alert", "The file could not be read."]);
});

test("a slow read that ends after the text changed overwrites nothing", async () => {
  const d = open();
  let done = (_: ArrayBuffer): void => {};
  await d.pick("late", { arrayBuffer: () => new Promise<ArrayBuffer>((r) => { done = r; }) });
  d.type("typed meanwhile");
  d.field(); // rendered, as preact would be before a later task
  done(new TextEncoder().encode("late").buffer);
  await settle();
  assert.equal(d.field(), "typed meanwhile");
  assert.deepEqual(d.error(), ["alert", "Nothing was loaded: the form changed while the file was read."]);
});

// [w613e382e-f2]
const submit = (d: ReturnType<typeof open>) => d.byId("assign-submit")!.props.disabled as boolean;
const why = (d: ReturnType<typeof open>) => d.byId("assign-why")!.props.children;
const ctrlEnter = (d: ReturnType<typeof open>) => d.ui.find((n) => n.props.class === "backdrop")!.props.onKeyDown({ key: "Enter", ctrlKey: true, preventDefault() {} });
/** A read that ends when the test says. */
const slow = () => {
  let done = (_: string): void => {}, fail = (): void => {};
  const arrayBuffer = () => new Promise<ArrayBuffer>((r, j) => { done = (s) => r(new TextEncoder().encode(s).buffer as ArrayBuffer); fail = () => j(new Error("gone")); });
  return { arrayBuffer, done: (s: string) => done(s), fail: () => fail() };
};

test("while a file is read nothing is sent, a second pick is ignored, and both end with the read", async () => {
  const d = open();
  d.type("Do this plan:");
  const read = slow();
  await d.pick("x", { arrayBuffer: read.arrayBuffer });
  assert.equal(submit(d), true);
  assert.equal(why(d), "Reading the file…");
  ctrlEnter(d);
  assert.equal(d.sent.length, 0);
  await d.pick("x", { size: FILE_BYTES_MAX + 1 });
  await d.pick("second");
  assert.equal(d.error(), undefined, "the second pick says nothing");
  assert.equal(d.field(), "Do this plan:");
  read.done("plan");
  await settle();
  assert.equal(d.field(), "Do this plan:\n\nplan");
  assert.equal(d.error(), undefined);
  assert.equal(submit(d), false);
  const gone = slow();
  await d.pick("x", { arrayBuffer: gone.arrayBuffer });
  gone.fail();
  await settle();
  assert.equal(submit(d), false, "a failed read gives the button back");
});

test("an open Discard question stays when the file lands", async () => {
  const d = open();
  d.type("mine");
  const read = slow();
  await d.pick("x", { arrayBuffer: read.arrayBuffer });
  d.byId("assign-cancel")!.props.onClick(ev());
  assert.ok(d.byId("assign-confirm"));
  read.done("more");
  await settle();
  assert.ok(d.byId("assign-confirm"), "Discard stays where the finger is");
  assert.equal(d.byId("assign-submit"), undefined);
  assert.equal(d.field(), "mine\n\nmore");
});

// the browser cut a paste without a word; problemOf says "Too long" instead
test("the description takes a paste over the limit and says so", () => {
  const d = open();
  assert.equal(d.byId("assign-text")!.props.maxLength, undefined);
  d.type("x".repeat(TEXT_TOTAL_MAX + 1));
  assert.equal(why(d), `Too long: ${TEXT_TOTAL_MAX + 1} of ${TEXT_TOTAL_MAX} characters.`);
  assert.equal(submit(d), true);
});
