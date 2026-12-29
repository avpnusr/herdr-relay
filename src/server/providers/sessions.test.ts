// [lc130-p2d] r4 finding 2: the running-session source for providers.refs uses recorded member
// models plus every pane's reported model, all reporting panes for sessions without a record,
// and says when a running session does not report its model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectRunningSessionRefs } from "./sessions.ts";
import { providerRefs } from "./refs.ts";

const pane = (paneId: string, reported?: string, agentName?: string) => {
  const i = reported?.indexOf("/") ?? -1;
  return {
    paneId, ...(agentName !== undefined ? { agentName } : {}),
    ...(reported !== undefined ? { reported: { provider: reported.slice(0, i), model: reported.slice(i + 1) } } : {}),
  };
};

test("[lc130-p2d] member record: pane-reported models are listed beside the recorded ones", () => {
  const out = collectRunningSessionRefs([{
    name: "shop", state: "running",
    record: { members: [{ key: "backend", model: "openai/gpt" }], lead: { pane: "w1:p1" } },
    tree: { panes: { "w1:p1": pane("w1:p1", "relay-lab-0123abcd/llama", "lead"), "w1:p2": pane("w1:p2", "relay-lab-0123abcd/llama", "backend") } },
  }]);
  assert.equal(out.withoutReport, false);
  assert.deepEqual(out.sessions, [{ name: "shop", roles: [
    { key: "backend", model: "openai/gpt" },
    { key: "lead", model: "relay-lab-0123abcd/llama" },
    { key: "backend", model: "relay-lab-0123abcd/llama" },
  ] }]);
  assert.deepEqual(providerRefs("relay-lab-0123abcd", { sessions: out.sessions }), {
    isDefault: false, presets: [], templates: [],
    sessions: [{ name: "shop", roles: ["lead", "backend"] }],
  });
  assert.deepEqual(providerRefs("openai", { sessions: out.sessions }).sessions, [{ name: "shop", roles: ["backend"] }]);
});

test("[lc130-p2d] no team record: every reporting pane counts, not only a single one", () => {
  const out = collectRunningSessionRefs([{
    name: "solo", state: "running",
    tree: { panes: {
      "w1:p1": pane("w1:p1", "relay-lab-0123abcd/llama", "lead"),
      "w1:p2": pane("w1:p2", "ollama-cloud/glm", "backend"),
      "w1:p3": { ...pane("w1:p3"), agentName: "tester" },
    } },
  }]);
  assert.equal(out.withoutReport, true, "a silent agent pane is mentioned even when other panes report");
  assert.deepEqual(out.sessions, [{ name: "solo", roles: [
    { key: "lead", model: "relay-lab-0123abcd/llama" },
    { key: "backend", model: "ollama-cloud/glm" },
  ] }]);
  assert.deepEqual(providerRefs("relay-lab-0123abcd", { sessions: out.sessions }).sessions, [{ name: "solo", roles: ["lead"] }]);
  assert.deepEqual(providerRefs("ollama-cloud", { sessions: out.sessions }).sessions, [{ name: "solo", roles: ["backend"] }]);
});

test("[lc130-p2d] a running session without any report is omitted and the answer says so", () => {
  const out = collectRunningSessionRefs([
    { name: "quiet", state: "running", tree: { panes: { "w1:p1": { ...pane("w1:p1"), agentName: "lead" } } } },
    { name: "gone", state: "stopped", tree: { panes: { "w1:p1": pane("w1:p1", "openai/gpt", "lead") } } },
  ]);
  assert.equal(out.withoutReport, true);
  assert.deepEqual(out.sessions, []);
  const refs = providerRefs("openai", { sessions: out.sessions, sessionsWithoutReport: out.withoutReport });
  assert.equal(refs.sessionsWithoutReport, true);
  assert.deepEqual(refs.sessions, []);
  const shells = collectRunningSessionRefs([{ name: "shells", state: "running", tree: { panes: { "w1:p1": pane("w1:p1") } } }]);
  assert.equal(shells.withoutReport, false, "plain shell panes without a report do not raise the flag");
});
