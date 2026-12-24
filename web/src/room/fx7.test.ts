// lc67 fx7: ONE word family for a provider pause: the card, its chip, the status line, the sidebar's "My team" and the hero all say the same word ("Blocked" since lc94; the briefing still says paused) (the truth table's `cs` is the only source).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { CardState as Truth } from "../../../src/shared/cardstate.ts";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import type { Usage } from "../../../src/shared/usage.ts";
import { teamRows } from "../sidebarteam.ts";
import { briefingOf } from "./briefing.ts";
import { chipText } from "./roomchip.ts";
import { cardsFor } from "./roomcards.ts";
import { statusLabel } from "./roomview.ts";

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = 1_800_000_000_000;
const pane = (id: string, name: string, status: AgentStatus): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, agentName: name });
const T: SessionTree = { name: "team", instance: "i", workspaces: [], panes: { "w1:p1": pane("w1:p1", "lead", "idle"), "w1:p2": pane("w1:p2", "backend", "idle"), "w1:p3": pane("w1:p3", "tests", "idle") } };
const lane = (role: string) => ({ group: "team", role, bars: [{ s: 1, e: 2, n: 1, usd: 0, model: "claude-sonnet-5-5" }], marks: [] });
const TL: TimelineAnswer = { from: 0, to: NOW, partial: false, reading: false, skipped: 0, lanes: [lane("backend"), lane("tests")], links: [] };
const usage: Usage = { ollama: { state: "unconfigured" }, claude: { state: "ok", updatedAt: Math.floor(NOW / 1000) - 60, windows: { "5h": { utilization: 0.99, resetsAt: Math.floor(NOW / 1000) + 3600, readAt: Math.floor(NOW / 1000) - 60 } } } };
const cards = cardsFor(T, undefined, "team", NOW, { timeline: TL, usage, guard: { on: true, percent: 97 } });
const by = Object.fromEntries(cards.map((c) => [c.role, c]));

test("the card: chip and status line say Blocked until the reset, the task box says Blocked (not Available)", () => {
  assert.equal(by.backend!.state, "paused");
  assert.match(chipText(by.backend!), /^Blocked until \d\d:\d\d$/); // local time
  assert.equal(statusLabel(by.backend!, NOW), chipText(by.backend!));
});

test("the sidebar's My team: a paused card is Blocked there too, because the sidebar passes the room's timeline (the model) to cardsFor", () => {
  const rows = teamRows(cards, NOW);
  assert.match(rows.find((r) => r.role === "backend")!.status, /^Blocked until \d\d:\d\d$/);
  assert.equal(rows.find((r) => r.role === "lead")!.status, "Available", "no model, no pause");
  const side = read("../Sidebar.tsx");
  assert.match(side, /todayAnswer\(useSignal\(timelineSnapshot\)\)/);
  assert.match(side, /cardsFor\(p\.tree, queue, session, p\.now, \{ timeline, usage: u, guard, last, hidden, \.\.\.\(feed !== undefined \? \{ feed \} : \{\}\) \}\)/);
});

const paused = (role: string, label: string) => ({ role, label, cs: { variant: "paused", line: "available", bucket: "waiting", paused: { until: NOW + 3_600_000, kind: "waiting" } } as Truth });
const waiting = (role: string, label: string) => ({ role, label, cs: { variant: "waiting", line: "waiting", bucket: "waiting", waitingFor: { role: "frontend", since: NOW - 60_000, via: "wait" } } as Truth });
const base = { heroCount: 0, assignments: [], now: NOW, leadName: "Milo" };
const lead = { role: "lead", label: "Milo", cs: { variant: "idle", line: "available", bucket: "idle" } as Truth };

test("the hero: N paused agents are 'paused', never 'waiting'; a mixed team says both, each in its own word", () => {
  assert.equal(briefingOf({ ...base, cards: [lead, paused("backend", "Ada"), paused("tests", "Pip")] }).title, "2 agents are paused");
  assert.equal(briefingOf({ ...base, cards: [lead, paused("backend", "Ada")] }).title, "Ada is paused");
  const mixed = briefingOf({ ...base, cards: [lead, paused("backend", "Ada"), paused("tests", "Pip"), waiting("reviewer", "Remy")] });
  assert.deepEqual([mixed.title, ...mixed.lines].sort(), ["2 agents are paused", "Remy is waiting for Frontend developer"].sort());
  assert.equal(briefingOf({ ...base, cards: [lead, waiting("reviewer", "Remy"), waiting("tests", "Pip")] }).title, "2 agents are waiting");
});

test("the hero says 'Needs your approval' for a herdr blocked agent (chip and region); the card chip says 'Waiting for input'", () => {
  const hero = read("AttentionCard.tsx");
  assert.match(hero, /i\.kind === "blocked" \? "Needs your approval" : i\.kind === "ask" \|\| card\.state === "input" \? "Needs your answer" : "Finished"/, "[lc85] a finished lead that asks nothing is named as finished, it is no decision");
  assert.match(hero, /const needs = needsOf\(item, card\);/);
  assert.match(hero, /aria-label=\{needs\}/);
  assert.match(hero, /<i aria-hidden="true" \/>\{needs\}<\/span>/);
  assert.doesNotMatch(hero, /Needs approval/);
  assert.equal(chipText({ ...by.backend!, state: "blocked" }), "Waiting for input");
});

test("the card's name and role are clamped by CSS to two lines (no hard cut in the markup) [lc85], the role line is left out when it repeats the name, dir=auto stays", () => {
  const css = read("room-team.css");
  assert.match(css, /\.r-card-name, \.r-card-role\s*{[^}]*-webkit-line-clamp:\s*2;[^}]*overflow:\s*hidden/);
  const card = read("RosterCard.tsx");
  assert.match(card, /<b class="r-card-name" dir="auto" title=\{card\.label\}>/);
  assert.match(card, /role !== undefined && <span class="r-card-role" dir="auto">\{role\}<\/span>/);
  assert.match(card, /const role = roleLine\(card\.label, card\.roleName \?\? card\.role\)/);
});

const flat = (f: string): string => read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
const body = (css: string, sel: string): string => new RegExp(`(?:^|[ }])${sel.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&")} { ([^}]*)}`).exec(css)?.[1] ?? "";

test("the card's chip wraps inside the card (never to its edge): max-width 100%, normal white space", () => {
  const css = flat("room-team.css");
  const c = body(css, ".r-card-tags .r-chip");
  assert.match(c, /max-width: 100%/);
  assert.match(c, /white-space: normal/);
  assert.match(c, /height: auto/);
});

test("the panel's state line: 32 px avatars and a 8 px gap give the words room ('Waiting for dependency · 6 min ago' is two lines, the age whole on the second)", () => {
  const css = flat("room-collab.css");
  assert.match(body(css, ".r-co-main"), /gap: var\(--space-2\)/);
  assert.match(body(css, ".r-co-main .r-av"), /width: 32px; height: 32px/);
  assert.match(body(css, ".r-co-when"), /white-space: nowrap/);
  assert.match(read("CollabPanel.tsx"), /alt="" width=\{32\} height=\{32\}/);
});

test("the sidebar row leaves out the role line when it only repeats the name (like the card)", () => {
  const row = read("../SidebarTeam.tsx");
  assert.match(row, /import \{ roleLine \} from "\.\/room\/rolelabel\.ts";/);
  assert.match(row, /const role = roleLine\(e\.label, e\.role\);/);
  assert.match(row, /\{role !== undefined && <span class="side-tm-role" dir="auto">\{role\}<\/span>\}/);
});
