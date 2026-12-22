// The shared fixture of the drawer e2e [lc74 T4a/T4b]: OUR browser (the harness' browser hides the scrollbars in headless and the scroll owners would prove nothing),
// the pages, the planted agents with their conversations and the small helpers of the drawer (open, tab, wheel, scroll).
// The two files use it: drawer.test.ts (the scroll owners) and drawer-behaviour.test.ts (the behaviour of the drawer).
// The conversations are the real JSONL of a pi session file (tests/e2e/convlines.ts): every message carries a unique marker, so a test can look for one and prove that none is lost or doubled.
import { appendFileSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { cleanEnv, guardStreams, sleep, startHarness, trackWs, waitUntil, type Harness, type Problems, type Throwaway, type WsLog } from "./harness.ts";
import { createPiFixture, type PiFixture, type PiPane } from "./pifixture.ts";
import { card, contexts, openRoom } from "./roomteamfixture.ts";
import { openTab } from "./drawertabs.ts";
import { asstLine, recvMarker, toolCallLine, userLine } from "./convlines.ts";

/** A viewport of the acceptance run. `uiText` is the interface text size of the app (localStorage `hw.uitext`). */
export interface DrawerViewport {
  width: number;
  height: number;
  /** the interface text size (the app reads it from localStorage before the first render) */
  uiText?: "default" | "large" | "xlarge";
}

/** The viewports of the acceptance run: the two primary ones first, the rest in this ONE list (the largest text size included). */
export const DRAWER_VIEWPORTS: DrawerViewport[] = [
  { width: 1440, height: 900 },
  { width: 1440, height: 900, uiText: "xlarge" },
  { width: 1100, height: 800 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
  { width: 390, height: 380 },
];
/** The two the checks run at first: a desktop and a phone. */
export const DRAWER_PRIMARY: DrawerViewport[] = [DRAWER_VIEWPORTS[0]!, DRAWER_VIEWPORTS[1]!, DRAWER_VIEWPORTS[4]!];

/** The name of a viewport in a message. */
export const vpName = (vp: DrawerViewport): string => `${vp.width}x${vp.height}${vp.uiText === undefined ? "" : ` ${vp.uiText}`}`;

// ---- the conversations -------------------------------------------------------------------------------------------------------

/** The marker of the message `i`: unique, so a test can look for one and prove that none is lost or doubled. */
export const marker = (i: number): string => `msg ${String(i).padStart(4, "0")}`;

/** A long conversation of `count` turns (every second one a question of the owner). Every twelfth turn is a tool call: the tool group is one row that can be opened. */
export const longConversation = (count: number, at = Date.now(), tools = true): string => {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const stamp = at - (count - i) * 60_000;
    if (tools && i % 12 === 6) lines.push(toolCallLine("bash", { command: `ls -la ${marker(i)}` }, stamp));
    else lines.push(i % 2 === 0 ? asstLine(`${marker(i)}\n${"word ".repeat(40)}`, stamp) : userLine(`${marker(i)} question`, stamp));
  }
  return lines.join("");
};

/** The report fixture: a few long markdown texts with headings, lists and a long code line. */
export const reportConversation = (at = Date.now()): string => {
  const body = (i: number): string => `# Report ${i}\n\n- first point of the report\n- second point of the report\n\n\`\`\`\n${"x".repeat(300)}\n\`\`\`\n\n${"word ".repeat(700)}`;
  return [0, 1, 2].map((i) => asstLine(body(i), at - (3 - i) * 60_000)).join("");
};

/** The empty fixture: a pi session file without a single turn. */
export const emptyConversation = (): string => "";

/** The last line of the huge reply: the proof that the whole reply is in the page. */
export const HUGE_LAST_LINE = "The last line of the long report.";

/** A markdown reply of about 20,000 characters: headings, paragraphs, a list, a code block and a table. */
export const hugeMarkdown = (): string => {
  const head = "# The long report\n\n";
  const list = "- first point of the long report\n- second point of the long report\n- third point of the long report\n\n";
  const code = `\`\`\`\n${"const long = 1;\n".repeat(20)}\`\`\`\n\n`;
  const table = `| name | value |\n|---|---|\n${"| row | 42 |\n".repeat(6)}\n`;
  let body = head;
  for (let i = 1; body.length < 19_000; i++) body += `Paragraph ${i} of the long report: ${"word ".repeat(40)}\n\n`;
  return `${body}${list}${code}${table}${HUGE_LAST_LINE}\n`;
};

/** The conversation of the huge agent: a tool call, a long message between the agents and the huge reply. */
export const hugeConversation = (s: Throwaway, at = Date.now()): string =>
  toolCallLine("bash", { command: "ls -la" }, at - 120_000) +
  recvMarker("m-huge", `${s.name}.lead`, `A long message between the agents: ${"detail ".repeat(300)}`) +
  asstLine(hugeMarkdown(), at);

/** Appends lines to a planted session file: the server reads the tail on every poll. */
export const appendConversation = (file: string, lines: string): void => {
  appendFileSync(file, lines, { mode: 0o600 });
};

// ---- the agents ---------------------------------------------------------------------------------------------------------------

export interface DrawerTeam {
  s: Throwaway;
  /** the agent with a long conversation (60 turns) */
  long: PiPane;
  /** the agent with the report */
  report: PiPane;
  /** the agent with a LONG history (120 turns): there is something older than the window of 60 */
  history: PiPane;
  /** the agent with an empty conversation */
  empty: PiPane;
  /** the agent without a conversation at all */
  none: PiPane;
  /** the agent with a huge markdown reply (about 20,000 characters), a tool call and a long message between the agents */
  huge: PiPane;
  /** an agent of another kind (not pi: it has no conversation) */
  other: PiPane;
  /** the session file of the long agent (append lines to it) */
  longFile: string;
  /** the session file of the report agent */
  reportFile: string;
  /** the session file of the agent with the long history */
  historyFile: string;
}

/** The agents of the drawer e2e: one per fixture shape, all in ONE throwaway session. */
export async function drawerTeam(h: Harness, fx: PiFixture): Promise<DrawerTeam> {
  const s = await h.newSession();
  const longFile = fx.sessionFile("dr-long.jsonl", longConversation(60));
  const reportFile = fx.sessionFile("dr-report.jsonl", reportConversation());
  const emptyFile = fx.sessionFile("dr-empty.jsonl", emptyConversation());
  const historyFile = fx.sessionFile("dr-history.jsonl", longConversation(120, Date.now(), false));
  const long = await fx.namedPlantedPane("backend", "working", longFile, s, { fresh: true });
  const report = await fx.namedPlantedPane("reporter", "working", reportFile, s, { fresh: true });
  const history = await fx.namedPlantedPane("historian", "working", historyFile, s, { fresh: true });
  const empty = await fx.namedPlantedPane("quiet", "working", emptyFile, s, { fresh: true });
  const none = await fx.namedPlantedPane("silent", "working", undefined, s, { fresh: true });
  const hugeFile = fx.sessionFile("dr-huge.jsonl", hugeConversation(s));
  const huge = await fx.namedPlantedPane("huge", "working", hugeFile, s, { fresh: true });
  const other = await otherAgentPane(h, s, "dr-other");
  return { s, long, report, history, empty, none, huge, other, longFile, reportFile, historyFile };
}

/** An agent of another kind (a claude): the foreground is named `claude`, no pi session is planted (it needs none). */
async function otherAgentPane(h: Harness, s: Throwaway, label: string): Promise<PiPane> {
  const dir = join(h.home, "drawer-bin");
  mkdirSync(dir, { recursive: true });
  const claude = join(dir, "claude");
  symlinkSync(spawnSync("which", ["cat"], { encoding: "utf8" }).stdout.trim(), claude);
  const created = JSON.parse(s.herdr("tab", "create", "--workspace", s.workspace, "--cwd", s.cwd, "--label", label, "--no-focus")) as { result: { root_pane: { pane_id: string }; tab: { tab_id: string } } };
  const pane = { pane: created.result.root_pane.pane_id, tab: created.result.tab.tab_id };
  s.run(`${claude} -v`, pane.pane);
  await waitUntil(`a process named claude in the foreground of ${pane.pane}`, () => foregroundIs(s, pane.pane, "claude"), 15_000);
  s.herdr("pane", "report-agent", pane.pane, "--source", "e2e-drawer", "--agent", "claude", "--state", "idle", "--seq", "100");
  return pane;
}

/** Is a process named `kind` in the pane's foreground? Read from /proc, not from the app. */
const foregroundIs = (t: Throwaway, pane: string, kind: string): boolean => {
  try {
    const info = JSON.parse(t.herdr("pane", "process-info", "--pane", pane)) as { result: { process_info: { foreground_processes?: { pid?: number }[] } } };
    return (info.result.process_info.foreground_processes ?? []).some((p) => typeof p.pid === "number" && readFileSync(`/proc/${p.pid}/comm`, "utf8").trim() === kind);
  } catch {
    return false;
  }
};

// ---- the pages -----------------------------------------------------------------------------------------------------------------

/** The browser of the drawer e2e: ours, without `--hide-scrollbars`. */
export const startDrawerBrowser = async (): Promise<Browser> => chromium.launch({ env: cleanEnv(), ignoreDefaultArgs: ["--hide-scrollbars"] });

/** A page in our browser: the login of the harness, the text size of the viewport, the stream guard. */
export async function openDrawerPage(browser: Browser, h: Harness, vp: DrawerViewport): Promise<{ page: Page; problems: Problems; log: WsLog }> {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, storageState: await h.storageState() });
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  if (vp.uiText !== undefined) {
    // the interface text size lives in localStorage and is read before the first render
    await context.addInitScript((v) => { localStorage.setItem("hw.uitext", v); }, vp.uiText);
  }
  await guardStreams(context);
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  contexts.push(context);
  page.setDefaultTimeout(15_000);
  const log = trackWs(page); // BEFORE the first navigation
  return { page, problems, log };
}

/** Closes the pages of the tests (the afterEach of the test files). */
export const closePages = async (): Promise<void> => {
  while (contexts.length) await contexts.pop()!.close().catch(() => {});
};

// ---- the drawer ----------------------------------------------------------------------------------------------------------------

/** The drawer of the agent, open on the given tab. */
export async function openDrawer(page: Page, h: Harness, t: DrawerTeam, pane: string, tab: string = "conversation"): Promise<void> {
  await openRoom(page, h, t.s);
  const c = card(page, pane);
  await c.waitFor({ state: "visible", timeout: 30_000 });
  await c.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 8000 }).catch(() => {
    throw new Error("the drawer of the agent (data-testid=\"room-drawer\") did not open");
  });
  await page.getByTestId("room-drawer-body").waitFor({ state: "visible", timeout: 6000 }).catch(() => {
    throw new Error("the body of the drawer (data-testid=\"room-drawer-body\") is missing: the drawer of the design is not built yet");
  });
  // the slide-in: the drawer must be in place before anything is measured (the race is the bound: a slide that never ends must not hang the test)
  await page.getByTestId("room-drawer").evaluate((el) => Promise.race([Promise.all(el.getAnimations().map((x) => x.finished)), new Promise((r) => setTimeout(r, 5000))])).catch(() => {});
  await switchTab(page, tab);
}

/** A tab of the drawer, selected. */
export const switchTab = (page: Page, tab: string): Promise<void> => openTab(page, tab as "conversation" | "overview" | "activity");

/** The wide drawer (the expand button): there is none on a phone. */
export async function expand(page: Page): Promise<void> {
  const btn = page.getByTestId("room-drawer-expand");
  await btn.waitFor({ state: "visible", timeout: 10_000 });
  await btn.click();
  await waitUntil("the drawer to be wide", async () => {
    const b = await page.getByTestId("room-drawer").boundingBox();
    return b !== null && b.width > 900;
  }, 10_000);
}

/** The wide drawer, when the viewport is wide enough for it. */
export const maybeExpand = async (page: Page, vp: DrawerViewport): Promise<boolean> => {
  if (vp.width < 1000) return false;
  if ((await page.getByTestId("room-drawer-expand").count()) === 0) return false;
  await expand(page);
  return true;
};

/** The conversation of the drawer has arrived. */
export const waitConversation = async (page: Page, count = 1): Promise<void> => {
  await waitUntil(`the conversation of the drawer (${count} rows)`, async () => (await page.locator('[data-testid^="conv-bubble-"]').count()) >= count, 30_000);
};

/** The scroll position of the body of the drawer. */
export const bodyTop = (page: Page): Promise<number> => page.getByTestId("room-drawer-body").evaluate((el) => el.scrollTop);
/** The biggest scroll position of the body of the drawer. */
export const bodyMax = (page: Page): Promise<number> => page.getByTestId("room-drawer-body").evaluate((el) => el.scrollHeight - el.clientHeight);
export const bodyScrollTo = async (page: Page, top: number): Promise<void> => {
  await page.getByTestId("room-drawer-body").evaluate((el, v) => { el.scrollTop = v; }, top);
  await sleep(120); // the browser applies the scroll on the next frame
};
/** The scroll position of the room (the scroller behind the drawer). */
export const roomTop = (page: Page): Promise<number> => page.evaluate(() => document.querySelector<HTMLElement>(".r-main")?.scrollTop ?? -1);

/** The first of the selectors that is on the page. */
export async function firstThere(page: Page, selectors: string[]): Promise<Locator | null> {
  for (const s of selectors) {
    const l = page.locator(s).first();
    if ((await l.count()) > 0 && await l.isVisible().catch(() => false)) return l;
  }
  return null;
}

/** A point of the region to wheel over: the point must really be over the region (a rounded corner is not) and never the composer's textarea (it scrolls itself). */
export async function pointOf(page: Page, region: Locator): Promise<{ x: number; y: number }> {
  const b = await region.boundingBox();
  if (b === null) throw new Error("the region has no box");
  const candidates = [
    { x: b.x + 6, y: b.y + 6 },
    { x: b.x + b.width - 6, y: b.y + 6 },
    { x: b.x + b.width - 6, y: b.y + b.height - 6 },
    { x: b.x + 6, y: b.y + b.height - 6 },
    { x: b.x + b.width / 2, y: b.y + b.height / 2 },
    { x: b.x + b.width / 2, y: b.y + 14 },
  ];
  for (const p of candidates) {
    const hit = await region.evaluate((el, pt) => {
      const at = document.elementFromPoint(pt.x, pt.y);
      if (at === null || !el.contains(at)) return "";
      return at.tagName;
    }, p);
    if (hit !== "" && hit !== "TEXTAREA") return p;
  }
  throw new Error("the region is nothing but a textarea");
}

/** Wheels over the region. */
export async function wheelOver(page: Page, region: Locator, dy: number): Promise<void> {
  const p = await pointOf(page, region);
  await page.mouse.move(p.x, p.y);
  await page.mouse.wheel(0, dy);
}

/** The number of rows of the conversation (the bubbles). */
export const bubbleCount = (page: Page): Promise<number> => page.locator('[data-testid^="conv-bubble-"]').count();

/** The text of every bubble, in the order of the page. */
export const bubbleTexts = (page: Page): Promise<string[]> => page.locator('[data-testid^="conv-bubble-"]').allInnerTexts();

/** The offset of the first visible row inside the body: the number the design calls "the first visible row moves < 2 px". */
export const firstVisibleRow = (page: Page): Promise<{ key: string; offset: number; text: string } | null> => page.evaluate(() => {
  const body = document.querySelector<HTMLElement>('[data-testid="room-drawer-body"]');
  if (body === null) return null;
  const box = body.getBoundingClientRect();
  for (const el of document.querySelectorAll('[data-testid^="conv-bubble-"], [data-testid^="conv-msg-"], [data-testid^="conv-tools-"]')) {
    const r = el.getBoundingClientRect();
    if (r.bottom > box.top + 1 && r.top < box.bottom) return { key: el.getAttribute("data-testid") ?? "", offset: r.top - box.top, text: (el.textContent ?? "").trim() };
  }
  return null;
});

/** The offset of the row that holds the text (the testids are indexes and shift: the text is the stable name of a row). */
export const offsetOfText = (page: Page, text: string): Promise<number | null> => page.evaluate((t) => {
  const body = document.querySelector<HTMLElement>('[data-testid="room-drawer-body"]');
  if (body === null) return null;
  const box = body.getBoundingClientRect();
  for (const el of document.querySelectorAll('[data-testid^="conv-bubble-"], [data-testid^="conv-msg-"], [data-testid^="conv-tools-"]')) {
    if ((el.textContent ?? "").includes(t)) return el.getBoundingClientRect().top - box.top;
  }
  return null;
}, text);

/** The frames the page sent that are prompts to an agent. */
export const promptFrames = (log: WsLog): Record<string, unknown>[] => log.sent.filter((m) => m.t === "pane.prompt");
