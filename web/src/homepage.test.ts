import { all, mount, text, type Node } from "./setup/uiharness.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AgentStatus, NeedsRow, SessionState, SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import { homeView, resetOnLogout, setConnection, setTransport } from "./store.ts";
import { needs } from "./needs.ts";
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
beforeEach(() => { calls.length = 0; resetOnLogout(); });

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
