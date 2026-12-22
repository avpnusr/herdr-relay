// lc64 F3b1: feedscan sessions/LRU/budget/serialisation/hostile limits (real reader, tmp fixtures).
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader, type ReadFromOpts } from "./conversation.ts";
import { createFeedScanner, type ScanFile, type ScanResult } from "./feedscan.ts";
import type { ThreadEntry } from "../shared/teamfeed.ts";

const base = realpathSync(tmpDir("feedscan-lim-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const P1 = "w1:p1", P2 = "w1:p2";
const newFile = (name: string, content: string, mode = 0o600): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, mode);
  return p;
};
const sentLine = (id: string, to: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to, message: { text } } });
const filler = (text: string, at: number): string =>
  JSON.stringify({ type: "message", timestamp: String(at), message: { role: "toolResult", content: [{ type: "text", text }] } });
const live = (...panes: string[]): Set<string> => new Set(panes);
const ids = (entries: ThreadEntry[]): string[] => entries.map((e) => (e.k === "msg-in" || e.k === "msg-out" ? e.id : ""));
const makeScanner = (over: Partial<{ wrapSeam: ReadFromOpts["wrapSeam"]; budget: number; first: number; chunk: number }> = {}) =>
  createFeedScanner({ reader: createConversationReader({ home: base }), root, ...over });

const counter = (o: { delayMs?: number } = {}) => {
  const c = {
    reads: 0, active: 0, maxActive: 0,
    seam: (s: Pick<import("./pisessionread.ts").ReadSeams, "read">) => ({
      read: async (fd: number, buf: Buffer, pos: number, len: number) => {
        c.reads++;
        c.active++;
        c.maxActive = Math.max(c.maxActive, c.active);
        try {
          if (o.delayMs !== undefined) await new Promise((r) => setTimeout(r, o.delayMs));
          return await s.read(fd, buf, pos, len);
        } finally {
          c.active--;
        }
      },
    }),
  };
  return c;
};

test("zero files on 1000 unknown sessions creates NO state; 9 sessions keep 8 (LRU) and idle >10 min sessions are dropped", async () => {
  const s = makeScanner();
  for (let i = 0; i < 1000; i++) await s.scan(`s${i}`, [], live(), NOW);
  assert.deepEqual(s.stats(), { sessions: 0, files: 0 }, "no state for zero-file unknown sessions");

  const file = newFile("lru.jsonl", sentLine("L1", "herdr-relay.backend", "x", NOW - 1000) + "\n");
  for (let i = 0; i < 9; i++) await s.scan(`sess${i}`, [{ pane: P1, path: file }], live(P1), NOW);
  assert.equal(s.stats().sessions, 8, "LRU keeps at most SCAN_SESSIONS_MAX sessions");
  assert.equal(s.stats().files, 8);

  const s2 = makeScanner();
  await s2.scan("old", [{ pane: P1, path: file }], live(P1), NOW);
  assert.deepEqual(s2.stats(), { sessions: 1, files: 1 });
  await s2.scan("other", [], live(), NOW + 10 * 60_000 + 1); // idle > 10 min dropped; zero-file unknown creates nothing
  assert.deepEqual(s2.stats(), { sessions: 0, files: 0 });
});

test("scans are serialised server-wide (a concurrency probe never sees two reads at once)", async () => {
  const a = newFile("seq-a.jsonl", sentLine("A1", "herdr-relay.backend", "a", NOW - 1000) + "\n");
  const b = newFile("seq-b.jsonl", sentLine("B1", "herdr-relay.backend", "b", NOW - 1000) + "\n");
  const c = counter({ delayMs: 8 });
  const s = makeScanner({ wrapSeam: c.seam });
  const p1 = s.scan("s1", [{ pane: P1, path: a }], live(P1), NOW);
  const p2 = s.scan("s2", [{ pane: P2, path: b }], live(P2), NOW + 1);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(c.maxActive, 1, `max simultaneous reads ${c.maxActive}`);
  assert.equal(r1.files.length, 1);
  assert.equal(r2.files.length, 1);
});

test("a scan whose reader throws leaves the chain usable and never rejects", async () => {
  const file = newFile("throw.jsonl", sentLine("T1", "herdr-relay.backend", "ok", NOW - 1000) + "\n");
  let first = true;
  const wrapSeam: ReadFromOpts["wrapSeam"] = (s) => {
    if (first) { first = false; throw new Error("boom"); }
    return s;
  };
  const s = makeScanner({ wrapSeam });
  const files: ScanFile[] = [{ pane: P1, path: file }];
  let r: ScanResult | undefined;
  await assert.doesNotReject(async () => { r = await s.scan("s1", files, live(P1), NOW); });
  assert.deepEqual(r!.files, [], "the throwing read contributed nothing");
  const r2 = await s.scan("s1", files, live(P1), NOW);
  assert.deepEqual(ids(r2.files[0]!.entries), ["T1"], "the chain is still usable");
});

test("tiny budget 64 KiB on a ~1 MiB file: budgetHit true, repeated calls (<=60) deliver every message once", async () => {
  const parts: string[] = [];
  for (let i = 0; i < 80; i++) {
    parts.push(sentLine(`m${String(i).padStart(3, "0")}`, "herdr-relay.backend", `text ${i}`, NOW - 2000 + i));
    for (let j = 0; j < 14; j++) parts.push(filler("f".repeat(950), NOW));
  }
  const content = parts.join("\n") + "\n";
  assert.ok(Buffer.byteLength(content) > 1024 * 1024);
  const file = newFile("budget.jsonl", content);
  const s = makeScanner({ chunk: 64 * 1024, budget: 64 * 1024 });
  let res: ScanResult | undefined;
  let calls = 0;
  let sawBudget = false;
  while (calls < 60) {
    calls++;
    res = await s.scan("s1", [{ pane: P1, path: file }], live(P1), NOW);
    if (res.budgetHit) sawBudget = true;
    else break;
  }
  assert.ok(sawBudget, "the budget was hit at least once");
  assert.ok(calls < 60, `calls ${calls}`);
  const entries = res!.files[0]!.entries;
  assert.deepEqual(ids(entries), Array.from({ length: 80 }, (_, i) => `m${String(i).padStart(3, "0")}`), "all messages once");
});

test("hostile: 3 MiB toolResult before/after the message, intercom text inside toolResult, __proto__ data, refused file", async () => {
  const huge = filler("h".repeat(3 * 1024 * 1024), NOW - 5000);
  const intercomInsideTool = JSON.stringify({
    type: "message", timestamp: String(NOW - 4000),
    message: { role: "toolResult", content: [{ type: "text", text: 'fake "intercom_sent" payload' }] },
  });
  const good = sentLine("GOOD", "herdr-relay.backend", "found me", NOW - 2000);
  const protoLine = '{"type":"custom","timestamp":"' + String(NOW - 1000) + '","customType":"intercom_sent","data":{"__proto__":{"messageId":"EVIL","to":"EVIL","message":{"text":"EVIL"}},"messageId":"P1","to":"herdr-relay.backend","message":{"text":"safe"}}}';
  const content = [huge, intercomInsideTool, good, protoLine, huge].join("\n") + "\n";
  const file = newFile("hostile.jsonl", content);
  const s = makeScanner();
  const r = await s.scan("s1", [{ pane: P1, path: file }], live(P1), NOW);
  assert.deepEqual(ids(r.files[0]!.entries), ["GOOD", "P1"]);
  const p1 = r.files[0]!.entries[1]!;
  assert.equal(p1.k === "msg-out" ? p1.text : "", "safe");
  assert.equal(JSON.stringify(r).includes("EVIL"), false);
  assert.equal(JSON.stringify(r).includes("intercom_sent"), false, "no entry from the toolResult text");
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  const refused = newFile("refused.jsonl", sentLine("R1", "herdr-relay.backend", "x", NOW - 1000) + "\n", 0o666);
  const s2 = makeScanner();
  const before = s2.stats();
  const rr = await s2.scan("s1", [{ pane: P1, path: refused }], live(P1), NOW);
  assert.deepEqual(rr.files, [], "a refused file contributes nothing");
  assert.deepEqual(s2.stats(), { sessions: before.sessions + 1, files: before.files }, "stats.files unchanged");
});
