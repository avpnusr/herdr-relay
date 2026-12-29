// [lc130-L] The launch check: what each started pi reports against what it was started with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LAUNCH_VERIFY_MS, verifyLaunch } from "./launchverify.ts";
import { validLaunchModels } from "../shared/team.ts";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";

const pane = (paneId: string, o: { agentName?: string; reported?: string } = {}): PaneNode => {
  const i = o.reported?.indexOf("/") ?? -1;
  return {
    paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/", title: "",
    ...(o.agentName !== undefined ? { agentName: o.agentName } : {}),
    ...(o.reported !== undefined ? { reported: { provider: o.reported.slice(0, i), model: o.reported.slice(i + 1) } } : {}),
  };
};
const tree = (...panes: PaneNode[]): SessionTree => ({ name: "s", instance: "i", workspaces: [], panes: Object.fromEntries(panes.map((p) => [p.paneId, p])) });

/** A fake clock: sleep advances it; `at` swaps the tree once the clock reaches a time. */
const rig = (first: SessionTree | undefined, at: Array<[number, SessionTree]> = []) => {
  let t = 0;
  let cur = first;
  let reads = 0;
  return {
    elapsed: () => t,
    reads: () => reads,
    o: {
      tree: () => { reads++; return cur; },
      now: () => t,
      sleep: async (ms: number) => { t += ms; for (const [when, tr] of at) if (t >= when) cur = tr; },
      endsAt: 1_000_000,
      stopped: () => false,
    },
  };
};

test("same and different: by pane for the lead, by agent name for a role; ids with slash, tag and :high compare exactly", async () => {
  const r = rig(tree(
    pane("w1:p1", { reported: "openrouter/openai/gpt-4.1" }),
    pane("w1:p2", { agentName: "backend", reported: "lm/qwen:7b" }),
    pane("w1:p3", { agentName: "tests", reported: "lm/qwen:high" }),
    pane("w1:p4", { agentName: "reviewer", reported: "zz/z1" }),
  ));
  const out = await verifyLaunch([
    { key: "lead", want: "openrouter/openai/gpt-4.1", pane: "w1:p1" },
    { key: "backend", want: "lm/qwen:7b", agent: "backend" },
    { key: "tests", want: "lm/qwen:high", agent: "tests" },
    { key: "reviewer", want: "lm/m1", agent: "reviewer" },
  ], r.o);
  assert.deepEqual(out, [
    { key: "lead", want: "openrouter/openai/gpt-4.1", got: "openrouter/openai/gpt-4.1", state: "same" },
    { key: "backend", want: "lm/qwen:7b", got: "lm/qwen:7b", state: "same" },
    { key: "tests", want: "lm/qwen:high", got: "lm/qwen:high", state: "same" },
    { key: "reviewer", want: "lm/m1", got: "zz/z1", state: "different" },
  ]);
  assert.equal(r.elapsed(), 0, "all reported: no wait");
  assert.deepEqual(validLaunchModels(out), out, "what the client's parser accepts");
});

test("nothing reported for 20 s is not_reported, never same", async () => {
  for (const first of [undefined, tree(), tree(pane("w1:p1"))]) {
    const r = rig(first);
    const out = await verifyLaunch([{ key: "solo", want: "lm/m1", pane: "w1:p1" }], r.o);
    assert.deepEqual(out, [{ key: "solo", want: "lm/m1", state: "not_reported" }]);
    assert.equal(r.elapsed(), LAUNCH_VERIFY_MS);
  }
});

test("a late report counts; the wait ends with the last one", async () => {
  const r = rig(tree(pane("w1:p1")), [[5_000, tree(pane("w1:p1", { reported: "lm/m1" }))]]);
  const out = await verifyLaunch([{ key: "solo", want: "lm/m1", pane: "w1:p1" }], r.o);
  assert.equal(out[0]!.state, "same");
  assert.equal(r.elapsed(), 5_000);
});

test("the op's end and Stop cut the wait short; the tree is still read once", async () => {
  const r = rig(tree(pane("w1:p1", { reported: "lm/m1" })));
  r.o.endsAt = -1;
  assert.equal((await verifyLaunch([{ key: "solo", want: "lm/m1", pane: "w1:p1" }], r.o))[0]!.state, "same");
  const s = rig(tree());
  s.o.endsAt = 1_000;
  assert.equal((await verifyLaunch([{ key: "solo", want: "lm/m1", pane: "w1:p1" }], s.o))[0]!.state, "not_reported");
  assert.equal(s.elapsed(), 1_000);
  const x = rig(tree());
  x.o.stopped = () => true;
  await verifyLaunch([{ key: "solo", want: "lm/m1", pane: "w1:p1" }], x.o);
  assert.equal(x.elapsed(), 0);
});

test("a report that cannot travel as a ref is not_reported, not a broken result", async () => {
  const r = rig(tree(pane("w1:p1", { reported: `lm/${"x".repeat(101)}` })));
  const out = await verifyLaunch([{ key: "solo", want: "lm/m1", pane: "w1:p1" }], r.o);
  assert.deepEqual(out, [{ key: "solo", want: "lm/m1", state: "not_reported" }]);
});
