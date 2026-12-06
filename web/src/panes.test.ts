import { test } from "node:test";
import assert from "node:assert/strict";
import { headerText, isAgentPane, paneKey, paneKind, paneLabel } from "./panes.ts";
import type { PaneNode } from "../../src/shared/protocol.ts";

const pane = (id: string, over: Partial<PaneNode> = {}): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd: "/x", title: "t", ...over });

test("a pane without a status is a shell, not an agent", () => {
  assert.equal(isAgentPane(pane("w1:p1")), false);
  assert.equal(isAgentPane(pane("w1:p1", { agent: "claude" })), false); // no status: still nothing to show
  assert.equal(isAgentPane(pane("w1:p1", { status: "unknown" })), true); // an agent whose state is unknown is still an agent
  assert.equal(isAgentPane(pane("w1:p1", { status: "idle", agent: "pi" })), true);
});

test("paneKind: shells render 'shell' without a pill; agents render the agent kind (sanitized), never agentName", () => {
  assert.deepEqual(paneKind(pane("w1:p1")), { kind: "shell" });
  assert.deepEqual(paneKind(pane("w1:p2", { status: "working", agent: "cl\u202eaude", agentName: "ignored" })), { kind: "agent", name: "claude", status: "working" });
  assert.deepEqual(paneKind(pane("w1:p3", { status: "blocked" })), { kind: "agent", name: "agent", status: "blocked" });
});

test("paneLabel: name > title > agent kind, shells show their title or 'shell'", () => {
  assert.equal(paneLabel(pane("w1:p1", { status: "idle", agent: "pi", agentName: "Lead", title: "t" })), "Lead");
  assert.equal(paneLabel(pane("w1:p1", { status: "idle", agent: "pi", agentName: "", title: "t" })), "t");
  assert.equal(paneLabel(pane("w1:p1", { status: "idle", agent: "pi", title: "" })), "pi");
  assert.equal(paneLabel(pane("w1:p1", { status: "idle", title: "" })), "agent");
  assert.equal(paneLabel(pane("w1:p1", { title: "bash" })), "bash");
  assert.equal(paneLabel(pane("w1:p1", { title: "" })), "shell");
});

test("a title with bidi chars is shown sanitized in the pane header", () => {
  assert.equal(headerText("ev\u202eil\x1b[31m\u200b", "fallback"), "evil[31m");
  assert.equal(headerText("", "fall\u202eback"), "fallback");
  assert.equal(headerText("x".repeat(200), "").length, 80);
});

test("paneKey is one format: session/pane (neither part contains a slash)", () => {
  assert.equal(paneKey("default", "w1:p2"), "default/w1:p2");
});
