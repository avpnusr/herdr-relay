import { test } from "node:test";
import assert from "node:assert/strict";
import { LINK_FAIL_CODES, LINK_MESSAGE_MAX, parseLinkMessage, parseLinkRequest } from "./modellink.ts";

const link = "0123456789abcdef0123456789abcdef";
const a = { provider: "LocalAI", model: "qwen/qwen3:8b" };
const b = { provider: "claude-bridge", model: "claude-x" };
const req = (v: unknown) => parseLinkRequest(JSON.stringify(v));
const list = (raw: unknown) => raw as { models: unknown };
const msg = (v: unknown) => parseLinkMessage(JSON.stringify(v), list);
const set = { t: "set", id: "r1", link, from: a, to: b, when: "settled" };
const state = { t: "state", link, session: "/s/x.jsonl", current: a, thinking: "high", busy: true, tokens: 12, providers: [], models: [] };

test("requests: get, set, cancel parse; anything else is refused", () => {
  assert.deepEqual(req({ t: "get" }), { t: "get" });
  assert.deepEqual(req(set), set);
  assert.deepEqual(req({ t: "cancel", id: "r1", link }), { t: "cancel", id: "r1", link });
  for (const bad of [
    null, [], "get", { t: "nope" }, { t: "get", x: 1 }, { ...set, persist: true }, { ...set, when: "later" },
    { ...set, id: "a b" }, { ...set, id: "x".repeat(65) }, { ...set, link: "short" },
    { ...set, to: { provider: "a/b", model: "m" } }, { ...set, to: { provider: "p", model: "" } },
    { ...set, to: { provider: "p", model: "a‮b" } }, { ...set, to: { provider: "p", model: "a\nb" } },
    { ...set, to: { provider: "p", model: "x".repeat(201) } }, { ...set, to: { ...b, x: 1 } },
  ]) assert.equal(req(bad), undefined, JSON.stringify(bad));
  assert.equal(parseLinkRequest("{"), undefined);
  assert.equal(parseLinkRequest('{"t":"get","__proto__":{}}'), undefined);
  assert.equal(parseLinkRequest(`{"t":"get"}${" ".repeat(5000)}`), undefined, "over 4 KiB");
});

test("answers: state, pending, applied, failed parse; the list goes through the given parser", () => {
  const got = msg(state);
  assert.deepEqual(got, { t: "state", link, session: "/s/x.jsonl", current: a, thinking: "high", busy: true, tokens: 12, list: { providers: [], models: [] } });
  assert.equal((msg({ ...state, dropped: 3 }) as any).dropped, 3);
  assert.ok(msg({ ...state, current: null, tokens: null, session: null, pending: { id: "r1", to: b, when: "settled" }, dropped: 3 }));
  assert.equal(parseLinkMessage(JSON.stringify(state), () => undefined), undefined, "a refused list refuses the message");
  assert.deepEqual(msg({ t: "pending", id: "r1" }), { t: "pending", id: "r1" });
  assert.deepEqual(msg({ t: "applied", id: "r1", current: b, thinking: "off" }), { t: "applied", id: "r1", current: b, thinking: "off" });
  for (const code of LINK_FAIL_CODES) assert.deepEqual(msg({ t: "failed", id: "r1", code, current: a }), { t: "failed", id: "r1", code, current: a });
  for (const bad of [
    { t: "failed", id: "r1", code: "Error: secret", current: a }, { t: "applied", id: "r1", current: null, thinking: "off" },
    { ...state, thinking: "huge" }, { ...state, tokens: -1 }, { ...state, tokens: 1.5 }, { ...state, busy: 1 },
    { ...state, session: "relative" }, { ...state, session: "/a\0b" }, { ...state, extra: 1 },
    { ...state, pending: { id: "r1", to: b, when: "now" } }, { t: "pending" },
  ]) assert.equal(msg(bad), undefined, JSON.stringify(bad));
  assert.equal(parseLinkMessage(`${JSON.stringify(state)}${" ".repeat(LINK_MESSAGE_MAX)}`, list), undefined, "over 512 KiB");
});

test("[lc94-p2] state carries an optional member report; unknown keys and bad values refuse", () => {
  const mem = { key: "frontend", promptRev: 3, rosterRev: 7, applied: true };
  assert.deepEqual(msg({ ...state, member: mem }), { t: "state", link, session: "/s/x.jsonl", current: a, thinking: "high", busy: true, tokens: 12, list: { providers: [], models: [] }, member: mem });
  assert.deepEqual((msg({ ...state, member: { key: "lead", promptRev: 0, rosterRev: 0, applied: false } }) as any).member, { key: "lead", promptRev: 0, rosterRev: 0, applied: false });
  for (const bad of [
    null, "frontend", [], {},
    { ...mem, extra: 1 }, { key: "frontend", promptRev: 3, rosterRev: 7 }, { ...mem, applied: 1 },
    { ...mem, key: "" }, { ...mem, key: "Bad!" }, { ...mem, key: "x".repeat(21) }, { ...mem, key: "a b" },
    { ...mem, promptRev: -1 }, { ...mem, promptRev: 1.5 }, { ...mem, promptRev: "3" }, { ...mem, promptRev: 1e13 },
    { ...mem, rosterRev: -1 }, { ...mem, rosterRev: 1.5 }, { ...mem, rosterRev: null },
  ]) assert.equal(msg({ ...state, member: bad }), undefined, JSON.stringify(bad));
});
