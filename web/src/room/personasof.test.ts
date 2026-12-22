// One person per agent pane in the whole app [lc63 T5]: the pane header's avatar is the room's card avatar (same helper, the room's `taken` set), also for the lead without a name and for colliding spares.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PaneNode, SessionTree } from "../../../src/shared/protocol.ts";
import { buildCards, personasOf } from "./roomview.ts";

const src = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
const pane = (n: number, over: Partial<PaneNode> = {}): PaneNode => ({ paneId: `w1:p${n}`, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "", agent: "pi", status: "idle", ...over });
const tree = (...ps: PaneNode[]): SessionTree => ({ name: "team", instance: "i", workspaces: [], panes: Object.fromEntries(ps.map((p) => [p.paneId, p])) });

test("personasOf gives every agent pane the persona its room card has (fixed roles, unnamed lead, spares that collide)", () => {
  const t = tree(
    pane(1, { agentName: "backend" }), pane(2), pane(3, { agentName: "lead" }), pane(4, { agentName: "zeta" }), pane(5, { agentName: "zeta " }), pane(6, { agentName: "yy" }),
    pane(7, { agentName: "xx" }), pane(8, { agentName: "ww" }), pane(9, { agentName: "vv" }), pane(10, { agentName: "tt" }), pane(11, { agentName: "frontend", agent: undefined, status: undefined }),
  );
  const map = personasOf(t);
  const cards = buildCards({ tree: t, now: 1_700_000_000_000 });
  assert.equal(cards.length, 10);
  for (const c of cards) assert.equal(map.get(c.paneId)?.file, c.persona.file, c.paneId);
  assert.equal(map.has("w1:p11"), false, "a plain shell has no person");
  // two agents answering to the lead: the second is NOT the same person as the first (the taken set), so a hash-only lookup would differ
  assert.notEqual(map.get("w1:p2")?.file, map.get("w1:p3")?.file);
});

test("the header takes the persona from the room's helper, not from its own hash lookup", () => {
  const h = src("../PaneHeader.tsx");
  assert.match(h, /persona\?: Persona/);
  assert.match(h, /p\.persona !== undefined && <img class="pane-av" src=\{avatarUrl\(p\.persona\)\}/);
  assert.doesNotMatch(h, /personaFor/);
  const t = src("../PaneTerminal.tsx");
  assert.match(t, /personasOf\(tree\)\.get\(pane\)/);
  assert.match(t, /persona=\{persona\}/);
});
