// [lc90-t5b] browser wire for switching a running agent's model (strict).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg } from "./protocol.ts";

const ref = (provider: string, model: string) => ({ provider, model });
const base = { session: "webui-test-1", pane: "w1:p1", instance: "inst-1", gen: "0123abcd" };
const get = { t: "model.get", ...base };
const set = { t: "model.set", ...base, id: "r1", from: ref("LocalAI", "llama-3"), to: ref("claude-bridge", "claude-opus-5-5"), when: "now" };
const cancel = { t: "model.cancel", ...base, id: "r1" };

test("[lc90-t5b] model.get/set/cancel parse strictly", () => {
  assert.deepEqual(parseClientMsg(JSON.stringify(get)), get);
  assert.deepEqual(parseClientMsg(JSON.stringify(set)), set);
  assert.deepEqual(parseClientMsg(JSON.stringify({ ...set, when: "settled" })), { ...set, when: "settled" });
  assert.deepEqual(parseClientMsg(JSON.stringify(cancel)), cancel);
  for (const bad of [
    { ...get, extra: 1 }, { ...get, gen: "xyz" }, { ...get, session: "bad session" }, { ...get, pane: "bad" }, { ...get, instance: "" },
    { ...set, extra: 1 }, { ...set, when: "later" }, { ...set, id: "" }, { ...set, id: "a b" }, { ...set, id: "x".repeat(65) },
    { ...set, from: null }, { ...set, to: { provider: "a/b", model: "m" } }, { ...set, to: { provider: "p", model: "" } },
    { ...set, to: { provider: "p", model: "a\u202eb" } }, { ...set, to: { provider: "p", model: "a\nb" } },
    { ...set, to: { provider: "p", model: "x".repeat(201) } }, { ...set, to: { ...ref("p", "m"), extra: 1 } },
    { ...cancel, extra: 1 }, { ...cancel, id: "a b" },
  ]) assert.equal(parseClientMsg(JSON.stringify(bad)), undefined, JSON.stringify(bad));
});
