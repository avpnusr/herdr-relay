// lc76-progress: RoleFact.model strict parser rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQueueAnswer } from "./queueview.ts";

const base = (roleFact: Record<string, unknown>): unknown => ({
  state: "ok", holdAll: false, skipped: 0, workers: [], roles: [roleFact],
});
const denied = (fact: Record<string, unknown>, label: string): void => {
  assert.equal(parseQueueAnswer(base(fact)), undefined, label);
};

test("RoleFact model: valid provider/model round-trips, model alone accepted, absent omitted", () => {
  const withModel = { role: "backend", started: 1000, model: "ollama-cloud/deepseek-v4.1-flash:1214" };
  assert.deepEqual(parseQueueAnswer(base(withModel)), base(withModel));
  const alone = { role: "explorer", model: "custom/model-x" };
  assert.deepEqual(parseQueueAnswer(base(alone)), base(alone));
  const noModel = { role: "backend", workedAt: 2000 };
  assert.equal(parseQueueAnswer(base(noModel)) !== undefined, true);
});

test("RoleFact model: bad values refuse the whole answer (strict parser), extra keys stay refused", () => {
  for (const [label, model] of [
    ["empty", ""], ["space", "a b"], ["newline", "a\nb"], ["slash-start", "/a"], ["too-long", "a".repeat(102)],
    ["number", 5], ["null", null], ["bool", true], ["proto", "__proto__"],
  ] as Array<[string, unknown]>) {
    denied({ role: "backend", model }, `model ${label}`);
  }
  denied({ role: "backend", model: "ok/model", extra: 1 }, "extra key");
});
