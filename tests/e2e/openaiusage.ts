// The faked usage frames of the lc68 e2e (the OpenAI meter and the OpenAI/Radius marks): the server's `usage` frames are rewritten on their way to the page (the mechanism of
// tests/e2e/usagemeters.test.ts), so no real usage file is read or written, no network is used and the owner's data is never touched.
// A page route replaces the harness's context route, so the guard rule (a term.open for a session that is not this run's throwaway is dropped) is repeated here.
import type { BrowserContext, Page } from "playwright-core";
import { PREFIX, noFill, openPage, tabUrl, type E2EPage, type Harness } from "./harness.ts";

const THROWAWAY = new RegExp(`^${PREFIX}[A-Za-z0-9]+$`);

/** The contexts of the open pages: the test file closes them after every test. */
export const contexts: BrowserContext[] = [];

/** Claude 42 % of the 5 h window, Ollama 97 % of the session (crit), Radius 30 % of the allowance; the units are the shared ones (Claude in seconds, the rest in ms). */
export function readings(): Record<string, unknown> {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  return {
    claude: { state: "ok", updatedAt: nowSec, windows: { "5h": { utilization: 0.42, resetsAt: nowSec + 7200 }, "7d": { utilization: 0.1, resetsAt: nowSec + 5 * 86400 } } },
    ollama: { state: "ok", plan: "legacy", checkedAt: now, purchasedUsd: 0, session: { remainingPercent: 3, resetsAt: new Date(now + 3 * 3600_000).toISOString() }, weekly: { remainingPercent: 80, resetsAt: new Date(now + 4 * 86400_000).toISOString() } },
    radius: { state: "ok", checkedAt: now, periodEnd: now + 10 * 86400_000, allowance: 100, used: 30, overflow: false, available: 70 },
    radiusPoll: { state: "ok" }, // without it the Radius chip is hidden
  };
}

/** The OpenAI reading: 40 % of the 5 h window and 12 % of the week, plan "plus". `over` replaces the fields (a stale reading, a limit that is reached). */
export function openAi(over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Date.now();
  return {
    state: "ok", checkedAt: now, plan: "plus",
    windows: [{ seconds: 18_000, usedPercent: 40, resetsAt: now + 2 * 3600_000 }, { seconds: 604_800, usedPercent: 12, resetsAt: now + 4 * 86_400_000 }],
    ...over,
  };
}

/** The OpenAI keys of the frame: the reading and the poll state. */
export const withOpenAi = (over: Record<string, unknown> = {}, poll: Record<string, unknown> = { state: "ok" }): Record<string, unknown> => ({ openai: openAi(over), openaiPoll: poll });

/** Rewrites the `usage` frames on their way to the page: the three old readings plus `extra` (the OpenAI keys; empty = a frame WITHOUT them, the regression case). */
export async function fakeUsage(page: Page, extra: Record<string, unknown> = {}): Promise<void> {
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      try {
        const o = JSON.parse(String(m)) as { t?: string; session?: string };
        if (o.t === "term.open" && !THROWAWAY.test(String(o.session))) return; // the guard rule (this route replaces the context route)
      } catch { /* not JSON: forward, the server rejects it */ }
      server.send(m);
    });
    server.onMessage((m) => {
      try {
        const o = JSON.parse(String(m)) as { t?: string; usage?: Record<string, unknown> };
        if (o.t === "usage" && o.usage !== undefined) { ws.send(JSON.stringify({ ...o, usage: { ...o.usage, ...readings(), ...extra } })); return; }
      } catch { /* not what we expected: forward as it came */ }
      ws.send(m);
    });
    ws.onClose((code, reason) => { void server.close({ code, reason }); });
    server.onClose((code, reason) => { void ws.close({ code, reason }); });
  });
}

/** Opens the app (the terminals route: the top bar with the rings is there) with the faked frames. `onPage` runs before the first navigation (the request watcher of the phone case). */
export async function open(h: Harness, opts: { size?: { width: number; height: number }; extra?: Record<string, unknown>; onPage?: (page: Page) => void } = {}): Promise<E2EPage> {
  const p = await openPage(h, true, opts.size ?? { width: 1280, height: 800 });
  contexts.push(p.context);
  p.page.setDefaultTimeout(15_000);
  await fakeUsage(p.page, opts.extra);
  opts.onPage?.(p.page);
  await p.page.goto(noFill(tabUrl(h, h.session, h.session.tab)));
  await p.page.getByTestId("top-bar").waitFor({ timeout: 20_000 }); // [lc67] the rings live in the top bar
  await p.page.getByTestId("usage-radius").waitFor({ state: "attached", timeout: 20_000 }); // the faked readings arrived
  return p;
}

/** The Usage & budget page (#/usage): the meters live here now [lc67 C2-T1b]. */
export async function gotoUsage(page: Page): Promise<void> {
  await page.evaluate(() => { location.hash = "#/usage"; });
  await page.getByTestId("usage-page").waitFor({ state: "visible", timeout: 20_000 });
}

/** The usage rings of the top bar, in DOM order (the meter order). */
export const ringOrder = (page: Page): Promise<(string | null)[]> =>
  page.evaluate(() => Array.from(document.querySelectorAll(".rings > .ring-w")).map((el) => el.getAttribute("data-testid")));
