// [w114e39fb-f1] Settings > Integrations: what is shown, what is sent, and that neither token stays anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const { all, ev, mount, settle, text } = await import("../setup/uiharness.ts");
const { connection } = await import("../store.ts");
const { agents, agentsIo, receiveAgents, resetAgents, sendChange } = await import("./agentsclient.ts");
const { auditText } = await import("./agentslogic.ts");
const { AgentsTab, NewToken, TurnOff } = await import("./AgentsTab.tsx");
const { IntegrationCard } = await import("./IntegrationCard.tsx");
const { ClientForm, ClientRow, CopyText, Registered, Remote, RemoteOff } = await import("./Remote.tsx");
const { AddForm, ExtendForm, LimitsForm, ListenForm, LoginConfirm, NarrowForm, RotateForm, WidenForm } = await import("./forms.tsx");

const LOGIN = "login-SENTINEL-w114";
const TOKEN = `hrat_0123456789abcdef_${"A".repeat(43)}`;
const DAY = 86_400_000;
const soon = Date.now() + 30 * DAY;
const INT = "int_bbbbbbbbbbbbbbbbbbbbbb", SES = "ses_cccccccccccccccccccccc", DOC = "ses_dddddddddddddddddddddd", REQ = "req_aaaaaaaaaaaaaaaaaaaaaa";

const integration = (over: object = {}) => ({
  id: INT, rev: 3, label: "My assistant", createdAt: Date.now() - DAY, expiresAt: soon, revokedAt: null,
  lastUse: { at: Date.now() - 60_000, peer: "loopback" }, limits: { open: 3, perDay: 20 }, openNow: 1, dayNow: 2,
  grants: [{ sid: SES, session: "shop", scopes: ["sessions:read", "requests:create"], state: "ready" }], ...over,
});
const request = (over: object = {}) => ({
  id: REQ, rev: 1, integration: INT, label: "My assistant", sid: SES, session: "shop", title: "Fix the price rounding", state: "pending_approval",
  createdAt: Date.now() - 60_000, updatedAt: Date.now() - 60_000, expiresAt: soon, requiredAction: "owner_approval", released: 0, ...over,
});
const state = (over: object = {}) => ({
  t: "agents.state", on: true, listen: { port: 8790, proxies: [] }, proxy: { address: "127.0.0.1", usable: false, why: "loopback" },
  limits: { openAll: 20, openNow: 1, perDayAll: 100, dayNow: 2 }, integrations: [integration()],
  sessions: [{ name: "shop", ready: true }, { name: "docs", ready: false }], requests: [request()],
  audit: [{ at: Date.now(), event: "request_created", correlationId: "c-1", fields: { integration: INT, state: "pending_approval" } }], ...over,
});

const sent: any[] = [];
const posts: { url: string; init: RequestInit }[] = [];
let replies: ({ status?: number; body?: unknown } | "lost")[] = [];
agentsIo.send = (m) => { sent.push(m); return true; };
agentsIo.fetch = async (url, init) => {
  posts.push({ url: String(url), init: init! });
  const r = replies.shift() ?? "lost";
  if (r === "lost") throw new Error("network");
  return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
};
const stored: unknown[] = [];
for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: { setItem: (...a: unknown[]) => stored.push(a), getItem: () => null, removeItem() {} } });
const fresh = (s?: object) => { resetAgents(); sent.length = 0; posts.length = 0; replies = []; connection.set("up"); if (s) receiveAgents(s); };
const props = (ui: { tree(): unknown; text(): string }) => ui.text() + JSON.stringify(all(ui.tree()).map((n) => Object.values(n.props).filter((v) => typeof v === "string")));
const tab = () => mount(AgentsTab, {});
const byId = (ui: { find(p: (n: any) => boolean): any }, id: string) => ui.find((n) => n.props["data-testid"] === id);

// --- the seam -------------------------------------------------------------------------------------
test("a state is stored only when the strict parser takes it; reset forgets it", () => {
  fresh();
  receiveAgents(state());
  assert.equal(agents.get().state?.integrations[0]!.label, "My assistant");
  receiveAgents({ ...state(), extra: 1 });
  assert.equal(agents.get().unreadable, true);
  receiveAgents({ t: "agents.result", ok: false, code: "rate" });
  assert.notEqual(agents.get().refused, undefined, "an answer without an op belongs to no button");
  resetAgents();
  assert.deepEqual(agents.get(), {});
});

test("a change is one POST with the login token in the body and nowhere else", async () => {
  fresh();
  replies = [{ body: { ok: true } }];
  assert.deepEqual(await sendChange(LOGIN, { kind: "continue" }), { ok: true });
  const p = posts[0]!;
  assert.equal(p.url, "/api/agents/change");
  assert.deepEqual([p.init.method, p.init.credentials, p.init.cache], ["POST", "same-origin", "no-store"]);
  assert.deepEqual(JSON.parse(String(p.init.body)), { loginToken: LOGIN, change: { kind: "continue" } });
  assert.doesNotMatch(p.url + JSON.stringify(p.init.headers), /SENTINEL/);
});

test("refusals are words; a lost or unreadable answer is not called a failure", async () => {
  fresh();
  const say = async (r: (typeof replies)[number]) => { replies = [r]; const a = await sendChange(LOGIN, { kind: "on" }); assert.equal(a.ok, false); return (a as { text: string }).text; };
  assert.match(await say({ status: 403, body: { ok: false, reason: "bad_token" } }), /not the login token/);
  assert.match(await say({ status: 429, body: { ok: false, reason: "rate_limited" } }), /Too many tries/);
  assert.match(await say({ status: 401 }), /login ended/);
  assert.match(await say({ status: 404 }), /does not offer/);
  for (const r of ["lost", { body: "<html>" }, { body: { ok: false, reason: "SERVER WORDS" } }] as const) {
    const said = await say(r);
    assert.match(said, /may have been made/, JSON.stringify(r));
    assert.doesNotMatch(said, /SERVER/);
  }
});

// --- the tab --------------------------------------------------------------------------------------
test("the tab subscribes when connected and invents nothing before the answer", () => {
  fresh();
  connection.set("down");
  const down = tab();
  down.tree();
  assert.equal(sent.length, 0);
  assert.match(down.text(), /Waiting for Relay/);
  fresh();
  const up = tab();
  up.tree();
  assert.deepEqual(sent, [{ t: "agents.sub" }]);
  assert.equal(byId(up, "agents-switch"), undefined);
  receiveAgents({ t: "agents.state" });
  assert.match(up.text(), /could not be read/);
});

test("the limits text is the requirements' own wording, and every request needs approval", () => {
  fresh(state());
  const said = tab().text();
  assert.ok(said.includes("The agent API protects your Relay against remote clients and against each other. It does not protect it against programs that run as your own user on this computer, and that includes the agents in host sessions."));
  assert.match(said, /Every request needs your approval/);
});

test("on: turning off goes over the socket at once; off: turning on asks for the login token", () => {
  fresh(state());
  assert.equal(tab().of(TurnOff).length, 1);
  const ui = mount(TurnOff, {});
  byId(ui, "agents-off")!.props.onClick(ev());
  assert.equal(sent.at(-1).t, "agents.off");
  assert.match(sent.at(-1).op, /^[0-9a-f]{8,}$/);
  fresh(state({ on: false, listen: undefined }));
  const off = tab();
  assert.equal(off.of(TurnOff).length, 0, "its answer is dropped with it, so Done. cannot come back");
  const on = off.of(LoginConfirm)[0]!;
  assert.deepEqual((on.props as any).change(), { kind: "on" });
});

test("a refused socket action is said in words", () => {
  fresh(state());
  const ui = mount(TurnOff, {});
  byId(ui, "agents-off")!.props.onClick(ev());
  receiveAgents({ t: "agents.result", ok: false, code: "busy", op: sent.at(-1).op });
  assert.match(ui.text(), /Relay is busy/);
});

test("paused, foreign change and an unsaved state are each said; only a login change offers to continue", () => {
  fresh(state({ paused: "login_changed", notice: "foreign_change", unsaved: true }));
  const ui = tab();
  assert.ok(ui.text().includes("The login token changed. Assistants are paused until you confirm with the new one. Confirming signs out every remote assistant: they have to sign in again."));
  assert.match(ui.text(), /changed by another program/);
  assert.match(ui.text(), /may undo it/);
  assert.ok(ui.of(LoginConfirm).some((n) => (n.props as any).change().kind === "continue"));
  assert.match(ui.text(), /Check the assistants below first\. Revoke any you do not know\./);
  for (const [paused, words] of [["port_in_use", /port/], ["files", /files/], ["write_failed", /write/], ["proxy_unavailable", /proxy/], ["not_started", /Relay could not start the agent API, so assistants are paused\./]] as const) {
    fresh(state({ paused }));
    const p = tab();
    assert.match(p.text(), words);
    assert.ok(!p.of(LoginConfirm).some((n) => (n.props as any).change().kind === "continue"), paused);
  }
  // each names the way out: saving Port and proxy starts again once the cause is gone [f10-rev1 P2-2]
  for (const [paused, words] of [
    ["port_in_use", "Another program uses the port, so assistants are paused. Choose another port under Port and proxy, or save the same one again when it is free. You can turn Integrations off after that."],
    ["proxy_unavailable", "The proxy address is not available, so assistants are paused. To try again, save Port and proxy as it is."],
    ["not_started", "Relay could not start the agent API, so assistants are paused. To try again, save Port and proxy as it is."],
  ] as const) {
    fresh(state({ paused }));
    assert.ok(tab().text().includes(words), paused);
  }
});

test("only the https address when there is a public name; else the local one", () => {
  fresh(state({ listen: { port: 8790, publicName: "relay.example.net", proxies: ["10.0.0.2"] } }));
  const named = tab().text();
  assert.match(named, /https:\/\/relay\.example\.net/);
  assert.doesNotMatch(named, /127\.0\.0\.1:8790|http:\/\//);
  fresh(state());
  assert.match(tab().text(), /http:\/\/127\.0\.0\.1:8790/);
});

test("a card says rights, state, limits and use, expiry and last use", () => {
  fresh(state());
  const card = mount(IntegrationCard, { it: integration() as never, state: state() as never, onToken() {} });
  const said = card.text();
  for (const words of [/My assistant/, /shop/, /See this session, send requests/i, /Ready/, /1 of 3/, /2 of 20/, /Expires/, /Last used/, /this computer/]) assert.match(said, words);
});

test("while Integrations is off no session is called 'Not ready': only an ended one is tagged", () => {
  // off: Relay keeps no session list, so every grant that has not ended arrives as not_ready [b8b-rev1-3 P2]
  const grants = [["shop", "not_ready"], ["docs", "ready"], ["blog", "ended"]].map(([session, state], i) => ({ sid: `ses_${String(i).repeat(22)}`, session, state, scopes: ["sessions:read"] }));
  const tags = (on: boolean) => all(mount(IntegrationCard, { it: integration({ grants }) as never, state: state({ on }) as never, onToken() {} }).tree()).filter((n) => n.props["data-grant"] !== undefined).map((n) => [n.props["data-grant"], text(n)]);
  assert.deepEqual(tags(false), [["ended", "Session ended"]]);
  assert.deepEqual(tags(true), [["not_ready", "Not ready"], ["ready", "Ready"], ["ended", "Session ended"]]);
  const form = (on: boolean) => mount(NarrowForm, { it: integration({ grants }) as never, switchedOn: on }).text();
  assert.doesNotMatch(form(false), /Not ready|\(Ready\)/);
  assert.match(form(false), /blog \(Session ended\)/);
  assert.match(form(true), /shop \(Not ready\)/);
});

test("Add access with no session to offer: while off it says to turn Integrations on, not that nothing is left", () => {
  // off: Relay keeps no session list, so an empty form says nothing about what is left [w114e39fb-f13]
  const said = (switchedOn: boolean, sessions: object[] = []) => mount(WidenForm, { it: integration() as never, sessions: sessions as never, switchedOn, onDone() {} }).text();
  assert.equal(said(false), "Turn Integrations on to add access.");
  assert.equal(said(true), "There is nothing left to add.");
  assert.doesNotMatch(said(false, [{ name: "docs", ready: true }]), /Turn Integrations on/, "a list that is still known can be used");
});

test("revoke asks first; delete is offered only for an ended one; an expired or revoked one says so", () => {
  fresh(state());
  const live = mount(IntegrationCard, { it: integration() as never, state: state() as never, onToken() {} });
  assert.equal(byId(live, "agents-delete"), undefined);
  byId(live, "agents-revoke")!.props.onClick(ev());
  assert.equal(sent.length, 0, "nothing before the confirm");
  assert.match(live.text(), /Work already running goes on/);
  byId(live, "agents-confirm")!.props.onClick(ev());
  assert.deepEqual([sent[0].t, sent[0].integration], ["agents.revoke", INT]);
  const gone = mount(IntegrationCard, { it: integration({ revokedAt: Date.now() }) as never, state: state() as never, onToken() {} });
  assert.match(gone.text(), /Revoked/);
  assert.equal(byId(gone, "agents-revoke"), undefined);
  assert.equal(byId(gone, "agents-act-rotate"), undefined);
  byId(gone, "agents-delete")!.props.onClick(ev());
  byId(gone, "agents-confirm")!.props.onClick(ev());
  assert.equal(sent.at(-1).t, "agents.delete");
  const old = mount(IntegrationCard, { it: integration({ expiresAt: Date.now() - 1000 }) as never, state: state() as never, onToken() {} });
  assert.match(old.text(), /Expired/);
  assert.ok(byId(old, "agents-delete"));
});

// --- login-token forms ------------------------------------------------------------------------------
/** A mounted LoginConfirm: `el` is the element behind its password box. */
function confirm(p: object) {
  const el = { value: "", focus() {} };
  const done: unknown[] = [];
  const ui = mount(LoginConfirm, { label: "Turn on", change: () => ({ kind: "on" }), onDone: (a: unknown) => done.push(a), ...p } as never, (n) => (n.type === "input" ? el : {}));
  const submit = async () => { ui.tree(); ui.find((n) => n.type === "form")!.props.onSubmit(ev()); await settle(); };
  return { ...ui, el, done, submit };
}

test("the login token field is read once, emptied, and never held by the page", async () => {
  fresh();
  const ui = confirm({});
  const box = ui.find((n) => n.type === "input")!.props;
  assert.deepEqual([box.type, box.autocomplete, box.value], ["password", "off", undefined]);
  await ui.submit();
  assert.equal(posts.length, 0);
  assert.match(ui.text(), /Enter your login token/);
  replies = [{ status: 403, body: { ok: false, reason: "bad_token" } }];
  ui.el.value = LOGIN;
  await ui.submit();
  assert.equal(ui.el.value, "");
  assert.equal(posts.length, 1);
  assert.match(ui.text(), /not the login token/);
  assert.doesNotMatch(props(ui), /SENTINEL/);
  assert.equal(stored.length, 0);
});

test("a form that is not ready says why and sends nothing", async () => {
  fresh();
  const ui = confirm({ change: () => "Name it first." });
  ui.el.value = LOGIN;
  await ui.submit();
  assert.equal(posts.length, 0);
  assert.match(ui.text(), /Name it first/);
});

/** The change a form would send, after filling it. */
const changeOf = (Form: (p: any) => unknown, p: object, fill: (ui: ReturnType<typeof mount>) => void = () => {}) => {
  const ui = mount(Form, p as never);
  ui.tree();
  fill(ui);
  return (ui.of(LoginConfirm)[0]!.props as any).change();
};
const type = (ui: ReturnType<typeof mount>, id: string, value: string) => { const n = byId(ui, id)!; (n.props.onInput ?? n.props.onChange)(ev(value)); };
const tick = (ui: ReturnType<typeof mount>, id: string, on = true) => byId(ui, id)!.props.onChange({ target: { checked: on }, currentTarget: { checked: on } });

test("add: a label, days, sessions and rights; limits only when typed", () => {
  const p = { sessions: state().sessions, onDone() {} };
  assert.match(changeOf(AddForm, p), /name/i);
  assert.deepEqual(changeOf(AddForm, p, (ui) => {
    type(ui, "agents-add-label", "  Helper  ");
    tick(ui, "agents-grant-shop-sessions:read");
    tick(ui, "agents-grant-shop-requests:create");
  }), { kind: "create", label: "Helper", days: 90, grants: [{ session: "shop", scopes: ["sessions:read", "requests:create"] }] });
  assert.deepEqual(changeOf(AddForm, p, (ui) => { type(ui, "agents-add-label", "H"); type(ui, "agents-add-days", "7"); type(ui, "agents-add-open", "2"); type(ui, "agents-add-perDay", "5"); }),
    { kind: "create", label: "H", days: 7, grants: [], limits: { open: 2, perDay: 5 } });
  assert.match(changeOf(AddForm, p, (ui) => { type(ui, "agents-add-label", "H"); type(ui, "agents-add-days", "400"); }), /1 to 365/);
  assert.match(changeOf(AddForm, p, (ui) => { type(ui, "agents-add-label", "H"); type(ui, "agents-add-open", "2"); }), /both limits/i);
});

test("widen adds only new rights; extend, rotate and limits send what was chosen", () => {
  const p = { it: integration() as never, sessions: state().sessions, switchedOn: true, onDone() {} };
  assert.match(changeOf(WidenForm, p), /Choose/);
  assert.deepEqual(changeOf(WidenForm, p, (ui) => {
    assert.equal(byId(ui, "agents-grant-shop-sessions:read"), undefined, "it has that already");
    tick(ui, "agents-grant-docs-results:read");
  }), { kind: "widen", integration: INT, rev: 3, grants: [{ session: "docs", scopes: ["results:read"] }] });
  assert.deepEqual(changeOf(ExtendForm, p), { kind: "extend", integration: INT, rev: 3, days: 90 });
  assert.deepEqual(changeOf(RotateForm, p), { kind: "rotate", integration: INT, rev: 3, overlapHours: 0 });
  assert.deepEqual(changeOf(RotateForm, p, (ui) => { type(ui, "agents-rotate-overlap", "24"); type(ui, "agents-rotate-days", "30"); }), { kind: "rotate", integration: INT, rev: 3, overlapHours: 24, days: 30 });
  assert.deepEqual(changeOf(LimitsForm, p, (ui) => type(ui, "agents-limits-open", "5")), { kind: "limits", integration: INT, rev: 3, open: 5, perDay: 20 });
});

test("port and proxy: addresses split, a public name needed with them", () => {
  const p = { listen: undefined, proxy: { address: "10.0.0.1", usable: true }, onDone() {} };
  assert.match(changeOf(ListenForm, p), /port/i);
  assert.deepEqual(changeOf(ListenForm, p, (ui) => type(ui, "agents-listen-port", "8790")), { kind: "listen", port: 8790, proxies: [] });
  assert.match(changeOf(ListenForm, p, (ui) => { type(ui, "agents-listen-port", "8790"); type(ui, "agents-listen-proxies", "10.0.0.2"); }), /public name/);
  assert.deepEqual(changeOf(ListenForm, p, (ui) => { type(ui, "agents-listen-port", "8790"); type(ui, "agents-listen-name", "Relay.Example.net"); type(ui, "agents-listen-proxies", "10.0.0.2, 10.0.0.3"); }),
    { kind: "listen", port: 8790, publicName: "relay.example.net", proxies: ["10.0.0.2", "10.0.0.3"] });
  assert.match(changeOf(ListenForm, p, (ui) => type(ui, "agents-listen-port", "80")), /1024/);
  const unusable = mount(ListenForm, { listen: undefined, proxy: { usable: false, why: "not_wireguard" }, onDone() {} } as never);
  assert.equal(byId(unusable, "agents-listen-proxies")!.props.disabled, true);
  assert.match(unusable.text(), /WireGuard/);
});

test("narrow takes away over the socket, without a login token, and never adds", () => {
  fresh(state());
  const ui = mount(NarrowForm, { it: integration() as never, switchedOn: true });
  const save = () => byId(ui, "agents-narrow-save")!.props.onClick(ev());
  assert.equal(ui.of(LoginConfirm).length, 0);
  save();
  assert.equal(sent.length, 0);
  assert.match(ui.text(), /Nothing to remove/);
  type(ui, "agents-narrow-open", "9");
  save();
  assert.match(ui.text(), /Raise limits/);
  type(ui, "agents-narrow-open", "1");
  tick(ui, `agents-grant-${SES}-requests:create`, false);
  save();
  assert.deepEqual({ ...sent[0], op: "x" }, { t: "agents.narrow", op: "x", integration: INT, rev: 3, grants: [{ sid: SES, scopes: ["sessions:read"] }], limits: { open: 1, perDay: 20 } });
  tick(ui, `agents-grant-${SES}-sessions:read`, false);
  type(ui, "agents-narrow-days", "7");
  save();
  assert.deepEqual(sent[1].grants, [], "a session without a right is dropped");
  assert.ok(Math.abs(sent[1].expiresAt - (Date.now() + 7 * DAY)) < 60_000);
  type(ui, "agents-narrow-days", "60");
  save();
  assert.equal(sent.length, 2);
  assert.match(ui.text(), /Extend/);
});

// --- the new token --------------------------------------------------------------------------------
test("a new token is shown once with Copy and the address, and is gone after leaving", async () => {
  fresh(state({ listen: { port: 8790, publicName: "relay.example.net", proxies: [] } }));
  const ui = tab();
  byId(ui, "agents-add")!.props.onClick(ev());
  const add = ui.of(AddForm)[0]!;
  (add.props as any).onDone({ ok: true, integration: INT, clientToken: TOKEN, expiresAt: soon });
  const box = () => ui.of(NewToken)[0];
  const inner = mount(NewToken, box()!.props as never);
  assert.equal(text(byId(inner, "agents-token")).includes(TOKEN), true);
  assert.match(inner.text(), /only now/);
  assert.match(inner.text(), /https:\/\/relay\.example\.net/);
  const copied: string[] = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (s: string) => { copied.push(s); } } } });
  byId(inner, "agents-token-copy")!.props.onClick(ev());
  await settle();
  assert.deepEqual(copied, [TOKEN]);
  assert.equal(JSON.stringify(agents.get()).includes("hrat_"), false, "not in the store");
  assert.equal(stored.length, 0);
  const again = tab();
  assert.equal(again.of(NewToken).length, 0);
  byId(inner, "agents-token-done")!.props.onClick(ev());
  assert.equal(box(), undefined);
  assert.equal(props(ui).includes("hrat_"), false);
});

// --- requests and audit ------------------------------------------------------------------------------
test("waiting and recent requests link to their page; client text stays text", () => {
  fresh(state({ requests: [request({ label: "<img src=x onerror=1>" }), request({ id: "req_eeeeeeeeeeeeeeeeeeeeee", state: "completed", requiredAction: null, title: undefined, label: undefined, note: "queue_full", delivery: "unconfirmed" })], more: true }));
  const ui = tab();
  const links = all(ui.tree()).filter((n) => n.type === "a" && String(n.props.href).startsWith("#/agents/"));
  assert.deepEqual(links.map((n) => n.props.href), [`#/agents/${REQ}`, "#/agents/req_eeeeeeeeeeeeeeeeeeeeee"]);
  const said = ui.text();
  assert.match(said, /Waiting for you \(1\)/);
  assert.match(said, /<img src=x onerror=1>/);
  assert.match(said, /Fix the price rounding/);
  assert.match(said, /Deleted assistant/);
  assert.match(said, /The work queue was full/);
  assert.match(said, /Waiting for your approval/);
  assert.match(said, /Completed/);
  assert.match(said, /Text not available/);
  assert.match(said, /Only the newest/);
});

test("audit rows are shown as text, newest first as sent", () => {
  fresh(state());
  const said = tab().text();
  assert.match(said, /request created/);
  assert.match(said, /state pending_approval/);
});

test("no style attribute, no innerHTML and no browser storage in any of these files", () => {
  const dir = new URL(".", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => !f.endsWith(".test.ts"))) {
    const src = readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(src, /\sstyle=|innerHTML|localStorage|sessionStorage|console\./, f);
    if (f.endsWith(".css")) assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|font-size:\s*[\d.]+px/, f);
  }
});

test("the store hands agents.* to the seam, and logout forgets it", async () => {
  const { applyServerMsg, resetOnLogout } = await import("../store.ts");
  fresh();
  applyServerMsg(state() as never);
  assert.equal(agents.get().state?.on, true);
  resetOnLogout();
  assert.deepEqual(agents.get(), {});
});

// the server may send the result before the state that follows from it
test("a result stays with its button when a state or another result follows", () => {
  fresh(state());
  const ui = mount(TurnOff, {});
  byId(ui, "agents-off")!.props.onClick(ev());
  const op = sent.at(-1).op;
  receiveAgents({ t: "agents.result", ok: false, code: "write_failed", op });
  receiveAgents(state());
  receiveAgents({ t: "agents.result", ok: true, op: "ffffffffffffffff" });
  assert.match(ui.text(), /could not write/);
  byId(ui, "agents-off")!.props.onClick(ev());
  receiveAgents({ t: "agents.result", ok: true, op: sent.at(-1).op });
  assert.match(ui.text(), /Done\./);
});

test("a change that went through says so; the new token takes the focus", async () => {
  fresh(state());
  const ui = confirm({});
  replies = [{ body: { ok: true } }];
  ui.el.value = LOGIN;
  await ui.submit();
  assert.match(ui.text(), /Saved\./);
  let focused = 0;
  mount(NewToken, { fresh: { integration: INT, label: "x", token: TOKEN, expiresAt: soon }, address: undefined, onClose() {} }, () => ({ focus: () => { focused++; } })).tree();
  assert.equal(focused, 1);
});

// --- review findings [w114e39fb-f1f] ------------------------------------------------------------------
const card = (it: object = {}, s: object = {}, dom?: Parameters<typeof mount>[2]) => mount(IntegrationCard, { it: integration(it) as never, state: state(s) as never, onToken() {} }, dom);
const drop = (ui: { tree(): unknown }) => { connection.set("down"); ui.tree(); connection.set("up"); ui.tree(); };
const emergency: [string, () => ReturnType<typeof mount>, string][] = [
  ["Turn off", () => mount(TurnOff, {}), "agents-off"],
  ["Revoke", () => { const ui = card(); byId(ui, "agents-revoke")!.props.onClick(ev()); byId(ui, "agents-confirm")!.props.onClick(ev()); return ui; }, "agents-revoke"],
  ["Delete", () => { const ui = card({ revokedAt: Date.now() }); byId(ui, "agents-delete")!.props.onClick(ev()); byId(ui, "agents-confirm")!.props.onClick(ev()); return ui; }, "agents-delete"],
  ["Remove access", () => { const ui = mount(NarrowForm, { it: integration() as never, switchedOn: true }); type(ui, "agents-narrow-open", "1"); byId(ui, "agents-narrow-save")!.props.onClick(ev()); return ui; }, "agents-narrow-save"],
];
test("Turn off, Revoke, Delete and Remove access are never disabled; a lost answer stays said across a reconnect", () => {
  for (const [name, start, id] of emergency) {
    fresh(state());
    const ui = start();
    if (id === "agents-off") byId(ui, id)!.props.onClick(ev());
    assert.equal(sent.length, 1, name);
    assert.ok(!byId(ui, id)!.props.disabled, `${name}: while waiting`);
    drop(ui);
    receiveAgents(state());
    assert.match(ui.text(), /not known whether this arrived/, name);
    assert.ok(!byId(ui, id)!.props.disabled, `${name}: after the reconnect`);
    // a late answer still wins
    receiveAgents({ t: "agents.result", ok: true, op: sent[0].op });
    assert.doesNotMatch(ui.text(), /not known whether/, name);
    assert.match(ui.text(), /Done\./, name);
  }
});

test("a click says it is waiting until the answer comes", () => {
  fresh(state());
  const ui = mount(TurnOff, {});
  byId(ui, "agents-off")!.props.onClick(ev());
  assert.match(ui.text(), /Waiting for Relay's answer/);
  receiveAgents({ t: "agents.result", ok: true, op: sent[0].op });
  assert.doesNotMatch(ui.text(), /Waiting for Relay/);
});

test("Remove access empties its fields after a save", () => {
  fresh(state());
  const ui = mount(NarrowForm, { it: integration() as never, switchedOn: true });
  type(ui, "agents-narrow-open", "1");
  type(ui, "agents-narrow-days", "7");
  byId(ui, "agents-narrow-save")!.props.onClick(ev());
  receiveAgents({ t: "agents.result", ok: true, op: sent[0].op });
  ui.tree();
  assert.deepEqual(["open", "perDay", "days"].map((f) => byId(ui, `agents-narrow-${f}`)!.props.value), ["", "", ""]);
});

test("a refusal that names no op ends the waiting of an open action, not of a later one", () => {
  fresh(state());
  const ui = mount(TurnOff, {});
  byId(ui, "agents-off")!.props.onClick(ev());
  ui.tree();
  receiveAgents({ t: "agents.result", ok: false, code: "rate" });
  assert.match(ui.text(), /not known whether/);
  byId(ui, "agents-off")!.props.onClick(ev());
  assert.doesNotMatch(ui.text(), /not known whether/);
});

test("each new token keeps its own box; only the same assistant's older one goes", () => {
  fresh(state());
  const ui = tab();
  byId(ui, "agents-add")!.props.onClick(ev());
  const done = (ui.of(AddForm)[0]!.props as any).onDone;
  const boxes = () => ui.of(NewToken) as unknown as { key: string; props: any }[];
  const other = `hrat_0123456789abcdef_${"B".repeat(43)}`, newer = `hrat_0123456789abcdef_${"C".repeat(43)}`;
  done({ ok: true, integration: INT, clientToken: TOKEN, expiresAt: soon }, "A");
  byId(ui, "agents-add")!.props.onClick(ev());
  done({ ok: true, integration: "int_eeeeeeeeeeeeeeeeeeeeee", clientToken: other, expiresAt: soon }, "B");
  // a key per token: "Copied." of one box cannot move to another
  assert.deepEqual(boxes().map((b) => [b.key, b.props.fresh.label]), [[TOKEN, "A"], [other, "B"]]);
  done({ ok: true, integration: INT, clientToken: newer, expiresAt: soon }, "A");
  assert.deepEqual(boxes().map((b) => b.key), [other, newer]);
  boxes()[0]!.props.onClose();
  assert.deepEqual(boxes().map((b) => b.key), [newer]);
});

test("Remove access goes by sid, shows each grant's state and starts with empty limits", () => {
  fresh(state());
  const two = integration({ grants: [
    { sid: DOC, session: "shop", scopes: ["sessions:read", "requests:create"], state: "ended" },
    { sid: SES, session: "shop", scopes: ["sessions:read", "requests:create"], state: "ready" },
  ] });
  const ui = mount(NarrowForm, { it: two as never, switchedOn: true });
  assert.match(ui.text(), /Session ended/);
  assert.match(ui.text(), /Ready/);
  assert.deepEqual([byId(ui, "agents-narrow-open")!.props.value, byId(ui, "agents-narrow-perDay")!.props.value], ["", ""]);
  assert.deepEqual(all(ui.tree()).filter((n) => n.type === "fieldset").map((n) => (n as unknown as { key: string }).key), [DOC, SES]);
  tick(ui, `agents-grant-${DOC}-requests:create`, false);
  byId(ui, "agents-narrow-save")!.props.onClick(ev());
  assert.deepEqual({ ...sent[0], op: "x" }, { t: "agents.narrow", op: "x", integration: INT, rev: 3, grants: [{ sid: DOC, scopes: ["sessions:read"] }, { sid: SES, scopes: ["sessions:read", "requests:create"] }] });
});

test("Turn off and Remove access say what happens to requests and to running work", () => {
  fresh(state());
  const off = mount(TurnOff, {}).text();
  assert.match(off, /not started are not sent; they wait for your approval again/);
  assert.match(off, /already running goes on/);
  const narrow = mount(NarrowForm, { it: integration() as never, switchedOn: true }).text();
  assert.match(narrow, /not started are not sent/);
  assert.match(narrow, /already running goes on/);
});

test("Raise limits starts again when the limits change, so it never sends stale ones with a new rev", () => {
  const key = (limits: object) => {
    const ui = card({ limits });
    byId(ui, "agents-act-limits")!.props.onClick(ev());
    return (ui.of(LimitsForm)[0] as unknown as { key: string }).key;
  };
  assert.notEqual(key({ open: 3, perDay: 20 }), key({ open: 1, perDay: 5 }));
});

test("Extend refuses an end that is not later than the current one", () => {
  const p = { it: integration({ expiresAt: Date.now() + 300 * DAY }) as never, onDone() {} };
  assert.match(changeOf(ExtendForm, p), /sooner than the current end/);
  assert.equal(changeOf(ExtendForm, p, (ui) => type(ui, "agents-extend-days", "365")).days, 365);
});

test("New token says that it does not extend the assistant's access", () => {
  assert.match(mount(RotateForm, { it: integration() as never, onDone() {} }).text(), /does not extend the assistant's own access\. Use Extend/);
});

test("last use from this computer is not claimed when an https proxy may stand between", () => {
  assert.match(card().text(), /from this computer/);
  const named = card({}, { listen: { port: 8790, publicName: "relay.example.net", proxies: [] } }).text();
  assert.match(named, /through this computer \(its own programs or its https proxy\)/);
  assert.doesNotMatch(named, /from this computer/);
});

test("nothing released yet is said as that, below the requests that block", () => {
  fresh(state({ requests: [request({ id: "req_eeeeeeeeeeeeeeeeeeeeee", title: "Done work", state: "completed", requiredAction: "owner_release" }), request()] }));
  const ui = tab();
  assert.match(ui.text(), /Nothing released yet/);
  assert.doesNotMatch(ui.text(), /Files wait/);
  assert.deepEqual(all(ui.tree()).filter((n) => n.type === "a").map((n) => n.props.href), [`#/agents/${REQ}`, "#/agents/req_eeeeeeeeeeeeeeeeeeeeee"]);
});

test("the question after Revoke takes the focus and is described; the focus comes back; buttons name their assistant", () => {
  fresh(state());
  const focused: string[] = [];
  const ui = card({}, {}, (n) => ({ focus: () => { focused.push(n.props["data-testid"] ?? String(n.type)); } }));
  assert.equal(byId(ui, "agents-revoke")!.props["aria-label"], "Revoke: My assistant");
  assert.equal(byId(ui, "agents-act-rotate")!.props["aria-label"], "New token: My assistant");
  byId(ui, "agents-revoke")!.props.onClick(ev());
  ui.tree();
  assert.deepEqual(focused.splice(0), ["agents-confirm"]);
  const why = byId(ui, "agents-confirm")!.props["aria-describedby"];
  assert.match(text(ui.find((n) => n.props.id === why)), /stops working/);
  ui.button("Keep it")!.props.onClick(ev());
  ui.tree();
  assert.deepEqual(focused.splice(0), ["agents-revoke"]);
  byId(ui, "agents-revoke")!.props.onClick(ev());
  ui.tree();
  focused.length = 0;
  byId(ui, "agents-confirm")!.props.onClick(ev());
  ui.tree();
  assert.deepEqual(focused, [`agents-card-${INT}`], "the card: its buttons go once it is revoked");
  assert.match(readFileSync(new URL("agents.css", import.meta.url), "utf8"), /summary \{[^}]*display: list-item/);
});

test("a login token typed and not sent is emptied when the form goes", () => {
  const ui = confirm({});
  ui.tree();
  ui.el.value = LOGIN;
  ui.tree();
  assert.equal(ui.el.value, LOGIN);
  ui.unmount();
  assert.equal(ui.el.value, "");
});

// --- remote assistants [w114e39fb-f14] --------------------------------------------------------------
const CLI = "cli_eeeeeeeeeeeeeeeeeeeeee", MCP = "https://relay.example.net/mcp", BACK = "http://127.0.0.1:53111/callback";
const client = (over: object = {}) => ({ clientId: CLI, integration: INT, label: "Laptop <b>client</b>", redirectUri: BACK, createdAt: Date.now() - DAY, ...over });
const remote = (over: object = {}) => ({ on: false, url: MCP, clients: [] as object[], ...over });
const remoteState = (r: object | undefined, over: object = {}) => state({ listen: { port: 8790, publicName: "relay.example.net", proxies: [] }, ...(r !== undefined ? { remote: r } : {}), ...over });
const section = (r: object | undefined, over: object = {}) => mount(Remote, { state: remoteState(r, over) as never });

test("remote sign-in: nothing before the first turn on; it sits below the assistants", () => {
  fresh();
  assert.equal(section(undefined).tree(), null);
  fresh(remoteState(remote()));
  assert.equal(agents.get().unreadable, undefined, "the fixture is what the server may send");
  assert.equal(tab().of(Remote).length, 1);
});

test("remote off: says what turning it on opens, and asks for the login token", () => {
  fresh();
  const ui = section(remote());
  assert.match(ui.text(), /Remote assistants \(sign in\)/);
  assert.match(ui.text(), /Off/);
  assert.ok(ui.text().includes(MCP));
  assert.match(ui.text(), /only through your https proxy/);
  assert.match(ui.text(), /every request still needs your approval/);
  assert.deepEqual((ui.of(LoginConfirm)[0]!.props as any).change(), { kind: "remote_on" });
  assert.equal(ui.of(RemoteOff).length, 0);
  assert.equal(ui.of(ClientForm).length, 0, "clients are registered once it is on");
});

test("remote off without a public name: the way out instead of a token box", () => {
  fresh();
  const ui = section(remote({ url: undefined }), { listen: { port: 8790, proxies: [] } });
  assert.match(ui.text(), /Set a public name under Port and proxy first\./);
  assert.match(ui.text(), /https:\/\/<your public name>\/mcp/);
  assert.equal(ui.of(LoginConfirm).length, 0);
});

test("remote on: the address to copy and a turn-off; why it does not serve is said with the way out", () => {
  fresh();
  const on = section(remote({ on: true }));
  assert.deepEqual(on.of(CopyText).map((n) => (n.props as any).text), [MCP]);
  assert.equal(on.of(RemoteOff).length, 1);
  assert.equal(on.of(LoginConfirm).length, 0);
  assert.doesNotMatch(on.text(), /not serving/);
  const noName = section(remote({ on: true, url: undefined, why: "no_public_name" }));
  assert.match(noName.text(), /On, but not serving/);
  assert.match(noName.text(), /There is no public name\. Set one under Port and proxy\./);
  assert.match(section(remote({ on: true, why: "files" })).text(), /Relay cannot use agent-oauth\.json in its settings folder.*move it away, then turn remote sign-in off and on again/);
  assert.match(section(remote({ on: true }), { paused: "files" }).text(), /On, but not serving/);
});

test("turning remote sign-in off goes over the socket without a token", () => {
  fresh();
  const ui = mount(RemoteOff, {});
  byId(ui, "agents-remote-off")!.props.onClick(ev());
  assert.deepEqual(Object.keys(sent[0]).sort(), ["op", "t"]);
  assert.equal(sent[0].t, "agents.remote_off");
  assert.match(ui.text(), /ends every remote sign-in/i);
  assert.ok(!byId(ui, "agents-remote-off")!.props.disabled);
  receiveAgents({ t: "agents.result", ok: false, code: "write_failed", op: sent[0].op });
  assert.match(ui.text(), /could not write/);
});

test("Integrations off: only the turn-off that still applies", () => {
  fresh();
  const still = section(remote({ on: true, clients: [client()] }), { on: false });
  assert.equal(still.of(RemoteOff).length, 1);
  assert.match(still.text(), /Remote sign-in is still switched on\. When Integrations is on again, remote assistants have to sign in again\./);
  assert.doesNotMatch(still.text(), /serves again/);
  assert.equal(still.of(LoginConfirm).length + still.of(ClientForm).length + still.of(ClientRow).length + still.of(CopyText).length, 0);
  assert.equal(section(remote({ clients: [client()] }), { on: false }).tree(), null);
});

test("register: one live assistant, a name and the exact redirect address", () => {
  fresh();
  const other = integration({ id: "int_cccccccccccccccccccccc", label: "Second" });
  const gone = integration({ id: "int_ffffffffffffffffffffff", label: "Old", revokedAt: Date.now() });
  const p = { integrations: [integration(), other, gone] as never, onDone() {} };
  const options = all(mount(ClientForm, p).tree()).filter((n) => n.type === "option").map((n) => text(n));
  assert.deepEqual(options, ["Choose an assistant", "My assistant", "Second"]);
  const fill = (id: string, name: string, address: string) => changeOf(ClientForm, p, (ui) => {
    if (id !== "") type(ui, "agents-client-for", id);
    type(ui, "agents-client-label", name);
    type(ui, "agents-client-redirect", address);
  });
  assert.match(fill("", "Laptop", BACK), /Choose an assistant/);
  assert.match(fill(INT, " ", BACK), /name/i);
  for (const bad of ["http://example.net/cb", "https://example.net/*", "https://u:p@example.net/cb"]) assert.match(fill(INT, "Laptop", bad), /redirect address/i, bad);
  assert.deepEqual(fill(INT, " Laptop ", ` ${BACK} `), { kind: "client_add", integration: INT, rev: 3, label: "Laptop", redirectUri: BACK });
  // one assistant: it is the one
  assert.equal((changeOf(ClientForm, { ...p, integrations: [integration()] }, (ui) => { type(ui, "agents-client-label", "L"); type(ui, "agents-client-redirect", BACK); }) as any).integration, INT);
  assert.match(mount(ClientForm, { ...p, integrations: [gone] as never }).text(), /Add an assistant first/);
});

test("register: the answer's client ID and the address are shown to copy", () => {
  fresh();
  const got: unknown[] = [];
  const form = mount(ClientForm, { integrations: [integration()] as never, onDone: (a: unknown, label: string) => got.push([a, label]) });
  form.tree();
  type(form, "agents-client-label", "Laptop");
  (form.of(LoginConfirm)[0]!.props as any).onDone({ ok: true, integration: INT, clientId: CLI });
  assert.deepEqual(got, [[{ ok: true, integration: INT, clientId: CLI }, "Laptop"]]);
  const box = mount(Registered, { made: { clientId: CLI, label: "Laptop" }, url: MCP, onClose() {} });
  assert.deepEqual(box.of(CopyText).map((n) => (n.props as any).text), [CLI, MCP]);
});

test("the 'registered' box is there only while that client is listed and remote sign-in is on", () => {
  fresh();
  const props = { state: remoteState(remote({ on: true })) as never };
  const ui = mount(Remote, props);
  byId(ui, "agents-client-add")!.props.onClick(ev());
  (ui.of(ClientForm)[0]!.props as any).onDone({ ok: true, integration: INT, clientId: CLI }, "Laptop");
  const boxes = (r: object) => { props.state = remoteState(r) as never; return ui.of(Registered).length; };
  assert.equal(boxes(remote({ on: true, clients: [client()] })), 1);
  assert.equal(ui.of(ClientForm).length, 0, "the form is closed");
  assert.equal(boxes(remote({ on: true })), 0, "removed meanwhile");
  assert.equal(boxes(remote({ clients: [client()] })), 0, "switched off");
});

test("the registered clients are listed as text; removing asks first and needs no token", () => {
  fresh();
  const ui = section(remote({ on: true, clients: [client(), client({ clientId: "cli_ffffffffffffffffffffff" })] }));
  assert.equal(ui.of(ClientRow).length, 2);
  assert.match(ui.text(), /Registered clients \(2\)/);
  let removals = 0;
  const onRemove = () => { removals++; };
  const row = mount(ClientRow, { client: client() as never, assistant: integration() as never, onRemove });
  assert.match(row.text(), /Laptop <b>client<\/b>/, "a label is text, never markup");
  for (const words of [/My assistant/, /127\.0\.0\.1:53111\/callback/]) assert.match(row.text(), words);
  assert.deepEqual(row.of(CopyText).map((n) => (n.props as any).text), [CLI]);
  byId(row, "agents-client-remove")!.props.onClick(ev());
  assert.equal(removals, 0, "nothing before the confirm");
  byId(row, "agents-client-confirm")!.props.onClick(ev());
  assert.equal(removals, 1);
  assert.match(mount(ClientRow, { client: client() as never, assistant: undefined, onRemove }).text(), /a deleted assistant/);
  assert.match(mount(ClientRow, { client: client() as never, assistant: integration({ revokedAt: Date.now() }) as never, onRemove }).text(), /revoked/i);
});

// --- review w114e39fb-f14-rev1 [w114e39fb-f15] --------------------------------------------------------
// the server keeps the client listed, good for nothing, until the removal is saved (b12) [w114e39fb-f16]
test("a removal that could not be saved is said, can be tried again, and is over once the client is gone", () => {
  fresh();
  const props = { state: remoteState(remote({ on: true, clients: [client()] })) as never };
  const ui = mount(Remote, props);
  (ui.of(ClientRow)[0]!.props as any).onRemove();
  assert.deepEqual([sent[0].t, sent[0].client], ["agents.client_remove", CLI]);
  assert.match(ui.text(), /Waiting for Relay's answer/);
  receiveAgents({ t: "agents.result", ok: false, code: "write_failed", op: sent[0].op });
  assert.match(ui.text(), /Laptop <b>client<\/b>: the removal could not be saved yet, so the client stays listed\. It can no longer sign in, and Relay tries again to save it\./);
  byId(ui, "agents-client-retry")!.props.onClick(ev());
  assert.deepEqual([sent[1].t, sent[1].client], ["agents.client_remove", CLI]);
  assert.notEqual(sent[1].op, sent[0].op);
  receiveAgents({ t: "agents.result", ok: false, code: "write_failed", op: sent[1].op });
  // saved by Relay's own retry: the client leaves the list, and nothing is left to warn about
  props.state = remoteState(remote({ on: true })) as never;
  assert.doesNotMatch(ui.text(), /could not be saved|restart/);
  assert.equal(byId(ui, "agents-client-retry"), undefined);
  assert.match(ui.text(), /Done\./);
});

test("while paused a failed removal does not claim that the client cannot sign in", () => {
  fresh();
  const ui = section(remote({ on: true, clients: [client()] }), { paused: "port_in_use" });
  (ui.of(ClientRow)[0]!.props as any).onRemove();
  receiveAgents({ t: "agents.result", ok: false, code: "write_failed", op: sent[0].op });
  assert.match(ui.text(), /the removal could not be saved yet/);
  assert.doesNotMatch(ui.text(), /can no longer sign in, and Relay/);
});

test("a client says how many sign-ins it has and when the last was given; with none it says nothing", () => {
  const row = (over: object) => mount(ClientRow, { client: client(over) as never, assistant: integration() as never, onRemove() {} }).text();
  const at = Date.parse("2026-12-31T10:00:00Z");
  assert.match(row({ signIns: 2, lastSignInAt: at }), /Sign-ins: 2 · last one .*2026/);
  assert.match(row({ signIns: 1, lastSignInAt: at }), /Sign-ins: 1 · last one/);
  for (const none of [{}, { signIns: 0 }]) assert.doesNotMatch(row(none), /Sign-in|sign-in|never/);
  fresh(remoteState(remote({ on: true, clients: [client({ signIns: 2, lastSignInAt: at })] })));
  assert.equal(agents.get().unreadable, undefined, "the parser takes the new fields");
});

test("an unreadable sign-in file while remote sign-in is off is said, with the way out", () => {
  fresh(remoteState(remote({ why: "files" })));
  assert.equal(agents.get().unreadable, undefined, "why is allowed while off");
  const ui = section(remote({ why: "files" }));
  assert.match(ui.text(), /Off: Relay cannot use agent-oauth\.json.*move it away, then turn remote sign-in on: it starts with no clients/);
  assert.doesNotMatch(ui.text(), /off and on again|None yet|Registered clients \(0\)/);
  assert.match(ui.text(), /The registered clients cannot be read\./);
  assert.equal(ui.of(LoginConfirm).length, 1, "it works as soon as the file is moved away");
});

test("the new audit rows are said in words, with whom they concern", () => {
  const say = (event: string, fields: object) => auditText({ at: 1, event, correlationId: "c-1", fields: fields as never });
  assert.equal(say("remote_changed", { action: "sign_in", state: "granted", integration: INT, via: "browser" }), `Remote sign-in allowed · integration ${INT}`);
  assert.equal(say("remote_changed", { action: "sign_in", state: "ended", reason: "replayed", via: "mcp" }), "Remote sign-in ended: a sign-in code or key was used again");
  assert.equal(say("auth_denied", { integration: INT, action: "consent", reason: "invalid", via: "browser", peer: "proxy" }), `Wrong login token on the sign-in page · integration ${INT}`);
  assert.equal(say("auth_denied", { action: "mcp", reason: "invalid", via: "mcp", peer: "proxy" }), "Refused token at the remote address");
  // every other row as before
  assert.equal(say("remote_changed", { action: "remoteSwitch", state: "on" }), "remote changed · action remoteSwitch · state on");
  assert.equal(say("remote_changed", { action: "sign_in", state: "ended" }), "remote changed · action sign_in · state ended");
  assert.equal(say("auth_denied", { reason: "invalid" }), "auth denied · reason invalid");
});

test("an unreadable sign-in file is not an empty list; registering is offered only while it serves", () => {
  fresh();
  const bad = section(remote({ on: true, why: "files" }));
  assert.match(bad.text(), /The registered clients cannot be read\./);
  assert.doesNotMatch(bad.text(), /None yet|Registered clients \(0\)/);
  for (const ui of [bad, section(remote({ on: true, url: undefined, why: "no_public_name" })), section(remote({ on: true }), { paused: "login_changed" })]) {
    assert.equal(byId(ui, "agents-client-add"), undefined);
  }
  const good = section(remote({ on: true }));
  assert.match(good.text(), /None yet\./);
  assert.ok(byId(good, "agents-client-add"));
});

test("turning Integrations off and another public name say what they do to remote sign-ins", () => {
  const off = /Remote assistants have to sign in again\./;
  const name = /Another public name ends every remote sign-in and changes the address\./;
  for (const on of [true, false]) {
    fresh(remoteState(remote({ on })));
    assert.equal((tab().of(TurnOff)[0]!.props as any).remoteOn, on);
    assert.equal((tab().of(ListenForm)[0]!.props as any).remoteOn, on);
    assert.equal(off.test(mount(TurnOff, { remoteOn: on }).text()), on);
    assert.equal(name.test(mount(ListenForm, { listen: { port: 8790, proxies: [] }, proxy: { address: "127.0.0.1", usable: false, why: "loopback" }, remoteOn: on, onDone() {} } as never).text()), on);
  }
});

test("a redirect address with letters that look like others is refused", () => {
  fresh();
  const p = { integrations: [integration()] as never, onDone() {} };
  for (const bad of ["https://ex\u0430mple.net/cb", "https://example.net/\u05d0"]) {
    assert.match(changeOf(ClientForm, p, (ui) => { type(ui, "agents-client-label", "L"); type(ui, "agents-client-redirect", bad); }), /Use only plain letters: write such a name in its xn-- form/);
  }
});

test("the 'registered' box takes the focus, as a new token does", () => {
  let focused = 0;
  const box = mount(Registered, { made: { clientId: CLI, label: "Laptop" }, url: MCP, onClose() {} }, () => ({ focus: () => { focused++; } }));
  const root = box.tree() as { props: Record<string, unknown> };
  assert.equal(focused, 1);
  assert.deepEqual([root.props.role, root.props["aria-label"], root.props.tabIndex], ["group", "Client registered", -1]);
});

test("copying says whether it worked", async () => {
  const written: string[] = [];
  let allow = true;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (t: string) => { if (!allow) throw new Error("no"); written.push(t); } } } });
  const ui = mount(CopyText, { text: CLI, name: "the client ID" });
  ui.button("Copy")!.props.onClick(ev());
  await settle();
  assert.deepEqual(written, [CLI]);
  assert.match(ui.text(), /Copied\./);
  allow = false;
  ui.button("Copy")!.props.onClick(ev());
  await settle();
  assert.match(ui.text(), /select it and copy it/);
});

test("a missing public name is said in words", async () => {
  fresh();
  replies = [{ status: 409, body: { ok: false, reason: "no_public_name" } }];
  assert.deepEqual(await sendChange(LOGIN, { kind: "remote_on" }), { ok: false, text: "Set a public name under Port and proxy first." });
});
