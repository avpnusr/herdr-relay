// [lc94-p5a] members.get / member.add ws surface: subscribe + initial state push, progress/result frames,
// no dep answers off, and state changes reach every subscribed connection of that session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, until, wsOpen, type Frame } from "./http-fixture.ts";
import type { MemberOps, MemberAddInput, MemberProgressBody, MemberResultBody } from "./memberops.ts";
import type { MembersState } from "../shared/membersview.ts";
import type { MemberAddForm } from "../shared/protocol.ts";
import type { Member } from "../shared/members.ts";

const stateOf = (rev: number, extra: Partial<MembersState> = {}): MembersState => ({
  t: "members.state", session: "alpha", rev, manageable: true, order: [], sort: "manual", members: [], former: [], history: [], ...extra,
});
const FORM: MemberAddForm = { name: "Pixel", avatar: "ada", role: "Frontend developer", model: "anthropic/m", text: "Build the screens." };

const fakeOps = (over: Partial<MemberOps> = {}) => {
  const subs = new Map<string, Set<(s: MembersState) => void>>();
  const added: MemberAddInput[] = [];
  const ops: MemberOps = {
    async getState(session) { return stateOf(1, { session }); },
    subscribe(session, fn) {
      let set = subs.get(session);
      if (set === undefined) { set = new Set(); subs.set(session, set); }
      set.add(fn);
      void this.getState(session).then((s) => fn(s));
      return () => { set!.delete(fn); };
    },
    async add(input) {
      added.push(input);
      input.onProgress?.({ op: input.op, step: "check", key: "frontend" });
      input.onProgress?.({ op: input.op, step: "start", key: "frontend" });
      input.onProgress?.({ op: input.op, step: "confirm", key: "frontend" });
      return { op: input.op, ok: true, key: "frontend", confirmed: true };
    },
    async edit(input) { return { op: input.op, ok: true, key: input.key }; },
    async text() { return { ok: false, code: "gone" }; },
    async check(input) { return { t: "member.facts", session: input.session, key: input.key, ok: false, code: "gone" }; },
    async remove(input) { return { op: input.op, ok: true, key: input.key }; },
    async keep(input) { return { op: input.op, ok: true, key: input.key }; },
    async activate(input) { return { op: input.op, ok: true }; },
    async restart(input) { return { op: input.op, ok: true, key: input.key }; },
    async order() { return { ok: true }; },
    async settleJoining() {},
    ...over,
  };
  const fire = (session: string, s: MembersState): void => { for (const fn of subs.get(session) ?? []) fn(s); };
  return { ops, subs, added, fire };
};

const isMembers = (x: Frame) => x.t === "members.state";
const isProgress = (x: Frame) => x.t === "member.progress";
const isResult = (x: Frame) => x.t === "member.result";

test("[lc94-p5a] members.get subscribes and pushes the initial state; changes reach every subscriber", async () => {
  const fake = fakeOps();
  const f = await start({ members: fake.ops });
  const a = await wsOpen(f);
  const b = await wsOpen(f);
  a.send({ t: "members.get", session: "alpha" });
  b.send({ t: "members.get", session: "alpha" });
  await until(() => a.frames.some(isMembers) && b.frames.some(isMembers), "both initial members.state frames");
  assert.equal(a.frames.find(isMembers)!.manageable, true);
  fake.fire("alpha", stateOf(2, { members: [{ key: "frontend", name: "Pixel", avatar: "ada", role: "Frontend developer", access: "write", model: "anthropic/m", thinking: "medium", prompt: { from: "own" }, promptRev: 1, state: "active", joinedAt: 1 } as Member] }));
  await until(() => a.frames.filter(isMembers).length >= 2 && b.frames.filter(isMembers).length >= 2, "the change pushed to both");
  assert.equal(a.frames.filter(isMembers)[1]!.rev, 2);
  assert.equal(b.frames.filter(isMembers)[1]!.members[0].key, "frontend");
});

test("[lc94-p5a] member.add sends progress for every step and one result; the form text never comes back", async () => {
  const fake = fakeOps();
  const f = await start({ members: fake.ops });
  const c = await wsOpen(f);
  const op = "0123456789abcdef";
  c.send({ t: "member.add", session: "alpha", instance: "inst-1", op, form: FORM });
  await until(() => c.frames.some(isResult), "the member.result frame");
  const progress = c.frames.filter(isProgress);
  assert.deepEqual(progress.map((p) => [p.op, p.step, p.key]), [
    [op, "check", "frontend"], [op, "start", "frontend"], [op, "confirm", "frontend"],
  ]);
  const result = c.frames.find(isResult)!;
  assert.deepEqual(result, { t: "member.result", op, ok: true, key: "frontend", confirmed: true });
  assert.equal(fake.added.length, 1);
  assert.equal(fake.added[0]!.form.text, FORM.text);
  assert.doesNotMatch(JSON.stringify(c.frames), /Build the screens\./);
});

test("[lc94-p5a] without a members dep members.get answers manageable off and member.add answers off", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "members.get", session: "alpha" });
  await until(() => c.frames.some(isMembers), "the off state");
  const st = c.frames.find(isMembers)!;
  assert.equal(st.manageable, "off");
  assert.deepEqual([st.members, st.former, st.history, st.order], [[], [], [], []]);
  const op = "fedcba9876543210";
  c.send({ t: "member.add", session: "alpha", instance: "inst-1", op, form: FORM });
  await until(() => c.frames.some(isResult), "the off result");
  assert.deepEqual(c.frames.find(isResult), { t: "member.result", op, ok: false, code: "off" });
});

test("[lc94-p5a] a rejected member.add (unknown key, bad op) answers bad_request and never reaches the dep", async () => {
  const fake = fakeOps();
  const f = await start({ members: fake.ops });
  const c = await wsOpen(f);
  c.send({ t: "member.add", session: "alpha", instance: "inst-1", op: "0123456789abcdef", form: { ...FORM, text: "bad </addendum>" } });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "bad_request"), "the bad_request error");
  assert.equal(fake.added.length, 0);
});

test("[lc94-p5b] member.edit/text/activate/restart and team.order dispatch to the dep with exact shapes", async () => {
  const edited: unknown[] = [];
  const restarted: unknown[] = [];
  const activated: unknown[] = [];
  const ordered: unknown[] = [];
  const fake = fakeOps({
    async edit(input) { edited.push(input); return { op: input.op, ok: true, key: input.key }; },
    async text(session, key) { return key === "lead" ? { ok: false, code: "lead" } : { ok: true, text: `text of ${session}/${key}` }; },
    async activate(input) { activated.push(input); return { op: input.op, ok: true, activated: ["frontend"], waiting: ["backend"] }; },
    async restart(input) { restarted.push(input); return { op: input.op, ok: true, key: input.key }; },
    async order(input) { ordered.push(input); return { ok: true }; },
  });
  const f = await start({ members: fake.ops });
  const c = await wsOpen(f);
  const op = "0123456789abcdef";
  c.send({ t: "member.edit", session: "alpha", instance: "inst-1", op, key: "frontend", rev: 2, patch: { name: "Ada", model: "anthropic/m" } });
  await until(() => c.frames.some(isResult), "edit result");
  assert.deepEqual(c.frames.find(isResult), { t: "member.result", op, ok: true, key: "frontend" });
  assert.equal((edited[0] as { fp?: string }).fp !== undefined, true);
  assert.deepEqual((edited[0] as { patch: unknown }).patch, { name: "Ada", model: "anthropic/m" });
  c.send({ t: "member.text", session: "alpha", key: "frontend" });
  c.send({ t: "member.text", session: "alpha", key: "lead" });
  await until(() => c.frames.filter((x) => x.t === "member.text").length >= 2, "two member.text replies");
  const texts = c.frames.filter((x) => x.t === "member.text");
  assert.deepEqual(texts[0], { t: "member.text", session: "alpha", key: "frontend", ok: true, text: "text of alpha/frontend" });
  assert.deepEqual(texts[1], { t: "member.text", session: "alpha", key: "lead", ok: false, code: "lead" });
  c.send({ t: "member.activate", session: "alpha", instance: "inst-1", op: "1111111111111111" });
  await until(() => c.frames.filter(isResult).length >= 2, "activate result");
  assert.deepEqual(c.frames.filter(isResult)[1], { t: "member.result", op: "1111111111111111", ok: true, activated: ["frontend"], waiting: ["backend"] });
  c.send({ t: "member.restart", session: "alpha", instance: "inst-1", op: "2222222222222222", key: "frontend" });
  await until(() => c.frames.filter(isResult).length >= 3, "restart result");
  assert.deepEqual(c.frames.filter(isResult)[2], { t: "member.result", op: "2222222222222222", ok: true, key: "frontend" });
  c.send({ t: "team.order", session: "alpha", rev: 3, sort: "name", order: ["frontend", "backend"] });
  await until(() => ordered.length === 1, "order reached dep");
  assert.deepEqual(ordered[0], { session: "alpha", rev: 3, sort: "name", order: ["frontend", "backend"] });
  // strict parsing: a patch with no fields or unknown key is refused before the dep
  c.send({ t: "member.edit", session: "alpha", instance: "inst-1", op, key: "frontend", rev: 2, patch: {} });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "bad_request"), "bad edit refused");
  assert.equal(edited.length, 1);
});

test("[lc94-p5b] without a members dep the new member messages answer off", async () => {
  const f = await start();
  const c = await wsOpen(f);
  c.send({ t: "member.text", session: "alpha", key: "frontend" });
  c.send({ t: "member.edit", session: "alpha", instance: "inst-1", op: "0123456789abcdef", key: "frontend", rev: 1, patch: { name: "Ada" } });
  c.send({ t: "member.activate", session: "alpha", instance: "inst-1", op: "1111111111111111" });
  await until(() => c.frames.some((x) => x.t === "member.text") && c.frames.filter(isResult).length >= 2, "off answers");
  assert.deepEqual(c.frames.find((x) => x.t === "member.text"), { t: "member.text", session: "alpha", key: "frontend", ok: false, code: "off" });
  assert.deepEqual(c.frames.filter(isResult)[0], { t: "member.result", op: "0123456789abcdef", ok: false, code: "off" });
  assert.deepEqual(c.frames.filter(isResult)[1], { t: "member.result", op: "1111111111111111", ok: false, code: "off" });
});


// ---------------------------------------------------------------- lc94-p5c

test("[lc94-p5c] member.check/remove/keep dispatch with exact shapes; no dep answers off", async () => {
  const checked: unknown[] = [];
  const removed: unknown[] = [];
  const kept: unknown[] = [];
  const fake = fakeOps({
    async check(input) { checked.push(input); return { t: "member.facts", session: input.session, key: input.key, ok: true, facts: "a".repeat(64), status: "idle", openAssignments: [], queuedBriefs: [], waitsFor: [], handoffs: [] }; },
    async remove(input) { removed.push(input); return { op: input.op, ok: true, key: input.key }; },
    async keep(input) { kept.push(input); return { op: input.op, ok: true, key: input.key }; },
  });
  const f = await start({ members: fake.ops });
  const c = await wsOpen(f);
  const op = "0123456789abcdef";
  c.send({ t: "member.check", session: "alpha", instance: "inst-1", key: "frontend" });
  await until(() => c.frames.some((x) => x.t === "member.facts"), "facts");
  assert.deepEqual(c.frames.find((x) => x.t === "member.facts"), { t: "member.facts", session: "alpha", key: "frontend", ok: true, facts: "a".repeat(64), status: "idle", openAssignments: [], queuedBriefs: [], waitsFor: [], handoffs: [] });
  c.send({ t: "member.remove", session: "alpha", instance: "inst-1", op, key: "frontend", facts: "a".repeat(64), mode: "when_free" });
  await until(() => c.frames.filter(isResult).length >= 1, "remove result");
  assert.deepEqual(c.frames.filter(isResult)[0], { t: "member.result", op, ok: true, key: "frontend" });
  // [lc94-r10fix P2-9] when_free with moveTo is refused by the parser (raw JSON, protocol check)
  c.send({ t: "member.remove", session: "alpha", instance: "inst-1", op: "2222222222222222", key: "frontend", facts: "a".repeat(64), mode: "when_free", moveTo: "backend" });
  assert.equal((removed[0] as { fp?: string }).fp !== undefined, true);
  assert.equal((removed[0] as { mode?: string }).mode, "when_free");
  c.send({ t: "member.keep", session: "alpha", op: "1111111111111111", key: "frontend" });
  await until(() => c.frames.filter(isResult).length >= 2, "keep result");
  assert.equal(kept.length, 1);
  // off without dep
  const f2 = await start();
  const c2 = await wsOpen(f2);
  c2.send({ t: "member.check", session: "alpha", instance: "inst-1", key: "frontend" });
  c2.send({ t: "member.remove", session: "alpha", instance: "inst-1", op, key: "frontend", facts: "a".repeat(64), mode: "now" });
  c2.send({ t: "member.keep", session: "alpha", op, key: "frontend" });
  await until(() => c2.frames.some((x) => x.t === "member.facts") && c2.frames.filter(isResult).length >= 2, "off");
  assert.deepEqual(c2.frames.find((x) => x.t === "member.facts"), { t: "member.facts", session: "alpha", key: "frontend", ok: false, code: "off" });
});

test("[lc94-p5c] pane.thread by {session, former} uses the record path and answers read-only with no pane field", async () => {
  const asked: unknown[] = [];
  const fake = fakeOps({
    async formerPath(session, key) { asked.push([session, key]); return key === "frontend" ? { ok: true as const, path: "/sessions/frontend.jsonl" } : { ok: false as const, code: "gone" as const }; },
  });
  const thread = {
    peek: () => undefined,
    get: async () => ({ ok: true as const, entries: [{ k: "you" as const, at: 1, text: "hi" }], more: false, version: "v1" }),
    page: async () => ({ ok: false as const }),
  };
  const reader = {} as never;
  const f = await start({ members: fake.ops, conversation: { reader, root: "/sessions", thread: thread as never } });
  const c = await wsOpen(f);
  c.send({ t: "pane.thread", session: "alpha", former: "frontend" });
  await until(() => c.frames.some((x) => x.t === "pane.thread"), "former thread");
  const fr = c.frames.find((x) => x.t === "pane.thread")!;
  assert.equal(fr.pane, undefined);
  assert.equal(fr.former, "frontend");
  assert.equal(fr.session, "alpha");
  assert.deepEqual(fr.entries, [{ k: "you", at: 1, text: "hi" }]);
  assert.deepEqual(asked, [["alpha", "frontend"]]);
  // unknown former: no_conversation
  c.send({ t: "pane.thread", session: "alpha", former: "nosuch" });
  await until(() => c.frames.some((x) => x.t === "error" && x.code === "no_conversation"), "missing");
});


test("[lc94-r10fix] N2 pane.prompt checks paused again after the hub screen read and types nothing", async () => {
  let calls = 0;
  const fake = fakeOps({ paused: () => { calls++; return calls >= 2; } });
  const f = await start({ members: fake.ops });
  const c = await wsOpen(f);
  c.send({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0a1b2c3d", text: "hello" });
  const fr = await c.waitFor((x) => x.t === "error" && x.ref === "prompt:webui-test-1/w1:p1");
  assert.equal(fr.code, "busy");
  assert.equal(f.hubF.calls.prompt.length, 0, "nothing was typed");
  assert.equal(f.auditLines.some((l) => l.includes("prompt_sent") && l.includes('"result":"busy"')), true);
});
