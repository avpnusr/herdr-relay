// lc64 F0: feed/thread constants, types and the closed shape guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  THREAD_ENTRY_MAX, THREAD_BUBBLE_MAX, THREAD_PARSER_VERSION, THREAD_BLOCKS_MAX, THREAD_TAIL_BYTES, THREAD_ANSWER_MAX, THREAD_ENTRIES,
  FEED_FIRST_READ_BYTES, FEED_MAX_ENTRIES, FEED_WINDOW_MS, FEED_ANSWER_MAX, CARD_WINDOW_MS,
  LINE_MAX, SCAN_SESSIONS_MAX, SCAN_FILES_MAX, THREAD_PAGE_TAIL_BYTES,
  isThreadEntry, isFeedEntry, validThreadSwitches, THREAD_SWITCHES_MAX, threadFrame, formerThreadFrame, threadPageFrame, type ThreadEntry,
} from "./teamfeed.ts";

test("constants: the exact shared table", () => {
  assert.deepEqual({
    THREAD_ENTRY_MAX, THREAD_BUBBLE_MAX, THREAD_BLOCKS_MAX, THREAD_TAIL_BYTES, THREAD_ANSWER_MAX, THREAD_ENTRIES,
    FEED_FIRST_READ_BYTES, FEED_MAX_ENTRIES, FEED_WINDOW_MS, FEED_ANSWER_MAX, CARD_WINDOW_MS,
    LINE_MAX, SCAN_SESSIONS_MAX, SCAN_FILES_MAX, THREAD_PAGE_TAIL_BYTES,
  }, {
    THREAD_ENTRY_MAX: 4000,
    THREAD_BUBBLE_MAX: 24_000,
    THREAD_BLOCKS_MAX: 256,
    THREAD_TAIL_BYTES: 4 * 1024 * 1024,
    THREAD_ANSWER_MAX: 192 * 1024,
    THREAD_ENTRIES: 60,
    FEED_FIRST_READ_BYTES: 64 * 1024 * 1024,
    FEED_MAX_ENTRIES: 200,
    FEED_WINDOW_MS: 24 * 3600_000,
    FEED_ANSWER_MAX: 256 * 1024,
    CARD_WINDOW_MS: 12 * 3600_000,
    LINE_MAX: 1024 * 1024,
    SCAN_SESSIONS_MAX: 8,
    SCAN_FILES_MAX: 32,
    THREAD_PAGE_TAIL_BYTES: 16 * 1024 * 1024,
  });
});

const threadEntries = [
  { k: "you", at: 1, text: "hello" },
  { k: "assistant", at: 2, text: "hi", truncated: true },
  { k: "tool", at: 3, name: "read" },
  { k: "tool", at: 4, name: "bash", gist: "ls" },
  { k: "msg-in", at: 5, id: "m1", from: "herdr-relay.lead", text: "do it" },
  { k: "msg-in", at: 6, id: "m2", from: "unknown", text: "x", truncated: true },
  { k: "msg-out", at: 7, id: "m3", to: "herdr-relay.backend", text: "done" },
  { k: "msg-out", at: 8, id: "m4", to: "unknown", text: "y", truncated: true },
];
const feedEntries = [
  { id: "m1", at: 1, from: "herdr-relay.lead", text: "hello", state: "confirmed" },
  { id: "m2", at: 2, from: "unknown", to: "herdr-relay.backend", fromPane: "w1:p1", toPane: "w1:p5", text: "x", truncated: true, state: "unconfirmed" },
  { id: "m3", at: 3, from: "herdr-relay.backend", text: "y", state: "sent" },
];

test("guards accept a valid entry of every kind and state", () => {
  for (const e of threadEntries) assert.equal(isThreadEntry(e), true, JSON.stringify(e));
  for (const e of feedEntries) assert.equal(isFeedEntry(e), true, JSON.stringify(e));
});

test("ThreadEntry guard rejects extra keys, non-finite/negative at, unknown k and missing/wrong fields", () => {
  for (const valid of threadEntries) {
    assert.equal(isThreadEntry({ ...valid, extra: 1 }), false, `extra key on ${valid.k}`);
    assert.equal(isThreadEntry({ ...valid, at: NaN }), false, `NaN at on ${valid.k}`);
    assert.equal(isThreadEntry({ ...valid, at: Infinity }), false, `Infinity at on ${valid.k}`);
    assert.equal(isThreadEntry({ ...valid, at: -1 }), false, `negative at on ${valid.k}`);
    assert.equal(isThreadEntry({ ...valid, at: "1" }), false, `string at on ${valid.k}`);
    if ("text" in valid) {
      const { text: _t, ...noText } = valid;
      assert.equal(isThreadEntry(noText), false, `missing text on ${valid.k}`);
      assert.equal(isThreadEntry({ ...valid, text: 5 }), false, `non-string text on ${valid.k}`);
    }
    if (valid.k === "tool") assert.equal(isThreadEntry({ ...valid, name: 5 }), false, "non-string tool name");
    if ("truncated" in valid) assert.equal(isThreadEntry({ ...valid, truncated: false }), false, "truncated must be true");
    assert.equal(isThreadEntry({ ...valid, k: "nope" }), false, "unknown k");
  }
  assert.equal(isThreadEntry({ ...threadEntries[0], gist: "x" }), false, "gist is not allowed on you");
  assert.equal(isThreadEntry({ ...threadEntries[2], gist: 5 }), false, "gist must be a string");
  assert.equal(isThreadEntry({ ...threadEntries[0], k: "you", at: 1, text: "x", __proto__: { polluted: true } }), true, "literal __proto__ is not an own key in TS object syntax");
  const polluted = JSON.parse('{"k":"you","at":1,"text":"x","__proto__":{"polluted":true}}');
  assert.equal(isThreadEntry(polluted), false, "an own __proto__ key is an extra key");
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const inherited = Object.create(threadEntries[0]!);
  assert.equal(isThreadEntry(inherited), false, "inherited fields are not own fields");
});

test("FeedEntry guard rejects extra keys, non-finite/negative at, bad state and missing/wrong fields", () => {
  for (const valid of feedEntries) {
    assert.equal(isFeedEntry({ ...valid, extra: 1 }), false, "extra key");
    assert.equal(isFeedEntry({ ...valid, at: NaN }), false, "NaN at");
    assert.equal(isFeedEntry({ ...valid, at: Infinity }), false, "Infinity at");
    assert.equal(isFeedEntry({ ...valid, at: -1 }), false, "negative at");
    assert.equal(isFeedEntry({ ...valid, at: "1" }), false, "string at");
    const { text: _t, ...noText } = valid;
    assert.equal(isFeedEntry(noText), false, "missing text");
    assert.equal(isFeedEntry({ ...valid, text: 5 }), false, "non-string text");
    assert.equal(isFeedEntry({ ...valid, state: "verified" }), false, "unknown state");
    assert.equal(isFeedEntry({ ...valid, id: 5 }), false, "non-string id");
    assert.equal(isFeedEntry({ ...valid, from: 5 }), false, "non-string from");
    assert.equal(isFeedEntry({ ...valid, to: 5 }), false, "non-string to");
    assert.equal(isFeedEntry({ ...valid, fromPane: 5 }), false, "non-string fromPane");
    assert.equal(isFeedEntry({ ...valid, toPane: 5 }), false, "non-string toPane");
    assert.equal(isFeedEntry({ ...valid, truncated: false }), false, "truncated must be true");
    assert.equal(isFeedEntry({ ...valid, k: "you" }), false, "unknown k on feed entry");
  }
  assert.equal(isFeedEntry(JSON.parse('{"id":"m1","at":1,"from":"a","text":"x","state":"sent","__proto__":{"polluted":true}}')), false, "own __proto__ is extra");
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const inherited = Object.create(feedEntries[0]!);
  assert.equal(isFeedEntry(inherited), false, "inherited fields are not own fields");
});

test("[lc74] guards: you/assistant up to THREAD_BUBBLE_MAX; msg-in/msg-out and feed entries up to THREAD_ENTRY_MAX", () => {
  const bubble = "x".repeat(THREAD_BUBBLE_MAX);
  for (const k of ["you", "assistant"] as const) {
    assert.equal(isThreadEntry({ k, at: 1, text: bubble }), true, `${k} at THREAD_BUBBLE_MAX`);
    assert.equal(isThreadEntry({ k, at: 1, text: bubble + "x" }), false, `${k} over THREAD_BUBBLE_MAX`);
  }
  const msg = "y".repeat(THREAD_ENTRY_MAX);
  assert.equal(isThreadEntry({ k: "msg-in", at: 1, id: "m1", from: "a", text: msg }), true);
  assert.equal(isThreadEntry({ k: "msg-in", at: 1, id: "m1", from: "a", text: msg + "y" }), false);
  assert.equal(isThreadEntry({ k: "msg-out", at: 1, id: "m1", to: "a", text: msg }), true);
  assert.equal(isThreadEntry({ k: "msg-out", at: 1, id: "m1", to: "a", text: msg + "y" }), false);
  const fe = { id: "m1", at: 1, from: "a", text: msg, state: "sent" as const };
  assert.equal(isFeedEntry(fe), true);
  assert.equal(isFeedEntry({ ...fe, text: msg + "y" }), false);
});

test("[lc74] parser version is p5 (w8869)", () => {
  assert.equal(THREAD_PARSER_VERSION, "p5");
});

test("[lc74] a max-size bubble of 4-byte characters fits in one answer", async () => {
  const { threadFrame } = await import("./teamfeed.ts");
  const text = "\u{1F600}".repeat(THREAD_BUBBLE_MAX / 2);
  assert.equal(text.length, THREAD_BUBBLE_MAX);
  const entries: import("./teamfeed.ts").ThreadEntry[] = [{ k: "assistant", at: 1, text }];
  assert.equal(isThreadEntry(entries[0]), true);
  const frame = threadFrame("s", "w1:p1", { entries, more: false, version: "ab" });
  assert.ok(Buffer.byteLength(JSON.stringify(frame)) <= THREAD_ANSWER_MAX, "frame JSON <= THREAD_ANSWER_MAX");
  assert.ok(Buffer.byteLength(JSON.stringify(entries[0])) + 200 <= THREAD_ANSWER_MAX, "entry JSON + service overhead <= THREAD_ANSWER_MAX");
});

test("both guards return false on null, arrays and primitives without throwing", () => {
  for (const v of [null, undefined, [], [1], "x", 42, true]) {
    assert.equal(isThreadEntry(v), false, String(v));
    assert.equal(isFeedEntry(v), false, String(v));
  }
});

// --- lc64 F2b: the shared threadFrame builder ---------------------------------------------

test("[lc64] threadFrame: exact literal for entries, same frame without entries/more, no extra input key leaks", async () => {
  const { threadFrame } = await import("./teamfeed.ts");
  const entries: import("./teamfeed.ts").ThreadEntry[] = [
    { k: "you", at: 1, text: "hi" },
    { k: "tool", at: 2, name: "read", gist: "/a" },
  ];
  const full = threadFrame("s", "w1:p1", { entries, more: false, version: "ab" });
  assert.deepEqual(full, { t: "pane.thread", session: "s", pane: "w1:p1", entries, more: false, version: "ab" });
  assert.equal("same" in full, false);
  assert.equal("entries" in full && full.entries, entries, "entries pass through");

  const same = threadFrame("s", "w1:p1", { same: true, version: "ab" });
  assert.deepEqual(same, { t: "pane.thread", session: "s", pane: "w1:p1", same: true, version: "ab" });
  assert.equal("entries" in same, false);
  assert.equal("more" in same, false);
  assert.deepEqual(Object.keys(same).sort(), ["pane", "same", "session", "t", "version"]);

  const withExtra = { entries, more: true, version: "ab", extra: "LEAK" } as unknown as Parameters<typeof threadFrame>[2];
  const f = threadFrame("s", "w1:p1", withExtra);
  assert.deepEqual(Object.keys(f).sort(), ["entries", "more", "pane", "session", "t", "version"]);
  assert.equal(JSON.stringify(f).includes("LEAK"), false);
  const sameExtra = { same: true, version: "ab", extra: "LEAK" } as unknown as Parameters<typeof threadFrame>[2];
  const fs = threadFrame("s", "w1:p1", sameExtra);
  assert.deepEqual(Object.keys(fs).sort(), ["pane", "same", "session", "t", "version"]);
  assert.equal(JSON.stringify(fs).includes("LEAK"), false);
});

test("[lc74] threadPageFrame: exact literal, key by key, no extra input key leaks", async () => {
  const { threadPageFrame } = await import("./teamfeed.ts");
  const entries: import("./teamfeed.ts").ThreadEntry[] = [{ k: "you", at: 1, text: "hi" }];
  const full = threadPageFrame("s", "w1:p1", 99, { entries, more: true });
  assert.deepEqual(full, { t: "pane.thread.page", session: "s", pane: "w1:p1", before: 99, entries, more: true });
  assert.deepEqual(Object.keys(full).sort(), ["before", "entries", "more", "pane", "session", "t"]);
  const withExtra = { entries, more: false, extra: "LEAK" } as unknown as Parameters<typeof threadPageFrame>[3];
  const f = threadPageFrame("s", "w1:p1", 0, withExtra);
  assert.deepEqual(Object.keys(f).sort(), ["before", "entries", "more", "pane", "session", "t"]);
  assert.equal(JSON.stringify(f).includes("LEAK"), false);
});

test("[lc74] threadFrame: used/home written key by key with fresh literals, absent keys omitted, never on same", async () => {
  const { threadFrame } = await import("./teamfeed.ts");
  const entries: import("./teamfeed.ts").ThreadEntry[] = [{ k: "you", at: 1, text: "hi" }];
  const used = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
  const home = { provider: "radius", model: "glm-5.3", at: 7 };
  const f = threadFrame("s", "w1:p1", { entries, more: false, version: "ab", used, home });
  assert.deepEqual(f, { t: "pane.thread", session: "s", pane: "w1:p1", entries, more: false, version: "ab", used, home });
  assert.notEqual(f.used, used, "fresh used literal");
  assert.notEqual(f.home, home, "fresh home literal");
  assert.deepEqual(Object.keys(f).sort(), ["entries", "home", "more", "pane", "session", "t", "used", "version"]);
  const plain = threadFrame("s", "w1:p1", { entries, more: false, version: "ab" });
  assert.deepEqual(Object.keys(plain).sort(), ["entries", "more", "pane", "session", "t", "version"]);
  assert.equal("used" in plain, false);
  assert.equal("home" in plain, false);
  const usedOnly = threadFrame("s", "w1:p1", { entries, more: true, version: "ab", used });
  assert.equal("used" in usedOnly, true);
  assert.equal("home" in usedOnly, false);
  const homeOnly = threadFrame("s", "w1:p1", { entries, more: true, version: "ab", home });
  assert.equal("used" in homeOnly, false);
  assert.equal("home" in homeOnly, true);
  const extraUsed = { ...used, leak: "LEAK" } as unknown as typeof used;
  const extraHome = { ...home, leak: "LEAK" } as unknown as typeof home;
  const trimmed = threadFrame("s", "w1:p1", { entries, more: false, version: "ab", used: extraUsed, home: extraHome });
  assert.equal("same" in trimmed, false);
  if ("same" in trimmed) return;
  assert.deepEqual(trimmed.used, used);
  assert.deepEqual(trimmed.home, home);
  assert.equal(JSON.stringify(trimmed).includes("LEAK"), false);
  const same = threadFrame("s", "w1:p1", { same: true, version: "ab", used, home } as unknown as Parameters<typeof threadFrame>[2]);
  assert.deepEqual(same, { t: "pane.thread", session: "s", pane: "w1:p1", same: true, version: "ab" });
  assert.equal("used" in same, false);
  assert.equal("home" in same, false);
});

test("[lc74] markerUsed/markerHome: own keys only, provider and TEAM_MODEL_RE, fresh literals", async () => {
  const { markerUsed, markerHome, THREAD_PROVIDER_RE } = await import("./teamfeed.ts");
  assert.equal(THREAD_PROVIDER_RE.test("claude-bridge"), true);
  assert.equal(THREAD_PROVIDER_RE.test("LocalAI"), true, "[lc90-t5a] uppercase and dots accepted");
  assert.equal(THREAD_PROVIDER_RE.test("a.b_c-d0"), true);
  for (const bad of ["", ".x", "-x", "_x", "a b", "a\n", "a".repeat(41), "LocalAI\n"]) assert.equal(THREAD_PROVIDER_RE.test(bad), false, JSON.stringify(bad));
  const used = markerUsed({ provider: "radius", model: "glm-5.3", extra: "x" });
  assert.deepEqual(used, { provider: "radius", model: "glm-5.3" });
  assert.deepEqual(Object.keys(used!), ["provider", "model"]);
  for (const bad of [
    null, undefined, [], "x", 42, true, {},
    { provider: "Bad Provider", model: "glm-5.3" },
    { provider: "", model: "glm-5.3" },
    { provider: "radius", model: "x".repeat(500) },
    { provider: "radius", model: "bad model" },
    { provider: "radius" }, { model: "glm-5.3" },
    JSON.parse('{"__proto__":{"provider":"radius","model":"glm-5.3"}}'),
    Object.create({ provider: "radius", model: "glm-5.3" }),
  ]) assert.equal(markerUsed(bad), undefined, String(JSON.stringify(bad)));
  assert.equal(({} as Record<string, unknown>).provider, undefined);
  const home = markerHome({ provider: "radius", model: "glm-5.3", at: 0, extra: "x" });
  assert.deepEqual(home, { provider: "radius", model: "glm-5.3", at: 0 });
  assert.deepEqual(Object.keys(home!), ["provider", "model", "at"]);
  for (const bad of [
    null, undefined, [], "x", 42, true, {},
    { provider: "radius", model: "glm-5.3" },
    { provider: "radius", model: "glm-5.3", at: -1 },
    { provider: "radius", model: "glm-5.3", at: "5" },
    { provider: "radius", model: "glm-5.3", at: Infinity },
    { provider: "radius", model: "glm-5.3", at: NaN },
    { provider: "Bad Provider", model: "glm-5.3", at: 5 },
    { provider: "radius", model: "x".repeat(500), at: 5 },
    JSON.parse('{"__proto__":{"provider":"radius","model":"glm-5.3","at":5}}'),
    Object.create({ provider: "radius", model: "glm-5.3", at: 5 }),
  ]) assert.equal(markerHome(bad), undefined, String(JSON.stringify(bad)));
  const withProto = markerHome(JSON.parse('{"provider":"radius","model":"glm-5.3","at":5,"__proto__":{"provider":"evil"}}'));
  assert.deepEqual(withProto, { provider: "radius", model: "glm-5.3", at: 5 });
  assert.equal(({} as Record<string, unknown>).provider, undefined);
});

// --- lc64 F3c: the shared team.messages feedFrame builder --------------------------------

test("[lc64] feedFrame: exact literals, optional leadPane, same frame without entries, no extra input key leaks", async () => {
  const { feedFrame } = await import("./teamfeed.ts");
  const entries: import("./teamfeed.ts").FeedEntry[] = [
    { id: "M1", at: 10, from: "herdr-relay.lead", to: "herdr-relay.backend", fromPane: "w1:p1", toPane: "w1:p2", text: "hi", state: "confirmed" },
  ];
  const full = feedFrame("s", { entries, leadPane: "w1:p1", version: "ab" });
  assert.deepEqual(full, { t: "team.messages", session: "s", entries, leadPane: "w1:p1", version: "ab" });
  assert.equal("same" in full, false);
  assert.equal("entries" in full && full.entries, entries, "entries pass through");

  const noLead = feedFrame("s", { entries, version: "ab" });
  assert.deepEqual(noLead, { t: "team.messages", session: "s", entries, version: "ab" });
  assert.equal("leadPane" in noLead, false);
  assert.deepEqual(Object.keys(noLead).sort(), ["entries", "session", "t", "version"]);

  const same = feedFrame("s", { same: true, version: "ab" });
  assert.deepEqual(same, { t: "team.messages", session: "s", same: true, version: "ab" });
  assert.equal("entries" in same, false);
  assert.equal("leadPane" in same, false);
  assert.deepEqual(Object.keys(same).sort(), ["same", "session", "t", "version"]);

  const withExtra = { entries, leadPane: "w1:p1", version: "ab", extra: "LEAK" } as unknown as Parameters<typeof feedFrame>[1];
  const f = feedFrame("s", withExtra);
  assert.deepEqual(Object.keys(f).sort(), ["entries", "leadPane", "session", "t", "version"]);
  assert.equal(JSON.stringify(f).includes("LEAK"), false);
  const sameExtra = { same: true, version: "ab", extra: "LEAK" } as unknown as Parameters<typeof feedFrame>[1];
  const fs = feedFrame("s", sameExtra);
  assert.deepEqual(Object.keys(fs).sort(), ["same", "session", "t", "version"]);
  assert.equal(JSON.stringify(fs).includes("LEAK"), false);
});

test("[lc76] validPaneModels: bad items and bad fields are dropped alone; pane ids checked, duplicates refused, list capped", async () => {
  const { validPaneModels, SCAN_FILES_MAX } = await import("./teamfeed.ts");
  const used = { provider: "radius", model: "glm-5.3" };
  const home = { provider: "claude-bridge", model: "claude-sonnet-5-5", at: 5 };
  assert.deepEqual(validPaneModels(undefined), []);
  assert.deepEqual(validPaneModels({ length: 1 }), []);
  assert.deepEqual(validPaneModels([
    null, 7, {}, { pane: "../x", used }, { pane: "w1:p1" }, { pane: "w1:p2", used: { provider: "Bad Provider", model: "m" } },
    { pane: "w1:p3", used, home: { ...home, at: -1 }, extra: "LEAK" }, { pane: "w1:p3", home }, { pane: "w1:p4", used: "x", home },
    { pane: "w1:p5", used, pending: { provider: "LocalAI", model: "llama-3", at: 7, extra: "LEAK" } },
    { pane: "w1:p6", pending: { provider: "LocalAI", model: "llama-3", at: 8 } },
    { pane: "w1:p7", used, pending: { provider: "bad provider", model: "m", at: 9 } },
  ]), [{ pane: "w1:p3", used }, { pane: "w1:p4", home }, { pane: "w1:p5", used, pending: { provider: "LocalAI", model: "llama-3", at: 7 } }, { pane: "w1:p6", pending: { provider: "LocalAI", model: "llama-3", at: 8 } }, { pane: "w1:p7", used }]);
  const many = Array.from({ length: SCAN_FILES_MAX + 5 }, (_, i) => ({ pane: `w1:p${i + 1}`, used }));
  assert.equal(validPaneModels(many).length, SCAN_FILES_MAX);
});

test("[lc76] feedFrame: models pass through, absent when not given", async () => {
  const { feedFrame } = await import("./teamfeed.ts");
  const models = [{ pane: "w1:p1", used: { provider: "radius", model: "glm-5.3" } }];
  assert.deepEqual(feedFrame("s", { entries: [], version: "ab", models }), { t: "team.messages", session: "s", entries: [], models, version: "ab" });
  assert.equal("models" in feedFrame("s", { entries: [], version: "ab" }), false);
});

test("[lc89-s1] assistant error is an optional true flag only on assistant entries", () => {
  assert.equal(isThreadEntry({ k: "assistant", at: 1, text: "", error: true }), true);
  assert.equal(isThreadEntry({ k: "assistant", at: 1, text: "x", error: true }), true);
  assert.equal(isThreadEntry({ k: "you", at: 1, text: "x", error: true }), false, "you cannot be an error reply");
  assert.equal(isThreadEntry({ k: "assistant", at: 1, text: "x", error: false }), false, "error must be true");
  assert.equal(isThreadEntry({ k: "assistant", at: 1, text: "x", error: 1 }), false, "error must be boolean true");
  assert.equal(isThreadEntry({ k: "assistant", at: 1, text: "x" }), true);
});

test("[lc89-s1] thread switch guard: valid list, fresh literals, bad item rejects the list", () => {
  const good = [{ at: 1, provider: "claude-bridge", model: "claude-sonnet-5-5" }, { at: 2, provider: "radius", model: "glm-5.3", direction: "fallback" as const }, { at: 3, provider: "LocalAI", model: "llama-3", direction: "owner" as const }];
  assert.deepEqual(validThreadSwitches(good), good);
  assert.equal(THREAD_SWITCHES_MAX, 10);
  assert.deepEqual(validThreadSwitches([{ ...good[1], extra: 1 }]), [{ at: 2, provider: "radius", model: "glm-5.3", direction: "fallback" }], "extra keys never leak");
  for (const bad of [
    "x", null, {}, [], [null],
    [{ at: NaN, provider: "radius", model: "m" }],
    [{ at: -1, provider: "radius", model: "m" }],
    [{ at: 1, provider: "Bad Provider", model: "m" }],
    [{ at: 1, provider: "a b", model: "m" }],
    [{ at: 1, provider: "radius", model: "bad model" }],
    [{ at: 1, provider: "radius", model: "m", direction: "manual" }],
    [{ at: 1, provider: "radius", model: "m", direction: false }],
    Array.from({ length: THREAD_SWITCHES_MAX + 1 }, (_, i) => ({ at: i, provider: "radius", model: "m" })),
  ]) assert.equal(validThreadSwitches(bad), undefined, JSON.stringify(bad));
});

test("[lc89-s1] threadFrame carries switches and switchesPartial only when valid and set", () => {
  const entries: import("./teamfeed.ts").ThreadEntry[] = [{ k: "assistant", at: 1, text: "", error: true }];
  const switches = [{ at: 1, provider: "radius", model: "glm-5.3", direction: "fallback" as const }];
  const full = threadFrame("s", "w1:p1", { entries, more: false, version: "v", switches, switchesPartial: true });
  assert.deepEqual((full as { switches?: unknown }).switches, switches);
  assert.equal((full as { switchesPartial?: boolean }).switchesPartial, true);
  const plain = threadFrame("s", "w1:p1", { entries, more: false, version: "v" });
  assert.equal("switches" in plain, false);
  assert.equal("switchesPartial" in plain, false);
  const bad = threadFrame("s", "w1:p1", { entries, more: false, version: "v", switches: [{ nope: true }] as unknown as typeof switches });
  assert.equal("switches" in bad, false, "a malformed switch list is omitted");
});

test("[w8869] markerUsed keeps set only when it is exactly true; threadFrame and feedFrame carry it", async () => {
  const { markerUsed, threadFrame, validPaneModels, feedFrame } = await import("./teamfeed.ts");
  const base = { provider: "radius", model: "glm-5.3" };
  const withSet = markerUsed({ ...base, set: true });
  assert.deepEqual(withSet, { ...base, set: true });
  for (const set of [false, "true", 1, null, undefined]) {
    const got = markerUsed({ ...base, set });
    assert.deepEqual(got, base, `set ${JSON.stringify(set)} is dropped`);
    assert.equal("set" in got!, false);
  }
  const entries: import("./teamfeed.ts").ThreadEntry[] = [{ k: "you", at: 1, text: "hi" }];
  const frame = threadFrame("s", "w1:p1", { entries, more: false, version: "ab", used: withSet });
  if ("same" in frame) return assert.fail("expected a full thread frame");
  assert.deepEqual(frame.used, { ...base, set: true }, "the thread frame carries set");
  assert.notEqual(frame.used, withSet, "fresh literal");
  const plainFrame = threadFrame("s", "w1:p1", { entries, more: false, version: "ab", used: { ...base, set: false } as unknown as import("./teamfeed.ts").ThreadUsed });
  if ("same" in plainFrame) return assert.fail("expected a full thread frame");
  assert.deepEqual(plainFrame.used, base, "only exactly true is copied");
  assert.equal("set" in plainFrame.used!, false);
  const models = validPaneModels([{ pane: "w1:p1", used: { ...base, set: true } }]);
  assert.deepEqual(models, [{ pane: "w1:p1", used: { ...base, set: true } }]);
  const feed = feedFrame("s", { entries: [], models, version: "v" });
  if ("same" in feed) return assert.fail("expected a full feed frame");
  assert.deepEqual(feed.models, [{ pane: "w1:p1", used: { ...base, set: true } }], "the feed frame carries used.set");
});

test("[lc130-f4] the failure word travels beside the entries, so an older client (closed entry guard) keeps the failed reply", () => {
  const entries: ThreadEntry[] = [{ k: "you", at: 1, text: "hi" }, { k: "assistant", at: 2, text: "", error: true, why: "offline" }, { k: "assistant", at: 3, text: "", error: true }];
  for (const frame of [threadFrame("s", "w1:p1", { entries, more: false, version: "v" }), formerThreadFrame("s", "f", { entries, more: false, version: "v" }), threadPageFrame("s", "w1:p1", 9, { entries, more: false })]) {
    const f = frame as unknown as { entries: unknown[]; failures?: unknown };
    assert.equal(f.entries.every(isThreadEntry), true);
    assert.equal(JSON.stringify(f.entries).includes("why"), false);
    assert.deepEqual(f.failures, [{ at: 2, why: "offline" }]);
  }
  assert.equal("failures" in threadFrame("s", "w1:p1", { entries: [{ k: "you", at: 1, text: "hi" }], more: false, version: "v" }), false, "no word, no new key");
  assert.equal((entries[1] as { why?: string }).why, "offline", "the server's own entries are not changed");
});
