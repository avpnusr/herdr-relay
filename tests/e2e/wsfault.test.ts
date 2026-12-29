// Self-test for tests/e2e/wsfault.ts against a tiny loopback HTTP/WebSocket page (no app, no herdr, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { WebSocketServer } from "ws";
import { cleanEnv, PREFIX, waitUntil } from "./harness.ts";
import { installWsFault } from "./wsfault.ts";

const PAGE = `<!doctype html><meta charset="utf-8"><script>
window.__got = []; window.__closed = 0; window.__connects = 0;
window.__connect = function () {
  const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws");
  window.__ws = ws; window.__connects++;
  ws.onopen = function () { ws.send(JSON.stringify({ t: "hello" })); };
  ws.onmessage = function (e) { try { window.__got.push(JSON.parse(e.data)); } catch (_) {} };
  ws.onclose = function () { window.__closed++; };
};
</script>`;

test("wsfault: records page messages, guards term.open, drops/holds frame types and handles down/up/kick", async () => {
  const wss = new WebSocketServer({ noServer: true });
  const serverMsgs: Record<string, unknown>[] = [];
  const http = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(PAGE);
  });
  http.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (buf) => {
        let m: Record<string, unknown> | undefined;
        try { m = JSON.parse(String(buf)) as Record<string, unknown>; } catch { return; }
        serverMsgs.push(m);
        if (m.t === "hello") {
          ws.send(JSON.stringify({ t: "keep", n: 1 }));
          ws.send(JSON.stringify({ t: "diag", n: 1 }));
          ws.send(JSON.stringify({ t: "tree", n: 1 }));
        } else if (m.t === "more") {
          ws.send(JSON.stringify({ t: "tree", n: 2 }));
          ws.send(JSON.stringify({ t: "keep", n: 2 }));
        }
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const port = (http.address() as AddressInfo).port;
  const tempRoot = mkdtempSync(join(tmpdir(), "hw-wsfault-"));
  const home = join(tempRoot, "home");
  const cfg = join(tempRoot, "config");
  mkdirSync(home, { recursive: true });
  mkdirSync(cfg, { recursive: true });
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(userInfo().homedir, ".cache", "ms-playwright");
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers; // Playwright resolves the executable in this process (not in launch's env)
  const env = cleanEnv({
    HOME: home, XDG_CONFIG_HOME: cfg, PI_CODING_AGENT_DIR: join(tempRoot, "pi-agent"),
    PLAYWRIGHT_BROWSERS_PATH: browsers,
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ env });
    const page = await browser.newPage();
    const fault = await installWsFault(page); // before the first navigation
    fault.drop("diag");
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.evaluate(() => (window as unknown as { __connect(): void }).__connect());
    const got = () => page.evaluate(() => (window as unknown as { __got: Record<string, unknown>[] }).__got);
    const closed = () => page.evaluate(() => (window as unknown as { __closed: number }).__closed);
    const has = async (t: string, n: number) => (await got()).some((m) => m.t === t && m.n === n);

    await waitUntil("keep1 and tree1 to arrive", async () => (await has("keep", 1)) && (await has("tree", 1)));
    assert.equal(await has("diag", 1), false, "a dropped server frame type never reaches the page");
    assert.ok(fault.received.some((m) => m.t === "keep" && m.n === 1));
    assert.ok(fault.sent.some((m) => m.t === "hello"), "page messages are recorded");

    fault.allow("diag");
    fault.hold("tree");
    await page.evaluate(() => (window as unknown as { __ws: WebSocket }).__ws.send(JSON.stringify({ t: "more" })));
    await waitUntil("keep2 to arrive while tree2 is held", async () => await has("keep", 2));
    assert.equal(await has("tree", 2), false, "held frame type is not delivered");
    assert.equal(fault.heldCount(), 1);
    fault.release();
    await waitUntil("held tree2 to be delivered on release", async () => await has("tree", 2));
    assert.equal(fault.heldCount(), 0);

    fault.hold();
    await page.evaluate(() => (window as unknown as { __ws: WebSocket }).__ws.send(JSON.stringify({ t: "more" })));
    await waitUntil("all server frames to be held", () => fault.heldCount() >= 2);
    const beforeDiscard = (await got()).length;
    fault.discard();
    assert.equal(fault.heldCount(), 0);
    assert.equal((await got()).length, beforeDiscard, "discarded frames are not delivered");
    fault.allow();

    const throwaway = `${PREFIX}probe`;
    await page.evaluate((okSession) => {
      const ws = (window as unknown as { __ws: WebSocket }).__ws;
      ws.send(JSON.stringify({ t: "term.open", sid: 1, session: "shop", pane: "w1:p1", instance: "x" }));
      ws.send(JSON.stringify({ t: "term.open", sid: 2, session: okSession, pane: "w1:p1", instance: "x" }));
      ws.send(JSON.stringify({ t: "session.start", name: "shop" }));
    }, throwaway);
    await waitUntil("the page messages to be recorded", () => fault.sent.some((m) => m.t === "session.start"));
    assert.ok(fault.blocked.includes("shop"), "term.open for a non-throwaway session is blocked and recorded");
    await waitUntil("the allowed throwaway term.open to reach the server", () => serverMsgs.some((m) => m.t === "term.open" && m.session === throwaway));
    assert.equal(serverMsgs.some((m) => m.t === "term.open" && m.session === "shop"), false, "the real-session term.open was never forwarded");
    assert.ok(fault.sent.some((m) => m.t === "term.open" && m.session === "shop"), "blocked messages remain in sent");
    assert.ok(fault.sent.some((m) => m.t === "session.start" && m.name === "shop"));

    await fault.down();
    assert.equal(fault.isDown(), true);
    await waitUntil("the page to see the socket close", async () => (await closed()) >= 1);
    await page.evaluate(() => (window as unknown as { __connect(): void }).__connect());
    await waitUntil("a connection attempt while down to be closed", async () => (await closed()) >= 2);
    fault.up();
    assert.equal(fault.isDown(), false);
    await page.evaluate(() => (window as unknown as { __connect(): void }).__connect());
    await waitUntil("a fresh connection to work after up()", async () => (await got()).filter((m) => m.t === "keep" && m.n === 1).length >= 2);

    await fault.kick();
    await waitUntil("kick() to close the live socket", async () => (await closed()) >= 3);
    assert.equal(fault.isDown(), false, "kick does not stay down");
    await page.evaluate(() => (window as unknown as { __connect(): void }).__connect());
    await waitUntil("the page to reconnect after kick", async () => (await got()).filter((m) => m.t === "keep" && m.n === 1).length >= 3);
  } finally {
    if (browser !== undefined) await browser.close().catch(() => {});
    for (const c of wss.clients) c.terminate();
    wss.close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
