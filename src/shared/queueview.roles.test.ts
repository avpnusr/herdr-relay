// lc67 D2: QueueAnswer.roles parser tests (closed keys, <=16 unique ROLE_RE roles, safe ints).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQueueAnswer, type QueueAnswer } from "./queueview.ts";

const base = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ state: "ok", holdAll: false, skipped: 0, workers: [], ...over });

test("valid roles round-trip as fresh objects; only own optional keys kept; old answer has no roles key", () => {
  const roles = [
    { role: "backend", started: 100, workedAt: 200 },
    { role: "reviewer" },
    { role: "architect", workedAt: 5 },
    { role: "tests", started: 0 },
  ];
  const raw = base({ roles });
  const got = parseQueueAnswer(JSON.parse(JSON.stringify(raw)))!;
  assert.ok(got);
  assert.deepEqual(got, raw);
  assert.notEqual(got.roles, raw.roles);
  assert.notEqual(got.roles![0], roles[0]);
  assert.deepEqual(Object.keys(got.roles![0]!), ["role", "started", "workedAt"]);
  assert.deepEqual(Object.keys(got.roles![1]!), ["role"]);
  const old = parseQueueAnswer(JSON.parse(JSON.stringify(base())))!;
  assert.equal(Object.hasOwn(old, "roles"), false);
});

test("roles refusals: shape, count, roles regex, duplicates, times, closed keys, non-ok state", () => {
  const deny = (raw: unknown, label: string): void =>
    assert.equal(parseQueueAnswer(raw), undefined, label);
  for (const bad of [{}, "x", null, 5, true]) deny(base({ roles: bad }), `not array ${JSON.stringify(bad)}`);
  deny(base({ roles: [] }), "empty array");
  deny(base({ roles: Array.from({ length: 17 }, (_, i) => ({ role: `r${i}` })) }), "17 roles");
  const sixteen = Array.from({ length: 16 }, (_, i) => ({ role: `r${i}` }));
  assert.ok(parseQueueAnswer(base({ roles: sixteen })), "16 roles accepted");
  for (const role of ["", "a b", "__proto__", "a/b", 5, null]) deny(base({ roles: [{ role }] }), `role ${JSON.stringify(role)}`);
  deny(base({ roles: [{ role: "backend" }, { role: "backend" }] }), "duplicate role");
  for (const v of [NaN, -1, 1.5, "5", null, 8_640_000_000_000_001]) {
    deny(base({ roles: [{ role: "backend", started: v }] }), `started ${String(v)}`);
    deny(base({ roles: [{ role: "backend", workedAt: v }] }), `workedAt ${String(v)}`);
  }
  deny(base({ roles: [{ role: "backend", extra: 1 }] }), "extra fact key");
  deny(base({ roles: [{ started: 1 }] }), "missing role");
  const protoJson = JSON.parse('[{"role":"backend","__proto__":{}}]');
  deny(base({ roles: protoJson }), "own __proto__ via JSON");
  deny({ state: "none", holdAll: false, skipped: 0, workers: [], roles: [{ role: "backend" }] }, "roles on state none");
});

test("roles array is not shared with the input and bad outer shapes still refused", () => {
  const roles = [{ role: "backend" }];
  const raw = base({ roles });
  const got = parseQueueAnswer(raw) as QueueAnswer;
  assert.ok(got);
  assert.notEqual(got.roles, roles);
  assert.equal(parseQueueAnswer(base({ roles, extra: 1 })), undefined);
});
