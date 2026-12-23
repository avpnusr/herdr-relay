// lc85 e1: spending by agent from the timeline answer. An estimate from recorded activity; incomplete is said; never added to the Today total.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentSpend, spendSplit, spendText } from "./agentspend.ts";
import type { TimelineAnswer } from "../../src/shared/timeline.ts";

const bar = (usd: number) => ({ s: 1, e: 2, n: 1, usd });
const answer = (o: Partial<TimelineAnswer> = {}): TimelineAnswer => ({ from: 0, to: 10, partial: false, reading: false, skipped: 0, links: [], lanes: [], ...o });

test("per agent: the stretches summed, dearest first, an agent without work left out", () => {
  const a = answer({ lanes: [
    { group: "shop", role: "backend", marks: [], bars: [bar(0.25), bar(0.5)] },
    { group: "shop", role: "tests", marks: [], bars: [] },
    { group: "shop", role: "pi", plain: true, marks: [], bars: [bar(0)] },
    { group: "docs", role: "lead", marks: [], bars: [bar(2)] },
  ] });
  assert.deepEqual(agentSpend(a).rows.map((r) => [r.group, r.role, r.plain === true, r.usd]), [["docs", "lead", false, 2], ["shop", "backend", false, 0.75], ["shop", "pi", true, 0]]);
  assert.equal(agentSpend(a).incomplete, false);
  assert.equal(agentSpend(answer({ partial: true })).incomplete, true);
  assert.equal(agentSpend(answer({ reading: true })).incomplete, true);
});

test("the card: the existing timeline loop, labelled as an estimate, no total", () => {
  const view = readFileSync(new URL("AgentSpendCard.tsx", import.meta.url), "utf8");
  assert.match(readFileSync(new URL("UsagePage.tsx", import.meta.url), "utf8"), /<AgentSpendCard \/>/);
  assert.match(view, /useEffect\(\(\) => startTimeline\(\), \[\]\)/);
  assert.match(view, /Estimated, from recorded agent activity/);
  assert.match(view, /snap\.range === range/, "never another range's numbers under a chip");
  assert.match(view, /data-testid="usage-agents"/);
  assert.doesNotMatch(view, /setInterval|timeline\.get/);
});

test("[lc85 e2f] a tiny cost is not $0.00, and no cost is not a number", () => {
  assert.equal(spendText(0), undefined);
  assert.equal(spendText(0.004999), "< $0.01");
  assert.equal(spendText(0.005), "$0.01");
  assert.equal(spendText(2), "$2.00");
});

test("[lc85 e2f] the card says how the window counts, and names a missing answer even over old amounts", () => {
  const view = readFileSync(new URL("AgentSpendCard.tsx", import.meta.url), "utf8");
  assert.match(view, /Work that began before the range counts in full\./);
  assert.match(view, /\{state === "noanswer" \? <p[^>]*role="status">No answer from the server<\/p>/);
  assert.match(view, /spendText\(r\.usd\)/);
});

test("[lc89] by provider and by model: the recorded split summed, the rest unattributed, bar.usd stays the total", () => {
  const s = (provider: string, model: string, usd: number) => ({ provider, model, usd });
  const a = answer({ lanes: [{ group: "shop", role: "backend", marks: [], bars: [
    { ...bar(3), split: [s("radius", "sonnet", 1), s("claude-bridge", "sonnet", 1.5)] },
    { ...bar(1), split: [s("radius", "glm", 1)] },
    bar(0.25),
  ] }] });
  const r = spendSplit(a);
  assert.deepEqual(r.providers.map((x) => [x.name, x.usd]), [["radius", 2], ["claude-bridge", 1.5]]);
  assert.deepEqual(r.models.map((x) => [x.name, x.usd]), [["sonnet", 2.5], ["glm", 1]]);
  assert.equal(r.unattributed, 0.75);
});

test("[lc89] rounding noise of a fully attributed bar is not unattributed; no split at all is all unattributed; nothing is scaled", () => {
  const a = answer({ lanes: [{ group: "shop", role: "tests", marks: [], bars: [{ ...bar(0.0002), split: [{ provider: "p", model: "a", usd: 0.0001 }, { provider: "p", model: "b", usd: 0 }] }, { ...bar(1), split: [{ provider: "p", model: "a", usd: 1.0001 }] }] }] });
  assert.equal(spendSplit(a).unattributed, 0);
  assert.equal(spendSplit(a).providers[0]!.usd, 1.0002);
  const none = spendSplit(answer({ lanes: [{ group: "shop", role: "tests", marks: [], bars: [bar(2)] }] }));
  assert.deepEqual([none.providers, none.models, none.unattributed], [[], [], 2]);
});

test("[lc89] the split card says estimated, keeps incomplete and names the rest", () => {
  const src = readFileSync(new URL("SpendSplit.tsx", import.meta.url), "utf8");
  assert.match(src, /Estimated/);
  assert.match(src, /incomplete/);
  assert.match(src, /Unattributed/);
  assert.doesNotMatch(src, /\sstyle=|startTimeline|timeline\.get|setInterval/);
  assert.match(readFileSync(new URL("AgentSpendCard.tsx", import.meta.url), "utf8"), /<SpendSplit answer=\{snap\.answer\}/);
});
