// lc62 W1.4a: callerOf, the pure pane -> team identity rule. No fs, no home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { callerOf, type Team } from "./queuefile.ts";

const team = (o: Partial<Team> = {}): Team => ({
  leadPane: "w1:p1",
  leadTerminal: "term_lead",
  prefix: "team",
  roles: {
    backend: { pane: "w1:p2", terminal: "t1" },
    frontend: { pane: "w1:p3", terminal: "t2" },
    tests: { pane: "w1:p4", terminal: "t3" },
  },
  ...o,
});

test("callerOf: the lead pane is lead", () => {
  assert.deepEqual(callerOf(team(), "w1:p1"), { who: "lead" });
});

test("callerOf: a worker pane resolves to its role (first matching own key)", () => {
  assert.deepEqual(callerOf(team(), "w1:p2"), { who: "role", role: "backend" });
  assert.deepEqual(callerOf(team(), "w1:p4"), { who: "role", role: "tests" });
  const dup = team({ roles: { backend: { pane: "w1:p9", terminal: "t1" }, frontend: { pane: "w1:p9", terminal: "t2" } } });
  assert.deepEqual(callerOf(dup, "w1:p9"), { who: "role", role: "backend" }, "the first role key wins");
});

test("callerOf: a stranger pane is undefined", () => {
  assert.equal(callerOf(team(), "w1:p9"), undefined);
});

test("callerOf: an empty string or non-string pane is undefined", () => {
  assert.equal(callerOf(team(), ""), undefined);
  assert.equal(callerOf(team(), 5 as never), undefined);
  assert.equal(callerOf(team(), null as never), undefined);
  assert.equal(callerOf(team(), undefined as never), undefined);
});

test("callerOf: a role whose pane equals the lead pane resolves to lead (lead wins)", () => {
  const t = team({ roles: { backend: { pane: "w1:p1", terminal: "t1" } } });
  assert.deepEqual(callerOf(t, "w1:p1"), { who: "lead" });
});

test("callerOf: an inherited key on the roles object never matches", () => {
  const roles = Object.create({ ghost: { pane: "w1:p9", terminal: "t9" } }) as Team["roles"];
  roles.backend = { pane: "w1:p2", terminal: "t1" };
  const t = team({ roles });
  assert.equal(callerOf(t, "w1:p9"), undefined, "inherited role key ignored");
  assert.deepEqual(callerOf(t, "w1:p2"), { who: "role", role: "backend" });
});
