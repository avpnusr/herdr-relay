import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXED_PEOPLE, fixedPerson } from "./people.ts";
import { isValidAvatarId, isValidMemberName, isValidRoleLabel } from "./members.ts";
import { PERSONAS } from "../../web/src/room/personas.ts";
import { roleLabel } from "../../web/src/room/rolelabel.ts";

test("every fixed person is valid record data and equals what the browser shows today", () => {
  assert.deepEqual(FIXED_PEOPLE.map((x) => [x.key, x.name, x.avatar]), PERSONAS.map((x) => [x.role, x.name, x.file]));
  for (const x of FIXED_PEOPLE) {
    assert.ok(isValidMemberName(x.name) && isValidAvatarId(x.avatar) && isValidRoleLabel(x.role), x.key);
    assert.equal(x.role, roleLabel(x.key), x.key);
  }
});

test("builder is Kit; an unknown key has no person", () => {
  assert.deepEqual(fixedPerson("builder"), { key: "builder", name: "Kit", avatar: "kit", role: "Builder" });
  assert.equal(fixedPerson("frontend2"), undefined);
  assert.equal(fixedPerson("toString"), undefined);
});
