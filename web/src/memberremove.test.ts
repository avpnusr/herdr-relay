// [lc94-p12] Removing a member: the facts first, then the choice; over the real store and the server's own message parser.
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { membersStateOf } from "../../src/shared/membersview.ts";
import { parseRecord } from "../../src/shared/members.ts";
import { parseClientMsg } from "../../src/shared/protocol.ts";
import { members, resetMembers } from "./members.ts";
import { closeRemove, moveTargets, offerOf, openRemove, reassignLine, recheck, removing, sendRemove, setMoveTo } from "./memberremove.ts";
import { dismissOp, keepMember, teamOp } from "./memberedit.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport } from "./store.ts";

let sent: Record<string, any>[] = [];
beforeEach(() => {
  resetOnLogout();
  sent = [];
  dismissOp();
  resetMembers();
  lastError.set(undefined);
  setConnection("up");
  setTransport({ send: (m) => { sent.push(m as never); return true; } });
});
const msg = (m: object) => applyServerMsg(m as never);
const member = (key: string, name: string, over: Record<string, unknown> = {}) => ({ key, name, avatar: "kit", role: "Developer", access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1, pane: "w1:p2", ...over });
function team(rev: number, ms: Record<string, unknown>[] = [member("backend", "Kit")]) {
  const r = parseRecord({ v: 1, session: "shop", dir: "/x", prefix: "shop", rev, order: ms.map((m) => m.key), sort: "manual", lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false }, members: ms, former: [], history: [] })!;
  assert.ok(r, "a valid record");
  msg(membersStateOf(r, true));
}
const HASH = "a".repeat(64);
const facts = (over: Record<string, unknown> = {}) => msg({ t: "member.facts", session: "shop", key: "backend", ok: true, facts: HASH, status: "idle", openAssignments: [], queuedBriefs: [], waitsFor: [], handoffs: [], ...over });
const lastOf = (t: string) => sent.filter((m) => m.t === t).at(-1)!;
const r = () => removing.get()!;
const open = (over: Record<string, unknown> = {}) => { team(3); openRemove("shop", "backend", "inst-1"); facts(over); };
const parsed = (m: object) => assert.ok(parseClientMsg(JSON.stringify(m)), "the server takes it");

test("opening asks for the facts first; nothing can be removed before they are here", () => {
  team(3);
  openRemove("shop", "backend", "inst-1");
  assert.deepEqual(lastOf("member.check"), { t: "member.check", session: "shop", instance: "inst-1", key: "backend" });
  parsed(lastOf("member.check"));
  assert.equal(r().check, "loading");
  sendRemove("inst-1", "now");
  assert.equal(sent.filter((m) => m.t === "member.remove").length, 0);
  facts();
  assert.equal(r().check, "ok");
});

test("a free member: remove now, with the facts hash", () => {
  open();
  assert.deepEqual(offerOf(r().facts!), { free: true, now: true, move: false, whenFree: false, offline: false, reassign: [] });
  sendRemove("inst-1", "now");
  const m = lastOf("member.remove");
  assert.deepEqual(m, { t: "member.remove", session: "shop", instance: "inst-1", op: m.op, key: "backend", facts: HASH, mode: "now" });
  parsed(m);
  assert.equal(r().phase, "sending");
  assert.equal(closeRemove(), "busy");
  msg({ t: "member.result", op: m.op, ok: true, key: "backend" });
  assert.equal(r().phase, "done");
  assert.equal(closeRemove(), "closed");
});

test("open work: no removal now, finish first; the started tasks are offered for reassigning, never moved", () => {
  open({ status: "working", openAssignments: ["lc12", "lc13"], queuedBriefs: ["lc14"] });
  assert.deepEqual(offerOf(r().facts!), { free: false, now: false, move: false, whenFree: true, offline: false, reassign: ["lc12", "lc13"] });
  assert.equal(reassignLine("lc12", "Kit"), "Please reassign lc12 from Kit.");
  sendRemove("inst-1", "when_free");
  const m = lastOf("member.remove");
  assert.equal(m.mode, "when_free");
  assert.equal("moveTo" in m, false);
});

test("waiting briefs only: they can go to another member who can take them", () => {
  team(3, [member("backend", "Kit"), member("docs", "Lime", { pane: "w1:p3" }), member("ro", "Rita", { pane: "w1:p4", access: "read" }), member("ext", "Eve", { pane: "w1:p5", foreign: true }), member("new", "Nia", { pane: "w1:p6", state: "joining" })]);
  openRemove("shop", "backend", "inst-1");
  facts({ queuedBriefs: ["lc14"] });
  assert.deepEqual(offerOf(r().facts!), { free: false, now: true, move: true, whenFree: true, offline: false, reassign: [] });
  assert.deepEqual(moveTargets(members.get().get("shop"), "backend").map((m) => m.key), ["docs"]);
  sendRemove("inst-1", "now");
  assert.equal(sent.filter((m) => m.t === "member.remove").length, 0, "not before somebody is chosen");
  setMoveTo("docs");
  sendRemove("inst-1", "now");
  assert.equal(lastOf("member.remove").moveTo, "docs");
  parsed(lastOf("member.remove"));
});

test("offline (no pi running): removable now even with started work; no 'finish first'", () => {
  open({ status: "gone", openAssignments: ["lc12"] });
  assert.deepEqual(offerOf(r().facts!), { free: false, now: true, move: false, whenFree: false, offline: true, reassign: ["lc12"] });
  sendRemove("inst-1", "now");
  assert.equal(lastOf("member.remove").mode, "now");
});

test("offline with waiting briefs: they are moved first", () => {
  open({ status: "gone", openAssignments: ["lc12"], queuedBriefs: ["lc14"] });
  assert.deepEqual(offerOf(r().facts!), { free: false, now: true, move: true, whenFree: false, offline: true, reassign: ["lc12"] });
});

test("a joining entry can always be removed", () => {
  open({ status: "joining", queuedBriefs: [] });
  assert.equal(offerOf(r().facts!).free, true);
});

test("facts changed: they are read again and said so; the next confirm uses the new hash", () => {
  open();
  sendRemove("inst-1", "now");
  const first = lastOf("member.remove");
  const checks = sent.filter((m) => m.t === "member.check").length;
  msg({ t: "member.result", op: first.op, ok: false, key: "backend", code: "changed" });
  assert.equal(sent.filter((m) => m.t === "member.check").length, checks + 1);
  assert.equal(r().phase, "form");
  assert.equal(r().refreshed, true);
  assert.equal(r().check, "loading");
  facts({ facts: "b".repeat(64), status: "working" });
  assert.equal(r().refreshed, true, "still said with the new facts");
  sendRemove("inst-1", "when_free");
  assert.equal(lastOf("member.remove").facts, "b".repeat(64));
  assert.notEqual(lastOf("member.remove").op, first.op);
});

test("working or open_work refused: the facts are read again too", () => {
  for (const code of ["working", "open_work"]) {
    open();
    sendRemove("inst-1", "now");
    msg({ t: "member.result", op: lastOf("member.remove").op, ok: false, key: "backend", code });
    assert.equal(r().code, code);
    assert.equal(r().check, "loading");
  }
});

test("other refusals stay on screen; the banner stays quiet", () => {
  open();
  sendRemove("inst-1", "now");
  msg({ t: "member.result", op: lastOf("member.remove").op, ok: false, key: "backend", code: "busy" });
  assert.equal(r().phase, "refused");
  assert.equal(r().code, "busy");
  assert.equal(r().check, "ok");
  sendRemove("inst-1", "now");
  msg({ t: "error", code: "bad_request" });
  assert.equal(r().phase, "refused");
  assert.equal(r().code, "failed");
  assert.equal(lastError.get(), undefined);
});

test("a refused check: said; the 4/s window is asked again once", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    team(3);
    openRemove("shop", "backend", "inst-1");
    msg({ t: "error", code: "limit", ref: "member.check" });
    mock.timers.tick(1000);
    assert.equal(sent.filter((m) => m.t === "member.check").length, 2);
    msg({ t: "error", code: "limit", ref: "member.check" });
    assert.equal(r().check, "failed");
    assert.equal(lastError.get(), undefined);
    recheck("inst-2");
    assert.equal(lastOf("member.check").instance, "inst-2");
    msg({ t: "member.facts", session: "shop", key: "backend", ok: false, code: "gone" });
    assert.equal(r().check, "failed");
    assert.equal(r().checkCode, "gone");
  } finally {
    mock.timers.reset();
  }
});

test("connection lost: unknown, and the same request is asked again with its op", () => {
  open();
  sendRemove("inst-1", "now");
  const op = lastOf("member.remove").op;
  setConnection("down");
  assert.equal(r().phase, "lost");
  setConnection("up");
  sendRemove("inst-1", "now");
  assert.equal(lastOf("member.remove").op, op);
});

test("cancel removal: member.keep, its own note", () => {
  team(3, [member("backend", "Kit", { state: "leaving" })]);
  keepMember("shop", "backend");
  const m = lastOf("member.keep");
  assert.deepEqual(m, { t: "member.keep", session: "shop", op: m.op, key: "backend" });
  parsed(m);
  assert.equal(teamOp.get()!.kind, "keep");
  msg({ t: "error", code: "bad_request", ref: "member.keep" });
  assert.equal(teamOp.get()!.phase, "refused");
});

test("only a lost connection ends the running removal; an 'up' changes nothing", () => {
  setConnection("down");
  open(); // the test transport still takes it: what counts is that the change to "up" ends nothing
  sendRemove("inst-1", "now");
  setConnection("up");
  assert.equal(r().phase, "sending");
  setConnection("down");
  assert.equal(r().phase, "lost");
});

test("a waiting brief from the owner cannot be moved: no removal now, no member to choose [lc98-f13]", () => {
  open({ queuedBriefs: ["lc14", "lc15"], ownerBriefs: 1 });
  assert.deepEqual(offerOf(r().facts!), { free: false, now: false, move: false, whenFree: true, offline: false, reassign: [] });
  setMoveTo("docs");
  sendRemove("inst-1", "now");
  assert.equal(sent.filter((m) => m.t === "member.remove").length, 0);
  open({ status: "gone", queuedBriefs: ["lc14"], ownerBriefs: 1 });
  assert.equal(offerOf(r().facts!).now, false, "nor for an offline member");
  const ui = readFileSync(new URL("./RemoveDialog.tsx", import.meta.url), "utf8");
  assert.match(ui, /\(r\.facts\.ownerBriefs \?\? 0\) > 0 && <p class="r-rm-queue" data-testid="remove-owner-briefs"><a href=\{roomQueueHref\(r\.session\)\} onClick=\{close\}>Reassign or cancel them in the Worker queue first<\/a><\/p>/);
  assert.match(readFileSync(new URL("./room/room-memberdialog.css", import.meta.url), "utf8"), /\.r-rm-queue a \{[^}]*min-height: 2\.75rem/);
});
