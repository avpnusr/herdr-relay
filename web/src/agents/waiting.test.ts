// [w114e39fb-f4] The inbox and the Team room: requests from assistants that wait, and never "nothing" about requests not read.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentsRequestRow, AgentsStateMsg } from "../../../src/shared/agentui.ts";

const { all, mount, text } = await import("../setup/uiharness.ts");
const { connection } = await import("../store.ts");
const { agents, agentsIo, resetAgents } = await import("./agentsclient.ts");
const { forSession, noneWaiting, waitingOf } = await import("./agentslogic.ts");
const { useWaiting, WaitingRequests } = await import("./Waiting.tsx");

const sent: unknown[] = [];
agentsIo.send = (m) => { sent.push(m); return true; };
beforeEach(() => { resetAgents(); sent.length = 0; connection.set("up"); });

const row = (n: number, over: Partial<AgentsRequestRow> = {}): AgentsRequestRow => ({ id: `req_${String(n).repeat(22)}`, rev: 1, integration: "int_bbbbbbbbbbbbbbbbbbbbbb", sid: "ses_cccccccccccccccccccccc", session: "shop", state: "pending_approval", createdAt: 1, updatedAt: 1, expiresAt: null, requiredAction: "owner_approval", released: 0, title: `Job ${n}`, label: "My assistant", ...over });
const state = (requests: AgentsRequestRow[], over: object = {}) => ({ t: "agents.state", on: true, limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, requests, ...over }) as unknown as AgentsStateMsg;

test("not read, unreadable and refused are never 'none'; Integrations off and no requests are", () => {
  const none = (v: Parameters<typeof waitingOf>[0], up = true) => noneWaiting(waitingOf(v, up));
  assert.equal(waitingOf({}, true).read, "pending");
  assert.equal(waitingOf({ unreadable: true }, true).read, "cannot");
  assert.equal(waitingOf({ refused: { t: "agents.result", ok: false, code: "failed" } }, true).read, "cannot");
  for (const on of [true, false]) assert.equal(waitingOf({ state: state([], { on, paused: "files" }) }, true).read, "cannot", `paused files, on ${on}`);
  // no store was loaded at start: Relay answers "off" and an empty list, but requests may be on disk [f6-rev1 P1-2]
  for (const paused of ["port_in_use", "proxy_unavailable", "write_failed", "login_changed"]) assert.equal(waitingOf({ state: state([], { on: false, paused }) }, true).read, "cannot", paused);
  assert.equal(waitingOf({ state: state([], { on: true, paused: "login_changed" }) }, true).read, "read", "on and paused after a login change: the requests are read");
  // "on, paused" may also mean nothing was loaded: an empty list says nothing then, rows that are there are read [f6-rev1-2 P1]
  for (const paused of ["port_in_use", "proxy_unavailable", "write_failed", "not_started"]) {
    assert.equal(waitingOf({ state: state([], { paused }) }, true).read, "cannot", paused);
    assert.equal(waitingOf({ state: state([row(1)], { paused }) }, true).read, "read", `${paused}, with a row`);
  }
  // the server's fallback answer drops the rows but still counts them [f10-rev1 P2-1]
  const open = { limits: { openAll: 20, openNow: 1, perDayAll: 100, dayNow: 0 } };
  assert.equal(waitingOf({ state: state([], open) }, true).read, "cannot", "open requests, none listed");
  assert.equal(waitingOf({ state: state([row(1)], open) }, true).read, "read");
  assert.equal(waitingOf({ state: state([], { ...open, on: false }) }, true).read, "read", "off changes nothing");
  assert.equal(none({ state: state([]) }), true);
  assert.equal(none({ state: state([]) }, false), false, "an empty list without the connection is old news");
  assert.equal(none({ state: state([], { on: false }) }, false), true, "with Integrations off nothing changes");
  assert.equal(none({ state: state([row(1)], { on: false }) }), true);
  assert.equal(none({ state: state([row(1, { requiredAction: null, state: "running" })]) }), true, "a running one does not wait");
  assert.equal(none({ state: state([row(1)]) }), false);
});

test("a session's own requests; what could not be read stays unread", () => {
  const w = waitingOf({ state: state([row(1), row(2, { session: "docs" })]) }, true);
  assert.deepEqual(forSession(w, "docs").rows.map((r) => r.title), ["Job 2"]);
  assert.equal(noneWaiting(forSession(w, "blog")), true);
  assert.equal(noneWaiting(forSession(waitingOf({}, true), "blog")), false);
});

test("useWaiting subscribes as Home does and asks for nothing else", () => {
  const ui = mount(() => useWaiting(), {});
  assert.equal((ui.tree() as unknown as { read: string }).read, "pending");
  assert.deepEqual(sent, [{ t: "agents.sub" }]);
  agents.set({ state: state([row(1)]) });
  assert.equal((ui.tree() as unknown as { rows: unknown[] }).rows.length, 1);
  assert.deepEqual(sent, [{ t: "agents.sub" }]);
});

const box = (p: Parameters<typeof WaitingRequests>[0]) => mount(WaitingRequests, p);
const links = (ui: ReturnType<typeof box>) => all(ui.tree()).filter((n) => n.type === "a");

test("each waiting request is a link to it; client words are text", () => {
  const ui = box({ read: "read", rows: [row(1, { title: "<b>x</b>" }), row(2, { title: undefined, label: undefined, session: "docs" })] });
  assert.match(ui.text(), /2 requests from assistants wait for you/);
  assert.deepEqual(links(ui).map((a) => a.props.href), [`#/agents/${row(1).id}`, `#/agents/${row(2).id}`]);
  assert.match(text(links(ui)[0]), /<b>x<\/b>From My assistant · shop · Waiting for your approval/);
  assert.match(text(links(ui)[1]), /Text not availableFrom a removed assistant · docs/);
  assert.match(box({ read: "read", rows: [row(1)] }).text(), /1 request from an assistant waits for you/);
});

test("more than five: the first five and a way to all", () => {
  const ui = box({ read: "read", rows: [1, 2, 3, 4, 5, 6, 7].map((n) => row(n)) });
  assert.equal(links(ui).length, 6);
  assert.equal(links(ui)[5]!.props.href, "#/agents");
  assert.match(text(links(ui)[5]), /All 7 in Integrations/);
});

test("nothing to say shows nothing; unread is said, a quiet one only when it cannot be read", () => {
  assert.equal(box({ read: "read", rows: [] }).tree(), null);
  assert.match(box({ read: "pending", rows: [] }).text(), /Checking requests from assistants…/);
  assert.match(box({ read: "cannot", rows: [] }).text(), /Requests from assistants cannot be read\./);
  assert.equal(box({ read: "pending", rows: [], quiet: true }).tree(), null);
  assert.match(box({ read: "cannot", rows: [], quiet: true }).text(), /cannot be read/);
});

test("the Team room shows its own session's and claims nothing while one waits or is unread", () => {
  const page = readFileSync(new URL("../room/RoomPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const waiting = useWaiting\(\);\n\s*const ownWaiting = forSession\(waiting, session\);/);
  assert.match(page, /\{view === undefined && <WaitingRequests \{\.\.\.ownWaiting\} quiet \/>\}/, "also for a stopped or empty session");
  assert.match(page, /asksKnown=\{noneWaiting\(ownWaiting\) && asked !== "noanswer"/);
  assert.match(page, /<DecisionInbox [^\n]*assistants=\{inboxAll \? waiting : ownWaiting\}/);
});

test("touch targets and palette colours", () => {
  const css = readFileSync(new URL("agents.css", import.meta.url), "utf8");
  assert.match(css, /\.ag-wait a \{[^}]*min-height: 2\.75rem/);
});
