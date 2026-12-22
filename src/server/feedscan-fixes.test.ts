// lc64 R2-B fixes 3+4: fresh-buffer memory trim and at most 2 retired recs per pane.
import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversationReader } from "./conversation.ts";
import { createFeedScanner } from "./feedscan.ts";
import type { ThreadEntry } from "../shared/teamfeed.ts";

const base = realpathSync(tmpDir("feedscan-fixes-"));
const root = join(base, ".pi", "agent", "sessions");
mkdirSync(root, { recursive: true });
chmodSync(root, 0o700);
chmodSync(join(base, ".pi"), 0o700);
chmodSync(join(base, ".pi", "agent"), 0o700);
chmodSync(base, 0o700);
after(() => { rmSync(base, { recursive: true, force: true }); });

const NOW = 1_700_000_000_000;
const P1 = "w1:p1";
const newFile = (name: string, content: string): string => {
  const p = join(root, name);
  writeFileSync(p, content);
  chmodSync(p, 0o600);
  return p;
};
const sentLine = (id: string, to: string, text: string, at: number): string =>
  JSON.stringify({ type: "custom", timestamp: String(at), customType: "intercom_sent", data: { messageId: id, to, message: { text } } });
const live = (...panes: string[]): Set<string> => new Set(panes);
const ids = (entries: ThreadEntry[]): string[] =>
  entries.map((e) => (e.k === "msg-in" || e.k === "msg-out" ? e.id : ""));

test("5000 intercom_sent lines: newest 200 kept and the fresh buffer is trimmed while scanning", async () => {
  let maxFresh = 0;
  const scanner = createFeedScanner({
    reader: createConversationReader({ home: base }), root,
    onFresh: (n: number) => { if (n > maxFresh) maxFresh = n; },
  });
  const lines: string[] = [];
  for (let i = 1; i <= 5000; i++) lines.push(sentLine(`I${i}`, "herdr-relay.backend", "m", NOW - 1000));
  const path = newFile("many.jsonl", lines.join("\n") + "\n");
  const r = await scanner.scan("s1", [{ pane: P1, path }], live(P1), NOW);
  assert.equal(r.files.length, 1);
  const entries = r.files[0]!.entries;
  assert.equal(entries.length, 200, "at most FEED_MAX_ENTRIES per rec");
  const got = ids(entries);
  const expected = Array.from({ length: 200 }, (_, i) => `I${4801 + i}`);
  assert.deepEqual(got, expected, "the NEWEST 200 ids are kept, in order");
  assert.ok(maxFresh > 0 && maxFresh <= 400, `fresh never exceeded ~400 (saw ${maxFresh})`);
});

test("a pane switching its claim across 5 files keeps at most 2 retired recs (the most recent)", async () => {
  const scanner = createFeedScanner({ reader: createConversationReader({ home: base }), root });
  const paths = [1, 2, 3, 4, 5].map((i) =>
    newFile(`switch-${i}.jsonl`, sentLine(`T${i}`, "herdr-relay.backend", `m${i}`, NOW - 1000) + "\n"));
  let last: Awaited<ReturnType<typeof scanner.scan>> | undefined;
  for (const path of paths) last = await scanner.scan("s2", [{ pane: P1, path }], live(P1), NOW);
  const r = last!;
  const retired = r.files.filter((f) => f.fileKey.startsWith("retired:"));
  assert.ok(retired.length <= 2, `at most 2 retired recs per pane (got ${retired.length})`);
  assert.equal(retired.length, 2);
  const all = ids(r.files.flatMap((f) => f.entries));
  assert.deepEqual(new Set(all), new Set(["T3", "T4", "T5"]), "older retired files dropped, newest kept");
  assert.equal(all.includes("T1") || all.includes("T2"), false);
  assert.equal(scanner.stats().files <= 3, true, "state trimmed: 2 retired + 1 claimed");
});
