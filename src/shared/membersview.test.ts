// [lc94-p8] The members.state message: what the server sends (from TeamRecord) and what the browser accepts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { membersStateOf, parseMembersState, type MembersState } from "./membersview.ts";
import { parseRecord, type TeamRecord } from "./members.ts";

const record = (): TeamRecord => {
  const r = parseRecord({
    v: 1, session: "shop", dir: "/srv/shop", prefix: "shop", rev: 4, order: ["frontend2", "backend"], sort: "manual",
    lead: { name: "Mara", avatar: "slate", pane: "w1:p1", sessionFile: "/srv/sessions/lead.jsonl", rules: true },
    members: [
      { key: "backend", name: "Kit", avatar: "kit", role: "Backend developer", access: "write", model: "anthropic/m", modelRecorded: true, thinking: "high", prompt: { from: "persona", persona: "backend-developer" }, promptRev: 0, pane: "w1:p2", tab: "w1:t2", sessionFile: "/srv/sessions/b.jsonl", state: "active", joinedAt: 1 },
      { key: "frontend2", name: "Lou", avatar: "kit", role: "UI designer", description: "Screens and layout.", access: "read", model: "anthropic/m", thinking: "off", prompt: { from: "own" }, promptRev: 2, state: "joining", joinedAt: 2, template: "ui-designer" },
    ],
    former: [{ key: "tests", name: "Pia", avatar: "pip", role: "Tester", joinedAt: 1, leftAt: 3, sessionFile: "/srv/sessions/t.jsonl" }],
    history: [{ at: 3, kind: "left", key: "tests" }, { at: 2, kind: "edited", key: "backend", fields: ["name", "avatar"] }],
  });
  assert.ok(r);
  return r;
};
const wire = (s: unknown): unknown => JSON.parse(JSON.stringify(s));

test("a TeamRecord becomes a message without paths, tabs or the folder, and the browser accepts it unchanged", () => {
  const msg = membersStateOf(record());
  assert.doesNotMatch(JSON.stringify(msg), /\/srv|sessionFile|"tab"|"dir"|rules/);
  assert.equal(msg.prefix, "shop", "B28: the wire carries the prefix");
  assert.deepEqual(parseMembersState(wire(msg)), msg);
  assert.deepEqual(msg.lead, { name: "Mara", avatar: "slate" });
  assert.deepEqual([msg.t, msg.session, msg.rev, msg.manageable, msg.sort], ["members.state", "shop", 4, true, "manual"]);
  assert.equal(msg.members[0]!.pane, "w1:p2");
  assert.equal(msg.members[0]!.modelRecorded, true);
  const old = wire(msg) as Record<string, unknown>; delete old.prefix;
  const parsedOld = parseMembersState(old);
  assert.ok(parsedOld);
  assert.equal("prefix" in parsedOld, false, "prefix is optional for older senders");
  assert.deepEqual(parsedOld.members, msg.members);
});

test("a session that cannot be managed: the reason and empty lists, no lead", () => {
  const msg: MembersState = { t: "members.state", session: "box", rev: 0, manageable: "container", members: [], former: [], history: [], order: [], sort: "manual" };
  assert.deepEqual(parseMembersState(wire(msg)), msg);
});

test("unknown keys and wrong values are refused as a whole, never thrown", () => {
  const good = () => wire(membersStateOf(record())) as Record<string, any>;
  const bad: [string, (m: Record<string, any>) => void][] = [
    ["extra top key", (m) => { m.dir = "/srv/shop"; }],
    ["bad prefix", (m) => { m.prefix = "../x"; }],
    ["prefix not a string", (m) => { m.prefix = 5; }],
    ["wrong type", (m) => { m.t = "members.states"; }],
    ["no rev", (m) => { delete m.rev; }],
    ["bad session", (m) => { m.session = "../x"; }],
    ["unknown reason", (m) => { m.manageable = "because"; }],
    ["manageable false", (m) => { m.manageable = false; }],
    ["role text on a member", (m) => { m.members[0].text = "You are…"; }],
    ["path on a member", (m) => { m.members[0].sessionFile = "/srv/x.jsonl"; }],
    ["tab on a member", (m) => { m.members[0].tab = "w1:t2"; }],
    ["path on a former member", (m) => { m.former[0].sessionFile = "/srv/x.jsonl"; }],
    ["hidden character in a name", (m) => { m.members[0].name = "K‮it"; }],
    ["unknown avatar", (m) => { m.members[0].avatar = "owner"; }],
    ["member key lead", (m) => { m.members[0].key = "lead"; }],
    ["order names a stranger", (m) => { m.order = ["nobody"]; }],
    ["former repeats a member", (m) => { m.former[0].key = "backend"; }],
    ["pane on the lead", (m) => { m.lead.pane = "w1:p1"; }],
    ["bad lead name", (m) => { m.lead.name = ""; }],
    ["lead null", (m) => { m.lead = null; }],
    ["members not a list", (m) => { m.members = {}; }],
    ["a null member", (m) => { m.members.push(null); }],
    ["too many members", (m) => { m.members = Array.from({ length: 25 }, (_, i) => ({ ...m.members[0], key: `b${i}` })); m.order = []; }],
  ];
  for (const [why, spoil] of bad) { const m = good(); spoil(m); assert.equal(parseMembersState(m), null, why); }
  for (const v of [null, undefined, 1, "members.state", [], {}]) assert.equal(parseMembersState(v), null);
});

test("[lc94-p16] instructions: in_use / next_task / not_confirmed on members and lead roundtrip; unknown values refused", () => {
  const map = new Map([["backend", "in_use" as const], ["frontend2", "next_task" as const], ["lead", "not_confirmed" as const]]);
  const msg = membersStateOf(record(), true, map);
  assert.equal(msg.members[0]!.instructions, "in_use");
  assert.equal(msg.members[1]!.instructions, "next_task");
  assert.equal(msg.lead!.instructions, "not_confirmed");
  assert.deepEqual(parseMembersState(wire(msg)), msg);
  // absent stays absent, never guessed
  const bare = membersStateOf(record());
  assert.equal("instructions" in bare.members[0]!, false);
  const parsedBare = parseMembersState(wire(bare));
  assert.ok(parsedBare);
  assert.equal("instructions" in parsedBare.members[0]!, false);
  // optional only on lead as well: older lead without it still parses
  const noLeadInstr = wire(msg) as Record<string, any>;
  delete noLeadInstr.lead.instructions;
  const parsedNoLead = parseMembersState(noLeadInstr);
  assert.ok(parsedNoLead);
  assert.equal("instructions" in parsedNoLead.lead!, false);
  for (const bad of ["inuse", "", null, 1, true]) {
    for (const [why, spoil] of [
      ["member", (m: Record<string, any>) => { m.members[0].instructions = bad; }],
      ["lead", (m: Record<string, any>) => { m.lead.instructions = bad; }],
    ] as const) {
      const m = wire(msg) as Record<string, any>;
      spoil(m);
      assert.equal(parseMembersState(m), null, `${why} ${JSON.stringify(bad)}`);
    }
  }
});
