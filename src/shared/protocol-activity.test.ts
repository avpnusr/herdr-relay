// lc65 A3b1: team.activity client message parsing (strict keys, session, hex version).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg } from "./protocol.ts";

const BASE: { t: "team.activity"; session: string } = { t: "team.activity", session: "webui-test-1" };
const ok = (raw: string, expected: unknown): void => {
  const p = parseClientMsg(raw);
  assert.ok(p, `expected parse: ${raw}`);
  assert.deepEqual(p, expected);
};
const bad = (raw: string): void => assert.equal(parseClientMsg(raw), undefined, `expected refusal: ${raw}`);

test("team.activity parses with and without version; version only present when sent; round trip", () => {
  ok(JSON.stringify(BASE), { ...BASE });
  ok(JSON.stringify({ ...BASE, version: "abc123" }), { ...BASE, version: "abc123" });
  const bare = parseClientMsg(JSON.stringify(BASE)) as Record<string, unknown>;
  assert.equal("version" in bare, false, "no version key when absent");
  const parsed = parseClientMsg(JSON.stringify({ ...BASE, version: "abc123" }))!;
  assert.deepEqual(parseClientMsg(JSON.stringify(parsed)), parsed, "round trip");
});

test("team.activity refusals: extra key, bad session, bad version; team.activityx unknown", () => {
  bad(JSON.stringify({ ...BASE, extra: 1 }));
  bad(JSON.stringify({ ...BASE, session: "../x" }));
  bad(JSON.stringify({ ...BASE, session: "" }));
  for (const v of ["", "a".repeat(65), "XYZ", 5, null]) bad(JSON.stringify({ ...BASE, version: v }));
  bad(JSON.stringify({ t: "team.activityx", session: "webui-test-1" }));
  bad(JSON.stringify({ t: "team.activity" }));
});
