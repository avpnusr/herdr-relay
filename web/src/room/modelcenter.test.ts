// lc85 e1: the model overview. Only modelFacts() decides what a model is; configured and confirmed are never mixed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { modelRows, quotaOf } from "./modelcenter.ts";
import type { Card } from "./roomview.ts";
import type { PaneModel } from "../../../src/shared/teamfeed.ts";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { Meter } from "../meters.ts";

const NOW = new Date(2026, 0, 5, 15, 0).getTime();
const card = (role: string, model?: string): Card => ({ paneId: `p-${role}`, session: "s", role, label: role, state: "idle", ...(model !== undefined ? { model } : {}), persona: { file: "milo", name: role }, cs: { variant: "idle", line: "available", bucket: "idle" } } as unknown as Card);
const queue = (roles: { role: string; model?: string }[]): QueueAnswer => ({ state: "ok", holdAll: false, skipped: 0, workers: [], roles });
const used = (role: string, provider: string, model: string, home?: PaneModel["home"]): PaneModel => ({ pane: `p-${role}`, used: { provider, model }, ...(home !== undefined ? { home } : {}) });

test("confirmed, different, fallback since, not confirmed; the lead has nothing recorded", () => {
  const rows = modelRows(
    [card("lead"), card("backend"), card("tests"), card("reviewer", "old-model")],
    [used("lead", "claude-bridge", "claude-opus-5-5"), used("backend", "ollama-cloud", "deepseek-v4"), used("tests", "ollama-cloud", "minimax-m3", { provider: "claude-bridge", model: "claude-sonnet-5-5", at: new Date(2026, 0, 5, 14, 5).getTime() })],
    queue([{ role: "backend", model: "anthropic/claude-sonnet-5-5" }, { role: "tests", model: "claude-bridge/claude-sonnet-5-5" }, { role: "reviewer", model: "claude-bridge/claude-opus-5-5" }]),
    NOW,
  );
  assert.deepEqual(rows.map((r) => [r.card.role, r.configured?.id, r.current?.id, r.status.kind, r.status.text]), [
    ["lead", undefined, "claude-bridge/claude-opus-5-5", "confirmed", "Confirmed"],
    ["backend", "anthropic/claude-sonnet-5-5", "ollama-cloud/deepseek-v4", "differs", "Different from configured"],
    ["tests", "claude-bridge/claude-sonnet-5-5", "ollama-cloud/minimax-m3", "fallback", "Fallback since 14:05"],
    ["reviewer", "claude-bridge/claude-opus-5-5", undefined, "unconfirmed", "Not confirmed yet"],
  ]);
  assert.equal(rows[1]!.configured!.short, "Sonnet 5.5");
  assert.equal(rows[2]!.note, "Fallback, normally Sonnet 5.5 (claude-bridge)");
  assert.equal(rows[3]!.note, "Last used: old-model", "a last used model is never the confirmed one");
});

test("[w8869] Set rows: never prompted, switched, and Set beside a configured mismatch or a fallback", () => {
  const home = { provider: "claude-bridge", model: "claude-sonnet-5-5", at: new Date(2026, 0, 5, 14, 5).getTime() };
  const m = { provider: "claude-bridge", model: "claude-sonnet-5-5" };
  const rows = modelRows(
    [card("lead"), card("backend"), card("tests"), card("reviewer")],
    [
      { pane: "p-lead", reported: m },
      { pane: "p-backend", used: m, reported: { ...m, model: "claude-opus-5-5" } },
      { pane: "p-tests", used: m, reported: { ...m, provider: "radius" }, home },
      { pane: "p-reviewer", reported: m },
    ],
    queue([{ role: "reviewer", model: "claude-bridge/claude-opus-5-5" }]),
    NOW,
  );
  assert.deepEqual(rows.map((r) => [r.card.role, r.current?.id, r.status.kind, r.status.text, r.note]), [
    ["lead", "claude-bridge/claude-sonnet-5-5", "set", "Set, no reply yet", undefined],
    ["backend", "claude-bridge/claude-opus-5-5", "set", "Set", "Last reply: Sonnet 5.5"],
    ["tests", "radius/claude-sonnet-5-5", "fallback", "Fallback since 14:05", "Fallback, normally Sonnet 5.5 (claude-bridge) · No reply yet · Last reply: Sonnet 5.5 (claude-bridge)"],
    ["reviewer", "claude-bridge/claude-sonnet-5-5", "differs", "Different from configured", "No reply yet"],
  ]);
});

test("quota: the confirmed provider's meter only, state word and % used; no meter, no claim", () => {
  const meters: Meter[] = [{ id: "ollama", providers: ["ollama-cloud"], title: "Ollama", source: "api", state: "ok", windows: [{ id: "w", label: "Week", usedPercent: 40 }] }, { id: "radius", providers: ["radius"], title: "Radius", source: "api", state: "unconfigured", windows: [] }];
  assert.equal(quotaOf(meters, "ollama-cloud", NOW), "Week 40% used");
  assert.equal(quotaOf(meters, "radius", NOW), "Not set up");
  assert.equal(quotaOf(meters, "gemini", NOW), undefined);
});

test("the panel: a real table behind a disclosure next to Show models; it shows, it never switches", () => {
  const code = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const view = code("./ModelCenter.tsx"), roster = code("./Roster.tsx");
  assert.match(view, /<table class="r-mc-table" role="table">/);
  assert.match(view, />Model now</);
  assert.doesNotMatch(view, /Last confirmed/);
  assert.match(view, /Confirmed: a reply came from it\. Set: /);
  assert.match(view, /data-testid="model-center"/);
  assert.match(view, /<Avatar /);
  assert.doesNotMatch(view + code("./modelcenter.ts"), /\bsend\(|innerHTML|\sstyle=/);
  assert.match(roster, /data-testid="roster-model-center" aria-expanded=\{/);
  assert.match(roster, /<ModelCenter /);
});
