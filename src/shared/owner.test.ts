// [lc90-t3] The owner setting `{ name, avatar }`: name "" or a preset-rule name,
// avatar "" or a background-picture v. Strict for file and wire, frozen fresh copies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_OWNER, OWNER_NAME_MAX, validOwner } from "./owner.ts";

test("lc90-t3 owner: default empty, valid name and avatar accepted frozen", () => {
  assert.deepEqual(DEFAULT_OWNER, { name: "", avatar: "" });
  assert.equal(OWNER_NAME_MAX, 40);
  assert.deepEqual(validOwner({ name: "", avatar: "" }), { name: "", avatar: "" });
  const ok = validOwner({ name: "Milo", avatar: "0123456789abcdef" });
  assert.deepEqual(ok, { name: "Milo", avatar: "0123456789abcdef" });
  assert.throws(() => { (ok as { name: string }).name = "x"; }, "frozen");
  assert.deepEqual(validOwner({ name: "a".repeat(40), avatar: "" }), { name: "a".repeat(40), avatar: "" }, "40 chars ok");
});

test("lc90-t3 owner: bad name or avatar refuses, so only the owner key resets", () => {
  for (const bad of [
    null, "x", [], { name: "" }, { avatar: "" }, { name: "", avatar: "", extra: 1 },
    { name: 1, avatar: "" }, { name: "", avatar: 1 },
    { name: "a".repeat(41), avatar: "" },
    { name: "a\nb", avatar: "" },
    { name: "a\u202Eb", avatar: "" }, // bidi override
    { name: "a\u2066b", avatar: "" }, // bidi isolate
    { name: "a\u115Fb", avatar: "" }, // invisible hangul filler
    { name: "a  b", avatar: "" }, // two spaces
    { name: "   ", avatar: "" },
    { name: " Milo", avatar: "" },
    { name: "!!!!", avatar: "" },
    { name: "", avatar: "0123456789ABCDEF" }, // uppercase hex
    { name: "", avatar: "0123456789abcde" }, // short
    { name: "", avatar: "../../etc/passwd" },
  ]) {
    assert.equal(validOwner(bad), undefined, JSON.stringify(bad).slice(0, 80));
  }
});
