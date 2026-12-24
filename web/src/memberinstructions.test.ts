// [lc94-p16] Role instruction status in the drawer, and why an unknown member cannot be removed now.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { membersStateOf } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import { offerOf, type Facts } from "./memberremove.ts";
import { feedMembers, memberOf, members, resetMembers } from "./members.ts";
import { instructionsText } from "./room/drawer.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");

test("the three states have the design's words; an absent one has none", () => {
  assert.equal(instructionsText("in_use"), "Role instructions: in use");
  assert.equal(instructionsText("next_task"), "Role instructions: apply with the next task");
  assert.equal(instructionsText("not_confirmed"), "Role instructions: not confirmed");
  assert.equal(instructionsText(undefined), undefined);
});

test("members.state keeps the status of a member and of the lead", () => {
  resetMembers();
  const r = parseRecord({ v: 1, session: "shop", dir: "/x", prefix: "shop", rev: 1, order: ["backend"], sort: "manual", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: true }, former: [], history: [],
    members: [{ key: "backend", name: "Kit", avatar: "kit", role: "Developer", access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1, pane: "w1:p2" }] })!;
  const s = membersStateOf(r, true);
  feedMembers({ ...s, members: [{ ...s.members[0]!, instructions: "next_task" }], lead: { ...s.lead!, instructions: "in_use" } });
  assert.equal(memberOf("shop", "backend") && members.get().get("shop")!.members[0]!.instructions, "next_task");
  assert.equal(members.get().get("shop")!.lead!.instructions, "in_use");
});

test("the drawer draws the line only when there is one, and says what 'in use' does not prove", () => {
  const ov = read("room/OverviewTab.tsx");
  assert.match(ov, /instructionsText\(instructions\)/);
  assert.match(ov, /instructions === "in_use" && <p [^>]*>"In use" means they are in the prompt, not that the model follows them\.<\/p>/);
  assert.match(read("room/AgentDrawer.tsx"), /own\?\.key === "lead" \? team\?\.lead\?\.instructions : member\?\.instructions/);
});

test("status unknown: nothing is removed as offline or now, and the dialog says why", () => {
  const facts = { status: "unknown", openAssignments: [], queuedBriefs: [] } as unknown as Facts;
  assert.deepEqual(offerOf(facts), { free: false, now: false, move: false, whenFree: true, offline: false, reassign: [] });
  assert.match(read("RemoveDialog.tsx"), /r\.facts\.status === "unknown" && <p data-testid="remove-unknown">/);
});
