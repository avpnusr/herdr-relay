// README screenshots from a fully ISOLATED DEMO: own herdr config dir, own HOME, own app server, fake content. Nothing of the real machine shows up.
// Needs `npm run build` (the app serves dist/web). Usage: timeout 600 node scripts/shoot-docs.mts   (no arguments; writes docs/screenshots/*.png)
// The app has one design in four palettes (auto|light|dark|contrast); every shot but palettes.png runs on the default `auto` with a LIGHT device (colorScheme light), and the script leaves `auto` set.
// The background shots need a picture: DOCS_BG_PICTURE=<path to a JPEG> node scripts/shoot-docs.mts. The file is READ (never copied into the repo, never
// modified); the demo app stores its own copy under /tmp/demo. Without the variable the background shots are SKIPPED (a clear line in the log) and every
// other shot still runs.
// Writes docs/screenshots/: grid-desktop.png (the Terminals page: sidebar with Team room / Terminals / Worker queue / Ideas, status bar with the four usage chips), spend-limits-desktop.png (the Monthly limits block of the Usage & budget page, invented spend, one row PAUSED), usage-limits-desktop.png (shot last; the whole Usage & budget page with Today by session: Claude 5-hour + 7-day, Ollama session + weekly, OpenAI 5-hour + week, Radius plan credit, each card with its provider mark),
// sessions-desktop.png, phone-terminal.png, phone-settings.png (Settings > Alerts on a phone, seven tabs: push, wait before alert, snooze, quiet hours), phone-snooze.png (the snooze chip
// beside the Settings rows), phone-quick-replies.png (the reply dialog with its chip row), team-dialog.png and team-confirm.png (the New session dialog with a team; the
// confirm screen is NEVER confirmed: no team starts), palettes.png (Settings > Look, the Color palette cards, on four 390x740 phones: Auto, Light, Dark, High contrast, a label under each), phone-ideas.png (390x1180 phone, the Ideas view of `shop`, one row open) and ideas-add.png (the Add window, cropped).
// The Team room shots (scripts/shoot-docs-room.mts; real fake-`pi` panes with planted session files and a planted worker queue): team-room-desktop.png (1440 px: the lead's question, quick replies, reply field, roster cards),
// team-room-drawer.png (an agent's drawer), command-menu.png (Ctrl+K), team-room-phone.png and team-room-phone-chat.png (390 px), room-queue.png (the Worker queue page).
// DOCS_ONLY_ROOM=1 runs only the Team room shots (steps 1-10 are skipped), for iterating on them.
// The work pictures (scripts/shoot-docs-work.mts, at the end): new-assignment-dialog.png, mission-page.png, deliverable-viewer.png, activity-highlights.png, team-member-menu.png, team-add-member.png.
// The background picture can be made with `node scripts/make-docs-bg.mts /tmp/docs-bg.jpg` (an own neutral picture, no third-party content).
// The Timeline shots: timeline-desktop.png (1100 px, the planted lanes of the demo shop with a bar's card open) and timeline-phone.png (390 px, the group select on `shop`).
// With DOCS_BG_PICTURE: background-desktop.png (the 2x2 grid of `shop` with the picture at the "Strong" chip), background-strengths.png (the phone terminal at
// Strong / Medium / Faint side by side) and phone-background-settings.png (the Settings > Background section of a phone).
// The ideas are seeded through the real file rules (ideasfile.ts: ideasDir / ensureIdeasDir / appendIdeaLine) into the DEMO home, fake texts about the demo shop.
//
// Usage data: Claude comes through the REAL server path from a fake cache file; Ollama cannot be fed to the app (its base URL is fixed on purpose), so `fakeUsage(page)` (also Radius and OpenAI, made-up numbers) rewrites
// ONLY the `usage` frames the server sends to the browser (a Playwright routeWebSocket proxy). Nothing else of the product is touched or bypassed.
// The Team dialog needs `teamSetupDir`: tests/e2e/teamstub.ts builds a stub script dir (real catalogue shape and models, no real scripts, no agents) under /tmp, removed at cleanup.
//
// Isolation (the privacy rule: the app lists EVERY herdr session of its host, and panes show real users, hosts and paths):
//   * everything lives under /tmp/demo (the script refuses to start if it exists, and removes only what it created);
//   * every herdr call and the app run with a MINIMAL env (no HERDR_*, no USER/HOSTNAME), HOME=/tmp/demo and XDG_CONFIG_HOME=/tmp/demo/xdg, so
//     `herdr session list` there holds only the demo sessions; before anything starts the script checks that herdr's session dir is under /tmp/demo;
//   * the panes' shell prompt is `$ ` (own .bashrc), their cwd is /tmp/demo/projects/<name>, the agent output is canned text, the Claude usage is a fake file;
//   * the real herdr config dir and its sessions are never touched (it prints the real `session list` names before and after as proof).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { chooseTeam, cleanEnv, openSettingsTab, pickPreset, sleep, waitUntil } from "../tests/e2e/harness.ts";
import { makeTeamStub, type TeamStub } from "../tests/e2e/teamstub.ts";
import { appendIdeaLine, ensureIdeasDir, ideasDir } from "../src/server/ideasfile.ts";
import { encodeEvent, type IdeaBy, type IdeaKind, type IdeaStatus } from "../src/shared/ideas.ts";
import { piBin, piKit, shootRoom } from "./shoot-docs-room.mts";
import { shootWorkDocs } from "./shoot-docs-work.mts";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const OUT = join(REPO, "docs", "screenshots");
const DEMO = "/tmp/demo";
const XDG = join(DEMO, "xdg");
const sh = (cmd: string, args: string[], env: Record<string, string>, timeout = 20_000) => spawnSync(cmd, args, { env, encoding: "utf8", timeout });

// ---- the isolated environment ----
const PATH = process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin";
const demoEnv: Record<string, string> = { PATH, HOME: DEMO, XDG_CONFIG_HOME: XDG, USER: "demo", LOGNAME: "demo", SHELL: "/bin/bash", LANG: "C.UTF-8", TERM: "xterm-256color" };
const herdrBin = sh("which", ["herdr"], { PATH }).stdout.trim();
if (!herdrBin) throw new Error("herdr not found");
const realNames = (): string[] => (JSON.parse(sh(herdrBin, ["session", "list", "--json"], cleanEnv()).stdout).sessions as { name: string }[]).map((s) => s.name).sort();

if (existsSync(DEMO)) throw new Error(`${DEMO} exists: remove it first (the demo never reuses or deletes a directory it did not create)`);
const realBefore = realNames();
mkdirSync(DEMO, { recursive: true });
mkdirSync(OUT, { recursive: true });

const procs: ChildProcess[] = [];
const sessions = new Set<string>();
let browser: Browser | undefined;
let stub: TeamStub | undefined;
let cleaned = false;

/** `herdr --session <name> ...` in the demo env; refuses any session that is not a demo one. */
function hd(session: string, ...args: string[]): string {
  if (!sessions.has(session)) throw new Error(`refusing herdr --session ${session}: not a demo session`);
  const r = sh(herdrBin, ["--session", session, ...args], demoEnv);
  if (r.status !== 0) throw new Error(`herdr ${args.slice(0, 3).join(" ")} failed (${r.status}): ${(r.stdout + r.stderr).slice(0, 300)}`);
  return r.stdout;
}
const json = (s: string) => JSON.parse(s) as any;

function cleanup(): void {
  if (cleaned) return;
  cleaned = true;
  for (const s of sessions) { sh(herdrBin, ["--session", s, "session", "stop", s, "--json"], demoEnv); sh(herdrBin, ["--session", s, "session", "delete", s, "--json"], demoEnv); }
  for (const p of procs) { try { if (p.pid) process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ } }
  // only after the sessions are down: the dir is ours (checked at the start)
  stub?.cleanup();
  rmSync(DEMO, { recursive: true, force: true });
}
process.once("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => { cleanup(); process.exit(1); });

const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

// ---- the demo content ----
const ESC = "\u001b";
const c = (n: number, s: string) => `${ESC}[${n}m${s}${ESC}[0m`;
const SCRIPTS: Record<string, string[]> = {
  lead: [
    c(1, "● Plan: discount codes at checkout"),
    "",
    `${c(36, "●")} Read  src/routes/cart.ts`,
    `${c(36, "●")} Read  src/services/pricing.ts`,
    `${c(32, "●")} Edit  src/services/pricing.ts ${c(32, "+24")} ${c(31, "-3")}`,
    `${c(32, "●")} Edit  src/routes/cart.ts ${c(32, "+11")} ${c(31, "-2")}`,
    `${c(34, "●")} Ask  backend: discounts migration`,
    `${c(34, "●")} Ask  tests: cover the new rules`,
    "",
    `${c(33, "✻")} Working on the cart totals…`,
  ],
  backend: [
    c(1, "● migrations/0007_discounts.sql"),
    "",
    "  CREATE TABLE discounts (",
    "    code        text PRIMARY KEY,",
    "    percent     int NOT NULL,",
    "    expires_at  timestamptz",
    "  );",
    "",
    c(33, "? Apply to the staging database?"),
    c(33, "  Waiting for your approval  [y/N]"),
  ],
  tests: [
    c(1, "● npm test"),
    "",
    c(32, "  ✓ pricing: percent discount"),
    c(32, "  ✓ pricing: expired code is rejected"),
    c(32, "  ✓ cart: totals with two items"),
    c(32, "  ✓ cart: unknown code returns 404"),
    c(32, "  ✓ checkout: discount shown on the receipt"),
    "",
    c(32, "  42 passed") + ", 0 failed",
    "",
    c(32, "✓ Done: the pricing rules are covered."),
  ],
  docs: [
    c(1, "$ ") + "git status -sb",
    "## main",
    " M docs/api/checkout.md",
    "",
    c(1, "$ ") + "ls docs/api",
    "cart.md  checkout.md  orders.md  webhooks.md",
    "",
    c(1, "$ "),
  ],
  handbook: [
    c(1, "● Rewriting the onboarding chapter"),
    "",
    `${c(36, "●")} Read  handbook/onboarding.md`,
    `${c(32, "●")} Edit  handbook/onboarding.md ${c(32, "+38")} ${c(31, "-12")}`,
    `${c(34, "●")} Delegate  writer: screenshots for the setup steps`,
    "",
    `${c(33, "✻")} Checking links…`,
  ],
  writer: [
    c(1, "● Added 6 figures to handbook/img/"),
    "",
    c(32, "✓ Done: the setup steps have screenshots."),
  ],
};

/** A pane's visible text: clears the screen, prints the canned lines and keeps the process (no prompt unless the script ends with one). */
function paint(session: string, pane: string, key: string): void {
  hd(session, "pane", "run", pane, `clear; cat ${join(DEMO, "scripts", key + ".txt")}; sleep 100000`);
}

const sleepMs = sleep;
async function waitRunning(name: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const r = sh(herdrBin, ["session", "list", "--json"], demoEnv);
    try { if ((JSON.parse(r.stdout).sessions as { name: string; running: boolean }[]).some((s) => s.name === name && s.running)) return; } catch { /* retry */ }
    await sleepMs(150);
  }
  throw new Error(`demo herdr server ${name} did not start`);
}

async function startSession(name: string, cwd: string, label: string): Promise<{ workspace: string; tab: string; root: string }> {
  sessions.add(name);
  mkdirSync(cwd, { recursive: true });
  const p = spawn(herdrBin, ["--session", name, "server"], { env: demoEnv, detached: true, stdio: "ignore" });
  procs.push(p);
  p.unref();
  await waitRunning(name);
  const l = JSON.parse(sh(herdrBin, ["session", "list", "--json"], demoEnv).stdout).sessions as { name: string; session_dir: string }[];
  for (const s of l) if (!s.session_dir.startsWith(`${XDG}/`)) throw new Error(`isolation broken: demo herdr lists a session outside ${XDG}`);
  const r = json(hd(name, "workspace", "create", "--cwd", cwd, "--label", label, "--no-focus")).result;
  // a second, focused workspace: herdr reports a finished agent as `done` only while its pane is NOT focused (docs/spike-push-trace.md)
  const scratch = join(DEMO, "projects", "scratch");
  mkdirSync(scratch, { recursive: true });
  hd(name, "workspace", "create", "--cwd", scratch, "--label", "scratch", "--focus");
  return { workspace: r.workspace.workspace_id, tab: r.tab.tab_id, root: r.root_pane.pane_id };
}

const split = (session: string, from: string, dir: "right" | "down"): string => json(hd(session, "pane", "split", from, "--direction", dir, "--no-focus")).result.pane.pane_id;
const agent = (session: string, pane: string, label: string, name: string | undefined, ...states: string[]): void => {
  for (const st of states) hd(session, "pane", "report-agent", pane, "--source", "demo", "--agent", label, "--state", st);
  if (name !== undefined) hd(session, "agent", "rename", pane, name);
};

/** The fake Ollama (legacy plan: 38 % of the session and 19 % of the week used), Radius (12.40 of 100 USD) and OpenAI (plus: 37 % of the 5 hours, 12 % of the week) readings, made-up numbers. Rewrites ONLY server->client `usage` frames in the browser; everything else (Claude included) passes through untouched. */
async function fakeUsage(page: Page): Promise<void> {
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => {
      if (typeof m === "string" && m.startsWith('{"t":"usage"')) {
        try {
          const o = JSON.parse(m) as { t: string; usage: { ollama: unknown } };
          const now = Date.now();
          o.usage.ollama = {
            state: "ok", plan: "legacy", checkedAt: now, purchasedUsd: 0,
            session: { remainingPercent: 62, resetsAt: new Date(now + 3 * 3600_000).toISOString() },
            weekly: { remainingPercent: 81, resetsAt: new Date(now + 4 * 86400_000).toISOString() },
          };
          (o.usage as Record<string, unknown>).radius = { state: "ok", checkedAt: now, periodEnd: now + 12 * 86400_000, allowance: 100, used: 12.4, overflow: false, available: 87.6 };
          (o.usage as Record<string, unknown>).radiusPoll = { state: "ok", checkedAt: now }; // without it the Radius chip is hidden
          (o.usage as Record<string, unknown>).openai = {
            state: "ok", checkedAt: now, plan: "plus",
            windows: [{ seconds: 18_000, usedPercent: 37, resetsAt: now + 2 * 3600_000 }, { seconds: 604_800, usedPercent: 12, resetsAt: now + 4 * 86400_000 }],
          };
          (o.usage as Record<string, unknown>).openaiPoll = { state: "ok", checkedAt: now };
          ws.send(JSON.stringify(o));
          return;
        } catch { /* not what we expected: forward as it came */ }
      }
      ws.send(m);
    });
    ws.onClose((code, reason) => { void server.close({ code, reason }); });
    server.onClose((code, reason) => { void ws.close({ code, reason }); });
  });
}

// ---- the Timeline picture: the fake pi session files of the demo shop ----

/** A stretch of agent work in the picture: the lane, when it starts (minutes before now), how long it lasts (minutes), the last reply's stop reason and the handoff it sends or receives. */
interface Stretch { lane: string; start: number; len: number; stop?: "stop" | "aborted"; send?: string; recv?: string }

/** The day's picture: the lead works in four stretches and hands off to the backend three times, the backend in three stretches (one aborted reply), the frontend and the reviewer in two each, the plain lane in one. The times are minutes before now. */
const DAY_PICTURE: Stretch[] = [
  { lane: "lead", start: 300, len: 20, send: "m-1" },
  { lane: "backend", start: 278, len: 16, recv: "m-1" },
  { lane: "lead", start: 270, len: 30, send: "m-2" },
  { lane: "backend", start: 238, len: 16, recv: "m-2" },
  { lane: "lead", start: 230, len: 15, send: "m-3" },
  { lane: "backend", start: 212, len: 16, recv: "m-3", stop: "aborted" },
  { lane: "lead", start: 180, len: 20 },
  { lane: "frontend", start: 258, len: 14 },
  { lane: "frontend", start: 190, len: 14 },
  { lane: "reviewer", start: 236, len: 12 },
  { lane: "reviewer", start: 150, len: 10 },
  { lane: "plain", start: 200, len: 10 },
];

/** Plants the invented pi session files of the demo shop into the DEMO home (the app's HOME: .pi/agent/sessions/<dir>/<time>_<id>.jsonl). Names, times and costs are invented; nothing of the real machine is in them. */
function plantTimeline(): void {
  const now = Date.now();
  const MIN = 60_000;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const winStart = Math.max(midnight.getTime(), now - 8 * 3600_000); // today, never before the local midnight
  const room = (now - winStart) / MIN; // the minutes of the window
  let picture = DAY_PICTURE.filter((s) => now - s.start * MIN >= winStart + MIN);
  if (picture.length < 4) {
    // right after midnight: the same picture, compressed into the room left today
    const len = Math.max(1.5, Math.min(6, room / 8));
    const n = Math.max(3, Math.min(6, Math.floor((room - 2) / (len + 4))));
    const first = 2 + (n - 1) * (len + 4) + len; // the earliest stretch, in minutes before now
    const lanes = ["lead", "backend", "frontend", "reviewer"];
    picture = [];
    for (let i = 0; i < n; i++) {
      const lane = lanes[i % lanes.length]!;
      picture.push({
        lane,
        start: Math.round(first - i * (len + 4)),
        len: Math.round(len * 10) / 10,
        stop: "stop",
        send: lane === "lead" && i + 1 < n ? `m-${i + 1}` : undefined,
        recv: lane === "backend" && i > 0 ? `m-${i}` : undefined,
      });
    }
  }
  const at = (min: number): number => now - min * MIN;
  const iso = (ts: number): string => new Date(ts).toISOString();
  const line = (o: unknown): string => JSON.stringify(o);
  const model = (lane: string): string => (lane === "backend" ? "claude-haiku-4-5" : "claude-sonnet-4-5");
  const root = join(DEMO, ".pi", "agent", "sessions");
  for (const lane of ["lead", "backend", "frontend", "reviewer", "plain"]) {
    const mine = picture.filter((s) => s.lane === lane).sort((a, b) => b.start - a.start); // the earliest first
    if (mine.length === 0) continue;
    const plain = lane === "plain";
    const cwd = plain ? join(DEMO, "projects", "notes") : join(DEMO, "projects", "shop-api");
    const dir = join(root, plain ? "notes" : "shop");
    mkdirSync(dir, { recursive: true });
    const first = at(mine[0]!.start);
    const lines: string[] = [line({ type: "session", version: 3, id: `demo-${lane}`, timestamp: iso(first), cwd })];
    if (!plain) lines.push(line({ type: "session_info", name: `shop.${lane}`, timestamp: iso(first) }));
    for (const s of mine) {
      const s0 = at(s.start);
      const mid = at(s.start - s.len * 0.15); // the tool runs: the bar may stretch over 30 minutes
      const end = at(s.start - s.len);
      lines.push(s.recv !== undefined
        ? line({ type: "custom_message", customType: "intercom_message", timestamp: iso(s0), details: { from: { name: "lead" }, message: { id: s.recv } } })
        : line({ type: "message", timestamp: iso(s0), message: { role: "user" } }));
      lines.push(line({ type: "message", timestamp: iso(mid), message: { role: "assistant", stopReason: "toolUse", model: model(lane), usage: { cost: { total: 0.03 } } } }));
      lines.push(line({ type: "message", timestamp: iso(end), message: { role: "assistant", stopReason: s.stop ?? "stop", model: model(lane), usage: { cost: { total: 0.05 } } } }));
      if (s.send !== undefined) lines.push(line({ type: "custom", customType: "intercom_sent", timestamp: iso(end + 30_000), data: { messageId: s.send, to: "backend" } }));
    }
    const stamp = iso(first).replace(/[:.]/g, "-").slice(0, 19);
    writeFileSync(join(dir, `${stamp}_${lane}.jsonl`), lines.join("\n") + "\n");
  }
}

/** Invented spend for the Usage page shots, in the product's own file shape: (a) this month's spend of three herdr sessions (marker + reply lines; dated at the start of the month, so it is NOT today's), (b) TODAY's spend per header cwd
 * (about $14 with the planted lanes: Today by session maps a cwd to the herdr session whose pane sits in it; the cwd of no pane lands in Other). Both the Usage page and the room's Usage strip read these. */
function plantBudget(): void {
  const now = Date.now();
  const iso = (ts: number): string => new Date(ts).toISOString();
  const line = (o: unknown): string => JSON.stringify(o);
  const dir = join(DEMO, ".pi", "agent", "sessions", "budget-demo");
  mkdirSync(dir, { recursive: true });
  const t0 = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime() + 60_000; // shortcut: on the 1st of the month these count as today; shoot on another day
  const reply = (at: number, cost: number): string => line({ type: "message", timestamp: iso(at), message: { role: "assistant", stopReason: "stop", model: "claude-sonnet-4-5", usage: { cost: { total: cost } } } });
  for (const [name, spend] of [["shop", 87.4], ["docs", 12.1], ["trading-bot", 151.2]] as const) {
    const lines = [
      line({ type: "session", version: 3, id: `demo-budget-${name}`, timestamp: iso(t0), cwd: join(DEMO, "projects", "budget") }),
      line({ type: "custom", customType: "herdr-session", timestamp: iso(t0 + 1000), data: { name } }),
      reply(t0 + 2000, spend),
    ];
    writeFileSync(join(dir, `${iso(t0).replace(/[:.]/g, "-").slice(0, 19)}_${name}.jsonl`), lines.join("\n") + "\n");
  }
  // today: shop-api and handbook are the panes' cwds of the sessions shop and docs; projects/default has no pane (Other). The lanes planted for the Timeline and the room add about $3 to shop-api.
  const today = Math.max(new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate()).getTime() + 60_000, now - 90 * 60_000);
  for (const [proj, spend] of [["shop-api", 5.4], ["handbook", 3.1], ["default", 2.5]] as const) {
    const lines = [line({ type: "session", version: 3, id: `demo-today-${proj}`, timestamp: iso(today), cwd: join(DEMO, "projects", proj) }), reply(today + 1000, spend)];
    writeFileSync(join(dir, `${iso(today).replace(/[:.]/g, "-").slice(0, 19)}_today-${proj}.jsonl`), lines.join("\n") + "\n");
  }
}

// ---- main ----
const claudeUsage = (nowSec: number) => ({
  updatedAt: nowSec,
  status: "allowed",
  windows: {
    "5h": { utilization: 0.42, resetsAt: nowSec + 4 * 3600 }, // 20 % of the window gone: ahead of pace
    "7d": { utilization: 0.3, resetsAt: nowSec + 4.5 * 86400 }, // 36 % gone: on pace
  },
});

try {
  // files first
  mkdirSync(join(DEMO, "scripts"), { recursive: true });
  for (const [k, lines] of Object.entries(SCRIPTS)) writeFileSync(join(DEMO, "scripts", `${k}.txt`), lines.join("\n") + "\n");
  writeFileSync(join(DEMO, ".bashrc"), "PS1='$ '\nunset PROMPT_COMMAND\nHISTFILE=/dev/null\n");
  writeFileSync(join(DEMO, ".bash_profile"), "[ -f ~/.bashrc ] && . ~/.bashrc\n");
  writeFileSync(join(DEMO, ".profile"), "[ -f ~/.bashrc ] && . ~/.bashrc\n");
  mkdirSync(join(DEMO, ".cache", "herdr-webui"), { recursive: true });
  writeFileSync(join(DEMO, ".cache", "herdr-webui", "claude-usage.json"), JSON.stringify(claudeUsage(Math.floor(Date.now() / 1000))));

  // session 1: "shop", one workspace, one tab of four panes (2x2)
  const shop = await startSession("shop", join(DEMO, "projects", "shop-api"), "shop-api");
  const tl = shop.root;
  const tr = split("shop", tl, "right");
  const bl = split("shop", tl, "down");
  const br = split("shop", tr, "down");
  hd("shop", "tab", "rename", shop.tab, "discounts");
  paint("shop", tl, "lead"); paint("shop", tr, "backend"); paint("shop", bl, "tests"); paint("shop", br, "docs");
  // session 2: "docs", two panes
  const docs = await startSession("docs", join(DEMO, "projects", "handbook"), "handbook");
  const dr = split("docs", docs.root, "right");
  hd("docs", "tab", "rename", docs.tab, "onboarding");
  paint("docs", docs.root, "handbook"); paint("docs", dr, "writer");
  await sleep(1500);
  // states: lead working, backend blocked, tests done (= worked, then idle while unfocused), docs idle
  agent("shop", tl, "claude", "lead", "working");
  agent("shop", tr, "pi", "backend", "working", "blocked");
  agent("shop", bl, "pi", "tests", "working");
  await sleep(1500);
  agent("shop", bl, "pi", "tests", "idle");
  agent("shop", br, "pi", "docs", "idle");
  agent("docs", docs.root, "claude", "lead", "working");
  agent("docs", dr, "pi", "writer", "working");
  await sleep(1500);
  agent("docs", dr, "pi", "writer", "idle");

  // the app: its own config dir and token, the demo HOME/XDG, push set up (a subject, so the Notifications row is not "unavailable")
  const port = await freePort();
  mkdirSync(join(DEMO, "webui"), { recursive: true });
  const cfg = join(DEMO, "webui", "config.json");
  stub = makeTeamStub(); // the Team dialog's catalogue: a stub script dir under /tmp (mode 0700), a private bin dir with a stub `pi`; personas under the DEMO home
  stub.installPersonas(DEMO);
  // what deploy-team-setup.sh also installs, so "More specialists" shows the built-ins; the app refuses group-writable files (umask 002 checkouts)
  mkdirSync(join(stub.dir, "personas"), { mode: 0o700 });
  for (const f of ["specialists.json", ...readdirSync(join(REPO, "team-setup", "personas")).map((n) => join("personas", n))]) {
    copyFileSync(join(REPO, "team-setup", f), join(stub.dir, f));
    chmodSync(join(stub.dir, f), 0o600);
  }
  // the app asks pi for its model list through systemd-run; this stand-in answers it (the catalogue's own models) so the team dialog shows no "could not be read" note
  const catalog = json(readFileSync(join(stub.dir, "catalog.json"), "utf8")) as { roles: { model: string }[]; lead: { model: string } };
  const refs = [...new Set([catalog.lead.model, ...catalog.roles.map((r) => r.model)])];
  const models = refs.map((ref) => ({ p: ref.slice(0, ref.indexOf("/")), id: ref.slice(ref.indexOf("/") + 1), name: ref.slice(ref.indexOf("/") + 1) }));
  const providers = [...new Set(models.map((m) => m.p))].map((p) => ({ p, name: p, n: models.filter((m) => m.p === p).length }));
  writeFileSync(join(DEMO, "models.txt"), `HERDR-MODELS ${JSON.stringify({ providers, models })}\n`);
  const systemdRunBin = join(DEMO, "systemd-run");
  writeFileSync(systemdRunBin, `#!/bin/sh\ncase "$*" in *modelprobe-ext.ts*) cat '${join(DEMO, "models.txt")}' ;; *) exit 1 ;; esac\n`, { mode: 0o700 });
  writeFileSync(cfg, JSON.stringify({ port, cookieSecure: false, herdrBin, systemdRunBin, pushSubject: "mailto:demo@example.com", sessionPath: stub.sessionPath, teamSetupDir: stub.dir, teamAgentCap: 0 }));
  const appEnv = { ...demoEnv, HERDR_WEBUI_CONFIG: cfg };
  const main = join(REPO, "src", "server", "main.ts");
  const init = spawnSync(process.execPath, [main, "init"], { env: appEnv, encoding: "utf8", timeout: 30_000 });
  const token = init.stdout.trim();
  if (init.status !== 0 || token === "") throw new Error(`main.ts init failed: ${init.stderr.slice(0, 200)}`);
  let app = spawn(process.execPath, [main, "serve"], { env: appEnv, detached: true, stdio: ["ignore", openSync(join(DEMO, "app.log"), "a"), openSync(join(DEMO, "app.log"), "a")] });
  procs.push(app);
  const url = `http://127.0.0.1:${port}`;
  await waitUntil("the app", () => fetch(`${url}/api/me`).then((r) => r.status === 401 || r.status === 200).catch(() => false), 30_000);
  const restartApp = async (): Promise<void> => {
    try { if (app.pid) process.kill(-app.pid, "SIGKILL"); } catch { /* gone */ }
    await sleep(300);
    app = spawn(process.execPath, [main, "serve"], { env: appEnv, detached: true, stdio: ["ignore", openSync(join(DEMO, "app.log"), "a"), openSync(join(DEMO, "app.log"), "a")] });
    procs.push(app);
    await waitUntil("the restarted app", () => fetch(`${url}/api/me`).then((r) => r.status === 401 || r.status === 200).catch(() => false), 30_000);
    const again = await browser!.newContext();
    const relogin = await again.request.post(`${url}/api/login`, { data: { token }, headers: { Origin: url, "Content-Type": "application/json" } });
    if (!relogin.ok()) throw new Error(`login after restart failed: ${relogin.status()}`);
    state = await again.storageState();
    await again.close();
  };

  browser = await chromium.launch({ env: cleanEnv() }); // the browser env is the real one; nothing of it is on a page
  const login = await browser.newContext();
  const res = await login.request.post(`${url}/api/login`, { data: { token }, headers: { Origin: url, "Content-Type": "application/json" } });
  if (!res.ok()) throw new Error(`login failed: ${res.status()}`);
  let state = await login.storageState();
  await login.close();

  const open = async (w: number, h: number, phone: boolean, scale = 1): Promise<{ ctx: BrowserContext; page: Page }> => {
    const ctx = await browser!.newContext({ viewport: { width: w, height: h }, storageState: state, deviceScaleFactor: scale, colorScheme: "light", ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.addInitScript(pushStub);
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);
    await fakeUsage(page); // before the first navigation: every page of the demo shows all four meters
    return { ctx, page };
  };
  const cells = (page: Page, n: number) => waitUntil(`${n} cells`, async () => (await page.locator(".main .cell[data-pane]:visible").count()) === n, 20_000);
  const shot = async (page: Page, name: string, o: { clip?: { x: number; y: number; width: number; height: number } } = {}): Promise<Buffer> => {
    await sleep(2000); // frames paint, fonts fit
    const buf = await page.screenshot({ path: join(OUT, `${name}.png`), ...o });
    console.log(`${name}.png ${(buf.length / 1024).toFixed(0)} KB`);
    return buf;
  };
  const tabHash = (s: string, tab: string, pane?: string) => `${url}/#/s/${s}/t/${encodeURIComponent(tab)}${pane ? `/p/${encodeURIComponent(pane)}` : ""}`;
  const openSettings = async (page: Page, tab?: "look" | "alerts" | "quota" | "replies" | "diagnostics") => { // the panel opens on Look; the push, snooze and quiet rows are on Alerts
    if (await page.getByTestId("drawer-toggle").isVisible()) await page.getByTestId("drawer-toggle").click();
    // a phone on a room route opens the More sheet; the tab routes open the sidebar drawer [lc85]
    const more = page.getByTestId("more-settings");
    if (await more.count() > 0) await more.click(); else await page.getByTestId("settings-open").click();
    await page.getByTestId("settings-panel").waitFor();
    if (tab !== undefined) await openSettingsTab(page, tab);
  };
  const setPalette = async (page: Page, id: string) => {
    await openSettings(page);
    await page.getByTestId(`palette-${id}`).click();
    await waitUntil(`palette ${id}`, async () => (await page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === id);
    await page.getByTestId("settings-close").click();
    await page.getByTestId("settings-panel").waitFor({ state: "detached" });
  };

  if (process.env.DOCS_ONLY_ROOM !== "1") { // DOCS_ONLY_ROOM=1 (while working on the room shots): skip the shots 1-10
  // 1) the grid and 5) the sessions (the docs session, its lifecycle menu open), desktop
  const d = await open(1280, 800, false);
  await d.page.goto(tabHash("shop", shop.tab));
  await cells(d.page, 4);
  await waitUntil("all four usage meters", async () => (await d.page.locator('[data-testid="usage-claude"]:visible, [data-testid="usage-ollama"]:visible, [data-testid="usage-openai"]:visible, [data-testid="usage-radius"]:visible').count()) === 4);
  await shot(d.page, "grid-desktop");
  await d.page.goto(tabHash("docs", docs.tab));
  await cells(d.page, 2);
  await d.page.locator('[data-testid="session-row"][data-session="docs"]').waitFor();
  await d.page.locator('[data-testid="session-menu"][aria-label="Menu of docs"]').click(); // the session's lifecycle menu
  await shot(d.page, "sessions-desktop");
  // the "⋯" pane menu of the blocked cell, open (the directory, the rows chip in the tail view, Zoom), cropped to that cell
  await d.page.goto(tabHash("shop", shop.tab).replace(`${url}/`, `${url}/?fill=off`));
  await cells(d.page, 4);
  const pmCell = d.page.locator('.main .cell[data-pane]:visible:has([data-testid="pane-reply"].primary)').first();
  await pmCell.locator('[data-testid="pane-menu"]').click();
  await d.page.getByTestId("pane-menu-body").waitFor();
  await d.page.getByTestId("pane-size").waitFor();
  const pm = (await pmCell.boundingBox())!;
  const pmPad = 16;
  await shot(d.page, "pane-menu", { clip: { x: Math.max(0, pm.x - pmPad), y: Math.max(0, pm.y - pmPad), width: Math.min(1280 - Math.max(0, pm.x - pmPad), pm.width + 2 * pmPad), height: Math.min(800 - Math.max(0, pm.y - pmPad), pm.height + 2 * pmPad) } });
  await d.page.keyboard.press("Escape");
  await d.ctx.close();

  // 2) phone: one pane (the lead) with the usage meters in the status bar
  const p = await open(390, 844, true, 2);
  await p.page.goto(tabHash("shop", shop.tab, tl));
  await p.page.getByTestId("drawer-toggle").waitFor();
  await waitUntil("one pane", async () => (await p.page.locator(".main [data-pane]:visible").count()) === 1);
  await shot(p.page, "phone-terminal");

  await p.ctx.close();

  // 3) phone: Settings > Notifications (push switched on through the stubbed browser push API, wait before alerting, usage alerts, snooze, quiet hours); a taller phone so the whole section fits
  const ps = await open(390, 1760, true, 2);
  const p2 = ps;
  await p2.page.goto(tabHash("shop", shop.tab, tl));
  await p2.page.getByTestId("drawer-toggle").waitFor();
  await openSettings(p2.page, "alerts");
  await p2.page.getByTestId("push-toggle").waitFor();
  await waitUntil("push row ready", async () => !(await p2.page.getByTestId("push-toggle").isDisabled()));
  await p2.page.getByTestId("push-toggle").click();
  await waitUntil("push on", async () => (await p2.page.getByTestId("push-toggle").getAttribute("aria-pressed")) === "true");
  await p2.page.evaluate(() => { // the Notifications section at the top: push, wait before alert, snooze, quiet hours, usage alerts
    (document.querySelector('[data-section="notifications"]') as HTMLElement).scrollIntoView({ block: "start" });
  });
  await shot(p2.page, "phone-settings");
  await p2.page.getByTestId("push-toggle").click(); // off again: the demo leaves no subscription behind
  await waitUntil("push off", async () => (await p2.page.getByTestId("push-toggle").getAttribute("aria-pressed")) === "false");
  await p2.page.getByTestId("settings-close").click();
  await p2.ctx.close();

  // 4) the four palettes side by side (Settings > Look, the Color palette cards, on a 390x740 phone, joined by a tiny page with a label under each; the page behind wears the palette; Auto follows the device, a light one here)
  const q = await open(390, 740, true, 1);
  await q.page.goto(`${url}/#/s/shop`);
  await q.page.getByTestId("room-page").waitFor();
  const PALETTES = [["auto", "Auto (a light device)"], ["light", "Light"], ["dark", "Dark"], ["contrast", "High contrast"]] as const;
  const shots: string[] = [];
  await openSettings(q.page);
  for (const [id] of PALETTES) {
    await q.page.getByTestId(`palette-${id}`).click();
    await waitUntil(`palette ${id}`, async () => (await q.page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === id);
    await q.page.getByTestId(`palette-${id}`).evaluate((e) => e.closest("[data-section]")!.scrollIntoView({ block: "start" })); // the profile card above would push the cards off a phone this size
    await q.page.mouse.move(2, 2);
    await sleep(1500);
    shots.push((await q.page.screenshot()).toString("base64"));
  }
  await q.page.getByTestId("palette-auto").click(); // the demo's own default
  await waitUntil("palette auto", async () => (await q.page.evaluate(() => document.documentElement.getAttribute("data-palette"))) === "auto");
  await q.ctx.close();
  const join3 = await browser.newContext({ viewport: { width: 1650, height: 740 }, deviceScaleFactor: 1 });
  const jp = await join3.newPage();
  await jp.setContent(`<body style="margin:0;background:#fff;display:flex;gap:30px">${shots.map((b, i) => `<div style="display:flex;flex-direction:column;align-items:center;gap:8px"><img src="data:image/png;base64,${b}" width="390" height="690"><div style="font:15px system-ui,-apple-system,sans-serif;color:#111">${PALETTES[i]![1]}</div></div>`).join("")}</body>`);
  await jp.waitForFunction(() => [...document.images].every((i) => i.complete));
  const pal = await jp.screenshot({ path: join(OUT, "palettes.png") });
  console.log(`palettes.png ${(pal.length / 1024).toFixed(0)} KB`);
  await join3.close();

  // 6) phone: the reply dialog of an idle agent pane with the quick-reply chips (nothing is sent)
  const qr = await open(390, 844, true, 2);
  await qr.page.goto(tabHash("shop", shop.tab, br));
  await qr.page.getByTestId("drawer-toggle").waitFor();
  await waitUntil("one pane", async () => (await qr.page.locator(".main [data-pane]:visible").count()) === 1);
  await qr.page.locator('[data-testid="pane-reply"]').first().click();
  await qr.page.getByTestId("reply-dialog").waitFor();
  await waitUntil("the four chips", async () => (await qr.page.getByTestId("quick-reply").count()) === 4);
  await shot(qr.page, "phone-quick-replies");
  await qr.ctx.close();

  // 7) desktop: the New session dialog with a team (the preset chips, the rows with their model menus), then the confirm screen; NEVER confirmed
  const t = await open(1280, 2400, false, 1.5); // tall: the ten rows (the lead + nine) show only in a tall window
  await t.page.goto(tabHash("shop", shop.tab));
  await cells(t.page, 4);
  await t.page.getByTestId("session-new").click();
  const dlg = t.page.getByTestId("new-session-dialog");
  await dlg.waitFor();
  await dlg.getByLabel("Start directory").fill("/home/demo/projects/webshop");
  await dlg.getByLabel("Session name").fill("webshop");
  await chooseTeam(dlg, "team-mode-team");
  await pickPreset(dlg, "full"); // the Full preset: nine rows checked, the status says Full
  await t.page.mouse.move(2, 2); // the pointer off the pressed chip: its hover colour is not the subject
  // the shot shows the preset chips, the status and the rows with their model menus
  const tb = (await dlg.boundingBox())!;
  await shot(t.page, "team-dialog", { clip: { x: Math.max(0, tb.x - 32), y: Math.max(0, tb.y - 32), width: tb.width + 64, height: tb.height + 64 } });
  await dlg.getByTestId("new-session-submit").click(); // "Review team": the confirm screen. Start is never pressed.
  await dlg.getByTestId("team-confirm").waitFor();
  const bb = (await dlg.boundingBox())!;
  const pad = 40;
  await shot(t.page, "team-confirm", { clip: { x: Math.max(0, bb.x - pad), y: Math.max(0, bb.y - pad), width: bb.width + 2 * pad, height: bb.height + 2 * pad } });
  await t.ctx.close(); // closing the page ends the dialog: Start is never pressed

  // 8) phone: a 1 h snooze through the Settings buttons: the chip in the status bar next to the Snooze / Quiet hours rows (two phones side by side; the Settings sheet covers the status bar)
  const sn = await open(390, 844, true, 2);
  await sn.page.goto(tabHash("shop", shop.tab, tl));
  await sn.page.getByTestId("drawer-toggle").waitFor();
  await waitUntil("one pane", async () => (await sn.page.locator(".main [data-pane]:visible").count()) === 1);
  await openSettings(sn.page, "alerts");
  await sn.page.getByTestId("snooze-1h").click();
  await waitUntil("the snooze", async () => /snoozed until/.test(await sn.page.getByTestId("snooze-status").innerText()));
  await sn.page.evaluate(() => (document.querySelector(".snooze-control") as HTMLElement).closest(".settings-row")!.scrollIntoView({ block: "start" }));
  await sleep(1500);
  const rows = await sn.page.screenshot();
  await sn.page.getByTestId("settings-close").click();
  await sn.page.getByTestId("settings-panel").waitFor({ state: "detached" });
  await sn.page.getByTestId("alert-chip").waitFor();
  await sn.page.mouse.move(2, 500); // the pointer was left where Close was, over the usage ring, which opens on hover
  await sleep(1500);
  const bar = await sn.page.screenshot();
  const both = await browser.newContext({ viewport: { width: 810, height: 844 }, deviceScaleFactor: 2 });
  const bp = await both.newPage();
  await bp.setContent(`<body style="margin:0;background:#fff;display:flex;gap:30px">${[bar, rows].map((b) => `<img src="data:image/png;base64,${b.toString("base64")}" width="390" height="844">`).join("")}</body>`);
  await bp.waitForFunction(() => [...document.images].every((i) => i.complete));
  const snoozeShot = await bp.screenshot({ path: join(OUT, "phone-snooze.png") });
  console.log(`phone-snooze.png ${(snoozeShot.length / 1024).toFixed(0)} KB`);
  await both.close();
  await openSettings(sn.page, "alerts"); // the demo leaves no snooze behind
  await sn.page.getByTestId("snooze-cancel").click();
  await waitUntil("the snooze is off", async () => (await sn.page.getByTestId("snooze-status").innerText()).includes("not snoozed"));
  await sn.ctx.close();

  // 9) phone: the Ideas view of `shop` (2 doing with agent notes, 1 planned, 3 open from the owner, 3 done: collapsed) with one row open, and the Add window
  seedIdeas("shop");
  const id = await open(390, 1180, true, 2); // a taller phone: every group and the Done row fit with one row open
  await id.page.goto(`${url}/#/s/shop/ideas`);
  await id.page.getByTestId("ideas-view").waitFor();
  await waitUntil("the seeded list", async () => (await id.page.getByTestId("idea-row").count()) === 6);
  await id.page.locator('[data-testid="idea-row"][data-id="a1b2c001"] .idea-head').click(); // the first doing row: its status chips show
  await id.page.getByTestId("idea-status-doing").waitFor();
  await shot(id.page, "phone-ideas");
  await id.page.locator('[data-testid="idea-row"][data-id="a1b2c001"] .idea-head').click(); // closed again
  await id.page.getByTestId("ideas-add").click();
  const idlg = id.page.getByTestId("idea-dialog");
  await idlg.waitFor();
  await idlg.getByTestId("idea-kind-feature").click();
  await idlg.getByTestId("idea-text").fill("Show the stock level on the product page, with a Only 3 left hint under 5");
  await waitUntil("the counter", async () => /^\d+ \/ 500$/.test((await idlg.getByTestId("idea-counter").innerText()).trim()));
  const ib = (await idlg.boundingBox())!;
  const ix = Math.max(0, ib.x - 16);
  const iy = Math.max(0, ib.y - 16);
  await shot(id.page, "ideas-add", { clip: { x: ix, y: iy, width: Math.min(390 - ix, ib.width + 32), height: Math.min(1180 - iy, ib.height + 32) } });
  await idlg.getByTestId("idea-cancel").click(); // nothing is added
  await id.ctx.close();

  // 10) the backgrounds: the owner's own picture through the REAL pipeline (the browser re-encodes it, the server strips it, the setting is saved)
  const bgPicture = process.env.DOCS_BG_PICTURE;
  if (bgPicture === undefined || bgPicture.trim() === "") {
    console.log("DOCS_BG_PICTURE is not set: the background screenshots are skipped (every other shot ran)");
  } else {
    if (!existsSync(bgPicture)) throw new Error(`DOCS_BG_PICTURE does not exist: ${bgPicture}`);
    /** The Settings panel, scrolled to the Background section (the panel may already be open: the shell is inert while it is). */
    const bgOpen = async (page: Page): Promise<void> => {
      if ((await page.getByTestId("settings-panel").count()) === 0) await openSettings(page);
      await page.locator('[data-section="background"]').scrollIntoViewIfNeeded();
      await sleep(500);
    };
    /** Picks the picture through the real UI (the browser re-encodes it, the server strips it, the choice is saved for the session of the route). */
    const bgPick = async (page: Page): Promise<void> => {
      await bgOpen(page);
      await page.locator('[data-testid="bg-file"]').setInputFiles(bgPicture);
      await waitUntil("the picture", async () => (await page.locator('.main[data-bg="image"]').count()) === 1, 40_000);
    };
    /** The picture strength chip. The labels are inverted on purpose: "Strong" is the stored "subtle" (the veil covers least, the picture shows most). */
    const bgStrength = async (page: Page, dim: "subtle" | "medium" | "strong"): Promise<void> => {
      await page.getByTestId(`bg-dim-${dim}`).click();
      await waitUntil(`the ${dim} strength`, async () => (await page.locator(".main").getAttribute("data-dim")) === dim, 20_000);
    };
    const bgClose = async (page: Page): Promise<void> => {
      await page.getByTestId("settings-close").click();
      await page.getByTestId("settings-panel").waitFor({ state: "detached" });
    };

    // the 2x2 grid of `shop` with the picture at the "Strong" chip (the same viewport as grid-desktop.png; the raster is a little smaller: a photo does not compress in PNG)
    const bd = await open(1280, 800, false, 0.8);
    await bd.page.goto(tabHash("shop", shop.tab));
    await cells(bd.page, 4);
    await bgPick(bd.page);
    await bgStrength(bd.page, "subtle");
    await bgClose(bd.page);
    await bd.page.evaluate(() => document.querySelectorAll("*").forEach((e) => { e.scrollTop = 0; })); // the Settings panel scrolled the sidebar: the picture shows it from the top
    await bd.page.mouse.move(2, 500); // off the usage ring, which opens on hover
    await shot(bd.page, "background-desktop");

    await bd.ctx.close();

    // the right part of the SAME grid at the three strengths, side by side: there the picture's logo and the glowing chip are visible with the text over them
    // (a second page with a smaller raster: three photo crops do not compress in PNG)
    const bs = await open(1280, 800, false, 0.6);
    await bs.page.goto(tabHash("shop", shop.tab));
    await cells(bs.page, 4);
    await bgPick(bs.page);
    const strengths: { label: string; b64: string }[] = [];
    for (const [dim, label] of [["subtle", "Strong"], ["medium", "Medium"], ["strong", "Faint"]] as const) {
      await bgOpen(bs.page);
      await bgStrength(bs.page, dim);
      await bgClose(bs.page);
      await bs.page.mouse.move(2, 500); // off the usage ring, which opens on hover
      await sleep(2000);
      strengths.push({ label, b64: (await bs.page.screenshot({ clip: { x: 700, y: 40, width: 580, height: 750 } })).toString("base64") });
    }
    await bs.ctx.close();
    const bjoin = await browser.newContext({ viewport: { width: 1116, height: 510 }, deviceScaleFactor: 1 });
    const bjp = await bjoin.newPage();
    await bjp.setContent(`<body style="margin:0;background:#fff;display:flex;gap:20px;padding:16px 0">${strengths.map((s) => `<div style="display:flex;flex-direction:column;align-items:center;gap:10px"><img src="data:image/png;base64,${s.b64}" width="348" height="450"><div style="font:15px system-ui,-apple-system,sans-serif;color:#111">${s.label}</div></div>`).join("")}</body>`);
    await bjp.waitForFunction(() => [...document.images].every((i) => i.complete));
    const strShot = await bjp.screenshot({ path: join(OUT, "background-strengths.png") });
    console.log(`background-strengths.png ${(strShot.length / 1024).toFixed(0)} KB`);
    await bjoin.close();

    // the Settings > Background section of a phone: the scope, the choice, the swatches, the strength chips, the switch and the notes
    const bset = await open(390, 1200, true, 2);
    await bset.page.goto(tabHash("shop", shop.tab, tl));
    await bset.page.getByTestId("drawer-toggle").waitFor();
    await bgOpen(bset.page);
    await waitUntil("the picture is the current choice", async () => (await bset.page.getByTestId("bg-kind-image").getAttribute("aria-checked")) === "true", 20_000);
    await bgStrength(bset.page, "subtle"); // the "Strong" chip, the same as the desktop shot
    await bset.page.evaluate(() => (document.querySelector('[data-section="background"]') as HTMLElement).scrollIntoView({ block: "start" }));
    await sleep(800);
    // only the Background section: from its heading down to the status line (the next section is not part of the picture)
    const bb = (await bset.page.locator('[data-section="background"]').boundingBox())!;
    await shot(bset.page, "phone-background-settings", { clip: { x: 0, y: Math.max(0, bb.y - 8), width: 390, height: Math.min(1200, bb.height + 16) } });
    await bset.ctx.close();
  }

  }

  // 11) the Timeline page: the planted lanes of the demo shop (the desktop with a bar's card open, the phone with the group select on `shop`)
  plantTimeline();
  // the blocked marker on the lead's lane: the demo's own states were set BEFORE the app started (only its baseline), so the alert needs a transition of its own.
  // Only a LEAD pane is watched (shared/push.ts: isLeadPane), so the lead pane blocks - the marker lands on the session's lead lane.
  agent("shop", tl, "claude", "lead", "working");
  await sleep(1500);
  agent("shop", tl, "claude", "lead", "blocked");
  await sleep(6000); // the alert's debounce, then the row is in the activity log
  const tld = await open(1100, 900, false);
  await tld.page.goto(`${url}/#/timeline`);
  await tld.page.getByTestId("timeline-view").waitFor();
  await waitUntil("the planted bars", async () => (await tld.page.locator('[data-testid="timeline-bar"]').count()) >= 10, 30_000);
  const bars = tld.page.locator('[data-testid="timeline-bar"]');
  for (let i = 0; i < (await bars.count()); i++) { // the card of the lead's first stretch
    await bars.nth(i).click();
    if ((await tld.page.getByTestId("timeline-card").locator("h3").innerText()) === "shop.lead") break;
  }
  await waitUntil("the card", async () => (await tld.page.getByTestId("timeline-card").count()) === 1);
  const tv = (await tld.page.locator('[data-testid="timeline-view"]').boundingBox())!;
  const tlg = (await tld.page.locator('[data-testid="timeline-legend"]').boundingBox())!;
  await shot(tld.page, "timeline-desktop", { clip: { x: Math.max(0, tv.x), y: Math.max(0, tv.y), width: Math.min(1100 - Math.max(0, tv.x), tv.width), height: Math.min(900 - Math.max(0, tv.y), tlg.y + tlg.height + 12 - tv.y) } });
  await tld.ctx.close();

  const tlp = await open(390, 1300, true, 2);
  await tlp.page.goto(`${url}/#/timeline`);
  await tlp.page.getByTestId("timeline-view").waitFor();
  await waitUntil("the planted bars", async () => (await tlp.page.locator('[data-testid="timeline-bar"]').count()) >= 4, 30_000);
  // the picture is the Timeline view itself (as on desktop): the page heading and briefing would show only empty recorded work before the room is seeded
  const tvp = (await tlp.page.getByTestId("timeline-view").boundingBox())!;
  // the chart opens at "now"; scroll it back so the planted work fills the frame, whatever the time of day
  await tlp.page.locator('[data-testid="timeline-bar"]').first().evaluate((bar) => {
    let box = bar.parentElement!;
    while (box.scrollWidth <= box.clientWidth || !/auto|scroll/.test(getComputedStyle(box).overflowX)) box = box.parentElement!;
    const right = Math.max(...[...box.querySelectorAll('[data-testid="timeline-bar"]')].map((b) => b.getBoundingClientRect().right));
    box.scrollLeft -= box.getBoundingClientRect().right - right - 24;
  });
  const plg = (await tlp.page.locator('[data-testid="timeline-legend"]').boundingBox())!; // the picture ends with the legend (the page below it is empty)
  const ty = Math.max(0, tvp.y);
  await shot(tlp.page, "timeline-phone", { clip: { x: 0, y: ty, width: 390, height: plg.y + plg.height + 4 - ty } });
  await tlp.ctx.close();

  // 12) Usage & budget > Monthly limits: invented spend, two limits typed through the real input (shop at 58 %, trading-bot over its limit = PAUSED)
  plantBudget();
  const bd = await open(1100, 900, false);
  await bd.page.goto(`${url}/#/usage`);
  const bLim = bd.page.getByTestId("budget-limits");
  await bLim.waitFor();
  await waitUntil("the three planted rows", async () => (await bLim.getByTestId("budget-row").count()) >= 3, 30_000);
  for (const [name, limit] of [["shop", "150"], ["trading-bot", "150"]] as const) {
    const row = bLim.getByTestId("budget-row").filter({ hasText: name });
    await row.getByTestId("budget-input").fill(limit);
    await row.getByTestId("budget-input").press("Enter");
  }
  await waitUntil("the paused row", async () => (await bLim.getByTestId("budget-continue").count()) === 1, 60_000);
  await bd.page.waitForTimeout(600);
  await bLim.scrollIntoViewIfNeeded();
  const bb2 = (await bLim.boundingBox())!; // the block with a little air around it (the page's own edge is not the subject)
  const bx = Math.max(0, bb2.x - 24);
  const by = Math.max(0, bb2.y - 44); // from the section heading
  await shot(bd.page, "spend-limits-desktop", { clip: { x: bx, y: by, width: Math.min(1100 - bx, bb2.width + 48), height: Math.min(900 - by, bb2.height + 72) } });
  await bd.ctx.close();

  // 13) the Team room, its drawer, the command menu, the strips, the phone and the worker queue (scripts/shoot-docs-room.mts: fake pi agents with planted session files and a planted queue)
  const roomPi = piKit(hd, DEMO);
  await shootRoom({ url, demo: DEMO, session: "shop", workspace: shop.workspace, cwd: join(DEMO, "projects", "shop-api"), pi: roomPi, piPath: piBin(DEMO), hd, oldTab: shop.tab, open, shot, sleep, waitUntil, out: OUT, themesDir: process.env.DOCS_THEMES_DIR });

  // 14) the whole Usage & budget page (four provider cards, Today by session, the limits) in a tall window, after the spend is planted: the same numbers as the room's Usage strip
  const up = await open(1280, 1500, false);
  await up.page.goto(`${url}/#/usage`);
  await up.page.locator('[data-testid="usage-panel-openai"]').waitFor();
  await waitUntil("today's rows", async () => (await up.page.getByTestId("today-row").count()) >= 3, 30_000);
  await up.page.waitForTimeout(800);
  await shot(up.page, "usage-limits-desktop");
  await up.ctx.close();

  // 15) the Team Room 3.0 pictures (New assignment dialog, a mission page, the Deliverables viewer, Activity Highlights)
  await shootWorkDocs({ demo: DEMO, project: join(DEMO, "projects", "shop-api"), session: "shop", url, open, shot, sleep, waitUntil, restartApp, markWorking: (pane) => { roomPi.report("shop", pane, "working"); } });
} finally {
  await browser?.close().catch(() => {});
  cleanup();
  console.log("real sessions before:", realBefore.join(","));
  console.log("real sessions after: ", realNames().join(","));
}

/** Fake ideas about the demo shop, written with the product's own file rules (0700 dir, 0600 file, one line per event) into the DEMO home. */
function seedIdeas(session: string): void {
  const dir = ideasDir(DEMO);
  if (ensureIdeasDir(dir) !== "ok") throw new Error("the demo ideas dir is not usable");
  const now = Date.now();
  const MIN = 60_000;
  // [id, kind, text, added by, status, note, status set by, minutes ago]
  const items: [string, IdeaKind, string, IdeaBy, IdeaStatus, string | undefined, IdeaBy, number][] = [
    ["a1b2c001", "task", "Add discount codes to the checkout", "web", "doing", "Code lookup and the API are done; cart totals with a code are next", "cli", 50],
    ["a1b2c002", "feature", "Export orders as CSV", "web", "doing", "Waiting for the column list from the owner", "cli", 40],
    ["a1b2c003", "task", "Round the cart total once, after tax", "web", "planned", undefined, "web", 90],
    ["a1b2c004", "idea", "Dark mode for the order dashboard", "web", "open", undefined, "web", 200],
    ["a1b2c005", "later", "Email the receipt in the customer's language", "web", "open", undefined, "web", 300],
    ["a1b2c006", "idea", "A wishlist page for returning customers", "web", "open", undefined, "web", 400],
    ["a1b2c007", "task", "Fix the 404 on the product search page", "web", "done", undefined, "cli", 600],
    ["a1b2c008", "feature", "Free-shipping banner over 50", "web", "done", undefined, "cli", 700],
    ["a1b2c009", "later", "Remove the unused coupon table", "web", "done", undefined, "cli", 800],
  ];
  const put = (e: Parameters<typeof encodeEvent>[0]): void => {
    const line = encodeEvent(e);
    if (line === undefined || appendIdeaLine(dir, session, line, e.op === "add" ? "add" : "other") !== "ok") throw new Error("seeding the demo ideas failed");
  };
  for (const [id, kind, text, by, status, note, setBy, ago] of items) {
    put({ op: "add", v: 1, id, kind, text, by, ts: now - (ago + 30) * MIN });
    if (status !== "open" || note !== undefined) put({ op: "status", v: 1, id, status, ...(note !== undefined ? { note } : {}), by: setBy, ts: now - ago * MIN });
  }
}

/** Runs in the page before the app (addInitScript): a fake Notification + push manager, so the Settings row can show the "On" state without any network. Self-contained. */
function pushStub(): void {
  const w = window as any;
  let sub: { endpoint: string; p256dh: string; auth: string } | null = null;
  class FakeNotification {
    static permission = "default";
    static requestPermission() { FakeNotification.permission = "granted"; return Promise.resolve("granted"); }
  }
  Object.defineProperty(w, "Notification", { configurable: true, writable: true, value: FakeNotification });
  Object.defineProperty(w, "PushManager", { configurable: true, writable: true, value: function PushManager() {} });
  const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const wrap = (r: { endpoint: string; p256dh: string; auth: string }) => ({
    endpoint: r.endpoint,
    toJSON: () => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }),
    unsubscribe: async () => { sub = null; return true; },
  });
  const manager = {
    getSubscription: async () => (sub ? wrap(sub) : null),
    subscribe: async () => {
      const zeros = new Uint8Array(65); zeros[0] = 4; // not a curve point: the server's encryption step fails before any request is made
      sub = { endpoint: `https://fcm.googleapis.com/fcm/send/demo-${Math.random().toString(36).slice(2)}`, p256dh: b64u(zeros), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) };
      return wrap(sub);
    },
  };
  Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { configurable: true, get: () => manager });
}
