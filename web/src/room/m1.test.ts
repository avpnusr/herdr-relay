// teamroom-m1 [lc62 M1]: the room can message ANY agent (lead and workers) at any time, not only on an open question.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import { promptBlock } from "../composer.ts";
import { replyView } from "../replyview.ts";
import { buildCards, canMessage, workingHint, type Card } from "./roomview.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = 1_700_000_000_000;
let seq = 0;
const pane = (over: Partial<PaneNode> = {}): PaneNode => { const n = ++seq; return { paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", agentName: "backend", ...over }; };
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const PAUSED = { facts: { pausedUntil: () => NOW + 600_000 } }; // a provider pause (the truth table's own input)
const card = (over: Partial<PaneNode> = {}, extra: Partial<Parameters<typeof buildCards>[0]> = {}): Card => buildCards({ tree: tree(pane(over)), now: NOW, ...extra })[0];

test("canMessage: idle, done and a working PI agent yes; blocked, unknown, a working non-pi agent, a gone agent, a stopped session no", () => {
  const yes: [AgentStatus, string][] = [["idle", "pi"], ["done", "pi"], ["working", "pi"], ["idle", "claude"], ["done", "claude"]];
  for (const [status, agent] of yes) assert.equal(canMessage(card({ status, agent }), true), true, `${status}/${agent}`);
  const no: [AgentStatus, string][] = [["blocked", "pi"], ["blocked", "claude"], ["unknown", "pi"], ["working", "claude"]];
  for (const [status, agent] of no) assert.equal(canMessage(card({ status, agent }), true), false, `${status}/${agent}`);
  assert.equal(canMessage(card({ status: "idle" }), false), false, "session not running");
  assert.equal(canMessage(undefined, true), false, "pane gone");
});

test("canMessage: the derived states follow the raw herdr status (paused, waiting are still idle/working underneath)", () => {
  assert.equal(canMessage(card({ status: "idle" }, PAUSED), true), true);
  assert.equal(canMessage(card({ status: "working" }, PAUSED), true), true);
  assert.equal(canMessage(card({ status: "blocked" }, PAUSED), true), false);
  const waits = [{ worker: "backend", on: "lead", text: "the review", since: NOW - 60_000 }];
  assert.equal(canMessage(card({ status: "idle" }, { waits }), true), true);
});



test("workingHint: only for a working pi agent, neutral, no promise it is read at once", () => {
  assert.equal(workingHint("Kit", "working", "pi"), "Kit is working. Your message is queued and read after its current step.");
  assert.equal(workingHint("Kit", "idle", "pi"), undefined);
  assert.equal(workingHint("Kit", "done", "pi"), undefined);
  assert.equal(workingHint("Kit", "working", "claude"), undefined);
  assert.equal(workingHint("Kit", undefined, undefined), undefined);
});

test("the ONE gate: the composer and the reply view allow a working pi agent and nothing else new", () => {
  assert.equal(promptBlock("working", "pi"), undefined);
  assert.notEqual(promptBlock("working", "claude"), undefined);
  assert.notEqual(promptBlock("working"), undefined, "Classic passes no agent: a working pane stays refused there");
  assert.notEqual(promptBlock("blocked", "pi"), undefined);
  assert.notEqual(promptBlock("unknown", "pi"), undefined);
  assert.equal(promptBlock("idle"), undefined);
  assert.equal(promptBlock("done", "claude"), undefined);
  const v = (paneStatus: AgentStatus, paneAgent?: string) => replyView({ status: "idle", text: "hello", unbound: false, paneStatus, ...(paneAgent !== undefined ? { paneAgent } : {}) });
  assert.equal(v("working", "pi").sendDisabled, false);
  assert.equal(v("working", "pi").chipsDisabled, false);
  assert.equal(v("working", "claude").sendDisabled, true);
  assert.equal(v("working").sendDisabled, true);
  assert.equal(v("blocked", "pi").sendDisabled, true);
});

test("buildCards carries the raw status and the agent kind (no undefined keys)", () => {
  const c = card({ status: "working", agent: "pi" });
  assert.equal(c.status, "working");
  assert.equal(c.agent, "pi");
  assert.equal("task" in c, false, "optional keys stay absent");
});

// ---- source pins (house style: no render library) ----
test("source: every roster card has a Message button next to (not inside) the card button, gated by canMessage", () => {
  const src = read("RosterCard.tsx");
  assert.match(src, /data-testid=\{`room-card-message-\$\{card\.paneId\}`\}/);
  assert.match(src, /canMessage\(card, running\)/);
  assert.match(src, /onClick=\{\(\) => onMessage\?\.\(card\)\}/);
  assert.ok(src.indexOf("</button>") < src.indexOf("room-card-message-"), "a sibling after the card button: no button inside a button");
  assert.match(src, /Message/);
  assert.doesNotMatch(src, /\sstyle=|innerHTML/);
  const roster = read("Roster.tsx");
  assert.match(roster, /running=\{running\}/);
  assert.match(roster, /onMessage=\{onMessage\}/);
});

test("source: the briefing offers Message <lead> only when the lead can be messaged; the hero no longer has that button [lc67 D5]", () => {
  const src = read("Briefing.tsx");
  assert.match(src, /data-testid="room-hero-message-lead"/);
  assert.match(src, /canMessage\(lead, running\)/);
  assert.match(src, /const lead = briefLead\(cards, leadCard\);/, "the trusted lead card, else the role rule (briefing.ts) [lc67 FX2]");
  assert.match(src, /\{a\.label\}/, "the label is briefing.ts's: Message <lead name>");
  assert.doesNotMatch(read("AttentionCard.tsx"), /room-hero-message-lead|Message the lead/);
  assert.match(read("RoomPage.tsx"), /onMessage=\{\(c\) => message\(c, "room-hero-message-lead"\)\}/, "the focus goes back to the briefing's button");
});

test("source: the drawer mounts the one composer, with quick replies and a Message button", () => {
  const src = read("AgentDrawer.tsx") + read("DrawerFoot.tsx"); // the foot holds the composer since lc74
  assert.equal(src.match(/<RoomComposer/g)?.length, 1);
  assert.match(src, /`Message \$\{card\.label\}`/);
  assert.match(src, /data-testid="room-drawer-quick"/);
  assert.match(src, /useSignal\(quickReplies\)/);
  assert.match(src, /settingsLoaded/);
  assert.match(src, /insert\(t\)/); // lc74 T9a: a quick reply fills the field, it never sends (drawerfoot.test.ts)
  assert.doesNotMatch(src, /sendQuick/);
  assert.match(src, /autoFocus=\{autoFocus\}/);
  assert.match(src, /textarea/, "the Tab trap knows the field");
  assert.match(src, /data-testid="room-drawer-message"/, "the Message button of the other tabs");
  assert.match(src, /onClick=\{onWrite\}/);
  assert.doesNotMatch(src, /ReplyDialog|\sstyle=|innerHTML/);
});

test("source: the page routes the Message action through canMessage into the drawer; the drawer gets the agent kind", () => {
  const page = read("RoomPage.tsx");
  assert.match(page, /if \(canMessage\(c, true\)\) setOpen\(c\.paneId, true, back\);/);
  assert.match(page, /onMessage=\{/);
  assert.match(page, /running=\{state === "ready"\}/);
  assert.match(page, /paneAgent=\{drawerPane\.agent\}/);
});

test("source: RoomComposer shows the working hint and passes the agent kind to the reply view", () => {
  const src = read("RoomComposer.tsx");
  assert.match(src, /workingHint\(label, paneStatus, paneAgent\)/);
  assert.match(src, /data-testid="reply-working"/);
  assert.match(src, /paneStatus, paneAgent/);
});

test("source: the gate is in one place (composer.ts promptBlock uses the shared promptAllowed)", () => {
  const c = read("../composer.ts");
  assert.match(c, /promptAllowed\(status, agent\)/);
  assert.doesNotMatch(c, /PROMPT_STATUSES/);
  assert.match(c, /promptBlock\(now\.status, now\.agent\)/);
  assert.equal(c.match(/promptBlock\(now\.status, now\.agent\)/g)?.length, 2, "sendPrompt and sendQuick");
  assert.match(read("../replyview.ts"), /promptBlock\(i\.paneStatus, i\.paneAgent\)/);
  assert.match(read("roomview.ts"), /promptAllowed\(card\.status, card\.agent\)/);
});

test("source: the new icon is in the icon table (the test for the key list is updated on purpose)", () => {
  assert.match(read("icons.ts"), /chat:/);
});
