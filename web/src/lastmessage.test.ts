import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg, type ClientMsg, type ErrorCode, type PaneNode, type ServerMsg } from "../../src/shared/protocol.ts";
import { ageLabel, askLastMessage, clearAllLastMessages, clearLastMessage, holdLastMessage, lastMessageKey, lastMessageOf, lastMessages, LAST_MESSAGES_MAX, preview, shouldReask, viewOf, type LastMessage } from "./lastmessage.ts";
import { containersStatus } from "./containers.ts";
import { applyServerMsg, lastError, resetOnLogout, setConnection, setTransport, trees } from "./store.ts";

const S = "s1";
const P = "w1:p1";
const KEY = `${S}\u0000${P}`;
let sent: ClientMsg[] = [];

const putTree = (agent: string | undefined, instance = "inst-1", session = S, pane = P): void => {
  const node: PaneNode = { paneId: pane, tabId: "t1", workspaceId: "w1", cwd: "/x", title: "t", ...(agent !== undefined ? { agent } : {}) };
  trees.set(new Map(trees.get()).set(session, { name: session, instance, workspaces: [], panes: { [pane]: node } }));
};
const answer = (over: Record<string, unknown> = {}): void =>
  applyServerMsg(JSON.parse(JSON.stringify({ t: "pane.lastmessage", session: S, pane: P, text: "hello", at: 1000, truncated: false, ...over })) as ServerMsg);
const fail = (code: ErrorCode, ref: string | undefined): void => applyServerMsg({ t: "error", code, ...(ref !== undefined ? { ref } : {}) } as ServerMsg);
const ok = (): void => { askLastMessage(S, P); answer(); };
const cur = (pane = P): LastMessage | undefined => lastMessageOf(lastMessages.get(), S, pane);

beforeEach(() => { resetOnLogout(); sent = []; setTransport({ send: (m) => { sent.push(m); return true; } }); putTree("pi"); });
afterEach(() => { resetOnLogout(); });

// ---- preview ----
const lines = (n: number, w = 3): string => Array.from({ length: n }, (_, i) => String(i + 1).padStart(w, "x")).join("\n");
test("preview: empty, one line, exactly 5 lines fit", () => {
  assert.deepEqual(preview("", false), { text: "", cut: false, fits: true });
  assert.deepEqual(preview("hi", false), { text: "hi", cut: false, fits: true });
  assert.deepEqual(preview(lines(5), false), { text: lines(5), cut: false, fits: true });
});
test("preview: 8 lines keep the last 5 and lead with an ellipsis", () => {
  const r = preview(lines(8), false);
  assert.equal(r.text, `…${lines(8).split("\n").slice(3).join("\n")}`);
  assert.deepEqual([r.cut, r.fits], [true, false]);
});
test("preview: trailing newlines are trimmed before counting", () => {
  assert.deepEqual(preview(`${lines(5)}\n\n\n`, false), { text: lines(5), cut: false, fits: true });
});
test("preview: empty lines count as lines", () => {
  const r = preview("a\n\n\n\n\nb", false);
  assert.equal(r.text, "…\n\n\n\nb");
  assert.equal(r.cut, true);
});
test("preview: over 400 units drops leading lines", () => {
  const l = "y".repeat(150);
  const r = preview([l, l, l, l, l].join("\n"), false); // 5 x 150 + 4 = 754 -> two lines left (301)
  assert.equal(r.text, `…${l}\n${l}`);
  assert.equal(r.cut, true);
  const exact = "z".repeat(400);
  assert.deepEqual(preview(exact, false), { text: exact, cut: false, fits: true }, "exactly 400 fits");
  assert.equal(preview("z".repeat(401), false).text, `…${"z".repeat(400)}`);
});
test("preview: one 1000-unit line keeps its last 400", () => {
  const t = "a".repeat(600) + "b".repeat(400);
  const r = preview(t, false);
  assert.equal(r.text, `…${"b".repeat(400)}`);
  assert.deepEqual([r.cut, r.fits], [true, false]);
});
test("preview: the cut never starts on a lone low surrogate", () => {
  const t = "a".repeat(599) + "😀" + "b".repeat(399); // the cut index falls between the pair
  const r = preview(t, false);
  assert.equal(r.text.charCodeAt(1) < 0xdc00 || r.text.charCodeAt(1) > 0xdfff, true);
  assert.equal(r.text, `…${"b".repeat(399)}`);
  const t2 = "a".repeat(600) + "😀" + "b".repeat(398); // the pair sits wholly inside
  assert.equal(preview(t2, false).text, `…😀${"b".repeat(398)}`);
});
test("preview: truncated forces the ellipsis and fits=false, cut stays about the preview", () => {
  const r = preview("short", true);
  assert.deepEqual(r, { text: "…short", cut: false, fits: false });
});

// ---- ageLabel ----
test("ageLabel table", () => {
  const now = 10_000_000;
  assert.equal(ageLabel(undefined, now), undefined);
  assert.equal(ageLabel(Number.NaN, now), undefined);
  assert.equal(ageLabel(now + 61_000, now), undefined, "more than 60 s ahead is garbage");
  assert.equal(ageLabel(now + 30_000, now), "just now", "small skew");
  assert.equal(ageLabel(now + 60_000, now), "just now");
  assert.equal(ageLabel(now, now), "just now");
  assert.equal(ageLabel(now - 59_000, now), "just now");
  assert.equal(ageLabel(now - 60_000, now), "1 min ago");
  assert.equal(ageLabel(now - 59 * 60_000, now), "59 min ago");
  assert.equal(ageLabel(now - 60 * 60_000, now), "1 h ago");
  assert.equal(ageLabel(now - 5 * 3_600_000 - 1000, now), "5 h ago");
});

// ---- shouldReask ----
test("shouldReask table", () => {
  assert.equal(shouldReask("working", "idle", 0, 1500), true);
  assert.equal(shouldReask("working", "idle", 0, 1499), false); // the server cooldown is 1000 ms: 500 ms of margin for a delayed first frame
  assert.equal(shouldReask("working", "idle", 0, 1000), false);
  assert.equal(shouldReask("idle", "done", 0, 5000), false);
  assert.equal(shouldReask("done", "idle", 0, 5000), false);
  assert.equal(shouldReask("working", "working", 0, 5000), false);
  assert.equal(shouldReask("blocked", "done", 0, 5000), true);
  assert.equal(shouldReask("working", "blocked", 0, 5000), false);
  assert.equal(shouldReask(undefined, "idle", 0, 5000), false, "no known earlier state is not a change");
});

// ---- ask conditions ----
test("nothing is sent and nothing is set without an instance, for a non-pi agent, an unknown pane or a container session", () => {
  putTree("pi", "");
  askLastMessage(S, P);
  putTree("claude");
  askLastMessage(S, P);
  putTree(undefined);
  askLastMessage(S, P);
  putTree("pi");
  askLastMessage(S, "w1:p9");
  askLastMessage("nope", P);
  containersStatus.set({ enabled: true, ok: true, containerSessions: [S] });
  askLastMessage(S, P);
  containersStatus.set(undefined);
  assert.deepEqual(sent, []);
  assert.equal(lastMessages.get().size, 0);
});
test("a pi pane of a host session sends exactly one frame and goes loading", () => {
  askLastMessage(S, P);
  assert.deepEqual(sent, [{ t: "pane.lastmessage", session: S, pane: P, instance: "inst-1" }]);
  assert.deepEqual(cur(), { key: KEY, status: "loading", text: "", truncated: false });
});
test("a re-ask while ok sends again but does not flip to loading", () => {
  ok();
  const before = cur();
  askLastMessage(S, P);
  assert.equal(sent.length, 2);
  assert.equal(cur(), before);
});
test("asking for another pane adds a second entry; the first stays", () => {
  ok();
  putTree("pi", "inst-1", S, "w1:p2");
  askLastMessage(S, "w1:p2");
  assert.equal(cur("w1:p2")?.status, "loading");
  assert.equal(cur("w1:p2")?.key, `${S}\u0000w1:p2`);
  assert.equal(cur()?.status, "ok");
  assert.equal(lastMessages.get().size, 2);
});
test("a failed send (offline) leaves no loading entry", () => {
  setTransport({ send: () => false });
  askLastMessage(S, P);
  assert.equal(cur()?.status, "none");
});
test("clearLastMessage clears", () => {
  ok();
  clearLastMessage(S, P);
  assert.equal(cur(), undefined);
});
test("OUTBOUND round trip: the frame askLastMessage sends passes parseClientMsg with the same fields", () => {
  askLastMessage(S, P);
  const back = parseClientMsg(JSON.stringify(sent[0]));
  assert.deepEqual(back, { t: "pane.lastmessage", session: S, pane: P, instance: "inst-1" });
});

// ---- answers ----
test("a real wire frame makes the open entry ok", () => {
  askLastMessage(S, P);
  answer({ text: "Which one?", at: 1234, truncated: true });
  assert.deepEqual(cur(), { key: KEY, status: "ok", text: "Which one?", truncated: true, at: 1234 });
});
test("an answer without `at` is ok with no at", () => {
  askLastMessage(S, P);
  applyServerMsg(JSON.parse(`{"t":"pane.lastmessage","session":"${S}","pane":"${P}","text":"x","truncated":false}`) as ServerMsg);
  const e = cur();
  assert.equal(e?.status, "ok");
  assert.equal(e?.at, undefined);
});
test("an answer of another pane or session is dropped", () => {
  askLastMessage(S, P);
  answer({ pane: "w1:p2" });
  answer({ session: "other" });
  assert.equal(cur()?.status, "loading");
});
test("an answer with no open entry is dropped", () => {
  answer();
  assert.equal(cur(), undefined);
});
test("a later ok replaces an earlier ok (the re-ask)", () => {
  ok();
  answer({ text: "newer", at: 2000 });
  assert.deepEqual(cur(), { key: KEY, status: "ok", text: "newer", truncated: false, at: 2000 });
});
test("an ok answer also replaces none", () => {
  askLastMessage(S, P);
  fail("limit", `lastmessage:${S}/${P}`);
  assert.equal(cur()?.status, "none");
  answer();
  assert.equal(cur()?.status, "ok");
});
test("an empty text is none and never clears an ok one", () => {
  askLastMessage(S, P);
  answer({ text: "" });
  assert.equal(cur()?.status, "none");
  ok();
  answer({ text: "" });
  assert.equal(cur()?.status, "ok");
  assert.equal(cur()?.text, "hello");
});

// ---- errors ----
for (const code of ["no_conversation", "limit", "failed"] as const) {
  test(`error ${code} with the keyed ref: loading -> none, ok untouched, no banner`, () => {
    askLastMessage(S, P);
    fail(code, `lastmessage:${S}/${P}`);
    assert.equal(cur()?.status, "none");
    ok();
    fail(code, `lastmessage:${S}/${P}`);
    assert.equal(cur()?.status, "ok");
    assert.equal(cur()?.text, "hello");
    assert.equal(lastError.get(), undefined);
  });
}
test("an error for another pane's key leaves the open entry alone", () => {
  askLastMessage(S, P);
  fail("no_conversation", `lastmessage:${S}/w1:p2`);
  fail("failed", "lastmessage:garbage");
  assert.equal(cur()?.status, "loading");
  assert.equal(lastError.get(), undefined);
});
test("the bare ref `lastmessage` (malformed frame) applies to the open entry and is no banner", () => {
  askLastMessage(S, P);
  fail("bad_request", "lastmessage");
  assert.equal(cur()?.status, "none");
  assert.equal(lastError.get(), undefined);
  ok();
  fail("bad_request", "lastmessage");
  assert.equal(cur()?.status, "ok");
  assert.equal(lastError.get(), undefined);
});

// ---- down and logout ----
test("the connection going down turns loading into none and keeps ok", () => {
  setConnection("up");
  askLastMessage(S, P);
  setConnection("down");
  assert.equal(cur()?.status, "none");
  setConnection("up");
  ok();
  setConnection("down");
  assert.equal(cur()?.status, "ok");
});
test("logout clears the entry", () => {
  ok();
  resetOnLogout();
  assert.equal(cur(), undefined);
});

test("viewOf: collapsed text, fits and the full text (led by an ellipsis only when the server cut the start)", () => {
  const e = { key: KEY, status: "ok" as const, text: lines(8), truncated: false };
  const v = viewOf(e);
  assert.deepEqual([v.fits, v.full, v.text], [false, lines(8), `…\n\n${preview(lines(8), false).text.slice(1)}`]);
  assert.deepEqual(viewOf({ ...e, text: "hi" }), { text: "hi", fits: true, full: "hi" });
  assert.equal(viewOf({ ...e, text: "hi", truncated: true }).full, "…\n\nhi");
});
test("viewOf: the cut marker is a line of its own, so a block mark right after it (a quote, a list, a heading) still renders as markdown", () => {
  assert.equal(viewOf({ key: KEY, status: "ok", text: "> quoted\nx", truncated: true }).full, "…\n\n> quoted\nx");
  assert.equal(viewOf({ key: KEY, status: "ok", text: "…kept", truncated: false }).text, "…kept", "a text that merely starts with an ellipsis is not touched");
  assert.equal(viewOf({ key: KEY, status: "ok", text: "a\nb\nc\nd\ne\nf\n- g", truncated: false }).text.startsWith("…\n\n"), true);
});

// ---- the bounded map [lc62 C1] ----
const P2 = "w1:p2";
const askAt = (pane: string): void => { putTree("pi", "inst-1", S, pane); askLastMessage(S, pane); };
const keys = (): string[] => [...lastMessages.get().keys()];
test("two panes' entries coexist; clearing one leaves the other", () => {
  ok();
  askAt(P2);
  answer({ pane: P2, text: "two" });
  assert.equal(cur()?.text, "hello");
  assert.equal(cur(P2)?.text, "two");
  clearLastMessage(S, P);
  assert.equal(cur(), undefined);
  assert.equal(cur(P2)?.text, "two");
  clearLastMessage(S, P); // not there: nothing happens
  clearLastMessage("nope", "x");
  assert.equal(lastMessages.get().size, 1);
});
test("the 9th new key evicts the oldest; a re-ask of an existing key evicts nothing and keeps its position", () => {
  assert.equal(LAST_MESSAGES_MAX, 8);
  const panes = Array.from({ length: 9 }, (_, i) => `w1:p${i + 1}`);
  for (const p of panes.slice(0, 8)) askAt(p);
  assert.equal(lastMessages.get().size, 8);
  askAt(panes[0]); // re-ask of the oldest: loading stays, no eviction
  assert.equal(lastMessages.get().size, 8);
  assert.deepEqual(keys(), panes.slice(0, 8).map((p) => lastMessageKey(S, p)));
  answer({ pane: panes[0] }); // a re-set keeps its position, too
  assert.equal(keys()[0], lastMessageKey(S, panes[0]));
  askAt(panes[8]);
  assert.equal(lastMessages.get().size, 8);
  assert.deepEqual(keys(), panes.slice(1).map((p) => lastMessageKey(S, p)), "the oldest is gone, the newest is in");
});
test("a late answer for a cleared key and an answer for an unknown key are ignored", () => {
  ok();
  clearLastMessage(S, P);
  answer();
  assert.equal(lastMessages.get().size, 0);
  askAt(P2);
  answer({ pane: "w1:p77" });
  answer({ session: "other", pane: P2 });
  assert.equal(lastMessages.get().size, 1);
  assert.equal(cur(P2)?.status, "loading");
});
test("a keyed error ends only its own key's loading entry", () => {
  askAt(P);
  askAt(P2);
  fail("no_conversation", `lastmessage:${S}/${P2}`);
  assert.equal(cur()?.status, "loading");
  assert.equal(cur(P2)?.status, "none");
  fail("failed", "lastmessage:garbage");
  fail("failed", "something-else");
  assert.equal(cur()?.status, "loading");
});
test("the bare-ref error ends every loading entry and leaves ok and none ones", () => {
  ok();
  askAt(P2);
  askAt("w1:p3");
  fail("limit", `lastmessage:${S}/w1:p3`); // p3 is none now
  askAt("w1:p4");
  fail("bad_request", "lastmessage");
  assert.deepEqual([cur()?.status, cur(P2)?.status, cur("w1:p3")?.status, cur("w1:p4")?.status], ["ok", "none", "none", "none"]);
  assert.equal(cur()?.text, "hello");
  assert.equal(lastError.get(), undefined);
});
test("down with a loading, an ok and a none entry changes only the loading one", () => {
  setConnection("up");
  ok();
  askAt(P2);
  askAt("w1:p3");
  fail("limit", `lastmessage:${S}/w1:p3`);
  askAt("w1:p4");
  const okEntry = cur();
  const noneEntry = cur("w1:p3");
  setConnection("down");
  assert.equal(cur(), okEntry);
  assert.equal(cur("w1:p3"), noneEntry);
  assert.equal(cur(P2)?.status, "none");
  assert.equal(cur("w1:p4")?.status, "none");
});
test("reset (logout) clears every entry; clearAllLastMessages too", () => {
  ok();
  askAt(P2);
  resetOnLogout();
  assert.equal(lastMessages.get().size, 0);
  ok();
  askAt(P2);
  clearAllLastMessages();
  assert.equal(lastMessages.get().size, 0);
});
test("every change makes a NEW Map and never mutates the old one", () => {
  const seen: ReadonlyMap<string, LastMessage>[] = [lastMessages.get()];
  const step = (fn: () => void): void => { const before = lastMessages.get(); const snap = [...before]; fn(); const after = lastMessages.get(); assert.notEqual(after, before); assert.deepEqual([...before], snap, "the old map is untouched"); seen.push(after); };
  step(() => askLastMessage(S, P));
  step(() => answer());
  step(() => { askAt(P2); });
  step(() => answer({ pane: P2, text: "" }));
  step(() => clearLastMessage(S, P2));
  step(() => clearAllLastMessages());
  assert.equal(new Set(seen).size, seen.length);
  setConnection("up");
  askAt(P);
  step(() => setConnection("down"));
  const before = lastMessages.get();
  setConnection("up");
  setConnection("down"); // nothing loading: no new map
  assert.equal(lastMessages.get(), before);
});
test("lastMessageOf returns the entry or undefined; names like __proto__ cannot collide (the key holds a NUL)", () => {
  ok();
  const m = lastMessages.get();
  assert.equal(lastMessageOf(m, S, P)?.text, "hello");
  assert.equal(lastMessageOf(m, S, "w1:p9"), undefined);
  assert.equal(lastMessageOf(m, "x", P), undefined);
  assert.equal(lastMessageOf(m, "__proto__", "constructor"), undefined);
  assert.equal(lastMessageKey("__proto__", "x").includes("\u0000"), true);
  assert.notEqual(lastMessageKey("a", "bc"), lastMessageKey("ab", "c"));
});

// ---- [x2fix] counted users of one key ----
const asked = (): number => sent.filter((m) => m.t === "pane.lastmessage").length;
test("holdLastMessage: open drawer -> close within the cooldown -> the hero keeps its message (clear on the LAST release only)", () => {
  const hero = holdLastMessage(S, P);
  answer();
  assert.equal(cur()?.status, "ok");
  const drawer = holdLastMessage(S, P);
  assert.equal(asked(), 1, "an answered key is not asked again for a second user");
  drawer();
  assert.equal(cur()?.status, "ok", "the drawer's release keeps what the hero still shows");
  hero();
  assert.equal(cur(), undefined, "the last release clears");
});
test("holdLastMessage: a disposer counts once; a second user of an unanswered key asks again; a new first user asks after the clear", () => {
  const a = holdLastMessage(S, P);
  const b = holdLastMessage(S, P);
  assert.equal(asked(), 2, "the key is still loading: the second user asks again");
  a();
  a();
  assert.ok(cur(), "b still holds it");
  b();
  assert.equal(cur(), undefined);
  const c = holdLastMessage(S, P);
  assert.equal(asked(), 3);
  c();
});
