// lc98-w1c: Team Room 3.0 ws protocol types and strict parsers on both sides.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WORK_ANSWER_MAX_BYTES, WORK_ASSIGNMENTS_MAX, WORK_DELIVERABLES_MAX, WORK_JOURNAL_MAX, WORK_MISSIONS_MAX, WORK_TEXT_MAX,
  WORK_RESULT_CODES, WORK_CLIENT_TYPES, JOURNAL_KINDS, parseWorkClientMsg, parseWorkServerMsg,
  type WorkClientMsg, type WorkServerMsg,
} from "./workproto.ts";
import { parseClientMsg, type ClientMsg, type ServerMsg } from "./protocol.ts";

const S = "shop";
const OP = "0123456789abcdef";
const ID = "aaaaaa01";
const MID = "m-1a2b3c4d";
const SHA = "a".repeat(64);

test("[lc98-w1c] module exists with the protocol constants", () => {
  assert.equal(WORK_ANSWER_MAX_BYTES, 512 * 1024);
  assert.equal(WORK_MISSIONS_MAX, 200);
  assert.equal(WORK_ASSIGNMENTS_MAX, 400);
  assert.equal(WORK_DELIVERABLES_MAX, 200);
  assert.equal(WORK_JOURNAL_MAX, 400);
  assert.ok(WORK_RESULT_CODES.includes("no_team") && WORK_RESULT_CODES.includes("open_work") && WORK_RESULT_CODES.includes("changed"));
});

const T = 1_765_950_000_000;
const FILE = { name: "report.md", sha: SHA, size: 42 };
const PERSON = { name: "Pip", avatar: "pip" };
const DECISION = { id: ID, text: "Which one?", options: ["A", "B"], ts: T };
const ASSIGNMENT_VIEW = {
  id: ID, root: ID, title: "Do the work", state: "working", reason: "busy",
  parts: [{ id: ID, task: "t1", member: PERSON, state: "working", reason: "busy", responsibility: "API", idle: true }],
  meta: "Normal priority", text: "Do it", expect: "Tests pass",
  buildsOn: ["Do the work"], handoffs: ["Pip handed it to Kit"], reviews: ["Remy approved"],
  decisions: [DECISION], messages: [{ from: "Pip", to: "Kit", ts: T, text: "Hello" }],
  conversations: [{ name: "Pip", href: "#/s/shop/p/p1" }], deliverables: [{ title: "Do the work", href: "#/s/shop/deliverables/aaaaaa01" }],
  historyHref: "#/s/shop/activity?assignment=aaaaaa01", fileCount: 1, mission: MID, worker: "backend", ts: T,
  usage: { atLeast: 1.2, from: 3, of: 5 },
};
const DELIVERABLE = {
  id: ID, title: "Do the work", mission: MID, worker: "backend", workerName: "Pip", workerRole: "Backend", workerAvatar: "pip",
  ts: T, rev: 1, newest: 2, state: "ready_for_review", reason: "busy", files: [FILE],
  history: [{ rev: 1, verdict: "approved", by: "Pip", owner: true, ts: T, note: "Looks good", digest: SHA }],
  digest: SHA, fileCount: 1,
};
const CHAIN_ITEM = {
  id: ID, task: "t1", worker: "backend", from: "lead", by: "lead", kind: "task", title: "Do the work", ts: T,
  entryId: ID, sentAt: T, doneAt: T, doneSummary: "Done", cancelTs: T, cancelFinal: true, dropped: true,
  revises: "bbbbbbb2", replaces: "bbbbbbb3", parent: "t0", mission: MID, verdict: "approved", brief: "Brief text",
};
const REVISION = { root: ID, rev: 1, assignmentId: ID, files: [FILE], doneSummary: "Done", at: T, doneAt: T, digest: SHA };
const REVIEW = { ts: T, op: OP, a: ID, rev: 1, digest: SHA, verdict: "approved" };
const HISTORY = {
  kind: "reassign", ts: T, id: ID, worker: "frontend", from: "lead", title: "Retry", summary: "Moved",
  files: [FILE], replaces: "bbbbbbb2", revises: "bbbbbbb3", final: true, verdict: "changes", late: true,
};
const JOURNAL = { ts: T, kind: "assigned", actor: "Pip", to: "Kit", assignment: ID, mission: MID, title: "Do the work", text: "Handed over" };
const MISSION_CARD = {
  id: MID, title: "Ship it", objective: "Make the release", status: "active",
  lead: PERSON, participants: [PERSON], progress: { completed: 1, total: 2, incomplete: true },
  decisions: 1, blockers: [{ id: ID, title: "Do the work", kind: "wait", note: "Waiting" }], deliverables: 1,
  update: { text: "Working on it", ts: T },
};
const MISSION_DETAIL = {
  id: MID, title: "Ship it", objective: "Make the release", criteria: ["Tests pass"], met: ["Tests pass"],
  state: "completed", rev: 1, ideas: [ID], labels: ["Ship"], createdAt: T, updatedAt: T, status: "needs_attention",
  lead: PERSON, participants: [{ ...PERSON, role: "Backend", former: true }],
  briefing: { lead: "Milo says hi", records: "One result is ready" }, progress: { completed: 1, total: 2 },
  wrapping: true, assignments: [ASSIGNMENT_VIEW], asks: [DECISION], deliverables: [DELIVERABLE],
  events: [{ t: "mission.create", ts: T, op: OP, id: MID, title: "Ship it", objective: "Make the release" }],
  usage: null,
};

const CLIENT_OK: Record<string, WorkClientMsg> = {
  "assign.create": {
    t: "assign.create", session: S, op: OP, title: "Ship it", text: "Do the work", expect: "Tests pass", extra: "Keep it small",
    to: [{ key: "backend", part: "API" }, { key: "frontend" }], pri: "high", start: "now", mission: MID, idea: ID, replaces: "bbbbbbb2",
    approval: true, review: "reviewer", steerLead: true,
  },
  "assign.create.lead": { t: "assign.create", session: S, op: OP, title: "", text: "x", to: "lead", pri: "normal", start: "free", newMission: "Ship it", approval: false },
  "assign.edit": { t: "assign.edit", session: S, op: OP, id: ID, title: "Retry", text: "New text", expect: "New expect", extra: "New extra", pri: "low", mission: null, approval: true, review: null },
  "assign.move": { t: "assign.move", session: S, op: OP, id: ID, to: "lead" },
  "assign.move.members": { t: "assign.move", session: S, op: OP, id: ID, to: [{ key: "backend", part: "API" }] },
  "assign.cancel": { t: "assign.cancel", session: S, op: OP, id: ID, mode: "final" },
  "mission.create": { t: "mission.create", session: S, op: OP, title: "Ship it", objective: "Make the release", criteria: ["Tests pass"], ideas: [ID], labels: ["Ship"] },
  "mission.create.min": { t: "mission.create", session: S, op: OP, title: "Ship it", objective: "Make the release" },
  "mission.edit": { t: "mission.edit", session: S, op: OP, id: MID, rev: 1, title: "Ship it now", objective: "New objective", criteria: [], ideas: [], labels: [] },
  "mission.state": { t: "mission.state", session: S, op: OP, id: MID, to: "completed", criteria: ["Tests pass"] },
  "mission.link": { t: "mission.link", session: S, op: OP, id: MID, assignment: ID, on: true },
  "review.approve": { t: "review.approve", session: S, op: OP, a: ID, rev: 1, digest: SHA },
  "review.changes": { t: "review.changes", session: S, op: OP, a: ID, rev: 1, digest: SHA, note: "Fix it", to: "backend" },
  "ask.close": { t: "ask.close", session: S, op: OP, ask: ID },
  "work.sub": { t: "work.sub", session: S },
  "work.unsub": { t: "work.unsub", session: S },
  "work.missions": { t: "work.missions", session: S },
  "work.mission": { t: "work.mission", session: S, id: MID },
  "work.assignment": { t: "work.assignment", session: S, id: ID },
  "work.deliverables": { t: "work.deliverables", session: S, before: T, mission: MID, assignment: ID, member: "backend", state: "approved", q: "report" },
  "work.journal": { t: "work.journal", session: S, from: T - 10, to: T, before: T, mission: MID, assignment: ID, member: "lead", kind: "completed", category: "results", q: "report" },
  "work.members": { t: "work.members", session: S },
  "work.decisions": { t: "work.decisions", session: S },
};

const SERVER_OK: Record<string, unknown> = {
  "work.head": { t: "work.head", session: S, rev: 3 },
  "work.result": {
    t: "work.result", op: OP, ok: true, ids: [ID],
    perMember: [{ key: "backend", ok: true, id: ID, task: "t1", code: "busy", notice: "Queued" }],
  },
  "work.members": {
    t: "work.members", session: S,
    members: [{ key: "backend", name: "Kit", role: "Backend", avatar: "kit", availability: "Free", disabled: "Foreign", note: "Milo records the result" }],
    lead: { name: "Milo", avatar: "milo", working: false }, why: "No team here",
  },
  "work.missions": { t: "work.missions", session: S, missions: [MISSION_CARD], assignments: [ASSIGNMENT_VIEW], more: true, notice: "Partial history" },
  "work.mission": { t: "work.mission", session: S, mission: MISSION_DETAIL, more: true, notice: "Partial history" },
  "work.assignment": {
    t: "work.assignment", session: S, id: ID, root: ID, assignment: ASSIGNMENT_VIEW, brief: "Brief text",
    chain: [CHAIN_ITEM], revisions: [REVISION], reviews: [REVIEW], history: [HISTORY], more: true, notice: "Partial history",
  },
  "work.deliverables": { t: "work.deliverables", session: S, items: [DELIVERABLE], more: true, notice: "Partial history" },
  "work.journal": { t: "work.journal", session: S, events: [JOURNAL], more: true },
  "work.decisions": {
    t: "work.decisions", session: S, state: "ok",
    asks: [{ id: ID, text: "Which one?", options: ["A", "B"], task: "t1", since: T }],
    results: [{ id: "bbbbbbb2", title: "Do the work", member: PERSON, at: T, changes: true }],
    lead: { name: "Milo", avatar: "milo" }, leadPane: "w1:p2", unpaired: 1, more: true, notice: "Partial history",
  },
  "work.decisions.container": { t: "work.decisions", session: S, state: "container", notice: "Only blocked agents" },
  "work.decisions.unreadable": { t: "work.decisions", session: S, state: "unreadable" },
};

test("[lc98-w1c] every client message round-trips through workproto and parseClientMsg", () => {
  for (const [name, msg] of Object.entries(CLIENT_OK)) {
    const raw = JSON.stringify(msg);
    assert.deepEqual(parseWorkClientMsg(raw), msg, `${name} workproto`);
    assert.deepEqual(parseClientMsg(raw), msg, `${name} protocol`);
  }
});

test("[lc98-w4d] assign.edit accepts empty expect and extra as clear; assign.create carries replaces", () => {
  const edit = { t: "assign.edit", session: S, op: OP, id: ID, expect: "", extra: "" };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(edit)), edit);
  assert.deepEqual(parseClientMsg(JSON.stringify(edit)), edit);
  const create = { ...(CLIENT_OK["assign.create"] as Record<string, unknown>), replaces: "bbbbbbb2" };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(create)), create);
  assert.equal(parseWorkClientMsg(JSON.stringify({ ...create, replaces: "XYZ" })), undefined);
});

test("[lc98-w1c] every server answer round-trips through parseWorkServerMsg", () => {
  for (const [name, msg] of Object.entries(SERVER_OK)) {
    assert.deepEqual(parseWorkServerMsg(JSON.stringify(msg)), msg, name);
  }
});

test("[lc98-w1c] writes with limits and result codes refuse bad shapes", () => {
  const bad = (over: Record<string, unknown>, base: unknown = CLIENT_OK["assign.create"]!) =>
    assert.equal(parseWorkClientMsg(JSON.stringify({ ...(base as Record<string, unknown>), ...over })), undefined, JSON.stringify(over).slice(0, 120));
  bad({ extra: 1 });
  bad({ session: "../x" });
  bad({ op: "XYZ" });
  bad({ title: "bad <title>" });
  bad({ text: "" });
  bad({ text: "x".repeat(64_001) });
  bad({ expect: "x".repeat(64_001) });
  bad({ text: "a".repeat(64_000), extra: "b" }, { ...CLIENT_OK["assign.create"], expect: undefined, to: "lead", extra: "b" });
  bad({ pri: "urgent" });
  bad({ start: "soon" });
  bad({ to: "someone" });
  bad({ to: [] });
  bad({ to: [{ key: "backend" }, { key: "backend" }] });
  bad({ to: [{ key: "lead" }] });
  bad({ to: [{ key: "backend", part: "x".repeat(64_001) }] });
  bad({ to: [{ key: "backend", other: 1 }] });
  bad({ mission: "Ship release" });
  bad({ mission: MID, newMission: "Other" });
  bad({ newMission: "" });
  bad({ idea: "XYZ" });
  bad({ replaces: "XYZ" });
  bad({ approval: "true" });
  bad({ review: "a b" });
  bad({ steerLead: false });
  bad({ mission: MID }, { ...CLIENT_OK["assign.create"], newMission: "Other" });
  for (const over of [{ id: "XYZ" }, { title: "bad <" }, { pri: "x" }, { mission: "bad" }, { review: "a b" }, { text: "x".repeat(64_001) }]) {
    bad(over, CLIENT_OK["assign.edit"]!);
  }
  bad({}, { t: "assign.edit", session: S, op: OP, id: ID } as unknown as WorkClientMsg);
  for (const over of [{ id: "XYZ" }, { to: [] }, { to: "x" }, { extra: 1 }]) bad(over, CLIENT_OK["assign.move"]!);
  for (const over of [{ id: "XYZ" }, { mode: "now" }, { extra: 1 }]) bad(over, CLIENT_OK["assign.cancel"]!);
  for (const over of [{ title: "" }, { objective: "x".repeat(2001) }, { criteria: Array(11).fill("c") }, { criteria: ["c".repeat(201)] }, { ideas: ["XYZ"] }, { labels: ["a  b"] }, { extra: 1 }]) {
    bad(over, CLIENT_OK["mission.create"]!);
  }
  for (const over of [{ rev: 0 }, { title: "" }, { criteria: Array(11).fill("c") }, { extra: 1 }]) bad(over, CLIENT_OK["mission.edit"]!);
  bad({}, { t: "mission.edit", session: S, op: OP, id: MID, rev: 1 } as unknown as WorkClientMsg);
  for (const over of [{ to: "done" }, { id: "m-1" }, { criteria: Array(11).fill("c") }, { extra: 1 }]) bad(over, CLIENT_OK["mission.state"]!);
  for (const over of [{ on: "yes" }, { id: "m-1" }, { assignment: "XYZ" }, { extra: 1 }]) bad(over, CLIENT_OK["mission.link"]!);
  for (const over of [{ digest: "abc" }, { rev: 0 }, { a: "XYZ" }, { extra: 1 }]) bad(over, CLIENT_OK["review.approve"]!);
  for (const over of [{ note: "" }, { note: "x".repeat(4001) }, { to: "a b" }, { extra: 1 }]) bad(over, CLIENT_OK["review.changes"]!);
});

test("[lc98-w1c] reads have closed bounds and filter shapes", () => {
  const bad = (msg: unknown, why = "") => assert.equal(parseWorkClientMsg(JSON.stringify(msg)), undefined, why || JSON.stringify(msg));
  for (const msg of [CLIENT_OK["work.sub"]!, CLIENT_OK["work.missions"]!, CLIENT_OK["work.members"]!]) {
    bad({ ...msg, extra: 1 });
    bad({ ...msg, session: "../x" });
    bad((({ session: _s, ...rest }) => rest)(msg as Record<string, unknown>));
  }
  bad({ t: "work.mission", session: S, id: "m-1" });
  bad({ t: "work.mission", session: S, id: MID, extra: 1 });
  bad({ t: "work.assignment", session: S, id: "XYZ" });
  bad({ t: "work.assignment", session: S, id: ID, extra: 1 });
  for (const over of [{ before: -1 }, { mission: "bad" }, { assignment: "XYZ" }, { member: "a b" }, { state: "done" }, { q: "x".repeat(201) }, { extra: 1 }]) bad({ ...CLIENT_OK["work.deliverables"]!, ...over });
  const typed = parseWorkClientMsg(JSON.stringify({ ...CLIENT_OK["work.deliverables"]!, type: "markdown" }));
  assert.equal(typed?.t, "work.deliverables");
  assert.equal((typed as { type?: string } | undefined)?.type, "markdown");
  bad({ ...CLIENT_OK["work.deliverables"]!, type: "html" });
  for (const over of [{ from: -1 }, { from: T, to: T - 1 }, { before: -1 }, { mission: "bad" }, { assignment: "XYZ" }, { member: "a b" }, { kind: "nudge" }, { category: "all_work" }, { q: "x".repeat(201) }, { extra: 1 }]) bad({ ...CLIENT_OK["work.journal"]!, ...over });
  bad({ t: "work.unknown", session: S });
  assert.equal(parseWorkClientMsg(JSON.stringify({ ...CLIENT_OK["work.members"], x: "y".repeat(300 * 1024) })), undefined);
});

test("[lc98-w1c] every server answer refuses extra keys, bad required fields/states/files and oversized frames", () => {
  const bad = (msg: unknown, why = "") => assert.equal(parseWorkServerMsg(JSON.stringify(msg)), undefined, why || JSON.stringify(msg).slice(0, 140));
  for (const [name, msg] of Object.entries(SERVER_OK)) {
    const o = msg as Record<string, unknown>;
    bad({ ...o, extra: 1 }, `${name}: extra key`);
    bad({ ...o, t: "work.nope" }, `${name}: unknown t`);
  }
  bad({ t: "work.head", session: S, rev: -1 });
  bad({ t: "work.head", session: S, rev: 1, extra: 1 });
  bad({ t: "work.result", op: "XYZ", ok: true });
  bad({ t: "work.result", op: OP, ok: true, code: "nope" });
  bad({ t: "work.result", op: OP, ok: true, ids: ["XYZ"] });
  bad({ t: "work.result", op: OP, ok: true, perMember: [{ key: "backend", ok: true, code: "nope" }] });
  bad({ ...SERVER_OK["work.members"] as object, members: [{ key: "a b", name: "Kit", role: "Backend", avatar: "kit", availability: "Free" }] });
  bad({ ...SERVER_OK["work.members"] as object, members: [{ key: "backend", name: "Kit <x>", role: "Backend", avatar: "kit", availability: "Free" }] });
  bad({ ...SERVER_OK["work.members"] as object, members: [{ key: "backend", name: "Kit", role: "Backend", avatar: "nope", availability: "Free" }] });
  bad({ ...SERVER_OK["work.members"] as object, members: [{ key: "backend", name: "Kit", role: "Backend", avatar: "kit", availability: "Free" }, { key: "backend", name: "Pip", role: "Tester", avatar: "pip", availability: "Free" }] });
  // overview caps and states
  bad({ ...SERVER_OK["work.members"] as object, members: Array.from({ length: 25 }, (_, i) => ({ key: `m${i}`, name: "Kit", role: "Backend", avatar: "kit", availability: "Free" })) });
  bad({ ...SERVER_OK["work.missions"] as object, more: false });
  bad({ ...SERVER_OK["work.missions"] as object, notice: "Bad\nnotice" });
  bad({ ...SERVER_OK["work.missions"] as object, assignments: [{ ...ASSIGNMENT_VIEW, state: "finished" }] });
  bad({ ...SERVER_OK["work.missions"] as object, assignments: [{ ...ASSIGNMENT_VIEW, parts: [] }] });
  bad({ ...SERVER_OK["work.missions"] as object, assignments: [{ ...ASSIGNMENT_VIEW, fileCount: -1 }] });
  bad({ ...SERVER_OK["work.missions"] as object, missions: [{ ...MISSION_CARD, status: "open" }] });
  bad({ ...SERVER_OK["work.missions"] as object, missions: [{ ...MISSION_CARD, progress: { completed: 3, total: 2 } }] });
  bad({ ...SERVER_OK["work.missions"] as object, missions: Array.from({ length: WORK_MISSIONS_MAX + 1 }, () => MISSION_CARD) });
  bad({ ...SERVER_OK["work.missions"] as object, assignments: Array.from({ length: WORK_ASSIGNMENTS_MAX + 1 }, () => ASSIGNMENT_VIEW) });
  // mission detail
  bad({ ...SERVER_OK["work.mission"] as object, mission: { ...MISSION_DETAIL, state: "done" } });
  bad({ ...SERVER_OK["work.mission"] as object, mission: { ...MISSION_DETAIL, status: "done" } });
  bad({ ...SERVER_OK["work.mission"] as object, mission: { ...MISSION_DETAIL, events: [{ t: "nudge" }] } });
  bad({ ...SERVER_OK["work.mission"] as object, mission: { ...MISSION_DETAIL, criteria: Array(11).fill("c") } });
  // assignment detail
  bad({ ...SERVER_OK["work.assignment"] as object, id: "XYZ" });
  bad({ ...SERVER_OK["work.assignment"] as object, revisions: [{ ...REVISION, digest: "abc" }] });
  bad({ ...SERVER_OK["work.assignment"] as object, revisions: [{ ...REVISION, files: [{ name: "../x.md", sha: SHA, size: 1 }] }] });
  bad({ ...SERVER_OK["work.assignment"] as object, reviews: [{ ...REVIEW, verdict: "ok" }] });
  bad({ ...SERVER_OK["work.assignment"] as object, chain: [{ ...CHAIN_ITEM, kind: "nudge" }] });
  bad({ ...SERVER_OK["work.assignment"] as object, history: [{ ...HISTORY, kind: "nudge" }] });
  // deliverables
  bad({ ...SERVER_OK["work.deliverables"] as object, items: [{ ...DELIVERABLE, workerAvatar: "nope" }] });
  bad({ ...SERVER_OK["work.deliverables"] as object, items: [{ ...DELIVERABLE, rev: 3, newest: 2 }] });
  bad({ ...SERVER_OK["work.deliverables"] as object, items: [{ ...DELIVERABLE, files: [{ name: "x", sha: "abc", size: 1 }] }] });
  bad({ ...SERVER_OK["work.deliverables"] as object, items: [{ ...DELIVERABLE, history: [{ ...DELIVERABLE.history[0]!, verdict: "maybe" }] }] });
  // journal
  bad({ ...SERVER_OK["work.journal"] as object, events: [{ ...JOURNAL, kind: "nudge" }] });
  bad({ ...SERVER_OK["work.journal"] as object, events: [{ ...JOURNAL, assignment: "XYZ" }] });
  bad({ ...SERVER_OK["work.journal"] as object, events: [{ ...JOURNAL, actor: "Bad\nActor" }] });
  // 512 KiB answer cap checked before parse
  const huge = '{"t":"work.head","session":"shop","rev":1,"pad":"' + "x".repeat(WORK_ANSWER_MAX_BYTES) + '"}';
  assert.ok(Buffer.byteLength(huge) > WORK_ANSWER_MAX_BYTES);
  assert.equal(parseWorkServerMsg(huge), undefined);
});

test("[lc98-w1c] pane.prompt optional ask is strict and absent when not sent", () => {
  const base = { t: "pane.prompt", session: S, pane: "w1:p1", instance: "i-1", gen: "abcd1234", text: "yes" };
  const bare = parseClientMsg(JSON.stringify(base)) as unknown as Record<string, unknown>;
  assert.equal("ask" in bare, false);
  assert.deepEqual(parseClientMsg(JSON.stringify({ ...base, ask: ID })), { ...base, ask: ID });
  for (const ask of ["XYZ", "aaaaaa0", "AAAAAA01", 5, null]) {
    assert.equal(parseClientMsg(JSON.stringify({ ...base, ask })), undefined, `ask ${String(ask)}`);
  }
  assert.equal(parseClientMsg(JSON.stringify({ ...base, extra: 1 })), undefined);
});

const CLIENT_REQUIRED: Record<string, string[]> = {
  "assign.create": ["session", "op", "title", "text", "to", "pri", "start", "approval"],
  "assign.edit": ["session", "op", "id"],
  "assign.move": ["session", "op", "id", "to"],
  "assign.cancel": ["session", "op", "id", "mode"],
  "mission.create": ["session", "op", "title", "objective"],
  "mission.edit": ["session", "op", "id", "rev"],
  "mission.state": ["session", "op", "id", "to"],
  "mission.link": ["session", "op", "id", "assignment", "on"],
  "review.approve": ["session", "op", "a", "rev", "digest"],
  "review.changes": ["session", "op", "a", "rev", "digest", "note"],
  "work.sub": ["session"], "work.unsub": ["session"], "work.missions": ["session"], "work.members": ["session"],
  "work.mission": ["session", "id"], "work.assignment": ["session", "id"],
  "work.deliverables": ["session"], "work.journal": ["session", "from", "to"],
  "work.decisions": ["session"],
};
const SERVER_REQUIRED: Record<string, string[]> = {
  "work.head": ["session", "rev"],
  "work.result": ["op", "ok"],
  "work.members": ["session", "members"],
  "work.missions": ["session", "missions", "assignments"],
  "work.mission": ["session", "mission"],
  "work.assignment": ["session", "id", "root", "assignment", "chain", "revisions", "reviews", "history"],
  "work.deliverables": ["session", "items"],
  "work.journal": ["session", "events"],
  "work.decisions": ["session", "state", "asks", "results"],
};

test("[lc98-w1c] every message refuses a missing required field", () => {
  for (const [name, keys] of Object.entries(CLIENT_REQUIRED)) {
    const base = CLIENT_OK[name] as unknown as Record<string, unknown>;
    for (const k of keys) {
      const { [k]: _gone, ...rest } = base;
      assert.equal(parseWorkClientMsg(JSON.stringify(rest)), undefined, `client ${name} without ${k}`);
    }
  }
  for (const [name, keys] of Object.entries(SERVER_REQUIRED)) {
    const base = SERVER_OK[name] as Record<string, unknown>;
    for (const k of keys) {
      const { [k]: _gone, ...rest } = base;
      assert.equal(parseWorkServerMsg(JSON.stringify(rest)), undefined, `server ${name} without ${k}`);
    }
  }
});

test("[lc98-w1c] the protocol unions carry the work messages and answers", () => {
  const c: ClientMsg = CLIENT_OK["work.sub"]!;
  const s: ServerMsg = SERVER_OK["work.head"] as unknown as ServerMsg;
  assert.equal(c.t, "work.sub");
  assert.equal(s.t, "work.head");
});

test("[lc98-x4 r8/r7-3] additive wire fields: buildsOnIds, late file timestamp, journal missionLabel/replaces/sentAt", () => {
  const parse = (m: unknown) => parseWorkServerMsg(JSON.stringify(m));
  const missions = parse({
    ...(SERVER_OK["work.missions"] as Record<string, unknown>),
    assignments: [{ ...ASSIGNMENT_VIEW, buildsOnIds: ["bbbbbbb2"] }],
  });
  assert.ok(missions && missions.t === "work.missions");
  if (missions?.t === "work.missions") assert.deepEqual(missions.assignments[0]!.buildsOnIds, ["bbbbbbb2"]);
  assert.equal(parse({ ...(SERVER_OK["work.missions"] as Record<string, unknown>), assignments: [{ ...ASSIGNMENT_VIEW, buildsOnIds: ["XYZ"] }] }), undefined);
  assert.equal(parse({ ...(SERVER_OK["work.missions"] as Record<string, unknown>), assignments: [{ ...ASSIGNMENT_VIEW, buildsOnIds: "bbbbbbb2" }] }), undefined);

  const del = parse({
    ...(SERVER_OK["work.deliverables"] as Record<string, unknown>),
    items: [{ ...DELIVERABLE, ts: T - 1000, files: [{ ...FILE, late: T }] }],
  });
  assert.ok(del && del.t === "work.deliverables");
  if (del?.t === "work.deliverables") assert.equal(del.items[0]!.files[0]!.late, T);
  for (const late of [-1, "x", null]) {
    assert.equal(parse({ ...(SERVER_OK["work.deliverables"] as Record<string, unknown>), items: [{ ...DELIVERABLE, files: [{ ...FILE, late }] }] }), undefined, `late ${String(late)}`);
  }

  const j = parse({ ...(SERVER_OK["work.journal"] as Record<string, unknown>), events: [{ ...JOURNAL, missionLabel: "Old label", replaces: "bbbbbbb2", sentAt: T - 5 }] });
  assert.ok(j && j.t === "work.journal");
  if (j?.t === "work.journal") {
    assert.equal(j.events[0]!.missionLabel, "Old label");
    assert.equal(j.events[0]!.replaces, "bbbbbbb2");
    assert.equal(j.events[0]!.sentAt, T - 5);
  }
  for (const over of [{ missionLabel: "bad <label>" }, { replaces: "XYZ" }, { sentAt: -1 }, { sentAt: "x" }]) {
    assert.equal(parse({ ...(SERVER_OK["work.journal"] as Record<string, unknown>), events: [{ ...JOURNAL, ...over }] }), undefined, JSON.stringify(over));
  }
});

test("[lc98-x7] review.request is strict; row brief fields, notReviewed, progress history and brief versions parse", () => {
  const req = { t: "review.request", session: S, op: OP, a: ID, rev: 2, digest: SHA, to: "reviewer" };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(req)), req);
  const minimal = { t: "review.request", session: S, op: OP, a: ID };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(minimal)), minimal);
  for (const over of [{ a: "XYZ" }, { rev: 0 }, { rev: 1.5 }, { digest: "abc" }, { to: "a b" }, { extra: 1 }]) {
    assert.equal(parseWorkClientMsg(JSON.stringify({ ...req, ...over })), undefined, JSON.stringify(over));
  }
  const parse = (m: unknown) => parseWorkServerMsg(JSON.stringify(m));
  const baseA = ASSIGNMENT_VIEW as unknown as Record<string, unknown>;
  const row = parse({
    ...(SERVER_OK["work.missions"] as Record<string, unknown>),
    assignments: [{
      ...baseA, text: "Do it", expect: "Tests pass", extra: "Small steps", notReviewed: true,
      parts: [{ ...(ASSIGNMENT_VIEW.parts[0]!), notReviewed: true, review: true, reviewNext: true, responsibility: "API" }],
    }],
  });
  assert.ok(row && row.t === "work.missions");
  if (row?.t === "work.missions") {
    assert.equal(row.assignments[0]!.extra, "Small steps");
    assert.equal(row.assignments[0]!.notReviewed, true);
    assert.equal(row.assignments[0]!.parts[0]!.notReviewed, true);
    assert.equal(row.assignments[0]!.parts[0]!.review, true);
    assert.equal(row.assignments[0]!.parts[0]!.reviewNext, true);
  }
  const basePart = (ASSIGNMENT_VIEW.parts[0]!) as unknown as Record<string, unknown>;
  for (const over of [{ review: false }, { review: 1 }, { review: "yes" }, { reviewNext: false }, { reviewNext: 1 }, { reviewNext: "yes" }]) {
    assert.equal(parse({ ...(SERVER_OK["work.missions"] as Record<string, unknown>), assignments: [{ ...baseA, parts: [{ ...basePart, ...over }] }] }), undefined, JSON.stringify(over));
  }
  for (const over of [{ notReviewed: false }, { notReviewed: 1 }, { extra: 5 }, { extra: "a\u0000b" }]) {
    assert.equal(parse({ ...(SERVER_OK["work.missions"] as Record<string, unknown>), assignments: [{ ...baseA, ...over }] }), undefined, JSON.stringify(over));
  }
  const del = parse({
    ...(SERVER_OK["work.deliverables"] as Record<string, unknown>),
    items: [{ ...DELIVERABLE, files: [], fileCount: 0, notReviewed: true }],
  });
  assert.ok(del && del.t === "work.deliverables");
  if (del?.t === "work.deliverables") {
    assert.deepEqual(del.items[0]!.files, []);
    assert.equal(del.items[0]!.notReviewed, true);
  }
  const progress = { label: "Build", done: 1, total: 3, next: "Tests" };
  const det = parse({
    ...(SERVER_OK["work.assignment"] as Record<string, unknown>),
    briefs: [{ sha: SHA, ts: T - 100, text: "old brief" }, { sha: "b".repeat(64), ts: T, text: "new brief" }],
    history: [{ ...HISTORY, kind: "progress", progress, files: undefined, late: undefined }],
  });
  assert.ok(det && det.t === "work.assignment");
  if (det?.t === "work.assignment") {
    assert.equal(det.briefs!.length, 2);
    assert.deepEqual(det.history[0]!.progress, progress);
  }
  for (const over of [
    { briefs: [] }, { briefs: [{ sha: "abc", ts: T, text: "x" }] }, { briefs: [{ sha: SHA, ts: -1, text: "x" }] },
    { briefs: [{ sha: SHA, ts: T, text: "x", extra: 1 }] }, { briefs: Array.from({ length: 51 }, () => ({ sha: SHA, ts: T, text: "x" })) },
  ]) {
    assert.equal(parse({ ...(SERVER_OK["work.assignment"] as Record<string, unknown>), ...over }), undefined, JSON.stringify(over).slice(0, 100));
  }
  assert.equal(parse({
    ...(SERVER_OK["work.assignment"] as Record<string, unknown>),
    history: [{ ...HISTORY, kind: "progress", progress: { label: "Build", done: 4, total: 3 } }],
  }), undefined);
  assert.equal(parse({
    ...(SERVER_OK["work.assignment"] as Record<string, unknown>),
    history: [{ ...HISTORY, kind: "progress" }],
  }), undefined);
});


test("[lc113-a1] ask.close client message parses strictly (only the ask id, no free text)", () => {
  const m = { t: "ask.close", session: "shop", op: "0123456789abcdef", ask: "abcdef12" };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(m)), m);
  assert.deepEqual(parseClientMsg(JSON.stringify(m)), m);
  assert.ok((WORK_CLIENT_TYPES as readonly string[]).includes("ask.close"));
  for (const bad of [
    { ...m, extra: 1 }, { ...m, ask: "XYZ" }, { ...m, ask: "ABCDEF12" }, { ...m, ask: "abcdef1" },
    { ...m, op: "short" }, { ...m, session: "../x" }, { ...m, ask: undefined },
  ]) assert.equal(parseWorkClientMsg(JSON.stringify(bad)), undefined, JSON.stringify(bad));
});

test("[lc109] assign.done client message and closed journal kind parse strictly", () => {
  const m = { t: "assign.done", session: "shop", op: "0123456789abcdef", id: "abcdef12" };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(m)), m);
  assert.ok((WORK_CLIENT_TYPES as readonly string[]).includes("assign.done"));
  for (const bad of [
    { ...m, extra: 1 }, { ...m, id: "nope" }, { ...m, op: "short" }, { ...m, session: "../x" }, { ...m, id: "ABCDEF12" },
  ]) assert.equal(parseWorkClientMsg(JSON.stringify(bad)), undefined, JSON.stringify(bad));
  assert.ok(JOURNAL_KINDS.includes("closed"));
  const j = parseWorkServerMsg(JSON.stringify({
    t: "work.journal", session: "shop",
    events: [{ ts: 1, kind: "closed", actor: "You", to: "Kit", assignment: "abcdef12", title: "T" }],
  }));
  assert.ok(j !== undefined && j.t === "work.journal" && j.events[0]!.kind === "closed");
});

test("[lc116-s1] work.decisions: client read and strict server answer on both sides", () => {
  const c = { t: "work.decisions", session: "shop" };
  assert.deepEqual(parseWorkClientMsg(JSON.stringify(c)), c);
  assert.deepEqual(parseClientMsg(JSON.stringify(c)), c);
  assert.ok((WORK_CLIENT_TYPES as readonly string[]).includes("work.decisions"));
  for (const bad of [{ ...c, extra: 1 }, { t: "work.decisions" }, { t: "work.decisions", session: "../x" }]) {
    assert.equal(parseWorkClientMsg(JSON.stringify(bad)), undefined, JSON.stringify(bad));
  }

  const parse = (m: unknown) => parseWorkServerMsg(JSON.stringify(m));
  const base = {
    t: "work.decisions", session: S, state: "ok",
    asks: [{ id: ID, text: "Which one?", options: ["A", "B"], task: "t1", since: T }],
    results: [{ id: "bbbbbbb2", title: "Do the work", member: PERSON, at: T, changes: true }],
    lead: { name: "Milo", avatar: "milo" }, leadPane: "w1:p2", unpaired: 1, more: true, notice: "Partial history",
  };
  assert.deepEqual(parse(base), base);
  assert.deepEqual(parse({ t: "work.decisions", session: S, state: "ok", asks: [], results: [] }), { t: "work.decisions", session: S, state: "ok", asks: [], results: [] });
  const ask8 = Array.from({ length: 8 }, (_, i) => ({ id: "aaaaaa0" + "12345678"[i % 8]!, text: "Which one?", since: T }));
  const result50 = Array.from({ length: 50 }, () => ({ id: "bbbbbbb2", title: "Do the work", member: PERSON }));
  assert.ok(parse({ t: "work.decisions", session: S, state: "ok", asks: ask8, results: result50 }));
  assert.deepEqual(parse({ ...base, results: [{ id: "bbbbbbb2", title: "Do the work", member: PERSON }] }), { ...base, results: [{ id: "bbbbbbb2", title: "Do the work", member: PERSON }] });

  for (const over of [
    { extra: 1 }, { state: "failed" }, { session: "../x" }, { session: undefined }, { state: undefined },
    { asks: Array.from({ length: 9 }, () => base.asks[0]) }, { results: Array.from({ length: 51 }, () => base.results[0]) },
    { asks: [{ ...base.asks[0], extra: 1 }] }, { asks: [{ ...base.asks[0], id: "XYZ" }] },
    { results: [{ ...base.results[0], extra: 1 }] }, { results: [{ ...base.results[0], id: "XYZ" }] },
    { results: [{ ...base.results[0], title: "" }] }, { results: [{ ...base.results[0], title: "x".repeat(121) }] },
    { results: [{ ...base.results[0], member: { name: "", avatar: "pip" } }] },
    { results: [{ ...base.results[0], member: { name: "x".repeat(65), avatar: "pip" } }] },
    { results: [{ ...base.results[0], member: { name: "Pip", avatar: "nope" } }] },
    { results: [{ ...base.results[0], member: { name: "Pip", avatar: "pip", extra: 1 } }] },
    { results: [{ ...base.results[0], at: -1 }] }, { results: [{ ...base.results[0], at: "x" }] }, { results: [{ ...base.results[0], at: 1.5 }] },
    { results: [{ ...base.results[0], changes: false }] }, { results: [{ ...base.results[0], changes: 1 }] },
    { lead: { name: "Milo", avatar: "nope" } }, { lead: { name: "Milo", avatar: "milo", working: true } },
    { leadPane: "p1" }, { leadPane: "w1:p" }, { leadPane: "w1:t1" }, { leadPane: 5 }, { leadPane: "" },
    { unpaired: -1 }, { unpaired: 1.5 }, { unpaired: "1" }, { unpaired: 1_000_001 },
    { more: false }, { notice: "Bad\nnotice" }, { notice: "x".repeat(301) }, { asks: undefined }, { results: undefined },
  ]) {
    assert.equal(parse({ ...base, ...over }), undefined, JSON.stringify(over).slice(0, 120));
  }

  // a state other than ok carries no items
  for (const state of ["container", "unreadable"]) {
    assert.deepEqual(parse({ t: "work.decisions", session: S, state }), { t: "work.decisions", session: S, state });
    for (const item of [
      { asks: [] }, { results: [] }, { lead: { name: "Milo", avatar: "milo" } }, { leadPane: "w1:p2" },
      { unpaired: 0 }, { more: true }, { extra: 1 },
    ]) {
      assert.equal(parse({ t: "work.decisions", session: S, state, ...item }), undefined, `${state} ${JSON.stringify(item)}`);
    }
  }
  // hostile own keys
  const proto = '{"t":"work.decisions","session":"shop","state":"ok","asks":[],"results":[],"__proto__":{}}';
  assert.equal(parseWorkServerMsg(proto), undefined);
  const protoItem = '{"t":"work.decisions","session":"shop","state":"ok","asks":[],"results":[{"id":"bbbbbbb2","title":"Do the work","member":{"name":"Pip","avatar":"pip"},"__proto__":{}}]}';
  assert.equal(parseWorkServerMsg(protoItem), undefined);
  assert.equal(parseWorkServerMsg('{"t":"work.decisions","session":"shop","state":"ok","asks":[],"results":[],"constructor":{}}'), undefined);
});

test("[lc116-sfix] work.decisions refuses duplicate question ids", () => {
  const ask = { id: ID, text: "Which one?", since: T };
  const msg = { t: "work.decisions", session: S, state: "ok", asks: [ask, { ...ask, task: "t2" }], results: [] };
  assert.equal(parseWorkServerMsg(JSON.stringify(msg)), undefined);
});

test("[w613e382e-f1] the free text of an assignment: 64,000 characters pass the parser, even three bytes each in many short lines; one more is refused", () => {
  assert.equal(WORK_TEXT_MAX, 64_000);
  const create = (text: string) => JSON.stringify({ ...(CLIENT_OK["assign.create"] as Record<string, unknown>), to: "lead", expect: undefined, extra: undefined, text });
  for (const text of ["€\n".repeat(31_999) + "€€", "€".repeat(64_000)]) {
    assert.equal(text.length, WORK_TEXT_MAX);
    const m = parseWorkClientMsg(create(text));
    assert.equal(m?.t === "assign.create" ? m.text : undefined, text, "whole, never cut");
    assert.equal(parseWorkClientMsg(create(`${text}x`)), undefined);
  }
});

test("[w114e39fb-b8b] assignment row ext {request,label} parses strictly", () => {
  const parse = (m: unknown) => parseWorkServerMsg(JSON.stringify(m));
  const request = `req_${"A".repeat(22)}`;
  const base = { ...SERVER_OK["work.missions"] as Record<string, unknown> };
  const ok = parse({ ...base, assignments: [{ ...ASSIGNMENT_VIEW, ext: { request, label: "Shop assistant" } }] });
  assert.ok(ok && ok.t === "work.missions");
  if (ok?.t === "work.missions") assert.deepEqual(ok.assignments[0]?.ext, { request, label: "Shop assistant" });
  for (const badExt of [
    { request: "bad", label: "Shop" },
    { request, label: `hrat_${"a".repeat(16)}_${"A".repeat(43)}` },
    { request, label: "" },
    { request, label: "Shop", extra: true },
    null,
  ]) {
    assert.equal(parse({ ...base, assignments: [{ ...ASSIGNMENT_VIEW, ext: badExt }] }), undefined, JSON.stringify(badExt));
  }
});
