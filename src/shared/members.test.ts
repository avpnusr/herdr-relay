// [lc94-p1] Shared team record (record.json v1): types, strict parser, limits, validators,
// key suggestion, queue rule and the member text composition (addendum + roster).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import {
  AVATAR_IDS, DESCRIPTION_MAX, FORMER_MAX, HISTORY_FIELDS, HISTORY_MAX, MEMBERS_MAX, RECORD_MAX_BYTES,
  ROLE_TEXT_MAX, ROSTER_FIRST_LINE, ROSTER_LEFT_MS,
  checkRoleText, composeAddendum, composeRoster, isValidAvatarId, isValidDescription, isValidMemberKey,
  isValidMemberName, isValidRoleLabel, isValidThinking, parseRecord, suggestKey,
} from "./members.ts";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const rec = (): any => ({
  v: 1, session: "shop", dir: "/home/x/shop", prefix: "shop", rev: 3, order: ["frontend", "backend"], sort: "manual",
  lead: { name: "Milo", avatar: "milo", pane: "w1:p1", sessionFile: "/home/x/.pi/sessions/l.jsonl", rules: true },
  members: [
    { key: "frontend", name: "Ada", avatar: "ada", role: "Frontend developer", description: "Builds the UI", access: "write",
      model: "claude-bridge/claude-sonnet-5-6", thinking: "high", prompt: { from: "persona", persona: "frontend-developer" },
      promptRev: 1, pane: "w1:p2", tab: "w1:t1", sessionFile: "/home/x/.pi/sessions/a.jsonl", state: "active",
      joinedAt: 1000, template: "frontend-developer" },
    { key: "backend", name: "Milo", avatar: "milo", role: "Backend developer", access: "read",
      model: "radius/kimi-k3.1-pro", thinking: "medium", prompt: { from: "own" }, promptRev: 2, state: "joining", joinedAt: 2000 },
  ],
  former: [{ key: "old", name: "Old", avatar: "pearl", role: "Tester", joinedAt: 500, leftAt: 900, sessionFile: "/home/x/.pi/sessions/b.jsonl" }],
  history: [
    { at: 1000, kind: "joined", key: "frontend" },
    { at: 1500, kind: "edited", key: "frontend", fields: ["name", "text"] },
    { at: 900, kind: "left", key: "old" },
  ],
});

test("lc94-p1 limits and avatar ids come from the real files", () => {
  assert.equal(MEMBERS_MAX, 24);
  assert.equal(FORMER_MAX, 100);
  assert.equal(HISTORY_MAX, 200);
  assert.equal(RECORD_MAX_BYTES, 256 * 1024);
  assert.equal(ROLE_TEXT_MAX, 16_000);
  assert.equal(DESCRIPTION_MAX, 200);
  assert.equal(ROSTER_LEFT_MS, 7 * 24 * 60 * 60 * 1000);
  const disk = readdirSync("web/public/avatars").filter((f) => f.endsWith(".webp")).map((f) => f.slice(0, -5)).filter((f) => f !== "owner").sort();
  assert.deepEqual([...AVATAR_IDS].sort(), disk);
  assert.equal(AVATAR_IDS.length, 15);
});

test("lc94-p1 validators: name, role label, description, key, avatar, thinking", () => {
  assert.equal(isValidMemberName("Ada"), true);
  assert.equal(isValidMemberName("Frontend developer"), true);
  assert.equal(isValidMemberName("Ada Lovelace 2"), true);
  for (const bad of ["", " ", " x", "x ", "a  b", "x".repeat(41), "a<b", "a>b", "a\nb", "a\u202Eb", "!!!", 5, null]) assert.equal(isValidMemberName(bad), false, JSON.stringify(bad));
  assert.equal(isValidRoleLabel("Frontend developer"), true);
  assert.equal(isValidRoleLabel("x".repeat(40)), true);
  for (const bad of ["", "x".repeat(41), "a<b", "a>b", "a\u200Bb", "a\nb", 5]) assert.equal(isValidRoleLabel(bad), false, JSON.stringify(bad));
  assert.equal(isValidDescription("Builds the UI"), true);
  assert.equal(isValidDescription("x".repeat(200)), true);
  for (const bad of ["", "x".repeat(201), "a<b", "a\nb", "a\u202Eb", " x", "a  b", 5]) assert.equal(isValidDescription(bad), false, JSON.stringify(bad));
  assert.equal(isValidMemberKey("frontend2"), true);
  for (const bad of ["lead", "constructor", "Frontend", "1abc", "a-b", "", "a".repeat(21), 5]) assert.equal(isValidMemberKey(bad), false, JSON.stringify(bad));
  assert.equal(isValidAvatarId("ada"), true);
  assert.equal(isValidAvatarId("owner"), false);
  assert.equal(isValidAvatarId("0"), false);
  assert.equal(isValidAvatarId(5), false);
  assert.equal(isValidThinking("high"), true);
  assert.equal(isValidThinking("max"), false, "the script has no max");
  assert.equal(isValidThinking("huge"), false);
  assert.equal(isValidThinking(1), false);
});

test("lc94-p1 checkRoleText: LF, controls, invisible, lone surrogates, closing tags, line numbers", () => {
  assert.deepEqual(checkRoleText("# Role\nWork hard.\tYes"), { ok: true });
  assert.deepEqual(checkRoleText(""), { ok: false, why: "empty", line: 1 });
  assert.deepEqual(checkRoleText(5), { ok: false, why: "type" });
  assert.deepEqual(checkRoleText("x".repeat(ROLE_TEXT_MAX)), { ok: true });
  assert.deepEqual(checkRoleText("x".repeat(ROLE_TEXT_MAX + 1)), { ok: false, why: "long", line: 1 });
  assert.deepEqual(checkRoleText("one\n\ntwo"), { ok: true });
  assert.deepEqual(checkRoleText("one\rtwo"), { ok: false, why: "line_ends", line: 1 });
  assert.deepEqual(checkRoleText("one\ntwo\r\nthree"), { ok: false, why: "line_ends", line: 2 });
  assert.deepEqual(checkRoleText("one\ntwo\u0007three"), { ok: false, why: "control", line: 2 });
  assert.deepEqual(checkRoleText("one\u0085two"), { ok: false, why: "control", line: 1 });
  assert.deepEqual(checkRoleText("one\n\u202Etwo"), { ok: false, why: "invisible", line: 2 });
  assert.deepEqual(checkRoleText("a\nb\u200Bc"), { ok: false, why: "invisible", line: 2 });
  assert.deepEqual(checkRoleText("a\nb\u2028c"), { ok: false, why: "invisible", line: 2 });
  assert.deepEqual(checkRoleText("a\nb\uD800c"), { ok: false, why: "surrogate", line: 2 });
  assert.deepEqual(checkRoleText("a\nb\uDC00c"), { ok: false, why: "surrogate", line: 2 });
  assert.deepEqual(checkRoleText("emoji \u{1F600} ok"), { ok: true });
  assert.deepEqual(checkRoleText("one\ncall </addendum> now"), { ok: false, why: "tag", line: 2 });
  assert.deepEqual(checkRoleText("one\n</TEAM_ROSTER>"), { ok: false, why: "tag", line: 2 });
  assert.deepEqual(checkRoleText("<addendum> is fine"), { ok: true });
});

test("lc94-p1 suggestKey: base, base2, base3...; never lead; always valid", () => {
  assert.equal(suggestKey("frontend", []), "frontend");
  assert.equal(suggestKey("frontend", ["frontend"]), "frontend2");
  assert.equal(suggestKey("frontend", ["frontend", "frontend2"]), "frontend3");
  assert.equal(suggestKey("frontend", new Set(["frontend", "frontend2", "frontend3"])), "frontend4");
  assert.equal(suggestKey("UI/UX Designer", []), "uiuxdesigner");
  assert.equal(suggestKey("", []), "member");
  assert.equal(suggestKey("!!!", []), "member");
  assert.equal(suggestKey("member", ["member"]), "member2");
  assert.equal(suggestKey("lead", []), "member");
  assert.equal(suggestKey("lead", ["member"]), "member2");
  assert.equal(suggestKey("3D artist", []), "dartist");
  const long = suggestKey("a".repeat(20), []).length <= 20;
  assert.equal(long, true);
  const taken = ["frontend", "frontend2"];
  const next = suggestKey("frontend", taken);
  assert.equal(isValidMemberKey(next), true);
  assert.equal(taken.includes(next), false);
  const base20 = "a".repeat(20);
  const k = suggestKey(base20, [base20, "a".repeat(19) + "2"]);
  assert.equal(isValidMemberKey(k), true);
  assert.equal(k.length, 20);
  assert.equal(k, "a".repeat(19) + "3");
});

test("lc94-p1 parseRecord accepts the v1 shape and returns a fresh typed copy", () => {
  const input = rec();
  const got = parseRecord(input);
  assert.deepEqual(got, input);
  assert.notEqual(got, input);
  assert.notEqual(got!.members[0], input.members[0]);
  const minimal = {
    v: 1, session: "s", dir: "/", prefix: "p", rev: 0, order: [], sort: "name", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false },
    members: [{ key: "x", name: "X", avatar: "kit", role: "Dev", access: "read", model: "m", thinking: "off", prompt: { from: "own" }, promptRev: 0, state: "active", joinedAt: 0 }],
    former: [], history: [],
  };
  assert.deepEqual(parseRecord(minimal), minimal);
});

test("[lc94-p4a] modelRecorded is an optional literal true on a member; anything else is refused", () => {
  const withFlag = rec();
  withFlag.members[0].modelRecorded = true;
  const got = parseRecord(withFlag)!;
  assert.equal(got.members[0]!.modelRecorded, true, "true survives");
  assert.equal("modelRecorded" in got.members[1]!, false, "absent stays absent");
  assert.equal("modelRecorded" in parseRecord(rec())!.members[0]!, false);
  for (const bad of [false, 1, "true", null, {}]) {
    const r = rec();
    r.members[0].modelRecorded = bad;
    assert.equal(parseRecord(r), null, `modelRecorded ${JSON.stringify(bad)}`);
  }
});

test("[lc94-s2fix] foreign is an optional literal true on a member; anything else is refused", () => {
  const withFlag = rec();
  withFlag.members[0].foreign = true;
  const got = parseRecord(withFlag)!;
  assert.equal(got.members[0]!.foreign, true, "true survives");
  assert.equal("foreign" in got.members[1]!, false, "absent stays absent");
  assert.equal("foreign" in parseRecord(rec())!.members[0]!, false);
  for (const bad of [false, 1, "true", null, {}, []]) {
    const r = rec();
    r.members[0].foreign = bad;
    assert.equal(parseRecord(r), null, `foreign ${JSON.stringify(bad)}`);
  }
});

test("lc94-p1 parseRecord refuses unknown keys and every limit", () => {
  const bad: Array<[string, unknown]> = [
    ["null", null], ["string", "x"], ["array", []],
    ["top extra", { ...rec(), extra: 1 }], ["missing history", (() => { const r = rec(); delete r.history; return r; })()],
    ["bad v", { ...rec(), v: 2 }], ["bad session", { ...rec(), session: "a..b" }], ["bad session type", { ...rec(), session: 5 }],
    ["dir relative", { ...rec(), dir: "shop" }], ["dir dotdot", { ...rec(), dir: "/a/../b" }], ["dir spaces", { ...rec(), dir: "/a b" }],
    ["bad prefix", { ...rec(), prefix: "-x" }], ["bad rev", { ...rec(), rev: -1 }], ["float rev", { ...rec(), rev: 1.5 }],
    ["bad sort", { ...rec(), sort: "size" }], ["order not array", { ...rec(), order: "frontend" }],
    ["order unknown key", { ...rec(), order: ["frontend", "ghost"] }], ["order duplicate", { ...rec(), order: ["frontend", "frontend"] }],
    ["too many members", { ...rec(), members: Array.from({ length: MEMBERS_MAX + 1 }, (_, i) => ({ ...rec().members[0], key: `m${i}`, name: `N${i}` })), former: [], order: [], history: [] }],
    ["too many former", { ...rec(), former: Array.from({ length: FORMER_MAX + 1 }, (_, i) => ({ ...rec().former[0], key: `o${i}`, name: `O${i}` })) }],
    ["too many history", { ...rec(), history: Array.from({ length: HISTORY_MAX + 1 }, (_, i) => ({ at: i, kind: "joined", key: "frontend" })) }],
    ["member extra key", { ...rec(), members: [{ ...rec().members[0], extra: true }, rec().members[1]] }],
    ["member missing", (() => { const r = rec(); delete r.members[0].prompt; return r; })()],
    ["member key lead", { ...rec(), members: [{ ...rec().members[0], key: "lead" }, rec().members[1]], order: ["lead", "backend"] }],
    ["member key dup", { ...rec(), members: [rec().members[0], { ...rec().members[1], key: "frontend" }], order: ["frontend"] }],
    ["member key overlaps former", { ...rec(), members: [{ ...rec().members[0], key: "old" }, rec().members[1]], order: ["old", "backend"] }],
    ["bad name", { ...rec(), members: [{ ...rec().members[0], name: "A<b" }, rec().members[1]] }],
    ["bad role", { ...rec(), members: [{ ...rec().members[0], role: "" }, rec().members[1]] }],
    ["bad description", { ...rec(), members: [{ ...rec().members[0], description: "x".repeat(201) }, rec().members[1]] }],
    ["description null", { ...rec(), members: [{ ...rec().members[0], description: null }, rec().members[1]] }],
    ["bad avatar owner", { ...rec(), members: [{ ...rec().members[0], avatar: "owner" }, rec().members[1]] }],
    ["bad access", { ...rec(), members: [{ ...rec().members[0], access: "admin" }, rec().members[1]] }],
    ["bad model", { ...rec(), members: [{ ...rec().members[0], model: "bad model" }, rec().members[1]] }],
    ["bad thinking", { ...rec(), members: [{ ...rec().members[0], thinking: "huge" }, rec().members[1]] }],
    ["bad prompt", { ...rec(), members: [{ ...rec().members[0], prompt: { from: "persona" } }, rec().members[1]] }],
    ["bad prompt extra", { ...rec(), members: [{ ...rec().members[0], prompt: { from: "own", persona: "x" } }, rec().members[1]] }],
    ["bad prompt persona", { ...rec(), members: [{ ...rec().members[0], prompt: { from: "persona", persona: "Bad Persona" } }, rec().members[1]] }],
    ["bad prompt from", { ...rec(), members: [{ ...rec().members[0], prompt: { from: "file" } }, rec().members[1]] }],
    ["bad promptRev", { ...rec(), members: [{ ...rec().members[0], promptRev: -1 }, rec().members[1]] }],
    ["bad pane", { ...rec(), members: [{ ...rec().members[0], pane: "p1" }, rec().members[1]] }],
    ["bad tab", { ...rec(), members: [{ ...rec().members[0], tab: "t1" }, rec().members[1]] }],
    ["relative sessionFile", { ...rec(), members: [{ ...rec().members[0], sessionFile: "a.jsonl" }, rec().members[1]] }],
    ["dotdot sessionFile", { ...rec(), members: [{ ...rec().members[0], sessionFile: "/a/../b.jsonl" }, rec().members[1]] }],
    ["bad state", { ...rec(), members: [{ ...rec().members[0], state: "gone" }, rec().members[1]] }],
    ["bad joinedAt", { ...rec(), members: [{ ...rec().members[0], joinedAt: -1 }, rec().members[1]] }],
    ["bad template", { ...rec(), members: [{ ...rec().members[0], template: "Bad Id" }, rec().members[1]] }],
    ["former extra", { ...rec(), former: [{ ...rec().former[0], access: "write" }] }],
    ["former missing leftAt", { ...rec(), former: [{ key: "old", name: "Old", avatar: "pearl", role: "Tester" }] }],
    ["former bad avatar", { ...rec(), former: [{ ...rec().former[0], avatar: "owner" }] }],
    ["former key dup", { ...rec(), former: [rec().former[0], rec().former[0]] }],
    ["history bad kind", { ...rec(), history: [{ at: 1, kind: "moved", key: "frontend" }] }],
    ["history bad at", { ...rec(), history: [{ at: -1, kind: "joined", key: "frontend" }] }],
    ["history bad key", { ...rec(), history: [{ at: 1, kind: "joined", key: "lead" }] }],
    ["history fields not array", { ...rec(), history: [{ at: 1, kind: "edited", key: "frontend", fields: "name" }] }],
    ["history field unknown", { ...rec(), history: [{ at: 1, kind: "edited", key: "frontend", fields: ["password"] }] }],
    ["history field duplicate", { ...rec(), history: [{ at: 1, kind: "edited", key: "frontend", fields: ["name", "name"] }] }],
    ["history field text", { ...rec(), history: [{ at: 1, kind: "edited", key: "frontend", fields: ["name\nsecret"] }] }],
    ["missing lead", (() => { const r = rec(); delete r.lead; return r; })()],
    ["lead extra", { ...rec(), lead: { ...rec().lead, key: "x" } }],
    ["lead bad name", { ...rec(), lead: { ...rec().lead, name: "a<b" } }],
    ["lead bad avatar", { ...rec(), lead: { ...rec().lead, avatar: "owner" } }],
    ["lead bad pane", { ...rec(), lead: { ...rec().lead, pane: "p1" } }],
    ["lead bad session file", { ...rec(), lead: { ...rec().lead, sessionFile: "/a/../b" } }],
    ["lead rules not boolean", { ...rec(), lead: { ...rec().lead, rules: 1 } }],
    ["sparse array", { ...rec(), members: [rec().members[0], , rec().members[1]] }],
  ];
  for (const [name, v] of bad) assert.equal(parseRecord(v), null, name);
  assert.deepEqual([...HISTORY_FIELDS].includes("text"), true);
  // never throws, even on a hostile getter
  const hostile = Object.defineProperty({}, "v", { get() { throw new Error("boom"); }, enumerable: true });
  assert.equal(parseRecord(hostile), null);
});

test("lc94-p1 composeAddendum: byte for byte what pi makes of the script's flags (raw files, blank-line join)", () => {
  assert.equal(composeAddendum({ roleText: "---\nname: x\n---\nYou are Ada.\n", teamMd: "# Team\n", leadMd: "ignored", projectMd: "rules\n" }), "---\nname: x\n---\nYou are Ada.\n\n\n# Team\n\n\nrules\n");
  assert.equal(composeAddendum({ lead: true, roleText: "ignored", teamMd: "T\n", leadMd: "L\n", projectMd: "P" }), "T\n\n\nL\n\n\nP");
  assert.equal(composeAddendum({ lead: true, teamMd: "T", leadMd: "L" }), "T\n\nL", "a file that is not there is left out");
  assert.equal(composeAddendum({}), "");
});

test("lc94-p1 composeRoster: first line, one line per member, read-only/leaving, former 7 days, no status or times", () => {
  const now = 1_700_000_000_000;
  const r = clone(rec());
  r.order = ["backend", "frontend"];
  r.members[0].state = "leaving";
  r.former = [
    { key: "recent", name: "Recent", avatar: "pip", role: "Tester", leftAt: now - ROSTER_LEFT_MS },
    { key: "stale", name: "Stale", avatar: "sky", role: "Tester", leftAt: now - ROSTER_LEFT_MS - 1 },
    { key: "future", name: "Future", avatar: "ruby", role: "Tester", leftAt: now + 1 },
  ];
  const text = composeRoster(parseRecord(r)!, now);
  const lines = text.split("\n");
  assert.equal(lines[0], ROSTER_FIRST_LINE);
  assert.equal(lines[0], "Kept by Herdr Relay. If it differs from the table in team.md, this list is right.");
  assert.equal(lines[1], "shop.lead: Milo — team lead");
  lines.splice(1, 1);
  assert.equal(lines[1], "shop.backend: Milo — Backend developer — read-only");
  assert.equal(lines[2], "shop.frontend: Ada — Frontend developer — Builds the UI — leaving: assign nothing new");
  assert.equal(lines[3], "shop.recent: Recent — Tester — left: assign nothing");
  assert.equal(lines.length, 4, "stale and future former members are omitted");
  assert.equal(text.includes("active"), false, "no status");
  assert.equal(text.includes("joining"), false);
  assert.equal(text.includes(String(now)), false, "no times");
  assert.equal(text.includes("1000"), false);
  const plain = composeRoster(parseRecord({ ...rec(), members: [rec().members[1]], former: [], order: ["backend"] })!, now);
  assert.equal(plain, ROSTER_FIRST_LINE + "\nshop.lead: Milo — team lead\nshop.backend: Milo — Backend developer — read-only");
});

test("lc94-r1 suggestKey never returns a key the parser refuses", () => {
  assert.equal(suggestKey("Constructor", []), "constructor2");
});

test("lc94-r1 checkRoleText: emoji with a variation selector are text; a lone selector, joiner or blank text is not", () => {
  assert.deepEqual(checkRoleText("\u26A0\uFE0F careful \u2764\uFE0F \u2139\uFE0F"), { ok: true });
  assert.deepEqual(checkRoleText("a\uFE0F"), { ok: false, why: "invisible", line: 1 });
  assert.deepEqual(checkRoleText("\u26A0\uFE0F\uFE0F"), { ok: false, why: "invisible", line: 1 });
  assert.deepEqual(checkRoleText("ok\n\u{1F468}\u200D\u{1F4BB}"), { ok: false, why: "invisible", line: 2 });
  assert.deepEqual(checkRoleText(" \n\t"), { ok: false, why: "empty", line: 1 });
});
