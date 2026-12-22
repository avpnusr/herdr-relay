// End to end: the real app (src/server/main.ts), a real chromium and a THROWAWAY herdr session (webui-test-<run id>-<id>).
// The app lists only this run's sessions (its own herdr config dir, see the harness).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { BrowserContext } from "playwright-core";
import { PREFIX,
  anonymousState, cleanEnv, cspViolations, login, openPage, openPane, pgrep, rawClient, screenText, sleep, startHarness, takeControl, termChildren, typeIn,
  waitMode, waitScreen, waitUntil, type E2EPage, type Harness, unfoldStopped,
} from "./harness.ts";

let h: Harness;
const contexts: BrowserContext[] = [];
before(async () => { h = await startHarness(); });
after(async () => { await h?.stop(); });
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

const open = async (loggedIn = true): Promise<E2EPage> => { const p = await openPage(h, loggedIn); contexts.push(p.context); return p; };

// parallel e2e files must share nothing: herdr's sessions live under XDG_CONFIG_HOME, and the app counts every session it can see (MAX_RUNNING, teamAgentCap)
test("the harness sees no session but its own run's (parallel files share nothing)", () => {
  const foreign = Object.entries(h.sessionList()).filter(([n, s]) => !n.startsWith(PREFIX) && s.running).map(([n]) => n);
  assert.deepEqual(foreign, []);
});

test("login, see the throwaway session, open its room and its tree", async () => {
  const { page } = await open(false);
  await login(h, page);
  // the workspace screen: the sidebar lists every session (the user's real ones too; the guard in openPage blocks streams on them)
  const row = page.locator(`[data-testid="session-row"][data-session="${h.session.name}"]`);
  await row.waitFor({ timeout: 20_000 });
  assert.equal(await row.getAttribute("data-state"), "running");
  await row.click();
  // the home of a session is its room [lc63 T6]: the row links to the session root, the router redirects it to the room
  await waitUntil("the room route", async () => decodeURIComponent(await page.evaluate(() => location.hash)).startsWith(`#/s/${h.session.name}/room`), 15_000);
  await page.getByTestId("room-page").waitFor({ timeout: 20_000 });
  // the terminals are one entry away
  await page.getByTestId("nav-terminals").waitFor({ timeout: 20_000 });
  await page.getByTestId("nav-terminals").click();
  await page.locator(`[data-testid="tab"][data-tab="${h.session.tab}"]`).waitFor();
  await page.locator(`.main [data-testid="cell"][data-pane="${h.session.pane}"]`).waitFor();
  assert.ok(decodeURIComponent(await page.evaluate(() => location.hash)).startsWith(`#/s/${h.session.name}/t/`), "the terminals show its tab");
});

test("open a shell pane read-only and see its prompt", async () => {
  const { page, problems } = await open();
  await openPane(h, page);
  await waitMode(page, "observe");
  // [lc67] the bottom status bar (with its "read-only" text) is gone: the pane's header shows the mode (a "Take control" button means: we watch, we do not type)
  await page.locator(".main [data-pane]").first().getByRole("button", { name: "Take control" }).waitFor();
  await waitScreen(page, /\$/);
  assert.deepEqual(await cspViolations(page), [], "xterm must run under the app's CSP");
  assert.deepEqual(problems, { console: [], pageErrors: [], csp: [] });
});

test("typing in observe mode sends nothing", async () => {
  const { page } = await open();
  await openPane(h, page);
  await waitScreen(page, /\$/);
  const before = h.session.read();
  await page.locator(".main .term-wrap").first().click();
  await page.keyboard.type("echo SHOULD-NOT-RUN");
  await page.keyboard.press("Enter");
  await sleep(1500);
  const after = h.session.read();
  assert.ok(!after.includes("SHOULD-NOT-RUN"), `the pane received input in observe mode:\n${after}`);
  assert.equal(after.trimEnd(), before.trimEnd(), "the pane changed");
  assert.ok(!(await screenText(page)).includes("SHOULD-NOT-RUN"));
});

test("take control, type 'echo e2e-$((6*7))', see e2e-42", async () => {
  const { page } = await open();
  await openPane(h, page);
  await takeControl(page);
  await typeIn(page, "echo e2e-$((6*7))");
  await waitScreen(page, /^e2e-42\s*$/m);
  await waitUntil("e2e-42 in the real pane", () => /^e2e-42\s*$/m.test(h.session.read()));
  await page.getByTestId("release").click(); // (the sidebar also has a session named "release-bot": a role+name query would match its menu)
  await waitMode(page, "observe");
});

test("a second browser gets busy and can take over, the first is demoted", async () => {
  const a = await open();
  const b = await open();
  // fill mode OFF: the fill lease would hold the pane without a notice, this test is about the manual lease
  await openPane(h, a.page, { fill: "off" });
  await openPane(h, b.page, { fill: "off" });
  await takeControl(a.page);

  await b.page.getByRole("button", { name: "Take control" }).click();
  await b.page.getByText("Another browser controls this pane.").waitFor({ timeout: 15_000 });
  await waitMode(b.page, "observe");

  await b.page.getByRole("button", { name: "Take over" }).click();
  await waitMode(b.page, "control");
  await b.page.locator(".main .pill-text", { hasText: "Controlling" }).first().waitFor({ timeout: 15_000 });
  await waitMode(a.page, "observe");
  await a.page.getByText("Control ended").waitFor();

  await typeIn(b.page, "echo e2e-$((7*7))");
  await waitUntil("e2e-49 in the real pane", () => /^e2e-49\s*$/m.test(h.session.read()));

  // the demoted browser cannot type any more
  await a.page.locator(".main .term-wrap").first().click();
  await a.page.keyboard.type("echo A-MUST-NOT-RUN");
  await a.page.keyboard.press("Enter");
  await sleep(1500);
  assert.ok(!h.session.read().includes("A-MUST-NOT-RUN"), "a demoted browser's input reached the pane");
});

test("stop session requires the typed name and the session shows stopped", async () => {
  const victim = await h.newSession();
  const { page } = await open();
  await h.openWorkspace(page); // the explicit terminals route of the harness's own session (the sidebar lists all)
  const row = page.locator(`[data-testid="session-row"][data-session="${victim.name}"]`);
  await page.locator(`[data-testid="session-row"][data-session="${victim.name}"][data-state="running"]`).waitFor({ timeout: 20_000 }); // the list polls every ~5 s
  await page.getByRole("button", { name: `Menu of ${victim.name}` }).click();
  await page.getByTestId("session-stop").click();

  const dialog = page.getByRole("dialog"); // the generic ConfirmDialog (stop and delete share it)
  const confirm = dialog.getByRole("button", { name: "Stop session" });
  await dialog.waitFor();
  assert.equal(await confirm.isDisabled(), true, "stop must be disabled before the name is typed");
  await dialog.getByLabel("Session name").fill("not-the-name");
  assert.equal(await confirm.isDisabled(), true, "stop must stay disabled for a wrong name");
  assert.equal(victim.running(), true);
  await dialog.getByLabel("Session name").fill(victim.name);
  assert.equal(await confirm.isDisabled(), false);
  await confirm.click();

  await unfoldStopped(page); // [lc76-2b]
  await page.locator(`[data-testid="session-row"][data-session="${victim.name}"][data-state="stopped"]`).waitFor({ timeout: 20_000 });
  // a stopped row has a menu now: Start and Delete, never Stop
  await page.getByRole("button", { name: `Menu of ${victim.name}` }).click();
  await page.getByTestId("session-start").waitFor();
  await page.getByTestId("session-delete").waitFor();
  assert.equal(await page.getByTestId("session-stop").count(), 0, "a stopped session offers no Stop");
  void row;
  await waitUntil("herdr to report the session stopped", () => !victim.running());
});

test("logout-all closes the terminal and no child herdr process remains", async () => {
  const a = await open();
  const b = await open();
  await openPane(h, a.page);
  await openPane(h, b.page);
  await waitUntil("two observe children of the app", () => termChildren(h.session.name).length >= 2);

  // [lc67] the logout buttons live in the sidebar's account menu now
  await a.page.getByTestId("side-account").click();
  await a.page.getByTestId("side-logout-all").click();

  await a.page.getByLabel("Token").waitFor({ timeout: 15_000 }); // back at the login form
  await b.page.getByLabel("Token").waitFor({ timeout: 30_000 }); // the other browser lost its login too
  await waitUntil("no `terminal session` child of the app", () => termChildren(h.session.name).length === 0, 15_000);
  assert.deepEqual(pgrep(`--session ${h.session.name} terminal session`), []);
  const r = await fetch(`${h.url}/api/me`, { headers: { Cookie: (await h.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join("; ") } });
  assert.equal(r.status, 401, "the old cookie must be dead");
  h.invalidateState(); // later tests log in again
});

test("a pane printing 50 MB with a stalled client does not freeze the pane", async () => {
  const stalled = await rawClient(h);
  const healthy = await rawClient(h);
  try {
    for (const c of [stalled, healthy]) c.send({ t: "tree.sub", session: h.session.name });
    await waitUntil("a tree with an instance", () => stalled.msgs.some((m) => m.t === "tree"));
    const tree = stalled.msgs.find((m) => m.t === "tree") as unknown as { tree: { instance: string } };
    const open = (c: typeof stalled, sid: number) => c.send({ t: "term.open", sid, session: h.session.name, pane: h.session.pane, instance: tree.tree.instance });
    open(stalled, 1);
    open(healthy, 1);
    for (const c of [stalled, healthy]) await waitUntil("first frame", () => c.msgs.some((m) => m.t === "term.frame"));

    stalled.stall(); // a phone that stopped reading
    const healthyBefore = healthy.msgs.filter((m) => m.t === "term.frame").length;
    h.session.run("yes | head -c 50000000; echo BP-DONE-$((6*7))");
    // Stall for a BOUNDED window, not for as long as the print lasts: the app drops a connection whose
    // ping stays unanswered for 30-60 s (dead peer, pingMs) and a paused socket cannot pong. The print
    // takes 10 s on a quiet machine but 90 s under load, which closed the stalled socket (1006).
    await sleep(15_000);

    // the pane did not stall, the other browser kept receiving, the app is alive and bounded
    const healthyAfter = healthy.msgs.filter((m) => m.t === "term.frame").length;
    assert.ok(healthyAfter > healthyBefore, "the healthy client received no frames while the other one was stalled");
    const rss = Number(spawnSync("ps", ["-o", "rss=", "-p", String(h.serverPid)], { encoding: "utf8" }).stdout.trim()) / 1024;
    assert.ok(rss > 0 && rss < 600, `app RSS ${rss} MB is not bounded`);
    assert.equal(stalled.ws.readyState, stalled.ws.OPEN, "a slow terminal must not close the whole connection");

    stalled.resume();
    await waitUntil("the pane to finish printing 50 MB", () => /^BP-DONE-42\s*$/m.test(h.session.read()), 120_000);
    await sleep(2000);
    assert.equal(stalled.ws.readyState, stalled.ws.OPEN);
    // the stalled stream either resynced or is still flowing; the connection answers a fresh request
    const n = stalled.msgs.length;
    stalled.send({ t: "tree.sub", session: h.session.name });
    await waitUntil("the stalled connection to answer again", () => stalled.msgs.length > n);
    assert.equal((await fetch(`${h.url}/api/me`)).status, 401); // the app still serves (no cookie: 401 is the healthy answer)
  } finally {
    stalled.close();
    healthy.close();
  }
});

test("an idle session does not flood the browser with identical tree messages", async () => {
  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: h.session.name });
    await waitUntil("the first tree", () => c.msgs.some((m) => m.t === "tree"));
    await sleep(8000);
    const trees = c.msgs.filter((m) => m.t === "tree").map((m) => JSON.stringify(m));
    assert.ok(trees.length <= 5, `${trees.length} tree messages in 8 s for an idle session (${new Set(trees).size} distinct)`);
  } finally {
    c.close();
  }
});

// Architect finding I3: headless, the hub cannot know the pty width (herdr exposes rows only) and estimates it from the layout rect.
// A pty wider than the estimate must still be shown whole in observe, i.e. observe has to ask for a generous width.
test("observe shows a 150-character line uncropped on a wide pty (I3)", async () => {
  const v = await h.newSession();
  // widen the pty to 200x40 the way a browser controller would; headless it stays at that size after the controller leaves
  const ctl = spawn(h.bin, ["--session", v.name, "terminal", "session", "control", v.pane, "--cols", "200", "--rows", "40"], { env: cleanEnv(), stdio: ["pipe", "ignore", "ignore"] });
  await sleep(1500);
  ctl.stdin!.write(JSON.stringify({ type: "terminal.release" }) + "\n");
  await new Promise<void>((r) => { ctl.once("close", () => r()); setTimeout(() => { ctl.kill("SIGKILL"); r(); }, 3000); });
  v.run("echo SZ $(stty size)");
  await waitUntil("the pty to be 200 columns wide", () => /^SZ 40 200\s*$/m.test(v.read()));
  v.run("printf 'S%0148dE\\n' 0"); // S + 148 zeros + E = 150 characters
  await waitUntil("the 150-character line on the real pane", () => /S0{148}E/.test(v.read()));

  const c = await rawClient(h);
  try {
    c.send({ t: "tree.sub", session: v.name });
    await waitUntil("a tree with an instance", () => c.msgs.some((m) => m.t === "tree" && (m as { tree?: { instance?: string } }).tree?.instance));
    const tree = c.msgs.find((m) => m.t === "tree" && (m as { tree?: { instance?: string } }).tree?.instance) as unknown as { tree: { instance: string } };
    c.send({ t: "term.open", sid: 1, session: v.name, pane: v.pane, instance: tree.tree.instance });
    await waitUntil("the first observe frame", () => c.msgs.some((m) => m.t === "term.frame"));
    await sleep(500);
    const frames = c.msgs.filter((m) => m.t === "term.frame") as unknown as { width: number; bytes: string }[];
    const text = frames.map((f) => Buffer.from(f.bytes, "base64").toString("utf8")).join("")
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "");
    assert.ok(/S0{148}E/.test(text), `the observe frame cropped the 150-character line (frame width ${frames[0].width}); line seen: ${(/S0+/.exec(text) ?? [""])[0].length} chars`);
  } finally {
    c.close();
  }
});

// Deployment shape of the user's setup: the app listens on a non-loopback address, TLS ends at a reverse proxy on another host name.
test("behind a TLS reverse proxy on another host name: login, tree, read-only terminal; wrong Host is 421, wrong Origin is 403", async () => {
  const px = await h.startProxied();
  h.session.run("echo PROXY-$((6*7))");
  await waitUntil("the marker on the real pane", () => /^PROXY-42\s*$/m.test(h.session.read()));
  const context = await px.newContext({ storageState: anonymousState(px.url) }); // an anonymous state: the context logs in through the UI below
  contexts.push(context);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));

  // login through the proxy: the Secure __Host- cookie is accepted over https
  await page.goto(px.url);
  await page.getByLabel("Token").fill(px.token);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByTestId("session-row").first().waitFor();
  const cookie = (await context.cookies()).find((c) => c.name === "__Host-hw_session");
  assert.ok(cookie, "the __Host-hw_session cookie was not stored");
  assert.equal(cookie.secure, true);
  assert.equal(cookie.httpOnly, true);

  // session list and tree arrive over the proxied WebSocket
  const row = page.locator(`[data-testid="session-row"][data-session="${h.session.name}"]`);
  await row.waitFor({ timeout: 20_000 });
  assert.equal(await row.getAttribute("data-state"), "running");
  await row.click();
  // the session's home is its room [lc63 T6]; the terminals are one click away
  await waitUntil("the room route", async () => decodeURIComponent(await page.evaluate(() => location.hash)).startsWith(`#/s/${h.session.name}/room`), 15_000);
  await page.getByTestId("room-page").waitFor({ timeout: 20_000 });
  await page.getByTestId("nav-terminals").click();
  await page.locator(`[data-testid="tab"][data-tab="${h.session.tab}"]`).waitFor({ timeout: 20_000 });

  // read-only terminal shows the marker (fill off: with the fill mode on the single view takes the lease and resizes the real pane)
  await openPane(h, page, { base: px.url, fill: "off" });
  await waitMode(page, "observe");
  await waitScreen(page, /^PROXY-42\s*$/m);
  assert.deepEqual(problems, []);

  // the app itself, reached directly: a Host it does not know is refused (DNS rebinding), a foreign Origin is refused (CSRF)
  const host = new URL(px.url).host;
  const body = JSON.stringify({ token: "not-the-token" });
  assert.equal((await px.direct({ path: "/api/me", host: "evil.test" })).status, 421);
  assert.equal((await px.direct({ path: "/api/me", host })).status, 401, "control: the configured proxy host is accepted");
  assert.equal((await px.direct({ method: "POST", path: "/api/login", host, origin: "https://evil.test", body })).status, 403);
  assert.equal((await px.direct({ method: "POST", path: "/api/login", host, body })).status, 403, "no Origin at all");
  assert.equal((await px.direct({ method: "POST", path: "/api/login", host, origin: px.url, body })).status, 401, "control: the proxy's own origin reaches the token check");
});
