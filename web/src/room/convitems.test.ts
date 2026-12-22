// [lc74 T5] The conversation's new parts: the reading position against a stand-in element (no DOM in the repo), who gets a header and a persona, the time, the copy button's place.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import type { FeedState } from "../feedstore.ts";
import { renderMd } from "../mdrender.ts";
import { clock, groupHeads, threadItems, type ThreadItem } from "./threadview.ts";
import { recordAnchor, restorePos, type ReadPos } from "./useReadingPosition.ts";

/** A scroller 100 px high whose rows are stacked from the top: `rows` = [key, height, isTools]. */
function scroller(rows: [string, number, boolean?][]) {
  const el = {
    scrollTop: 0, clientHeight: 100, rows,
    get scrollHeight() { return this.rows.reduce((n, r) => n + r[1], 0); },
    getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    querySelectorAll: () => {
      let y = -el.scrollTop;
      return el.rows.map(([key, h, tools]) => { const top = y; y += h; return { dataset: { row: key }, classList: { contains: (c: string) => tools === true && c === "r-conv-tools" }, getBoundingClientRect: () => ({ top, bottom: top + h }) }; });
    },
  };
  return el;
}
const run = (el: ReturnType<typeof scroller>) => el as unknown as HTMLElement;

test("reading position: stuck follows the bottom when content grows", () => {
  const el = scroller([["a", 300]]);
  const pos: ReadPos = { stuck: true };
  restorePos(run(el), pos);
  assert.equal(el.scrollTop, 200);
  el.rows.push(["b", 50]);
  restorePos(run(el), pos);
  assert.equal(el.scrollTop, 250);
});

test("reading position: scrolled up, the first visible message stays where it is when rows are added above it", () => {
  const el = scroller([["a", 100], ["b", 100], ["c", 300]]);
  el.scrollTop = 130;
  const pos: ReadPos = { stuck: false };
  recordAnchor(run(el), pos);
  assert.deepEqual(pos.anchor, { key: "b", offset: -30, scrollTop: 130 });
  el.rows.unshift(["z", 80]);
  restorePos(run(el), pos);
  assert.equal(el.scrollTop, 210);
  assert.equal(pos.stuck, false);
});

test("reading position: a tool row is not the anchor while a message is in view (load earlier can re-key a group)", () => {
  const el = scroller([["t", 40, true], ["m", 100]]);
  const pos: ReadPos = { stuck: false };
  recordAnchor(run(el), pos);
  assert.equal(pos.anchor?.key, "m");
  recordAnchor(run(scroller([["t", 40, true]])), pos);
  assert.equal(pos.anchor?.key, "t");
});

test("reading position: an expander pins the clicked row, not the first one", () => {
  const el = scroller([["a", 50], ["t", 40, true], ["m", 300]]);
  const pos: ReadPos = { stuck: true };
  recordAnchor(run(el), pos, "t");
  assert.deepEqual(pos.anchor, { key: "t", offset: 50, scrollTop: 0 });
});

test("reading position: a restore that lands at the bottom sticks again (short content, a group closed)", () => {
  const el = scroller([["a", 60]]);
  const pos: ReadPos = { stuck: false, anchor: { key: "a", offset: 0, scrollTop: 0 } };
  restorePos(run(el), pos);
  assert.equal(pos.stuck, true);
});

const tree: SessionTree = {
  name: "s", instance: "i", workspaces: [],
  panes: {
    "w1:p1": { paneId: "w1:p1", tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: "lead" },
    "w1:p2": { paneId: "w1:p2", tabId: "t", workspaceId: "w", cwd: "/x", title: "t", agent: "pi", agentName: "backend" },
  },
};
const feed: FeedState = { session: "s", status: "ok", entries: [{ id: "m1", at: 1, from: "s.lead", text: "do it", state: "confirmed", fromPane: "w1:p1", toPane: "w1:p2" }] };

test("a msg item carries its pane only together with a persona", () => {
  const [ok, no] = threadItems([{ k: "msg-in", at: 1, id: "m1", from: "s.lead", text: "do it" }, { k: "msg-in", at: 2, id: "m2", from: "s.lead", text: "hi" }], feed, tree, "w1:p2") as Extract<ThreadItem, { kind: "msg" }>[];
  assert.equal(ok!.pane, "w1:p1");
  assert.equal(no!.persona, undefined);
  assert.equal(no!.pane, undefined);
});

test("one header for the same sender within 5 minutes; tool rows do not break the group", () => {
  const b = (who: "you" | "assistant", at: number): ThreadItem => ({ kind: "bubble", who, at, text: "x", truncated: false });
  const tools: ThreadItem = { kind: "tools", at: 1, count: 1, summary: "bash", items: [] };
  const msg = (name: string, unconfirmed: boolean): ThreadItem => ({ kind: "msg", dir: "in", at: 700_000, id: name, name, text: "x", truncated: false, unconfirmed });
  assert.deepEqual(groupHeads([b("assistant", 0), tools, b("assistant", 1000), b("you", 2000), b("you", 302_001)]), [true, false, false, true, true]);
  assert.deepEqual(groupHeads([msg("a", false), msg("a", false), msg("b", false), msg("b", true)]), [true, false, true, true]);
});

test("clock: the time today, the day before the time otherwise, empty for a time no date can hold", () => {
  const now = new Date(2026, 5, 10, 12, 0).getTime();
  assert.equal(clock(new Date(2026, 5, 10, 9, 5).getTime(), now), "09:05");
  assert.match(clock(new Date(2026, 5, 9, 9, 5).getTime(), now), /9.* 09:05$/);
  assert.equal(clock(9e99, now), "");
});

test("markdown: a code block gets the caller's button, and only when asked", () => {
  const src = "```\nrm -rf build\n```";
  const [plain] = renderMd(src) as { type: string }[];
  assert.equal(plain!.type, "pre");
  const seen: string[] = [];
  const [boxed] = renderMd(src, (code) => { seen.push(code); return "BTN"; }) as { type: string; props: { class: string; children: unknown[] } }[];
  assert.equal(boxed!.props.class, "md-codebox");
  assert.equal(boxed!.props.children[0], "BTN");
  assert.deepEqual(seen, ["rm -rf build"]);
});
