// [lc85 B3, problem 2] One state from one source, the same words everywhere: a lead with an open question is "Needs you" in the sidebar, the roster and the filters.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { AgentStatus, PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { teamRows } from "../sidebarteam.ts";
import { cardLine } from "./cardview.ts";
import { chipText } from "./roomchip.ts";
import { cardsFor } from "./roomcards.ts";
import { countsOf } from "./roomlayout.ts";
import { statusLabel } from "./roomview.ts";

const NOW = 10_000_000_000;
const pane = (paneId: string, agentName: string, status: AgentStatus): PaneNode => ({ paneId, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status, agentName });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });
const t = tree(pane("w1:p1", "lead", "idle"), pane("w1:p2", "backend", "idle"));
const qa = { session: "team", a: { state: "ok", holdAll: false, skipped: 0, workers: [], asks: [{ id: "q1", since: NOW - 60_000, question: "Ship it?", options: ["yes"] }] } as unknown as QueueAnswer };

const feed = { entries: [], leadPane: "w1:p1" };
test("an explicit ask shows on the lead: card, sidebar row and filter counts agree", () => {
  const cards = cardsFor(t, qa, "team", NOW, { feed });
  const lead = cards.find((c) => c.paneId === "w1:p1")!;
  assert.equal(lead.state, "input");
  assert.equal(lead.cs.bucket, "needs", "counted under 'Needs me', not 'Idle'");
  assert.deepEqual([countsOf(cards).needs, countsOf(cards).idle], [1, 1]);
  const row = teamRows(cards, NOW)[0]!;
  assert.deepEqual([row.word, row.status], ["Waiting for input", "Waiting for input"]);
  assert.equal(chipText(lead), "Waiting for input");
  assert.equal(statusLabel(lead, NOW), "Waiting for input");
  assert.equal(cardLine(lead, NOW, { asks: true }).label, "Needs your answer");
});
test("an answered ask is gone", () => {
  assert.equal(cardsFor(t, qa, "team", NOW, { feed, hidden: new Set([`q1:${NOW - 60_000}`]) })[0]!.state, "idle");
});
test("source: the sidebar computes its cards from the same facts as the room: the feed (the lead pane) and the answered asks", () => {
  const side = readFileSync(new URL("../Sidebar.tsx", import.meta.url), "utf8");
  assert.match(side, /hidden = hiddenFor\(useSignal\(hiddenAsks\)/);
  assert.match(side, /feed = feedOf\(useSignal\(feeds\)/);
  assert.match(side, /\{ timeline, usage: u, guard, last, hidden, \.\.\.\(feed !== undefined \? \{ feed \} : \{\}\) \}/);
});

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
test("[problem 17] the '?' badge of a model nobody confirmed carries the visible word 'model' (name and hover popover were there)", () => {
  const logo = read("ProviderLogo.tsx");
  assert.match(logo, /\{model === undefined && <small class="r-logo-none" aria-hidden="true">model<\/small>\}/);
  assert.match(read("room-roster.css"), /\.r-logo\s*\{[^}]*justify-items:\s*center|\.r-logo\s*\{[^}]*place-items:\s*center/);
  assert.match(read("room-roster.css"), /\.r-logo-none\s*\{[^}]*font-size:\s*var\(--fs-xs\)/);
});
test("[problem 15] names and roles wrap to two lines instead of being cut after one; the phone drawer drops the empty '?' mark so 'Not confirmed' fits", () => {
  assert.match(read("room-team.css"), /\.r-card-name, \.r-card-role\s*\{[^}]*-webkit-line-clamp:\s*2/);
  assert.doesNotMatch(read("room-team.css"), /\.r-card-(name|role)\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(read("room-drawer-info.css"), /\.r-dh-line \.ui-mark-letter\s*\{\s*display:\s*none/);
});

test("[problem 4] the usage popover and the usage page name the Claude limit in the same words", async () => {
  const { switchingLine } = await import("../usagerings.ts");
  const { pauseSummary } = await import("../../../src/shared/quotaguard.ts");
  const { FAILOVER_LABEL } = await import("../usageformat.ts");
  for (const percent of [90, 97]) {
    const page = pauseSummary({ claude: { state: "ok", windows: {} } as never, config: { on: true, percent }, nowMs: NOW }).claude!;
    const limit = page.slice(0, page.indexOf(". ") + 2);
    assert.match(limit, /^Claude agents pause at /);
    assert.equal(switchingLine({ guard: { on: true, percent }, failover: "stay" }, NOW), `${limit}When a quota is used up: ${FAILOVER_LABEL.stay}`);
  }
});
test("[problem 5] the sidebar is one column that scrolls: no inner scroll box for the lists", () => {
  const shell = read("../shell.css");
  assert.match(shell, /\.sidebar \{[^}]*overflow-y: auto;/);
  assert.doesNotMatch(/\.side-scroll \{[^}]*\}/.exec(shell)![0], /overflow|min-height|flex: 1/);
});

test("[problem 15] a custom role's long name takes the empty role row too; the tile rows stay fixed, so every part keeps its place", () => {
  const roster = read("room-roster.css");
  assert.match(roster, /\.r-tile-name:has\(\+ \.r-tile-role:empty\) \{ grid-area: 2 \/ 1 \/ span 2;[^}]*-webkit-line-clamp: 2;/);
  assert.match(roster, /\.r-tile-role:empty \{ grid-area: 3 \/ 1; \}/);
  assert.match(roster, /grid-template-rows: minmax\(0, 1fr\) 1\.5rem 1\.25rem 1\.75rem 3rem;/);
});

test("[problem 17] the '?' badge says what is unknown on hover too", () => {
  assert.match(read("ProviderLogo.tsx"), /data-testid="tile-logo" title=\{model === undefined \? summary : undefined\}/);
});
