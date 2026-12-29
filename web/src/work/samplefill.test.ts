// [lc130-u3b] The empty first-task form offers the sample task; it only fills the field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { ev, mount } = await import("../setup/uiharness.ts");
const { initialForm } = await import("./assignlogic.ts");
const { AssignmentDialog } = await import("./AssignmentDialog.tsx");
const { SAMPLE_TASK } = await import("../team.ts");
const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("offered only from the first-task hint and only while the text is empty; the owner sends", () => {
  (globalThis as unknown as { document: unknown }).document = { activeElement: null, querySelector: () => null };
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
  const sent: unknown[] = [];
  const props = { members: [], lead: { name: "Lead", avatar: "milo", working: false }, missions: [], onSubmit: (d: unknown) => sent.push(d), onClose() {} };
  // the dialog's own element: no parent (nothing to lock), a textarea that takes the focus
  let focused = 0;
  const dom = () => ({ parentElement: null, classList: { contains: () => false }, contains: () => true, querySelector: () => ({ focus: () => { focused++; } }) });
  const plain = mount(AssignmentDialog, { ...props, initial: {} }, dom);
  assert.equal(plain.button("Use the sample task"), undefined);
  const ui = mount(AssignmentDialog, { ...props, initial: { sample: true as const } }, dom);
  ui.tree();
  focused = 0;
  ui.button("Use the sample task")!.props.onClick(ev());
  assert.equal(focused, 1, "the button leaves: the focus goes to the field");
  assert.equal(ui.find((n) => n.props["data-testid"] === "assign-text")!.props.value, SAMPLE_TASK);
  assert.equal(ui.button("Use the sample task"), undefined);
  assert.equal(sent.length, 0);
  assert.deepEqual(initialForm({ sample: true }, []), initialForm({}, []), "the form itself starts empty");
});

test("guard: the first-task hint asks for it", () => {
  assert.match(src("../setup/FirstTaskHint.tsx"), /openAssign\(session, \{ sample: true \}\)/);
});
