// [lc62 D4v] The queue inside the room: the route `#/s/<s>/room/queue`, the nav items that open it, and RoomQueue.tsx (source pins: no render library).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveRoute } from "../nav.ts";
import { parseRoute, roomHref, roomQueueHref } from "../route.ts";
import { phoneNavItems } from "./phonenav.ts";
import type { SessionSummary, SessionTree } from "../../../src/shared/protocol.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const sum = (name: string, state: SessionSummary["state"] = "running"): SessionSummary => ({ name, state, directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0 } } as SessionSummary);
const none = new Map<string, SessionTree>();

test("route: #/s/x/room/queue parses with view=queue, #/s/x/room stays without a view; hostile shapes go home", () => {
  assert.deepEqual(parseRoute("#/s/a/room/queue"), { name: "room", session: "a", view: "queue" });
  assert.deepEqual(parseRoute("#/s/a/room"), { name: "room", session: "a" });
  assert.equal("view" in parseRoute("#/s/a/room"), false);
  assert.deepEqual(parseRoute("#/s/room/room/queue"), { name: "room", session: "room", view: "queue" });
  for (const h of ["#/s/a/room/queue/", "#/s/a/room/Queue", "#/s/a/room/queue?x=1", "#/s/../room/queue", "#/s//room/queue", "#/s/a/room/queues", "#/s/a/room/queue/x", "#/s/%E0/room/queue", "#/s/-x/room/queue"]) {
    assert.deepEqual(parseRoute(h), { name: "home" }, h);
  }
  assert.equal(roomQueueHref("alpha"), "#/s/alpha/room/queue");
  assert.deepEqual(parseRoute(roomQueueHref("webui-test-1")), { name: "room", session: "webui-test-1", view: "queue" });
});
test("route: the old queue bookmark still parses (nav.ts redirects it to the room queue)", () => {
  assert.deepEqual(parseRoute("#/s/a/queue"), { name: "queue", session: "a" });
});
test("resolve: the room queue needs no tree and the same running predicate as the room; the view is carried", () => {
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/room/queue"), none, [sum("a")], []), { kind: "room", session: "a", view: "queue" });
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/room/queue"), none, [sum("a", "disconnected")], []), { kind: "room", session: "a", view: "queue" });
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/room"), none, [sum("a")], []), { kind: "room", session: "a" });
  for (const st of ["stopped", "incompatible"] as const) assert.deepEqual(resolveRoute(parseRoute("#/s/a/room/queue"), none, [sum("a", st)], []), { kind: "empty" }, st);
  assert.deepEqual(resolveRoute(parseRoute("#/s/gone/room/queue"), none, [sum("a")], []), { kind: "empty" });
  assert.deepEqual(resolveRoute(parseRoute("#/s/a/room/queue"), none, [sum("a")], []), { kind: "room", session: "a", view: "queue" }, "explicit route wins over the preference");
});
test("phone nav: the queue has no item of its own (More opens the drawer, nav-queue is there); the current item is the one given", () => {
  assert.deepEqual(phoneNavItems("acme", "team").map((x) => x.id), ["team", "chat", "ideas"]);
  assert.equal(phoneNavItems("acme", "team")[0].href, roomHref("acme"));
  assert.deepEqual(phoneNavItems("acme", undefined).filter((i) => i.current === true), []);
});

const queue = read("RoomQueue.tsx");
const page = read("RoomPage.tsx");
const nav = read("PhoneNav.tsx");
const shell = read("../Shell.tsx");
const css = read("room.css").replace(/\/\*[\s\S]*?\*\//g, "");

test("source: RoomQueue reads the answer only (no loop of its own), uses the page view model, session-checked, text nodes", () => {
  assert.match(queue, /import \{[^}]*pageView[^}]*\} from "\.\.\/queuepage\.ts"/);
  assert.match(queue, /useSignal\(queueAnswer\)/);
  assert.match(queue, /cur\?\.session === session/, "an answer of another session is never shown");
  assert.doesNotMatch(queue, /startQueue/);
  assert.doesNotMatch(queue, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
  for (const id of ['data-testid="room-queue"', "room-queue-message", "room-queue-worker-${", "room-queue-relaunched-${", "room-queue-lost-${"]) assert.ok(queue.includes(id), id);
  assert.match(queue, /role="status"/);
  assert.doesNotMatch(queue, /<h2>Worker queue<\/h2>/, "the page title names the queue view; the queue adds no second heading [lc76 p2]");
  assert.doesNotMatch(queue, /class="r-sec"/);
});
test("source: held, running, queued, done and the two warnings are all rendered", () => {
  for (const f of ["w.held", "w.running", "w.queued", "w.more", "w.done", "w.warnings", "w.pane", "w.status", "v.notes", "v.message"]) assert.ok(queue.includes(f), f);
});
test("source: the room page shows it for view=queue and the Shell passes the view; the nav items link to it", () => {
  assert.match(page, /view\?: "queue"/);
  assert.match(page, /view === "queue"/);
  assert.match(page, /<RoomQueue session=\{session\} cards=\{cards\} item=\{item\} \/>/); // [lc98-f6, G2] the address can name one assignment
  assert.match(shell, /<RoomPage session=\{resolved\.session\} view=\{resolved\.view\}/);
  assert.match(readFileSync(new URL("../sidebarview.ts", import.meta.url), "utf8"), /href: roomQueueHref\(s\)/, "the sidebar's queue entry is the room's queue view, never the Classic page");
  assert.match(nav, /phoneNavItems\(session, current\)/);
});
test("CSS: room-prefixed card, one column on a phone, a warning callout, no !important", () => {
  assert.match(css, /\.r-q-grid\s*{[^}]*grid-template-columns:\s*repeat\(auto-fill, minmax\(/);
  assert.match(css, /@media \(max-width: 700px\)\s*{[\s\S]*\.r-q-grid\s*{[^}]*grid-template-columns:\s*1fr/);
  assert.match(css, /\.r-q-warn\s*{/);
  assert.match(css, /\.r-q-card\s*{/);
});

test("source [lc76 3c]: the roster portrait, friendly role names, waiting and recently finished items are rendered", () => {
  assert.match(queue, /import \{ Avatar \} from "\.\/Avatar\.tsx"/);
  assert.match(queue, /<Avatar card=\{/);
  assert.match(queue, /roleLabel\(roleIn\(session, w\.worker\)\)/);
  assert.match(queue, /w\.waiting/);
  assert.match(queue, /w\.recent/);
  assert.match(queue, /w\.recent\.map/);
  assert.doesNotMatch(queue, /<img\b/, "the portrait goes through Avatar, as on the roster");
});

test("source [lc76 p2]: the head shows the persona and role; the meta is one status word (pane text only when the pane is not ok)", () => {
  assert.match(queue, /import \{ chipWord \} from "\.\/roomchip\.ts"/);
  assert.match(queue, /import \{ roleLabel, roleLine \} from "\.\/rolelabel\.ts"/);
  assert.match(queue, /const card = portrait\(w\.worker\);/, "the agent's own card first: its status words [lc94]");
  assert.match(queue, /const role = roleLine\(card\.label, card\.roleName \?\? roleIn\(session, w\.worker\)\);/);
  assert.match(queue, /const pane = w\.pane === "agent running" \? undefined : w\.pane;/);
  assert.match(queue, /<h3>\{card\.label\}\{role !== undefined && <> <span class="r-card-role">\{role\}<\/span><\/>\}<\/h3>/);
  assert.match(queue, /<p class="r-q-meta">\{chipWord\(card\)\}\{pane !== undefined && ` · \$\{pane\}`\}<\/p>/);
});

test("source [lc76 fx5]: cardOf keeps a blocked status over waiting (a blocked waiting worker is drawn blocked)", () => {
  const start = queue.indexOf("function cardOf");
  const end = queue.indexOf("export function RoomQueue");
  assert.ok(start > 0 && end > start);
  const cardOf = queue.slice(start, end);
  assert.match(cardOf, /w\.status === "blocked"\s*\?\s*"blocked"\s*:\s*w\.waiting !== undefined && w\.waiting\.length > 0 \? "waiting"/);
  assert.match(cardOf, /: w\.status === "working" \|\| w\.status === "done" \|\| w\.status === "idle" \? w\.status : "unknown"/);
});

const queueCss = read("room-queue.css").replace(/\/\*[\s\S]*?\*\//g, "");

test("source [lc85 §4]: the work overview comes from workGroups and the room's cards; a row opens its agent; read-only", () => {
  assert.match(queue, /workGroups\(a, cards, now\)/);
  assert.match(queue, /data-testid=\{`work-group-\$\{g\.key\}`\}/);
  assert.match(queue, /data-testid=\{r\.id\}/);
  assert.match(queue, /goToAgent\(session, r\.pane!?, false\)/);
  assert.match(queue, /<Ago at=\{r\.at\}/);
  assert.match(queue, /class="r-work-title" dir="auto"/);
  assert.doesNotMatch(queue, /queueDrop|queueHold|method:|draggable=/, "no edit, cancel or reorder");
});
test("source [lc85 §4]: the worker blocks stay in one disclosure, open by itself on a hold or a warning", () => {
  assert.match(queue, /<details class="r-q-workers" data-testid="room-queue-workers" open=\{/);
  assert.match(queue, /w\.held \|\| w\.warnings\.length > 0/);
  assert.match(queue, /<summary>Automatic queue, by worker<\/summary>/);
});
test("CSS [lc85]: readable rows - a finished entry is three lines (problem 18), the row's title button covers the row, 44px on a phone", () => {
  assert.match(queueCss, /\.r-q-done > span\s*\{[^}]*display:\s*block/);
  assert.match(queueCss, /\.r-work-open::after\s*\{[^}]*inset:\s*0/);
  assert.match(queueCss, /\.r-work-row\s*\{[^}]*position:\s*relative/);
  assert.match(queueCss, /@media \(max-width: 719px\)\s*\{[\s\S]*min-height:\s*2\.75rem/);
});
