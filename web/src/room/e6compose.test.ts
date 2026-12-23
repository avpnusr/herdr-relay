// lc67 E6: the live collaboration panel is composed into the real room: ONE handoff model in the page, the panel in the roster's aside [lc76: the strip is gone]. Source pins (no render library) + the e2e sentences through the real model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handoffSentence } from "./handoffsentence.ts";
import { buildHandoffs2 } from "./handoffall.ts";
import { handoffArgs } from "./handoffinput.ts";
import { personaFor } from "./personas.ts";
import type { Card } from "./roomview.ts";
import { stripComments } from "../colortest.ts";
import type { EntryView, QueueAnswer, QueueWaitView, QueueWorkerView } from "../../../src/shared/queueview.ts";
import type { TimelineAnswer, TimelineLane } from "../../../src/shared/timeline.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const page = read("RoomPage.tsx");
const roster = read("Roster.tsx");

test("RoomPage: the model is built ONCE (useHandoffs), the roster gets it with the lead's card, the panel's css is imported after room-team.css", () => {
  assert.equal(page.match(/useHandoffs\(/g)?.length, 1);
  assert.match(page, /const handoffs = useHandoffs\(\{ session, now, cards, /);
  assert.match(page, /leadPane = feed\?\.session === session \? feed\.leadPane : undefined/);
  assert.match(page, /cards\.find\(\(c\) => c\.paneId === leadPane\)/);
  assert.match(page, /<Roster [^>]*handoffs=\{handoffs\} loaded=\{handoffsLoaded\} \{\.\.\.\(leadCard !== undefined \? \{ leadCard \} : \{\}\)\}/);
  assert.match(page, /const handoffsLoaded = qa\?\.session === session;/, "ONE definition of 'the data has arrived' for the strip and the panel [lc67 FX4 N9]");
  assert.doesNotMatch(page, /HandoffStrip|UsageStrip|r-lower/);
  assert.match(page, /<Roster [^>]*handoffs=\{handoffs\} loaded=\{handoffsLoaded\}/);
  assert.ok(page.indexOf('import "./room-team.css"') > 0 && page.indexOf('import "./room-collab.css"') > page.indexOf('import "./room-team.css"'));
});

test("Roster: the grid and the aside sit in div.r-now-body; the panel is rendered in div.r-now-aside with the grid's own hold; nothing says 'nothing renders here' any more", () => {
  assert.match(roster, /<div class=\{`r-now-body\$\{working\.length > 2 \? " is-many" : ""\}\$\{working\.length === 1 \? " is-one" : ""\}`\}>/);
  assert.match(roster, /<div class="r-now-grid">\{working\.map\(cardOf\)\}<\/div>/);
  assert.ok(roster.indexOf('class="r-now-grid"') < roster.indexOf('class="r-now-aside"'), "the panel comes after the cards: below them at 1180 px and less [lc76]");
  assert.match(roster, /<div class="r-now-aside">\{onOpen !== undefined && onMessage !== undefined && <CollabPanel /);
  assert.match(roster, /handoffs=\{handoffs\}/);
  assert.match(roster, /<CollabPanel key=\{session\} session=\{session\} handoffs=\{handoffs\} loaded=\{loaded\}/, "a session switch starts a new panel: the old session's fresh-key memory is gone, the rows do not animate [lc67 FX4 S2, N9]");
  assert.match(roster, /hold=\{hold\}/);
  assert.match(roster, /onOpen=\{onOpen\} onMessage=\{onMessage\} canMessage=\{\(c\) => canMessage\(c, running\)\}/);
  assert.doesNotMatch(roster, /nothing is rendered here|Phase E fills/);
  assert.doesNotMatch(read("room-team.css"), /nothing renders into it/);
});

test("the panel's chip: the icon stays with its label, the age is never broken apart", () => {
  const css = stripComments(read("room-collab.css"));
  assert.match(css, /\.r-co-state\s*{[^}]*display:\s*flex;[^}]*align-items:\s*flex-start/);
  assert.match(css, /\.r-co-when\s*{[^}]*white-space:\s*nowrap/);
  assert.match(css, /\.r-now-body\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/, "one column unless there is a panel to put beside the cards");
});

// the sentences roomstrips.test.ts (e2e) expects, through the real model (handoffArgs -> buildHandoffs2 -> handoffSentence)
const NOW = 1_800_000_000_000;
const entry = (id: string, task: string, o: Partial<EntryView> = {}): EntryView => ({ id, task, by: "lead", addedAt: NOW - 100_000, ...o });
const card = (paneId: string, role: string, label: string): Card => ({ paneId, role, label, persona: personaFor(role), cs: { variant: "idle" } }) as unknown as Card;
test("roomstrips e2e fixtures (queue log without assignments, a link, a declared wait) read exactly as before", () => {
  const wv: QueueWorkerView = { worker: "backend", held: false, pane: "ok", relaunched: false, queued: [], queuedCount: 0, doneCount: 1, done: [entry("d1", "done-one", { sentAt: NOW - 8000, doneAt: NOW - 6000 })], running: entry("r1", "run-one", { sentAt: NOW - 5000 }) } as QueueWorkerView;
  const wait: QueueWaitView = { worker: "backend", on: "lead", text: "need the api shape", by: "worker", since: NOW - 4000 };
  const qa: { a: QueueAnswer; session: string } = { session: "acme", a: { state: "ok", holdAll: false, skipped: 0, workers: [wv], waits: [wait] } };
  const lanes: TimelineLane[] = [{ group: "acme", role: "lead", bars: [], marks: [] }, { group: "acme", role: "backend", bars: [], marks: [] }];
  const answer: TimelineAnswer = { from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes, links: [{ a: 0, as: NOW - 3500, b: 1, bs: NOW - 3000 }] as TimelineAnswer["links"] };
  const cards = [card("p1", "lead", "Milo"), card("p2", "backend", "Kit")];
  const rows = buildHandoffs2(handoffArgs({ session: "acme", now: NOW, qa, snap: { range: "today", answer }, cards, leadPane: "p1" }));
  const name = (r: string): string => (r === "lead" ? "Milo" : "Kit");
  const out = rows.map((r) => ({ t: handoffSentence(r, name(r.from), name(r.to)), done: r.state === "result" || r.state === "message" }));
  const find = (re: RegExp) => out.find((x) => re.test(x.t));
  assert.deepEqual(find(/run-one/), { t: "Milo → Kit: run-one", done: false });
  assert.deepEqual(find(/done-one/), { t: "Milo → Kit: done-one", done: true }, "a recorded result");
  assert.deepEqual(find(/message/), { t: "Milo sent a message to Kit", done: true });
  assert.deepEqual(find(/waits for/), { t: "Kit waits for Milo: need the api shape", done: false });
});
