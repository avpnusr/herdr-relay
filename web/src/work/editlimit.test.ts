// [w613e382e-f2] Edit keeps the same total as New assignment: every free text as the assignment would have it after saving.
import { test } from "node:test";
import assert from "node:assert/strict";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { TEXT_TOTAL_MAX } = await import("./assignlogic.ts");
const { EditAssignmentDialog } = await import("./RowDialogs.tsx");

function open(stored: { text?: string; expect?: string; extra?: string }, responsibility?: string) {
  const row = { title: "Plan", parts: [{ id: "a", ...(responsibility !== undefined ? { responsibility } : {}) }] };
  const detail = { owned: true, text: "", expect: "", extra: "", ...stored };
  const ui = mount(EditAssignmentDialog, { row: row as never, detail, readError: undefined, onRetry() {}, busy: false, error: undefined, onSubmit() {}, onClose() {} });
  const footer = () => all(ui.find((n) => n.props.testid === "mission-edit-assignment")!.props.footer);
  const save = () => footer().find((n) => n.props["data-testid"] === "mission-edit-save")!.props.disabled as boolean;
  const long = () => footer().filter((n) => n.type === "p").map(text).find((s) => s.startsWith("Too long"));
  const type = (field: string, value: string) => ui.find((n) => n.props["data-testid"] === `mission-edit-${field}`)!.props.onInput(ev(value));
  return { save, long, type };
}
const x = (n: number) => "x".repeat(n);
const tooLong = (n: number) => `Too long: ${n} of ${TEXT_TOTAL_MAX} characters.`;

test("a new field counts together with the stored ones", () => {
  const d = open({ text: x(TEXT_TOTAL_MAX) });
  d.type("extra", "more");
  assert.equal(d.long(), tooLong(TEXT_TOTAL_MAX + 4));
  assert.equal(d.save(), true);
  d.type("extra", "");
  assert.equal(d.long(), undefined);
});

test("exactly the limit saves; surrounding space does not count; an emptied description keeps the stored one", () => {
  const d = open({ text: x(TEXT_TOTAL_MAX - 10), expect: x(4) });
  d.type("extra", `  ${x(6)}  `);
  assert.equal(d.long(), undefined);
  assert.equal(d.save(), false);
  d.type("text", "");
  d.type("extra", x(7));
  assert.equal(d.long(), tooLong(TEXT_TOTAL_MAX + 1));
});

test("the responsibility of a part counts too", () => {
  const d = open({ text: x(TEXT_TOTAL_MAX - 10) }, x(9));
  d.type("extra", x(2));
  assert.equal(d.long(), tooLong(TEXT_TOTAL_MAX + 1));
  assert.equal(d.save(), true);
});
