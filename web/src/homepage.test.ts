import { all, mount, text, type Node } from "./setup/uiharness.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, NeedsRow, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { homeView, resetOnLogout, setConnection, setTransport } from "./store.ts";
import { needs } from "./needs.ts";
import { agents } from "./agents/agentsclient.ts";
import type { AgentsRequestRow, AgentsStateMsg } from "../../src/shared/agentui.ts";
import type { HomePageProps } from "./HomePage.tsx";

const { HomePage } = await import("./HomePage.tsx");
const { HomeHealth, HomeSpend } = await import("./HomeFacts.tsx");

const sum = (name: string, state: SessionState = "running", c: Partial<Record<AgentStatus, number>> = {}): SessionSummary =>
  ({ name, state, directory: "/x", counts: { idle: 0, working: 0, blocked: 0, done: 0, unknown: 0, ...c } });
const calls: string[] = [];
const props = (o: Partial<HomePageProps> = {}): HomePageProps => ({
  sessions: [], order: [], trees: new Map<string, SessionTree>(), progress: new Map(), now: 1000, loaded: true, up: true, phone: false,
  onStart: (n) => calls.push(`start:${n}`), onNew: () => calls.push("new"), ...o,
});
const id = (testid: string) => (n: Node) => n.props["data-testid"] === testid;
const ids = (tree: unknown, testid: string) => all(tree).filter(id(testid));
const chip = (p: ReturnType<typeof mount>, f: string) => p.find(id(`home-chip-${f}`))!;
const request = (n: number, o: Partial<AgentsRequestRow> = {}): AgentsRequestRow => ({
  id: `req_${String(n).padStart(22, "a")}`, rev: 1, integration: "int_x", label: "My assistant", sid: "s", session: "a", title: `Job ${n}`,
  state: "pending_approval", requiredAction: "owner_approval", createdAt: n, updatedAt: n, expiresAt: null, released: 0, ...o,
});
const running = (n: number, o: Partial<AgentsRequestRow> = {}): AgentsRequestRow => request(n, { state: "running", requiredAction: null, ...o });
const assistants = (requests: AgentsRequestRow[], on = true) => agents.set({ state: { t: "agents.state", limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, on, requests } as AgentsStateMsg });
// Integrations off is the known "nothing from assistants"; the tests below that are about them set their own state
beforeEach(() => { calls.length = 0; resetOnLogout(); assistants([], false); });

test("loading: the frame stands at once, chips show no number and nothing is claimed", () => {
  const p = mount(HomePage, props({ loaded: false }));
  assert.match(p.text(), /Home.*Loading sessions…/s);
  assert.match(text(chip(p, "all")), /…/);
  assert.doesNotMatch(p.text(), /0|No agent is blocked|No herdr sessions/);
  assert.equal(chip(p, "needs").props.disabled, true);
});

test("no sessions: says so, offers New session and provider setup", () => {
  const p = mount(HomePage, props());
  assert.match(p.text(), /No herdr sessions on this host/);
  assert.equal(p.find((n) => n.type === "a" && n.props.href === "#/setup") !== undefined, true);
  p.find(id("home-new"))!.props.onClick();
  assert.deepEqual(calls, ["new"]);
});

test("rows: a running session is a real link to its room with a separate Terminals link; a stopped one has Start and no link", () => {
  const p = mount(HomePage, props({ sessions: [sum("a"), sum("b", "stopped")], order: ["a", "b"] }));
  const [a, b] = ids(p.tree(), "home-row");
  assert.equal(ids(a, "home-open")[0]!.props.href, "#/s/a/room");
  assert.equal(ids(a, "home-terminals")[0]!.props.href, "#/s/a/terminals");
  assert.equal(ids(b, "home-open").length + ids(b, "home-terminals").length, 0);
  ids(b, "home-start")[0]!.props.onClick();
  assert.deepEqual(calls, ["start:b"]);
});

test("connection lost: the list stays, is marked as the last one received, and Start is off", () => {
  const p = mount(HomePage, props({ sessions: [sum("b", "stopped")], up: false }));
  assert.match(p.text(), /Connection lost\. This is the last list received\./);
  assert.equal(p.find(id("home-start"))!.props.disabled, true);
});

test("needs you: five items (three on a phone), then Show all", () => {
  const sessions = Array.from({ length: 7 }, (_, i) => sum(`s${i}`, "running", { blocked: 1 }));
  const p = mount(HomePage, props({ sessions }));
  assert.equal(ids(p.tree(), "home-need").length, 5);
  assert.doesNotMatch(p.text(), /No agent is blocked/);
  assert.equal(mount(HomePage, props({ sessions, phone: true })).find(id("home-need-all")) !== undefined, true);
  assert.equal(ids(mount(HomePage, props({ sessions, phone: true })).tree(), "home-need").length, 3);
  assert.equal(text(p.find(id("home-need-all"))), "Show all 7");
  p.find(id("home-need-all"))!.props.onClick();
  assert.equal(ids(p.tree(), "home-need").length, 7);
});

const need = (session: string, o: Partial<NeedsRow> = {}): NeedsRow => ({ session, state: "ok", asks: 0, results: 0, ...o });
const needsBox = (p: ReturnType<typeof mount>) => p.find((n) => n.type === "section" && n.props["aria-label"] === "Needs you");

test("needs you collapses only when everything was read and nothing waits; checking, old server and unread sessions are said", () => {
  const sessions = [sum("a")];
  assert.match(text(needsBox(mount(HomePage, props({ sessions })))), /Checking questions and results…/);
  needs.set({ rows: [need("a")] });
  assert.equal(needsBox(mount(HomePage, props({ sessions }))), undefined, "all clear");
  assert.match(text(needsBox(mount(HomePage, props({ sessions, up: false })))), /Nothing was waiting when the connection was lost\./, "stale data is no all-clear");
  needs.set({ failed: true });
  assert.match(text(needsBox(mount(HomePage, props({ sessions })))), /Questions and results cannot be checked on this server\./);
  needs.set({ rows: [need("a")] });
  const two = [sum("a"), sum("d", "disconnected")];
  assert.match(text(needsBox(mount(HomePage, props({ sessions: two })))), /Could not check 1 session\. This is not an all-clear\./);
});

test("needs you: the chip shows no number it cannot know", () => {
  const sessions = [sum("a")];
  assert.match(text(chip(mount(HomePage, props({ sessions })), "needs")), /…/);
  needs.set({ failed: true });
  assert.match(text(chip(mount(HomePage, props({ sessions })), "needs")), /\?/);
  assert.match(text(chip(mount(HomePage, props({ sessions: [sum("a", "running", { blocked: 2 })] })), "needs")), /2\+/);
  needs.set({ rows: [need("a")] });
  assert.match(text(chip(mount(HomePage, props({ sessions })), "needs")), /0/);
});

test("[r1w] a partly read session: no number without a plus, never \"nothing waits\"", () => {
  const sessions = [sum("a")];
  needs.set({ rows: [need("a", { more: true })] });
  const p = mount(HomePage, props({ sessions }));
  assert.match(text(chip(p, "needs")), /\?/);
  assert.match(text(needsBox(p)), /Could not check 1 session\. This is not an all-clear\./);
  assert.doesNotMatch(text(needsBox(p)), /nothing waits/i);
  needs.set({ rows: [need("a", { asks: 2, more: true })] });
  assert.match(text(chip(mount(HomePage, props({ sessions })), "needs")), /1\+/, "one list item, at least");
});

test("[r1w] connection lost: nothing is said to wait or not to wait as a present fact", () => {
  const sessions = [sum("a")];
  needs.set({ rows: [need("a")] });
  const p = mount(HomePage, props({ sessions, up: false }));
  assert.doesNotMatch(text(needsBox(p)), /nothing waits|is blocked/);
  assert.doesNotMatch(text(chip(p, "needs")), /0/);
  needs.set({ failed: true });
  assert.match(text(needsBox(mount(HomePage, props({ sessions, up: false })))), /No agent was blocked when the connection was lost\./);
  needs.set({ rows: [need("a", { asks: 1 })] });
  assert.match(text(chip(mount(HomePage, props({ sessions, up: false })), "needs")), /1/, "the last count stays, under the lost-connection line");
});

test("question and result items: the lead's face, the count, a link; a stopped session gets no link; the row says how much waits and what runs", () => {
  needs.set({ rows: [need("a", { asks: 1, lead: { name: "Milo", avatar: "milo" }, running: { title: "Cart", member: "backend" } }), need("s", { results: 1 })] });
  const p = mount(HomePage, props({ sessions: [sum("a", "running", { working: 1 }), sum("s", "stopped")], order: ["a", "s"] }));
  const [q, r] = ids(p.tree(), "home-need");
  assert.equal(q!.props.href, "#/s/a/room/decisions");
  assert.equal(all(q).find((n) => n.props["data-av"] === "milo") !== undefined || all(q).find((n) => n.props.face?.file === "milo") !== undefined, true);
  assert.match(text(q), /a · Milo.*1 question/s);
  assert.equal(r!.type, "div");
  assert.match(text(r), /1 result to review.*Start it to answer\./s);
  const row = ids(p.tree(), "home-row")[0]!;
  assert.match(text(row), /1 waiting.*backend: Cart/s);
});

test("Home holds the needs subscription while it is shown, and it has its health and spend columns", () => {
  const sent: string[] = [];
  setTransport({ send: (m) => { sent.push(m.t); return true; } });
  setConnection("up");
  const p = mount(HomePage, props({ sessions: [sum("a")] }));
  p.tree();
  assert.deepEqual(sent.filter((t) => t === "needs.sub"), ["needs.sub"]);
  assert.equal(p.of(HomeHealth).length, 1);
  assert.equal(p.of(HomeSpend).length, 1);
  assert.equal(mount(HomePage, props({ sessions: [], phone: true })).of(HomeHealth)[0]!.props.fold, true, "health stays with no session, folded on a phone");
});

test("chips filter and are pressed; search and Reset; no match says so; the result count is announced politely", () => {
  const p = mount(HomePage, props({ sessions: [sum("alpha"), sum("beta", "stopped")] }));
  const shown = () => ids(p.tree(), "home-row").map((r) => r.props["data-session"]);
  assert.equal(p.find(id("home-reset")), undefined);
  chip(p, "running").props.onClick();
  assert.equal(chip(p, "running").props["aria-pressed"], true);
  assert.deepEqual(shown(), ["alpha"]);
  p.find(id("home-search"))!.props.onInput({ currentTarget: { value: "beta" } });
  assert.deepEqual(shown(), []);
  assert.match(p.text(), /No session matches/);
  assert.equal(text(p.find((n) => n.props["aria-live"] === "polite")), "0 of 2 sessions shown");
  p.find(id("home-reset"))!.props.onClick();
  assert.deepEqual(shown(), ["alpha", "beta"]);
});

test("coming back restores search, filter, Show all and the scroll position; logout forgets them", () => {
  const sessions = [sum("alpha"), sum("beta", "stopped")];
  const el = { scrollTop: 0 };
  const dom = () => el;
  const p = mount(HomePage, props({ sessions }), dom);
  chip(p, "running").props.onClick();
  p.find(id("home-search"))!.props.onInput({ currentTarget: { value: "al" } });
  p.find(id("home-page"))!.props.onScroll({ currentTarget: { scrollTop: 240 } });
  el.scrollTop = 0;
  const back = mount(HomePage, props({ sessions }), dom);
  assert.equal(back.find(id("home-search"))!.props.value, "al");
  assert.equal(chip(back, "running").props["aria-pressed"], true);
  assert.equal(el.scrollTop, 240);
  resetOnLogout();
  assert.deepEqual(homeView, { query: "", filter: "all", all: false, scroll: 0 });
});

test("Home only reads: its page and model reach no send function and start no timer of their own", () => {
  for (const f of ["HomePage.tsx", "home.ts"]) assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /\bsend\w*\(|followTree|holdRead|setInterval|setTimeout|style=|innerHTML/, f);
});

test("[lc130-u3a] an unfinished first-run setup is one clear action on Home; a rerun or a finished one is not", async () => {
  const { setup } = await import("./setup/setupstore.ts");
  const state = (o: object) => setup.hooks.msg({ t: "setup.state", installed: ["core"], draft: { v: 1, rev: 1, step: 4, features: ["core"], answers: {}, ...o } } as never);
  for (const [o, want] of [[{}, true], [{ rerun: true }, false], [{ finished: true }, false]] as const) {
    setup.hooks.reset();
    state(o);
    for (const sessions of [[], [sum("a")]]) {
      const p = mount(HomePage, props({ sessions }));
      const box = p.find(id("home-finish-setup"));
      assert.equal(box !== undefined, want, JSON.stringify(o));
      if (want) {
        assert.match(text(box), /Setup is not finished\..*Finish setup/);
        assert.equal(all(p.tree()).filter((n) => n.type === "a" && n.props.href === "#/setup").length, 1, "one way there, not two");
      }
    }
  }
  setup.hooks.reset();
});

const box = (p: ReturnType<typeof mount>) => p.find((n) => n.type === "section" && n.props["aria-label"] === "From your assistants");

test("[w114e39fb-f3] from your assistants: waiting first, then what still runs, at most five, each a link to its request", () => {
  assistants([running(1), request(2), running(3, { state: "completed" }), request(4, { state: "completed", requiredAction: "owner_release" }),
    running(5, { state: "queued" }), request(6, { state: "needs_inspection", requiredAction: "owner_attention" }), running(7, { workUnread: true }), running(8)]);
  const p = mount(HomePage, props({ sessions: [sum("a")] }));
  const links = ids(box(p), "home-agent");
  assert.deepEqual(links.map((l) => l.props.href), [2, 6, 4, 1, 5].map((n) => `#/agents/${request(n).id}`));
  assert.match(text(links[0]), /Job 2.*From My assistant · a.*Waiting for your approval/s);
  assert.match(text(links[2]), /Completed.*Nothing released yet/s);
  assert.equal(text(box(p)!).includes("Job 3"), false, "a closed request with nothing to do is not listed");
  const all5 = p.find((n) => n.type === "a" && n.props.href === "#/agents");
  assert.match(text(all5), /All 7 in Integrations/);
});

test("[w114e39fb-f3] words from outside stay text; missing ones are said", () => {
  assistants([request(1, { title: "<img src=x>", label: undefined }), running(2, { title: undefined, workUnread: true })]);
  const p = mount(HomePage, props({ sessions: [sum("a")] }));
  const [one, two] = ids(box(p), "home-agent");
  assert.match(text(one), /<img src=x>.*From a removed assistant/s);
  assert.match(text(two), /Text not available.*The work record cannot be read right now/s);
  assert.doesNotMatch(text(two), /Running/);
});

test("[w114e39fb-f3] no section and no count with nothing from assistants or Integrations off", () => {
  needs.set({ rows: [need("a")] });
  for (const [rows, on] of [[[], true], [[request(1)], false]] as const) {
    assistants([...rows], on);
    const p = mount(HomePage, props({ sessions: [sum("a")] }));
    assert.equal(box(p), undefined);
    assert.equal(needsBox(p), undefined);
    assert.match(text(chip(p, "needs")), /0/);
  }
});

test("[w114e39fb-f3] a waiting request is counted: chip, session row and filter; nothing is said to wait nowhere", () => {
  needs.set({ rows: [need("a"), need("b")] });
  assistants([request(1), running(2, { session: "b" })]);
  const sessions = [sum("a"), sum("b")];
  const p = mount(HomePage, props({ sessions, order: ["a", "b"] }));
  assert.match(text(chip(p, "needs")), /1/);
  const [a, b] = ids(p.tree(), "home-row");
  assert.match(text(a), /1 waiting/);
  assert.doesNotMatch(text(b), /waiting/, "a running request waits for nothing");
  assert.doesNotMatch(p.text(), /Nothing needs you|nothing waits|No agent is blocked/i);
  chip(p, "needs").props.onClick();
  assert.deepEqual(ids(p.tree(), "home-row").map((r) => r.props["data-session"]), ["a"]);
  const lost = mount(HomePage, props({ sessions, up: false }));
  assert.doesNotMatch(lost.text(), /Nothing was waiting/);
  assert.equal(ids(mount(HomePage, props({ sessions: [] })).tree(), "home-agent").length, 2, "also with no session left");
});

test("[w114e39fb-f3] until the assistants' requests are read, nothing claims that none waits", () => {
  needs.set({ rows: [need("a")] });
  agents.set({});
  const p = mount(HomePage, props({ sessions: [sum("a")] }));
  assert.doesNotMatch(text(chip(p, "needs")), /0/);
  assert.match(text(needsBox(p)), /Checking requests from assistants…/);
  assert.doesNotMatch(text(needsBox(mount(HomePage, props({ sessions: [sum("a")], up: false })))), /Nothing was waiting/);
  agents.set({ unreadable: true });
  const bad = mount(HomePage, props({ sessions: [sum("a")] }));
  assert.match(text(chip(bad, "needs")), /\?/);
  assert.match(text(needsBox(bad)), /Requests from assistants cannot be read\./);
});

test("[w114e39fb-f3] Home subscribes to the assistants' state", () => {
  const sent: string[] = [];
  setTransport({ send: (m) => { sent.push(m.t); return true; } });
  setConnection("up");
  mount(HomePage, props({ sessions: [sum("a")] })).tree();
  assert.equal(sent.filter((t) => t === "agents.sub").length, 1);
});

// "0" and a hidden "Needs you" are claims: neither may be made about requests Relay or Home could not read
function unreadAssistants(why: string) {
  const p = mount(HomePage, props({ sessions: [sum("a")] }));
  assert.match(text(chip(p, "needs")), /\?/, why);
  assert.match(text(needsBox(p)), /Requests from assistants cannot be read\./, why);
}

test("[w114e39fb-f3f] Relay cannot read its request files: no 0, whether the switch reads on or off", () => {
  needs.set({ rows: [need("a")] });
  for (const on of [true, false]) {
    agents.set({ state: { t: "agents.state", limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, on, paused: "files", requests: [] } as unknown as AgentsStateMsg });
    unreadAssistants(`on ${on}`);
  }
  agents.set({ state: { t: "agents.state", limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, on: true, paused: "login_changed", requests: [] } as unknown as AgentsStateMsg });
  assert.equal(needsBox(mount(HomePage, props({ sessions: [sum("a")] }))), undefined, "another pause reads the requests");
});

test("[w114e39fb-f3f] a refused subscription is not checked for ever", () => {
  needs.set({ rows: [need("a")] });
  agents.set({ refused: { t: "agents.result", ok: false, code: "failed" } });
  unreadAssistants("refused");
  assert.doesNotMatch(mount(HomePage, props({ sessions: [sum("a")] })).text(), /Checking requests/);
  agents.set({ ...agents.get(), state: { t: "agents.state", limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, on: false, requests: [] } as unknown as AgentsStateMsg });
  assert.equal(needsBox(mount(HomePage, props({ sessions: [sum("a")] }))), undefined, "a state that was read counts");
});

test("[w114e39fb-f3f] a question or result of outside work is one request, counted once", () => {
  for (const [requiredAction, field] of [["owner_review", "results"], ["owner_decision", "asks"]] as const) {
    assistants([request(1, { state: "in_review", requiredAction })]);
    for (const [waits, other] of [[1, "shown by the session"], [0, "left needs (an old question), the request still counts"]] as const) {
      needs.set({ rows: [need("a", { [field]: waits })] });
      const p = mount(HomePage, props({ sessions: [sum("a")] }));
      assert.match(text(chip(p, "needs")), /\b1$/, `${requiredAction}: ${other}`);
      assert.match(text(ids(p.tree(), "home-row")[0]!), /1 waiting/, requiredAction);
      assert.equal(ids(box(p), "home-agent").length, 1, "still listed under the assistants");
    }
    needs.set({ rows: [need("a", { asks: field === "asks" ? 0 : 1, results: field === "results" ? 0 : 1 })] });
    assert.match(text(chip(mount(HomePage, props({ sessions: [sum("a")] })), "needs")), /2/, `${requiredAction}: the other kind is other work`);
  }
});
