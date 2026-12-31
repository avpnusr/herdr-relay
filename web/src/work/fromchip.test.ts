// [w114e39fb-f9] Outside work is marked "From <label>" wherever its record is shown (design 11.1); the label is hostile text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, mount, text } = await import("../setup/uiharness.ts");
const { FromChip } = await import("./parts.tsx");
const { AssignmentRow } = await import("./AssignmentRow.tsx");
const { ActivityEntry } = await import("./ActivityEntry.tsx");
const { assignmentView } = await import("./workmap.ts");
const { readKey, workReads } = await import("./workclient.ts");

const ext = { request: `req_${"a".repeat(22)}`, label: "<img src=x> javascript:alert(1)" };
const wire = (over: object = {}) => ({
  id: "w0123abcd", root: "w0123abcd", title: "Fix the cart", state: "working",
  parts: [{ id: "w0123abcd", member: { name: "Ada", avatar: "ada" }, task: "w0123abcd", state: "working" }],
  buildsOn: [], handoffs: [], reviews: [], decisions: [], messages: [], conversations: [], deliverables: [], fileCount: 0, ts: 1, ...over,
}) as never;
const row = (over: object = {}) => mount(AssignmentRow, { row: assignmentView(wire(over), 2, "shop"), open: false, onToggle() {}, onAction() {}, onAnswer() {}, onMessageLead() {} });

test("the view keeps where outside work came from, and adds nothing without it", () => {
  assert.deepEqual(assignmentView(wire({ ext }), 2, "shop").ext, ext);
  assert.equal("ext" in assignmentView(wire(), 2, "shop"), false);
});

test("the chip links to the request and shows the label as text only", () => {
  const nodes = all(mount(FromChip, { ext }).tree());
  const a = nodes.find((n) => n.type === "a")!;
  assert.equal(a.props.href, `#/agents/${ext.request}`);
  assert.equal(text(a), `From ${ext.label}`);
  assert.equal(nodes.find((n) => n.type === "bdi")!.props.children, ext.label, "isolated: its direction cannot reorder 'From'");
  assert.deepEqual(nodes.filter((n) => Object.values(n.props).some((v) => v === ext.label)).map((n) => n.type), ["bdi"], "no attribute carries the label");
});

test("an outside row has the chip beside its head button, not inside it; other rows are as before", () => {
  const ui = row({ ext });
  assert.deepEqual(ui.of(FromChip).map((n) => n.props.ext), [ext]);
  const head = ui.find((n) => n.type === "button" && n.props.class === "w-row-head")!;
  assert.equal(all(head).some((n) => n.type === FromChip), false, "a link may not sit in a button");
  const plain = row();
  assert.equal(plain.of(FromChip).length, 0);
  assert.equal(plain.find((n) => n.props.class === "w-row-from"), undefined, "no layout change");
});

test("an opened Activity entry of outside work has the chip", () => {
  const facts = { faces: new Map(), keys: new Map(), assignments: new Map(), ctx: { session: "shop", members: new Set(), rootOf: (id: string) => id } } as never;
  const entry = { session: "shop", chain: "w0123abcd", label: "work", head: "Ada started", ts: 1, events: [] } as never;
  const records = mount(ActivityEntry, { entry, facts, open: true, onToggle() {}, followOf: undefined }).find((n) => typeof n.type === "function" && n.type.name === "Records")!;
  const shown = (over: object) => {
    workReads.set(new Map([[readKey({ t: "work.assignment", session: "shop", id: "w0123abcd" }), { phase: "ok", data: { t: "work.assignment", session: "shop", assignment: wire(over), history: [], reviews: [] } as never }]]));
    return mount(records.type as (p: unknown) => unknown, records.props).of(FromChip);
  };
  assert.deepEqual(shown({ ext }).map((n) => n.props.ext), [ext]);
  assert.equal(shown({}).length, 0);
});

test("the chip is never wider than its card and is 44px on a phone", () => {
  const css = readFileSync(new URL("./work.css", import.meta.url), "utf8");
  assert.match(css, /\.w-from \{[^}]*max-width: 100%[^}]*min-height: var\(--tap\)/);
  assert.match(css, /\.w-from > span \{[^}]*min-width: 0[^}]*overflow: hidden[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.w-row-from \{[^}]*contain: inline-size/, "a long label adds nothing to the card's own width");
  assert.match(/@media \(max-width: 719px\) \{([\s\S]*?)\n\}/.exec(css)![1]!, /\.w-from \{[^}]*min-height: 2\.75rem/);
});
