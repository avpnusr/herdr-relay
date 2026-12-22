import { test } from "node:test";
import assert from "node:assert/strict";
import { newCount, restoreTop, rowKeys, type Anchor } from "./readingpos.ts";

type Item = { kind: string; at: number };

test("rowKeys: duplicate kind+at get :0 and :1; n counts among the same kind AND at", () => {
  const items: Item[] = [
    { kind: "you", at: 10 },
    { kind: "assistant", at: 10 },
    { kind: "you", at: 10 },
    { kind: "you", at: 11 },
    { kind: "assistant", at: 10 },
  ];
  assert.deepEqual(rowKeys(items), ["you:10:0", "assistant:10:0", "you:10:1", "you:11:0", "assistant:10:1"]);
  assert.deepEqual(rowKeys([]), []);
});

test("newCount: 3 dropped at the front and 3 added at the end keep every kept key and count 3 new", () => {
  const old: Item[] = Array.from({ length: 60 }, (_, i) => ({ kind: i % 2 === 0 ? "you" : "assistant", at: i }));
  const added: Item[] = [60, 61, 62].map((at) => ({ kind: "assistant", at }));
  const next = [...old.slice(3), ...added];
  const oldKeys = rowKeys(old);
  const newKeys = rowKeys(next);
  const lastSeen = oldKeys[oldKeys.length - 1];
  // every kept item has the same key (old index i -> new index i - 3)
  for (let i = 3; i < old.length; i++) assert.equal(newKeys[i - 3], oldKeys[i], `item ${i}`);
  assert.equal(newCount(next, lastSeen), 3);
});

test("newCount: undefined lastSeen -> 0; unknown lastSeen counts all non-tools; tools never counted", () => {
  const items: Item[] = [
    { kind: "you", at: 1 },
    { kind: "tools", at: 2 },
    { kind: "assistant", at: 3 },
    { kind: "you", at: 4 },
    { kind: "tools", at: 5 },
  ];
  assert.equal(newCount(items, undefined), 0);
  assert.equal(newCount(items, "nope:0:0"), 3);
  const keys = rowKeys(items);
  assert.equal(newCount(items, keys[1]), 2, "after the first tools row: 2 non-tool items");
  assert.equal(newCount(items, keys[4]), 0, "after the last item: nothing");
});

test("restoreTop: stuck wins over everything", () => {
  const a: Anchor = { key: "you:1:0", offset: 10, scrollTop: 100 };
  assert.equal(restoreTop({ stuck: true, anchor: a, rowTop: () => 50, scrollHeight: 900, clientHeight: 300 }), 600);
  assert.equal(restoreTop({ stuck: true, anchor: undefined, rowTop: () => 50, scrollHeight: 200, clientHeight: 300 }), 0);
});

test("restoreTop: no anchor -> undefined", () => {
  assert.equal(restoreTop({ stuck: false, anchor: undefined, rowTop: () => 0, scrollHeight: 900, clientHeight: 300 }), undefined);
});

test("restoreTop: anchor row found -> rowTop - offset; not found -> anchor.scrollTop", () => {
  const a: Anchor = { key: "you:1:0", offset: 12, scrollTop: 480 };
  assert.equal(restoreTop({ stuck: false, anchor: a, rowTop: (k) => (k === a.key ? 300 : undefined), scrollHeight: 900, clientHeight: 300 }), 288);
  assert.equal(restoreTop({ stuck: false, anchor: a, rowTop: () => undefined, scrollHeight: 900, clientHeight: 300 }), 480);
});
