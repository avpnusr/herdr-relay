// [lc89 w3] The agent drawer shows the recorded model switch history (§13, §18.1) and failed replies (§8).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { threadFrame, type ThreadEntry, type ThreadSwitch } from "../../src/shared/teamfeed.ts";
import { failText } from "./room/threadview.ts";
import type { ServerMsg } from "../../src/shared/protocol.ts";
import { applyServerMsg } from "./store.ts";
import { holdThread, threadOf, threads } from "./threadstore.ts";
import { putTree, setup, teardown } from "./teampolltest.ts";
import { switchRows } from "./room/modelfacts.ts";
import { threadItems } from "./room/threadview.ts";
import { findRows, jumpOptions } from "./room/convsearch.ts";

const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = new Date(2026, 0, 15, 12, 0).getTime();
const at = (h: number, m = 0): number => new Date(2026, 0, 15, h, m).getTime();

beforeEach(() => { setup(); putTree("s1", "w1:p1", "pi"); });
afterEach(teardown);

test("model switches: newest first, the recorded provider and model, a direction word only when recorded", () => {
  const list: ThreadSwitch[] = [
    { at: at(9), provider: "anthropic", model: "claude-opus-5-5" },
    { at: at(10, 5), provider: "radius", model: "glm-5.3", direction: "fallback" },
    { at: at(11), provider: "anthropic", model: "claude-opus-5-5", direction: "home" },
  ];
  assert.deepEqual(switchRows(list, NOW).map((r) => [r.when, r.text, r.direction]), [
    ["11:00", "anthropic · claude-opus-5-5", "back home"],
    ["10:05", "radius · glm-5.3", "fallback"],
    ["09:00", "anthropic · claude-opus-5-5", undefined],
  ]);
  assert.equal(switchRows([{ at: 1e20, provider: "x-y", model: "m" }], NOW)[0]!.when, "", "an impossible time is not made up");
});

test("the store keeps the validated history through a re-ask and drops junk", () => {
  holdThread("s1", "w1:p1");
  const sw: ThreadSwitch = { at: 5, provider: "radius", model: "glm-5.3" };
  const answer = (a: object): void => applyServerMsg(threadFrame("s1", "w1:p1", { entries: [], more: false, version: "v1", ...a }) as ServerMsg);
  const cur = () => threadOf(threads.get(), "s1", "w1:p1");
  answer({ switches: [sw], switchesPartial: true });
  assert.deepEqual([cur()?.switches, cur()?.switchesPartial], [[sw], true]);
  applyServerMsg({ t: "pane.thread", session: "s1", pane: "w1:p1", same: true, version: "v1" } as ServerMsg);
  assert.deepEqual(cur()?.switches, [sw], "same keeps it");
  applyServerMsg({ t: "pane.thread", session: "s1", pane: "w1:p1", entries: [], more: false, version: "v2", switches: [{ at: -1 }] } as unknown as ServerMsg);
  assert.deepEqual([cur()?.switches, cur()?.switchesPartial], [undefined, undefined]);
});

test("a failed reply stays flagged, and 'jump to' offers the last one only when one is loaded", () => {
  const entries: ThreadEntry[] = [
    { k: "assistant", at: 1, text: "", error: true },
    { k: "assistant", at: 2, text: "half an answer", error: true },
    { k: "assistant", at: 3, text: "fine" },
  ];
  const items = threadItems(entries, undefined, undefined, "w1:p1");
  assert.deepEqual(items.map((i) => i.kind === "bubble" && i.error === true), [true, true, false]);
  const jumps = (list: typeof items) => jumpOptions({ rows: findRows(list, list.map((_, i) => `k${i}`), "Backend"), older: false, marks: [], clock: String });
  assert.deepEqual(jumps(items).find((j) => j.id === "error"), { id: "error", label: "Last failed reply (loaded messages only)", key: "k1" });
  assert.equal(jumps(items.slice(2)).find((j) => j.id === "error"), undefined);
});

test("the drawer draws them: an absent list is not 'no switches', a failed reply has fixed wording", () => {
  const ov = src("room/OverviewTab.tsx");
  assert.match(ov, /\(switches !== undefined \|\| switchesPartial === true\) &&/);
  assert.match(ov, /Older history not read/);
  assert.doesNotMatch(ov, /No switches|no switches recorded/i);
  assert.match(src("room/AgentDrawer.tsx"), /switches: thread\.switches/);
  const conv = src("room/ConversationView.tsx");
  assert.match(conv, /class="r-conv-fail">\{failText\(it\.why, it\.tries, it\.after\)\}</); // [lc130-f4] the wording is failText's: fixed, never pi's
  assert.equal(failText(), "Reply failed");
  assert.match(conv, /it\.text !== "" && </, "no empty body for a reply without text");
  assert.match(src("room/room-drawer.css"), /\.r-conv-b\.is-error/);
});
