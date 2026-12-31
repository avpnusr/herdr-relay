// [w114e39fb-f2] The request page #/agents/<id> (design 9.1, 10, 11): what is asked, shown and sent, and that a client's words stay text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { connection } = await import("../store.ts");
const { agents, agentsIo, receiveAgents, resetAgents } = await import("./agentsclient.ts");
const { RequestPage } = await import("./RequestPage.tsx");
const { AgentsTab } = await import("./AgentsTab.tsx");
const { parseRoute } = await import("../route.ts");
const { resolveRoute } = await import("../nav.ts");
const { selectionOf } = await import("../shellstate.ts");
const { openHashOf } = await import("../pushstore.ts");
const { initPanel, openPanelAtHome, panelOpen, takePanelSection } = await import("../panelstate.ts");
const { tabFor } = await import("../settingstabs.ts");

const DAY = 86_400_000;
const INT = "int_bbbbbbbbbbbbbbbbbbbbbb", SES = "ses_cccccccccccccccccccccc", REQ = "req_aaaaaaaaaaaaaaaaaaaaaa", ART = "art_aaaaaaaaaaaaaaaaaaaaaa";
const SHA = "a".repeat(64);
const at = 1_800_000_000_000;
const HOSTILE = '<img src=x onerror=alert(1)> [click](javascript:alert(1)) https://evil.example';

const view = (over: object = {}) => ({
  t: "agents.request", id: REQ, rev: 1, integration: INT, label: "My assistant", sid: SES, session: "shop", state: "pending_approval",
  createdAt: at, updatedAt: at, expiresAt: at + DAY, requiredAction: "owner_approval", delivery: null,
  content: { title: "Fix the price rounding", brief: `Round to cents.\n${HOSTILE}`, expectedOutcome: "Totals match.", priority: "normal", review: false },
  digest: SHA, reviewers: [{ key: "reviewer", name: "Remy", role: "Reviewer" }, { key: "tests", name: "Pip", role: "Tester" }],
  actions: ["approve", "reject"], files: [], releases: [], ...over,
});
const row = (over: object = {}) => ({ id: REQ, rev: 1, integration: INT, sid: SES, session: "shop", state: "pending_approval", createdAt: at, updatedAt: at, expiresAt: at + DAY, requiredAction: "owner_approval", released: 0, ...over });
const state = (over: object = {}) => ({
  t: "agents.state", on: true, proxy: { usable: false, why: "loopback" }, limits: { openAll: 20, openNow: 1, perDayAll: 100, dayNow: 2 },
  integrations: [{ id: INT, rev: 3, label: "My assistant", createdAt: at - DAY, expiresAt: at + 30 * DAY, revokedAt: null, limits: { open: 3, perDay: 20 }, openNow: 1, dayNow: 2, grants: [{ sid: SES, session: "shop", scopes: ["sessions:read", "requests:create"], state: "ready" }] }],
  sessions: [], requests: [row()], audit: [], ...over,
});
/** What the server does not send yet: a view without digest, for requests past approval. */
const later = (actions: string[], over: object = {}) => { const { digest: _d, ...v } = view({ rev: 2, state: "needs_inspection", requiredAction: "owner_attention", actions, ...over }); return v; };

const sent: any[] = [];
let up = true;
agentsIo.send = (m) => { if (up) sent.push(m); return up; };
const fresh = () => { resetAgents(); sent.length = 0; up = true; connection.set("up"); };
const page = () => mount(RequestPage, { id: REQ });
const byId = (ui: { find(p: (n: any) => boolean): any }, id: string) => ui.find((n) => n.props["data-testid"] === id);
const asked = () => sent.filter((m) => m.t === "agents.request").length;
const open = (v: object = view(), s: object = state()) => { fresh(); const ui = page(); ui.tree(); receiveAgents(s); receiveAgents(v); ui.tree(); sent.length = 0; return ui; };
const click = (ui: ReturnType<typeof page>, id: string) => { byId(ui, id)!.props.onClick(ev()); ui.tree(); };
const msg = () => ({ ...sent.filter((m) => m.t !== "agents.request").at(-1), op: "x" });
const done = (ui: ReturnType<typeof page>, ok = true, code = "changed") => {
  const op = sent.filter((m) => "op" in m).at(-1).op;
  receiveAgents(ok ? { t: "agents.result", ok, op } : { t: "agents.result", ok, op, code });
  ui.tree();
};

test("route: #/agents/<request id> is a page; #/agents is Integrations; anything else is home", () => {
  assert.deepEqual(parseRoute(`#/agents/${REQ}`), { name: "agents", id: REQ });
  assert.deepEqual(parseRoute("#/agents"), { name: "agents" });
  for (const bad of ["#/agents/", "#/agents/x", `#/agents/${REQ}/x`, "#/agents/req_%2e%2e", `#/agents/${REQ}?a=1`]) assert.deepEqual(parseRoute(bad), { name: "home" }, bad);
  assert.deepEqual(resolveRoute(parseRoute(`#/agents/${REQ}`), new Map(), []), { kind: "agents", id: REQ });
  assert.deepEqual(resolveRoute(parseRoute("#/agents"), new Map(), []), { kind: "home" });
  assert.deepEqual(selectionOf(parseRoute(`#/agents/${REQ}`), { kind: "agents", id: REQ }, new Map()), {});
});

test("a tap on the agent notification goes home and opens Settings > Integrations", () => {
  assert.equal(openHashOf({ type: "hw-open", hash: "#/agents" }), "#/agents");
  assert.equal(openHashOf({ type: "hw-open", hash: `#/agents/${REQ}` }), undefined);
  let replaced: string | undefined, onHash: (() => void) | undefined;
  const g = globalThis as unknown as { addEventListener?: unknown; location?: unknown };
  const was = [g.addEventListener, g.location];
  g.addEventListener = (type: string, fn: () => void) => { if (type === "hashchange") onHash = fn; };
  g.location = { replace: (h: string) => { replaced = h; } };
  const stop = initPanel({ history: { state: null, pushState() {}, replaceState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  openPanelAtHome("integrations");
  assert.equal(replaced, "#/");
  assert.equal(panelOpen.get(), false, "not before the hash changed: a hashchange closes the panel");
  onHash!();
  assert.equal(panelOpen.get(), true);
  assert.equal(tabFor(takePanelSection()), "integrations");
  stop();
  [g.addEventListener, g.location] = was;
  assert.match(readFileSync(new URL("../Shell.tsx", import.meta.url), "utf8"), /route\.name === "agents" && route\.id === undefined\) openPanelAtHome\("integrations"\)/);
});

test("the page asks for the request once, shows who, where and the limits, and asks nothing else", () => {
  fresh();
  const ui = page();
  assert.match(ui.text(), /Waiting for Relay's answer/);
  assert.deepEqual(sent, [{ t: "agents.sub" }, { t: "agents.request", id: REQ }]);
  receiveAgents(state());
  receiveAgents(view());
  const shown = ui.text();
  assert.equal(asked(), 1, "the first state is not a change");
  assert.match(shown, /It runs with your user's rights on this computer/);
  for (const s of ["Fix the price rounding", "My assistant", "shop", "Round to cents.", "Totals match.", "Waiting for your approval", "See this session, send requests"]) assert.ok(shown.includes(s), s);
  assert.match(shown, /3 open requests at once \(now 1\)/);
  assert.match(shown, /20 new a day \(today 2\)/);
});

test("a client's words are text only: no element, attribute or link is made from them", () => {
  const ui = open(view({ label: "<b>x</b>", content: { title: "javascript:alert", brief: HOSTILE, expectedOutcome: HOSTILE, priority: "low", review: true } }));
  const nodes = all(ui.tree());
  assert.ok(ui.text().includes(HOSTILE));
  assert.equal(nodes.filter((n) => ["img", "script", "b", "a", "iframe"].includes(n.type as string)).length, 0);
  assert.ok(nodes.every((n) => n.props.dangerouslySetInnerHTML === undefined && n.props.href === undefined));
  assert.doesNotMatch(readFileSync(new URL("RequestPage.tsx", import.meta.url), "utf8"), /innerHTML|Markdown|style=/);
});

test("ask again when the row's rev, state or updatedAt changes, not otherwise; after a reconnect too", () => {
  const ui = open();
  receiveAgents(state()); ui.tree();
  assert.equal(asked(), 0);
  for (const change of [{ rev: 2 }, { state: "queued" }, { updatedAt: at + 1 }]) {
    sent.length = 0;
    receiveAgents(state({ requests: [row(change)] })); ui.tree(); ui.tree();
    assert.equal(asked(), 1, JSON.stringify(change));
  }
  sent.length = 0;
  connection.set("down"); ui.tree(); connection.set("up"); ui.tree();
  assert.equal(asked(), 1);
});

test("a changed answer says to read it again and asks again; a lost one says it is not known", () => {
  const ui = open();
  click(ui, "agents-approve");
  assert.ok(byId(ui, "agents-approve")!.props.disabled, "no second send while waiting");
  done(ui, false);
  assert.match(ui.text(), /This changed meanwhile\. Read it again, then decide\./);
  assert.equal(asked(), 1);
  click(ui, "agents-approve");
  up = false; connection.set("down"); ui.tree();
  assert.match(ui.text(), /not known whether this arrived/);
  assert.ok(!byId(ui, "agents-approve")!.props.disabled);
});

test("approve sends the shown rev and digest, the reviewer and ask-before-close; an accepted action asks again", () => {
  const ui = open();
  assert.equal(byId(ui, "agents-reviewer")!.props.value, "", "no reviewer unless the client asked for a review");
  click(ui, "agents-approve");
  assert.deepEqual(msg(), { t: "agents.approve", op: "x", id: REQ, rev: 1, digest: SHA, closeApproval: false });
  done(ui);
  assert.equal(asked(), 1);
  assert.match(ui.text(), /Done\./);

  const wished = open(view({ content: { title: "t", brief: "b", expectedOutcome: "", priority: "normal", review: true } }));
  assert.equal(byId(wished, "agents-reviewer")!.props.value, "reviewer");
  assert.match(wished.text(), /asks for an independent review/);
  byId(wished, "agents-ask-close")!.props.onChange({ target: { checked: true } });
  byId(wished, "agents-reviewer")!.props.onChange({ target: { value: "tests" } });
  click(wished, "agents-approve");
  assert.deepEqual(msg(), { t: "agents.approve", op: "x", id: REQ, rev: 1, digest: SHA, closeApproval: true, reviewer: "tests" });
});

test("only the listed actions have a button; Reject stands apart from Approve", () => {
  const none = open(later([]));
  const buttons = () => all(none.tree()).filter((n) => n.type === "button").map(text);
  assert.deepEqual(buttons(), ["All integrations"]);

  const ui = open();
  const apart = all(ui.tree()).find((n) => n.props.class === "ag-reject")!;
  assert.ok(all(apart).some((n) => n.props["data-testid"] === "agents-reject"));
  assert.ok(!all(apart).some((n) => n.props["data-testid"] === "agents-approve"));
  click(ui, "agents-reject");
  assert.deepEqual(msg(), { t: "agents.reject", op: "x", id: REQ, rev: 1 });
  assert.match(readFileSync(new URL("agents.css", import.meta.url), "utf8"), /\.ag-reject \{[^}]*margin-top: [3-9]rem[^}]*align-items: flex-end/);
});

test("held and unconfirmed: the three buttons; after Ask me again and Close the board is mentioned", () => {
  for (const [how, id] of [["running", "agents-running"], ["again", "agents-again"], ["close", "agents-close"]] as const) {
    const ui = open(later(["running", "again", "close"], { delivery: "unconfirmed", assignment: "1a2b3c4d" }));
    assert.match(ui.text(), /delivery not confirmed/);
    click(ui, id);
    assert.deepEqual(msg(), { t: "agents.resolve", op: "x", id: REQ, rev: 2, how });
    assert.doesNotMatch(ui.text(), /stays on the board/);
    done(ui);
    assert.equal(/If the old assignment is still on the board, mark it as done there\./.test(ui.text()), how !== "running", how);
  }
});

test("Stop, Close and Reject are never disabled; Stop sends no rev", () => {
  const ui = open(later(["stop", "close"], { state: "running", requiredAction: null }));
  click(ui, "agents-stop");
  assert.deepEqual(msg(), { t: "agents.stop", op: "x", id: REQ });
  for (const id of ["agents-stop", "agents-close"]) assert.ok(!byId(ui, id)!.props.disabled, id);
});

const FILES = [
  { assignment: "1a2b3c4d", version: 2, index: 0, hash: "b".repeat(64), name: "report <v2>.md", size: 2048 },
  { assignment: "1a2b3c4d", version: 1, index: 0, hash: "c".repeat(64), name: "old.md", size: 10 },
];
const released = { artifactId: ART, assignment: "1a2b3c4d", version: 1, index: 0, hash: "c".repeat(64), name: "old.md", size: 10, mediaType: "text/markdown", releasedAt: at };

test("release sends exactly the ticked files; a released one has Withdraw and no tick", () => {
  const v = later(["release"], { state: "completed", requiredAction: "owner_release", assignment: "1a2b3c4d", files: FILES, releases: [released] });
  const ui = open(v);
  const boxes = () => all(ui.tree()).filter((n) => n.type === "input" && n.props.type === "checkbox");
  assert.equal(boxes().length, 1);
  assert.ok(ui.text().includes("report <v2>.md"));
  assert.deepEqual(all(ui.tree()).filter((n) => n.type === "a").map((n) => n.props.href), [`#/s/shop/deliverables/1a2b3c4d?v=2&f=0&req=${REQ}`, `#/s/shop/deliverables/1a2b3c4d?v=1&f=0&req=${REQ}`]);
  click(ui, "agents-release");
  assert.match(ui.text(), /Tick at least one file\./);
  assert.equal(sent.length, 0);
  boxes()[0]!.props.onChange({ target: { checked: true } });
  click(ui, "agents-release");
  assert.deepEqual(msg(), { t: "agents.release", op: "x", id: REQ, rev: 2, files: [{ assignment: "1a2b3c4d", version: 2, index: 0, hash: "b".repeat(64) }] });
  done(ui);
  assert.equal(asked(), 1);
  assert.equal(boxes()[0]!.props.checked, false, "a tick does not outlive its release");

  const w = all(ui.tree()).find((n) => n.props["data-testid"] === `agents-withdraw-${ART}`)!;
  assert.equal(w.props["aria-label"], "Withdraw: old.md");
  w.props.onClick(ev());
  assert.deepEqual(msg(), { t: "agents.unrelease", op: "x", id: REQ, artifact: ART });
});

test("Withdraw stands for every release not withdrawn, whatever the actions say", () => {
  const ui = open(later([], { state: "completed", releases: [released, { ...released, artifactId: "art_bbbbbbbbbbbbbbbbbbbbbb", index: 1, name: "gone.md", withdrawnAt: at + 1 }] }));
  assert.equal(all(ui.tree()).filter((n) => String(n.props["data-testid"]).startsWith("agents-withdraw-")).length, 1);
  assert.match(ui.text(), /gone\.md.*Withdrawn/);
});

test("a released file whose place moved: Preview goes where its bytes are now, and there is no second tick box", () => {
  const hrefs = (ui: ReturnType<typeof open>) => all(ui.tree()).filter((n) => n.type === "a").map((n) => n.props.href);
  const files = [{ ...FILES[0]!, hash: "d".repeat(64), name: "new.md" }, { ...FILES[1]!, version: 2, index: 1 }];
  const ui = open(later(["release"], { state: "completed", assignment: "1a2b3c4d", files, releases: [released] }));
  assert.equal(all(ui.tree()).filter((n) => n.type === "input" && n.props.type === "checkbox").length, 1, "new.md only");
  assert.ok(all(ui.tree()).some((n) => n.props["data-testid"] === `agents-withdraw-${ART}`));
  assert.deepEqual(hrefs(ui), [`#/s/shop/deliverables/1a2b3c4d?v=2&f=0&req=${REQ}`, `#/s/shop/deliverables/1a2b3c4d?v=2&f=1&req=${REQ}`]);
  // the files do not list these bytes: no link, rather than one to whatever sits at the old place
  const gone = open(later(["release"], { state: "completed", assignment: "1a2b3c4d", files: [{ ...FILES[1]!, hash: "d".repeat(64) }], releases: [released] }));
  assert.equal(hrefs(gone).length, 1);
});

test("without its text a request cannot be approved", () => {
  const { digest: _d, ...v } = view({ content: null, actions: ["reject"] });
  const ui = open(v);
  assert.match(ui.text(), /Text not available/);
  assert.match(ui.text(), /cannot be approved/);
  assert.equal(byId(ui, "agents-approve"), undefined);
});

test("a cancel says how far it got", () => {
  const ui = open(later(["stop"], { state: "cancel_requested", cancel: { at, by: "client", effect: "stop_requested", stopped: "no" } }));
  assert.match(ui.text(), /Cancel asked by the assistant/);
  assert.match(ui.text(), /not confirmed as stopped/);
});

test("a refused view is said in words; a state push keeps the view; another request's view is not shown", () => {
  fresh();
  const ui = page();
  ui.tree();
  receiveAgents(view({ id: "req_eeeeeeeeeeeeeeeeeeeeee" }));
  assert.match(ui.text(), /Waiting for Relay's answer/);
  receiveAgents({ t: "agents.result", ok: false, code: "not_found", id: REQ });
  assert.match(ui.text(), /It no longer exists\./);
  assert.equal(agents.get().refused, undefined, "it ends no other button's waiting");
  receiveAgents(view());
  assert.doesNotMatch(ui.text(), /no longer exists/);
  receiveAgents(state());
  assert.match(ui.text(), /Round to cents/);
  receiveAgents({ ...view(), extra: 1 });
  receiveAgents(state());
  assert.match(ui.text(), /could not be read/);
});

// --- [w114e39fb-f2f] the review's findings ------------------------------------------------------
const two = [FILES[0]!, { assignment: "1a2b3c4d", version: 2, index: 1, hash: "d".repeat(64), name: "notes.md", size: 5 }];
const boxesOf = (ui: ReturnType<typeof page>) => all(ui.tree()).filter((n) => n.type === "input" && n.props.type === "checkbox");
const tick = (ui: ReturnType<typeof page>, i: number) => { boxesOf(ui)[i]!.props.onChange({ target: { checked: true } }); ui.tree(); };

test("a refused read can be tried again, also with an old page shown", () => {
  const ui = open();
  receiveAgents(state({ requests: [row({ rev: 2 })] })); ui.tree();
  receiveAgents({ t: "agents.result", ok: false, code: "failed", id: REQ });
  sent.length = 0;
  click(ui, "agents-retry");
  assert.deepEqual(sent, [{ t: "agents.request", id: REQ }]);
  receiveAgents(view({ rev: 2 }));
  assert.equal(byId(ui, "agents-retry"), undefined);
});

test("what would be lost by a reload is marked: a chosen reviewer, ticked files", () => {
  const ui = open();
  assert.equal(all(ui.tree()).some((n) => n.props["data-held"] !== undefined), false);
  byId(ui, "agents-reviewer")!.props.onChange({ target: { value: "tests" } });
  assert.equal(all(ui.tree()).filter((n) => n.props["data-held"] !== undefined).length, 1);
  const files = open(later(["release"], { state: "completed", files: FILES }));
  assert.ok(all(files.tree()).some((n) => String(n.props.class).split(" ").includes("ag-release") && all(n).some((c) => c.props.type === "checkbox")));
});

test("a file that was released meanwhile is not sent again", () => {
  const ui = open(later(["release"], { state: "completed", files: two }));
  tick(ui, 0); tick(ui, 1);
  receiveAgents(later(["release"], { state: "completed", rev: 3, files: two, releases: [{ ...released, version: 2, index: 0, hash: two[0]!.hash, name: two[0]!.name }] }));
  click(ui, "agents-release");
  assert.deepEqual(msg().files, [{ assignment: "1a2b3c4d", version: 2, index: 1, hash: "d".repeat(64) }]);
});

test("delivery not confirmed is said only while it matters", () => {
  assert.match(open(later([], { delivery: "unconfirmed" })).text(), /delivery not confirmed/);
  for (const s of ["running", "completed", "failed"]) assert.doesNotMatch(open(later([], { state: s, delivery: "unconfirmed" })).text(), /delivery not confirmed/, s);
});

test("files without the release action have no tick box", () => {
  assert.equal(boxesOf(open(later([], { state: "running", files: FILES }))).length, 0);
});

test("Stop's answer stays after another button", () => {
  const ui = open(later(["stop", "close"], { state: "running" }));
  click(ui, "agents-stop");
  const stop = sent.at(-1).op;
  click(ui, "agents-close");
  receiveAgents({ t: "agents.result", ok: false, code: "failed", op: stop });
  assert.match(ui.text(), /Relay could not do this/);
});

test("more than 40 ticked files are refused", () => {
  const many = Array.from({ length: 41 }, (_, i) => ({ assignment: "1a2b3c4d", version: 1, index: i, hash: "b".repeat(64), name: `f${i}.md`, size: 1 }));
  const ui = open(later(["release"], { state: "completed", files: many }));
  for (let i = 0; i < 41; i++) tick(ui, i);
  click(ui, "agents-release");
  assert.match(ui.text(), /At most 40 files at once\./);
  assert.equal(sent.length, 0);
});

test("the size of the text is shown, and it cannot paint outside its box", () => {
  const brief = `one\n${"\n".repeat(212)}last` + "x".repeat(3000);
  const shown = open(view({ content: { title: "t", brief, expectedOutcome: "e", priority: "normal", review: false } })).text();
  assert.ok(shown.includes(`214 lines, ${Array.from(brief).length.toLocaleString("en-US")} characters`), shown);
  assert.ok(shown.includes("1 line, 1 character"));
  assert.match(readFileSync(new URL("agents.css", import.meta.url), "utf8"), /\.ag-text \{[^}]*overflow: clip/);
});

test("an unreadable work record is said, on the page and in the row, and is not called running", () => {
  const bad = row({ state: "running", requiredAction: null, workUnread: true, rev: 2 });
  const ui = open(later(["stop"], { state: "running", requiredAction: null }), state({ requests: [bad] }));
  assert.match(ui.text(), /The work record cannot be read right now/);
  assert.doesNotMatch(ui.text(), /Running/);
  const tab = mount(AgentsTab, {});
  tab.tree();
  receiveAgents(state({ requests: [bad] }));
  assert.match(tab.text(), /The work record cannot be read right now/);
  assert.doesNotMatch(tab.text(), /Running/);
  receiveAgents(state({ requests: [row({ state: "running", requiredAction: null, delivery: "unconfirmed" })] }));
  assert.match(tab.text(), /Running/);
  assert.doesNotMatch(tab.text(), /delivery not confirmed/);
});
