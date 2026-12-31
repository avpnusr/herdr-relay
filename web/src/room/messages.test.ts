// The Messages route, nav and page [lc64 F5c]: route round trip, selection, sidebar, phone bar, RoomPage conditions, the view's markup, the strip link, the CSS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";
import { resolveRoute } from "../nav.ts";
import { parseRoute, roomHref, roomMessagesHref, roomQueueHref } from "../route.ts";
import { selectionOf } from "../shellstate.ts";
import { navEntries } from "../sidebarview.ts";
import { phoneNavItems } from "./phonenav.ts";
import { viewMessage } from "../viewreport.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");
const page = read("RoomPage.tsx");
const mv = read("MessagesView.tsx");
const sum = (name: string): SessionSummary => ({ name, state: "running", directory: "/x", counts: { working: 0, blocked: 0, idle: 0, done: 0, unknown: 0 } } as unknown as SessionSummary);
const rules = (re: RegExp): string => css.split("}").filter((r) => re.test((r.split("{")[0] ?? "").trim())).join("}");

test("route: #/s/x/room/messages round trips; queue and the bare room are unchanged; other tails are HOME", () => {
  assert.deepEqual(parseRoute("#/s/x/room/messages"), { name: "room", session: "x", view: "messages" });
  assert.equal(roomMessagesHref("x"), "#/s/x/room/messages");
  assert.deepEqual(parseRoute(roomMessagesHref("a-b")), { name: "room", session: "a-b", view: "messages" });
  assert.deepEqual(parseRoute(roomQueueHref("x")), { name: "room", session: "x", view: "queue" });
  assert.deepEqual(parseRoute(roomHref("x")), { name: "room", session: "x" });
  assert.deepEqual(parseRoute("#/s/x/room/other"), { name: "home" });
});
test("nav and selection: messages resolves like queue for a live session and sets roomMessages (not roomQueue)", () => {
  const trees = new Map<string, SessionTree>();
  const r = resolveRoute(parseRoute("#/s/a/room/messages"), trees, [sum("a")]);
  assert.deepEqual(r, { kind: "room", session: "a", view: "messages" });
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/room/messages"), trees, [{ ...sum("a"), state: "stopped" }]), { kind: "empty" });
  assert.deepEqual(selectionOf(parseRoute("#/s/a/room/messages"), r, trees), { session: "a", room: true, roomMessages: true });
  assert.deepEqual(selectionOf(parseRoute("#/s/a/room/queue"), resolveRoute(parseRoute("#/s/a/room/queue"), trees, [sum("a")]), trees), { session: "a", room: true, roomQueue: true });
});
test("sidebar: Messages comes right after Worker queue; Team room is not current under messages, Messages is", () => {
  const e = navEntries({ session: "a", state: "running", sel: { session: "a", room: true, roomMessages: true } });
  assert.deepEqual(e.map((x) => x.testid), ["open-room", "nav-terminals", "nav-queue", "nav-messages", "nav-missions", "nav-deliverables", "nav-ideas"]);
  const m = e.find((x) => x.testid === "nav-messages")!;
  assert.deepEqual([m.label, m.href], ["Messages", roomMessagesHref("a")]);
  assert.deepEqual(e.filter((x) => x.current).map((x) => x.testid), ["nav-messages"]);
  assert.deepEqual(navEntries({ session: "a", state: "running", sel: { session: "a", room: true } }).filter((x) => x.current).map((x) => x.testid), ["open-room"]);
  assert.deepEqual(navEntries({ session: "a", state: "running", sel: { session: "a", room: true, roomQueue: true } }).filter((x) => x.current).map((x) => x.testid), ["nav-queue"]);
  assert.match(read("../sidebarview.ts"), /\["nav-messages", "chat"\]/); // the workspace entries carry their icon [lc67 T4a]
});
test("phone bar [lc67 T6]: Team, Chat, Ideas; Shell takes the current item from phoneCurrentOf and stays <= 320 lines", () => {
  assert.deepEqual(phoneNavItems("a", "team").map((x) => x.id), ["home", "team", "chat", "ideas"]);
  const shell = read("../Shell.tsx");
  assert.match(shell, /const phoneCurrent = phoneCurrentOf\(sel\);/);
  assert.ok(shell.split("\n").length <= 320);
});
test("viewreport: the lead is not reported as watched under the messages view (nor queue); only the bare room reports it", () => {
  const m = (route: Parameters<typeof viewMessage>[0]["route"]) => viewMessage({ visible: true, focused: true, lastActivityAt: 1000, now: 1000, route, leadTab: () => "w1:t1" });
  assert.deepEqual(m({ name: "room", session: "s", view: "messages" }), { t: "view" });
  assert.deepEqual(m({ name: "room", session: "s", view: "queue" }), { t: "view" });
  assert.deepEqual(m({ name: "room", session: "s" }), { t: "view", session: "s", tab: "w1:t1" });
});
test("RoomPage: the view type, the three skip texts and h1 words, EVERY room block gated by view === undefined, MessagesView under messages, the feed hold for all views", () => {
  assert.match(page, /view\?: "queue" \| "messages" \| "decisions"/);
  assert.doesNotMatch(page, /view !== "queue"/);
  assert.match(page, /Skip to the messages/);
  assert.match(page, /Skip to the queue/);
  assert.match(page, /Skip to team/);
  assert.match(page, /"Conversations"/);
  assert.match(page, /view === "messages" && <MessagesView session=\{session\} tree=\{tree\} feed=\{feed\} cards=\{cards\} attention=\{needsYou\} onMessage=\{messageFromFeed\} \/>/);
  assert.equal((page.match(/view === undefined && /g) ?? []).length, 7, "skeleton, empty states, briefing [lc67 D5], hero, roster, the mission lines [lc98-f8], waiting requests [w114e39fb-f4]");
  assert.match(page, /\(view === undefined \|\| view === "messages" \|\| view === "decisions"\) && state === "ready"[^\n]*drawer !== undefined/, "the drawer is on the room, the Conversations page [lc85 D4] and the decision inbox [lc85 F1], never on the queue");
  assert.match(page, /view === "queue" && <RoomQueue/);
  assert.match(page, /useEffect\(\(\) => holdFeed\(session\), \[session\]\);[^\n]*\n\s*useEffect\(\(\) => holdFeed\(session\), \[session, tree\?\.instance\]\)/);
});
test("MessagesView: ids, states, no avatar for unconfirmed, filter chips with aria-pressed, Show all with aria-expanded, text nodes only", () => {
  for (const id of ["room-messages-loading", "room-messages-none", "room-messages-empty", "room-messages", "msg-row-", "msg-filter-all", "msg-filter-"]) assert.ok(mv.includes(id), id);
  assert.match(mv, /Loading messages…/);
  assert.match(mv, /No message feed for this session/);
  assert.match(mv, /No messages in the last 24 hours/);
  assert.match(mv, /aria-pressed=\{/);
  assert.match(mv, /aria-expanded=\{/);
  assert.match(mv, /r\.avatar !== undefined && <img/);
  assert.doesNotMatch(mv, /innerHTML|dangerouslySetInnerHTML|\sstyle=|verified/i);
  assert.match(mv, /dir="auto"/);
  assert.match(mv, /<Row key=\{r\.id\} /, "the key is the message id: Show all stays with its row when the oldest row drops");
  assert.match(mv, /… \(cut\)/);
  assert.equal((mv.match(/holdFeed|setInterval|setTimeout/g) ?? []).length, 0);
});
test("room.css: every new class has a rule; tokens only, rem type, 44 px targets, clipped bodies", () => {
  const classes = ["r-mv", "r-mv-chips", "r-mv-chip", "r-mv-list", "r-mv-row", "r-mv-h", "r-mv-t"];
  for (const c of classes) { assert.match(css, new RegExp(`\\.${c}[\\s{,:.\\[]`), c); assert.ok(mv.includes(c), `${c} is used`); }
  const mine = classes.map((c) => rules(new RegExp(`\\.${c}\\b`))).join("\n");
  assert.doesNotMatch(mine, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "no colour literal");
  assert.doesNotMatch(mine, /font-size:\s*[\d.]+px/);
  assert.match(rules(/\.r-mv-chip$/), /min-height:\s*44px/);
  assert.match(rules(/\.r-mv-list$/), /overflow-y:\s*auto/);
  assert.match(rules(/\.r-mv-row$/), /overflow:\s*hidden/);
  assert.match(rules(/\.r-mv-t$/), /overflow-wrap:\s*anywhere/);
  assert.match(rules(/\.r-mv-t$/), /unicode-bidi:\s*isolate/);
  assert.match(rules(/\.r-mv-t$/), /overflow:\s*hidden/);
  assert.match(rules(/\.r-mv-t$/), /max-height/);
});
