// lc65 A2b: activity scanner = scan core instance (real files in tmpDir, hostile modes/caps).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader, type ReadFromOpts } from "./conversation.ts";
import { createActivityScanner } from "./activityscan.ts";
import { ACTIVITY_MAX_TICKS } from "../shared/teamactivity.ts";
import { SCAN_FILES_MAX } from "../shared/teamfeed.ts";

const base = realpathSync(tmpDir("activityscan-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
for (const d of [root, join(base, ".pi"), join(base, ".pi", "agent"), base]) chmodSync(d, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const P1 = "w1:p1";
const iso = (at: number): string => new Date(at).toISOString();
const lines = {
  user: (at: number, text: string): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "user", content: text } }),
  asst: (at: number, text: string): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", content: [{ type: "text", text }] } }),
  tool: (at: number, name: string, args: Record<string, unknown>): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "assistant", content: [{ type: "toolCall", name, arguments: args }] } }),
  recv: (at: number, text: string): string => JSON.stringify({ type: "custom_message", timestamp: iso(at), customType: "intercom_message", display: true, details: { from: { name: "herdr-relay.lead" }, message: { id: "m1", content: { text } } } }),
  toolResult: (at: number, text: string): string => JSON.stringify({ type: "message", timestamp: iso(at), message: { role: "toolResult", content: [{ type: "text", text }] } }),
};
const newFile = (name: string, content: string, mode = 0o600): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, mode);
  return p;
};
const live = (...panes: string[]): Set<string> => new Set(panes);
const makeScanner = (over: Partial<{ wrapSeam: ReadFromOpts["wrapSeam"] }> = {}) =>
  createActivityScanner({ reader: createConversationReader({ home: base }), root, ...over });
const counter = () => {
  const c = {
    reads: 0,
    seam: (s: Pick<import("./pisessionread.ts").ReadSeams, "read">) => ({
      read: async (...a: Parameters<typeof s.read>) => { c.reads++; return s.read(...a); },
    }),
  };
  return c;
};
const noText = (entries: unknown[]): void => {
  for (const e of entries) assert.equal(Object.hasOwn(e as object, "text"), false);
  assert.equal(JSON.stringify(entries).includes('"text"'), false);
};
test("planted ticks (prompt, reply, tool, msg-in); no tick carries text", async () => {
  const p = newFile("planted.jsonl", [
    lines.user(NOW - 4000, "secret prompt"),
    lines.asst(NOW - 3000, "secret reply"),
    lines.tool(NOW - 2000, "read", { path: "/home/x/a.ts" }),
    lines.recv(NOW - 1000, "secret msg"),
  ].join("\n") + "\n");
  const r = await makeScanner().scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  assert.equal(r.files.length, 1);
  const ticks = r.files[0]!.entries;
  assert.deepEqual(ticks, [
    { at: NOW - 4000, kind: "prompt" },
    { at: NOW - 3000, kind: "reply" },
    { at: NOW - 2000, kind: "tool", name: "read" },
    { at: NOW - 1000, kind: "msg-in" },
  ]);
  noText(ticks);
});
test("append shows on next scan; scan without append re-reads 0 bytes", async () => {
  const p = newFile("inc.jsonl", lines.user(NOW - 5000, "a") + "\n");
  const c = counter();
  const s = makeScanner({ wrapSeam: c.seam });
  const r1 = await s.scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  assert.deepEqual(r1.files[0]!.entries.map((t) => t.kind), ["prompt"]);
  appendFileSync(p, lines.asst(NOW - 1000, "b") + "\n");
  const before = c.reads;
  const r2 = await s.scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  assert.deepEqual(r2.files[0]!.entries.map((t) => t.kind), ["prompt", "reply"]);
  assert.ok(c.reads > before, "append read bytes");
  const afterRead = c.reads;
  const r3 = await s.scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  assert.equal(c.reads, afterRead, "unchanged scan re-reads 0 bytes");
  assert.equal(r3.files[0]!.entries.length, 2);
});
test("ticks older than 24 h are pruned at scan time", async () => {
  const p = newFile("old.jsonl", lines.user(NOW - 25 * 3600_000, "old") + "\n" + lines.asst(NOW - 1000, "new") + "\n");
  const r = await makeScanner().scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  assert.deepEqual(r.files[0]!.entries, [{ at: NOW - 1000, kind: "reply" }]);
});
test("0664 file is read; 0666 world-writable file contributes nothing", async () => {
  const good = newFile("group.jsonl", lines.user(NOW - 1000, "ok") + "\n", 0o664);
  const bad = newFile("world.jsonl", lines.user(NOW - 1000, "no") + "\n", 0o666);
  const r = await makeScanner().scan("s1", [{ pane: P1, path: good }, { pane: P1, path: bad }], live(P1), NOW);
  assert.equal(r.files.length, 1);
  assert.deepEqual(r.files[0]!.entries, [{ at: NOW - 1000, kind: "prompt" }]);
  noText(r.files[0]!.entries);
});
test("4000 cap keeps the newest ticks", async () => {
  const n = ACTIVITY_MAX_TICKS + 100;
  const baseAt = NOW - 10 * 3600_000;
  const content = Array.from({ length: n }, (_, i) => lines.user(baseAt + i, "t")).join("\n") + "\n";
  const p = newFile("cap.jsonl", content);
  const r = await makeScanner().scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  const entries = r.files[0]!.entries;
  assert.equal(entries.length, ACTIVITY_MAX_TICKS);
  assert.equal(entries[0]!.at, baseAt + (n - ACTIVITY_MAX_TICKS), "oldest 100 dropped");
  assert.equal(entries.at(-1)!.at, baseAt + n - 1);
  noText(entries);
});
test("3 MB toolResult line is skipped and later lines still map", async () => {
  const big = lines.toolResult(NOW - 2000, "x".repeat(3 * 1024 * 1024));
  const p = newFile("big.jsonl", [lines.user(NOW - 3000, "a"), big, lines.asst(NOW - 1000, "b")].join("\n") + "\n");
  const started = Date.now();
  const r = await makeScanner().scan("s1", [{ pane: P1, path: p }], live(P1), NOW);
  assert.ok(Date.now() - started < 3000, "3 MB toolResult does not stall the scan");
  assert.deepEqual(r.files[0]!.entries.map((t) => t.kind), ["prompt", "reply"]);
  noText(r.files[0]!.entries);
});
test("40 claimed files cap at 32 in natural pane order", async () => {
  const panes = Array.from({ length: 40 }, (_, i) => `w1:p${i + 1}`);
  const files = panes.map((pane, i) => ({ pane, path: newFile(`cap-${i + 1}.jsonl`, lines.user(NOW - 1000, "x") + "\n") }));
  const r = await makeScanner().scan("s1", files, live(...panes), NOW);
  assert.equal(r.files.length, SCAN_FILES_MAX);
  const seen = new Set(r.files.map((f) => f.pane));
  assert.equal(seen.has("w1:p32"), true);
  assert.equal(seen.has("w1:p33"), false);
  assert.equal(seen.has("w1:p40"), false);
  assert.equal(seen.has("w1:p2") && seen.has("w1:p10"), true, "natural order");
});
