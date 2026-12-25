// Demo pictures of Team Room 3.0's six reference screens [lc98-t4], shot against the REAL server in the e2e work rig.
// Usage: node scripts/shoot-work.mts <outdir>   (run in the worktree of the commit under test; needs a built dist/web)
// Everything lives in the harness's temp HOME and throwaway herdr session (example names only: Milo, Kit, Ada, Pip; mission "Guest checkout").
// The writes go through the real server and the real queue CLI from the checkout (workrig.ts); no real team, home or service is touched.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright-core";
import { guardStreams, rawClient, sleep, waitUntil } from "../tests/e2e/harness.ts";
import { createWorkRig, type WorkRig } from "../tests/e2e/workrig.ts";
import { encodeQueueEvent, parseQueueLine } from "../src/shared/queue.ts";
import { encodeWorkEvent, parseWorkLine } from "../src/shared/work.ts";

const OUTDIR = process.argv[2];
if (OUTDIR === undefined || OUTDIR === "") {
  process.stderr.write("usage: node scripts/shoot-work.mts <outdir>\n");
  process.exit(2);
}
const OUT = resolve(OUTDIR);
mkdirSync(OUT, { recursive: true });

const MIN = 60_000;
const QUEUED_TITLE = "Verify guest checkout on mobile with a declined card retry";
// ---- a tiny PNG for the Screenshot tab of the report (no dependencies) ------------------------------------

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function demoPng(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  const set = (x: number, y: number, r: number, g: number, b: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * (w * 4 + 1) + 1 + x * 4;
    raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = 255;
  };
  const box = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number): void => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y, r, g, b);
  };
  box(0, 0, w, h, 22, 24, 31); // page
  box(0, 0, w, 44, 30, 33, 43); // bar
  box(24, 22, 120, 30, 130, 126, 168);
  box(90, 84, w - 90, h - 48, 34, 37, 47); // card
  box(120, 112, 300, 124, 96, 98, 116); // title
  box(120, 146, w - 160, 168, 45, 48, 62); // text line
  box(120, 184, w - 230, 206, 45, 48, 62);
  for (let i = 0; i < 3; i++) {
    const y = 236 + i * 34;
    box(120, y, 144, y + 16, 72, 158, 120);
    box(156, y + 4, w - 220, y + 14, 74, 78, 96);
  }
  box(120, h - 92, 252, h - 62, 188, 181, 250); // primary button
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- small helpers on the rig ------------------------------------------------------------------------------

interface WorkResult { ok?: boolean; code?: string; ids?: string[]; perMember?: { key: string; ok: boolean; id?: string; task?: string }[] }
interface MissionRow { id: string; title: string; state: string; parts: { id: string; task: string; member: { name: string }; state: string }[] }
interface MissionsAnswer { t: string; missions: { id: string; title: string; status: string }[]; assignments: MissionRow[] }
interface MembersAnswer { t: string; members: { key: string; name: string }[]; lead?: { name: string } }

async function rawWrite(r: WorkRig, msg: Record<string, unknown> & { op: string }): Promise<WorkResult> {
  const c = await rawClient(r.h);
  try {
    c.send(msg);
    await waitUntil(`the answer to ${String(msg.t)}`, () => c.msgs.some((m) => m.t === "work.result" && m.op === msg.op), 20_000);
    const res = c.msgs.find((m) => m.t === "work.result" && m.op === msg.op) as WorkResult;
    if (res.ok !== true) throw new Error(`${String(msg.t)} refused: ${JSON.stringify(res)}`);
    return res;
  } finally {
    c.close();
  }
}

async function askMissions(r: WorkRig): Promise<MissionsAnswer> {
  const c = await rawClient(r.h);
  try {
    c.send({ t: "work.missions", session: r.s.name });
    await waitUntil("work.missions", () => c.msgs.some((m) => m.t === "work.missions" && m.session === r.s.name), 15_000);
    return c.msgs.find((m) => m.t === "work.missions" && m.session === r.s.name) as unknown as MissionsAnswer;
  } finally {
    c.close();
  }
}

const askMembers = (r: WorkRig): Promise<MembersAnswer> =>
  r.ask<MembersAnswer>({ t: "work.members", session: r.s.name }, (m) => m.t === "work.members" && m.session === r.s.name);

const paneOf = (r: WorkRig, key: string): string => (key === "lead" ? r.lead.pane : r.roles[key]!.pane);
function cli(r: WorkRig, key: string, args: string[]): string {
  const res = r.cli(args, { pane: paneOf(r, key) });
  if (res.status !== 0) throw new Error(`herdr-queue ${args.join(" ")} failed (${res.status}): ${res.stderr || res.stdout}`);
  return res.stdout;
}
function reportFile(r: WorkRig, name: string, text: string | Buffer): void {
  const dir = join(r.project, ".herdr-team", "reports");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, name);
  writeFileSync(file, text, { mode: 0o600 });
}

async function rowByTitle(r: WorkRig, title: string, ok: (row: MissionRow) => boolean, what: string): Promise<MissionRow> {
  let last: MissionRow | undefined;
  await waitUntil(what, async () => {
    const m = await askMissions(r);
    last = m.assignments.find((a) => a.title === title);
    return last !== undefined && ok(last);
  }, 40_000);
  return last!;
}

/** A start-now assignment reaches its pane on a server tick: wait for the GO line before the CLI may close it. */
async function waitSent(r: WorkRig, role: string, task: string): Promise<void> {
  await waitUntil(`GO ${task} in the ${role} pane`, () => r.typed(role).some((l) => l.text.includes(`GO ${task}:`)), 30_000);
}

// ---- the demo data -----------------------------------------------------------------------------------------

let opSeq = 0x1000_0000;
const nextOp = (): string => (opSeq++).toString(16).padStart(16, "0");

interface Team { missionId: string; viewerId: string }

async function seedDemo(r: WorkRig): Promise<Team> {
  // The fake pi never finishes anything by itself: this script drives the real queue CLI so every state and file list is exact.
  for (const role of ["lead", "backend", "frontend", "tests"]) r.setPlan(role, { report: false, done: false });

  await rawWrite(r, {
    t: "mission.create", session: r.s.name, op: nextOp(), title: "Guest checkout",
    objective: "Make checkout work for guests without an account.",
    criteria: ["Guests can pay without an account", "A declined card keeps the cart", "One confirmation email per order"],
  });
  const missions = await askMissions(r);
  const mission = missions.missions.find((m) => m.title === "Guest checkout");
  if (mission === undefined) throw new Error(`the mission was not created: ${JSON.stringify(missions.missions)}`);
  const missionId = mission.id;

  // Oldest first so the Activity list reads newest on top: question, handoff, three done assignments, the result waiting for review, the queued work.
  cli(r, "lead", ["ask", "Should a declined card keep the cart items?", "--option", "Keep the cart", "--option", "Empty the cart"]);
  const handoff = r.cli(["assign", "frontend", "handoff-guest", "--title", "Hand the guest API to Ada", "--for", "backend"], { pane: r.lead.pane });
  if (handoff.status !== 0) throw new Error(`handoff assign failed: ${handoff.stderr || handoff.stdout}`);
  cli(r, "frontend", ["done", "handoff-guest", "--summary", "Guest API handed to Ada"]);

  // 1. Define the guest flow — Milo, done
  const flow = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: nextOp(), title: "Define the guest flow",
    text: "Write down how a guest goes from the cart to the receipt.", to: "lead", mission: missionId, pri: "normal", start: "now", approval: false, steerLead: true,
  });
  const flowTask = flow.perMember?.find((p) => p.key === "lead")?.task;
  if (flowTask === undefined) throw new Error(`no lead task: ${JSON.stringify(flow)}`);
  await waitSent(r, "lead", flowTask);
  reportFile(r, "guest-flow.md", "# Guest flow\n\nThe guest path: cart, email, payment, receipt.\n");
  cli(r, "lead", ["done", flowTask, "--report", "guest-flow.md", "--summary", "Flow defined"]);
  await rowByTitle(r, "Define the guest flow", (row) => row.state === "done", "the guest flow done");

  // 2. Allow orders without a login — Kit, done
  const api = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: nextOp(), title: "Allow orders without a login",
    text: "Create guest orders without an account.", to: [{ key: "backend" }], mission: missionId, pri: "normal", start: "now", approval: false,
  });
  const apiTask = api.perMember?.find((p) => p.key === "backend")?.task;
  if (apiTask === undefined) throw new Error(`no backend task: ${JSON.stringify(api)}`);
  await waitSent(r, "backend", apiTask);
  cli(r, "backend", ["progress", apiTask, "1/2", "Reading the order service"]);
  cli(r, "backend", ["progress", apiTask, "2/2", "Writing the guest order endpoint"]);
  reportFile(r, "guest-api.md", "# Guest order API\n\nPOST /orders now accepts a guest email.\n");
  cli(r, "backend", ["done", apiTask, "--report", "guest-api.md", "--summary", "Guest order API done"]);
  await rowByTitle(r, "Allow orders without a login", (row) => row.state === "done", "the guest API done");

  // 3. Build the payment form — Ada, done
  const form = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: nextOp(), title: "Build the payment form",
    text: "Add the guest payment form to checkout.", to: [{ key: "frontend" }], mission: missionId, pri: "normal", start: "now", approval: false,
  });
  const formTask = form.perMember?.find((p) => p.key === "frontend")?.task;
  if (formTask === undefined) throw new Error(`no frontend task: ${JSON.stringify(form)}`);
  await waitSent(r, "frontend", formTask);
  cli(r, "frontend", ["progress", formTask, "1/1", "Building the payment form"]);
  reportFile(r, "payment-form.md", "# Payment form\n\nThe checkout page has email and card fields for guests.\n");
  cli(r, "frontend", ["done", formTask, "--report", "payment-form.md", "--summary", "Payment form built"]);
  await rowByTitle(r, "Build the payment form", (row) => row.state === "done", "the payment form done");

  // 4. Test desktop checkout — Pip, handing in report + screenshot + test code, waiting for the owner
  const test = await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: nextOp(), title: "Test desktop checkout",
    text: "Test the desktop checkout with a new email address.", to: [{ key: "tests" }], mission: missionId, pri: "normal", start: "now", approval: true,
  });
  const testTask = test.perMember?.find((p) => p.key === "tests")?.task;
  const testId = test.ids?.[0];
  if (testTask === undefined || testId === undefined) throw new Error(`no tests task: ${JSON.stringify(test)}`);
  await waitSent(r, "tests", testTask);
  reportFile(r, "desktop.png", demoPng(640, 360));
  reportFile(r, "checkout.test.ts", [
    "// The desktop checkout path a guest takes",
    "test(\"a guest pays with a new email address\", async ({ page }) => {",
    "  await page.goto(\"/checkout\");",
    "  await page.getByLabel(\"Email\").fill(\"guest@example.com\");",
    "  await page.getByRole(\"button\", { name: \"Pay\" }).click();",
    "  await expect(page.getByText(\"Order confirmed\")).toBeVisible();",
    "});",
    "",
  ].join("\n"));
  cli(r, "tests", ["deliver", testTask, ".herdr-team/reports/desktop.png", ".herdr-team/reports/checkout.test.ts"]);
  reportFile(r, "desktop-report.md", [
    "# Guests can now pay without an account",
    "",
    "I tested the desktop checkout with a new email address. The order went through without a sign-in prompt, and the receipt arrived once.",
    "",
    "- Continue as guest",
    "- Retry a declined card without losing the cart",
    "- Send a single confirmation email",
    "",
    "Mobile coverage is a separate assignment.",
    "",
  ].join("\n"));
  cli(r, "tests", ["done", testTask, "--report", "desktop-report.md", "--summary", "Desktop checkout tested"]);
  await rowByTitle(r, "Test desktop checkout", (row) => row.state === "ready_for_review" && row.parts[0]?.task === testTask, "the desktop test ready for review");

  // 5. Verify guest checkout on mobile — Pip + Ada, queued (both marked busy so it stays queued)
  r.mark("tests", "working");
  r.mark("frontend", "working");
  await rawWrite(r, {
    t: "assign.create", session: r.s.name, op: nextOp(), title: QUEUED_TITLE,
    text: "Test a declined payment on mobile and confirm the cart survives a retry.",
    to: [{ key: "tests", part: "Mobile checkout tests" }, { key: "frontend", part: "Payment retry flow" }],
    mission: missionId, pri: "normal", start: "now", approval: true,
  });
  await rowByTitle(r, QUEUED_TITLE, (row) => row.state === "queued", "the mobile work queued");
  return { missionId, viewerId: testId };
}

// ---- backdated demo clock ----------------------------------------------------------------------------------
// The reference screens spread one morning over ~50 minutes; the real server writes every line at "now".
// After the real writes are complete, the rig's own temp queue log and work log are rewritten with planned times
// and the app is restarted (work store cache). Session files are planted against the same times.

interface DemoBar { s: number; e: number; usd: number }
interface DemoClock { bars: Record<"lead" | "backend" | "frontend" | "tests", DemoBar[]> }

const TITLES = {
  handoff: "Hand the guest API to Ada",
  flow: "Define the guest flow",
  api: "Allow orders without a login",
  form: "Build the payment form",
  test: "Test desktop checkout",
  queued: QUEUED_TITLE,
} as const;

const DEMO_MIN = {
  mission: 50,
  ask: 49,
  handoff: { assign: 48.5, sent: 48.4, done: 48, progress: [] as number[], deliver: [] as number[] },
  flow: { assign: 47.5, sent: 47.4, done: 31, progress: [] as number[], deliver: [] as number[] },
  api: { assign: 45, sent: 44.9, done: 28, progress: [44, 42], deliver: [] as number[] },
  form: { assign: 41, sent: 40.9, done: 24, progress: [40], deliver: [] as number[] },
  test: { assign: 37, sent: 36.9, done: 20, progress: [] as number[], deliver: [30] },
  queued: 2,
} as const;

function slotOf(title: string): { assign: number; sent: number; done: number; progress: readonly number[]; deliver: readonly number[] } | undefined {
  if (title === TITLES.handoff) return DEMO_MIN.handoff;
  if (title === TITLES.flow) return DEMO_MIN.flow;
  if (title === TITLES.api) return DEMO_MIN.api;
  if (title === TITLES.form) return DEMO_MIN.form;
  if (title === TITLES.test) return DEMO_MIN.test;
  if (title === TITLES.queued) return { assign: DEMO_MIN.queued, sent: DEMO_MIN.queued, done: DEMO_MIN.queued, progress: [], deliver: [] };
  return undefined;
}

async function backdateDemo(r: WorkRig): Promise<DemoClock> {
  const now = Date.now();
  const at = (m: number): number => now - Math.round(m * MIN);
  const queueFile = join(r.queue, `${r.s.name}.jsonl`);
  const workFile = join(r.dataDir, "work", r.s.name, "log.jsonl");

  const queueLines = readFileSync(queueFile, "utf8").split("\n").filter((l) => l !== "");
  const events = queueLines.map((line) => {
    const e = parseQueueLine(line);
    if (e === undefined) throw new Error(`unparsable queue line: ${line.slice(0, 120)}`);
    return e;
  });
  const titleById = new Map<string, string>();
  const titleByTask = new Map<string, string>();
  for (const e of events) {
    if ((e.t === "add" || e.t === "assign") && e.title !== undefined) {
      titleById.set(e.id, e.title);
      if (e.task !== undefined) titleByTask.set(e.task, e.title);
    }
  }
  const idAssignAt = new Map<string, number>();
  for (const e of events) {
    if (e.t === "add" || e.t === "assign") {
      const slot = slotOf(e.title ?? "");
      if (slot !== undefined) idAssignAt.set(e.id, at(slot.assign));
    }
  }
  const deliverCounts = new Map<string, number>();
  for (const e of events) {
    if (e.t === "deliver") {
      const t = titleByTask.get(e.task);
      if (t !== undefined) deliverCounts.set(t, (deliverCounts.get(t) ?? 0) + 1);
    }
  }
  const deliverTime = (title: string, slot: { done: number }, i: number): number => {
    const n = deliverCounts.get(title) ?? 0;
    // minutes BEFORE now: a larger number is earlier, and a hand-in comes before its done
    if (title === TITLES.test && n >= 1) return i === 0 ? 31 : slot.done + 0.1;
    if (i >= n) return slot.done + 0.1;
    return slot.done + 0.1 - i * 0.02;
  };
  const progressSeen = new Map<string, number>();
  const deliverSeen = new Map<string, number>();
  const requeueSeen: string[] = [];
  const shifted = events.map((e) => {
    if (e.t === "ask") { e.ts = at(DEMO_MIN.ask); return encodeQueueEvent(e).trimEnd(); }
    if (e.t === "sent" || e.t === "add" || e.t === "assign" || e.t === "done" || e.t === "progress" || e.t === "deliver") {
      const title = e.t === "add" || e.t === "assign" ? e.title ?? titleById.get(e.id)
        : e.t === "sent" ? titleById.get(e.id)
        : titleByTask.get(e.task);
      const slot = title === undefined ? undefined : slotOf(title);
      if (slot === undefined) throw new Error(`no demo time for queue event: ${JSON.stringify(e)}`);
      if (e.t === "add" || e.t === "assign") {
        if (title === TITLES.queued) {
          const i = requeueSeen.length; requeueSeen.push(e.id);
          e.ts = at(DEMO_MIN.queued) + i * 1000;
        } else e.ts = at(slot.assign);
      } else if (e.t === "sent") e.ts = at(slot.sent);
      else if (e.t === "done") e.ts = at(slot.done);
      else if (e.t === "progress") {
        if (title === TITLES.queued) throw new Error("queued demo work has progress");
        const i = progressSeen.get(title!) ?? 0; progressSeen.set(title!, i + 1);
        const slotTime = slot.progress[i];
        if (slotTime === undefined) throw new Error(`unexpected progress #${i + 1} for ${title}`);
        e.ts = at(slotTime);
      } else {
        if (title === TITLES.queued) throw new Error("queued demo work has a delivery");
        const i = deliverSeen.get(title!) ?? 0; deliverSeen.set(title!, i + 1);
        e.ts = at(deliverTime(title!, slot, i));
      }
      return encodeQueueEvent(e).trimEnd();
    }
    throw new Error(`no demo time for queue event: ${JSON.stringify(e)}`);
  });
  writeFileSync(queueFile, shifted.join("\n") + "\n");

  const workLines = readFileSync(workFile, "utf8").split("\n").filter((l) => l !== "");
  const shiftedWork = workLines.map((line) => {
    const e = parseWorkLine(line);
    if (e === undefined) throw new Error(`unparsable work line: ${line.slice(0, 120)}`);
    if (e.t === "mission.create") e.ts = at(DEMO_MIN.mission);
    else if (e.t === "brief") {
      const t = idAssignAt.get(e.a);
      if (t === undefined) throw new Error(`no demo time for brief ${e.a}`);
      e.ts = t;
    } else if (e.t === "request") {
      const ts = e.planned.map((id) => idAssignAt.get(id)).filter((x): x is number => x !== undefined);
      e.ts = ts.length > 0 ? Math.min(...ts) : at(DEMO_MIN.mission);
    } else if (e.t === "decision" || e.t === "review") throw new Error(`unexpected work event in the demo seed: ${e.t}`);
    return encodeWorkEvent(e).trimEnd();
  });
  writeFileSync(workFile, shiftedWork.join("\n") + "\n");

  // the app keeps the work log in memory: restart it after rewriting the files
  await r.h.restartApp();
  await waitUntil("the restarted app to answer work.missions", async () => (await askMissions(r)).missions.some((m) => m.title === "Guest checkout"), 25_000);

  return {
    bars: {
      lead: [{ s: at(46.5), e: at(31.5), usd: 0.14 }],
      backend: [{ s: at(43.5), e: at(28.5), usd: 0.08 }],
      frontend: [{ s: at(39.5), e: at(24.5), usd: 0.09 }],
      tests: [{ s: at(35.5), e: at(20.5), usd: 0.06 }],
    },
  };
}

// ---- the pictures ------------------------------------------------------------------------------------------

interface Variant { name: string; width: number; height: number; scheme: "dark" | "light" }
const VARIANTS: readonly Variant[] = [
  { name: "1060-dark", width: 1060, height: 900, scheme: "dark" },
  { name: "1060-light", width: 1060, height: 900, scheme: "light" },
  { name: "390-dark", width: 390, height: 844, scheme: "dark" },
  { name: "820-dark", width: 820, height: 1180, scheme: "dark" },
];

const EXTRA_VARIANTS: readonly Variant[] = VARIANTS.filter((v) => v.name === "1060-dark" || v.name === "390-dark");

const BRIEF = "Verify guest checkout on mobile. Test a declined payment and confirm the cart survives a retry.";
const PIP = { key: "tests", name: "Pip", avatar: "pip", role: "Testing" } as const;
// About 12 members: the lead, backend, frontend, tests and eight more.
const BIG_EXTRA = [
  PIP,
  { key: "docs", name: "Nia", avatar: "coral", role: "Documentation writer" },
  { key: "design", name: "Iris", avatar: "indigo", role: "Designer" },
  { key: "data", name: "Omar", avatar: "lime", role: "Data analyst" },
  { key: "review", name: "Remy", avatar: "peach", role: "Quality reviewer" },
  { key: "ops", name: "Tess", avatar: "pearl", role: "Operations engineer" },
  { key: "research", name: "Leo", avatar: "rose", role: "Researcher" },
  { key: "support", name: "Maya", avatar: "ruby", role: "Support engineer" },
  { key: "release", name: "Ben", avatar: "slate", role: "Release manager" },
] as const;

async function openVariant(r: WorkRig, v: Variant, session: string, missionId?: string): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
  const context = await r.h.browser.newContext({ viewport: { width: v.width, height: v.height }, colorScheme: v.scheme, storageState: await r.h.storageState() });
  await guardStreams(context);
  const problems: string[] = [];
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(25_000);
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  const base = `${r.h.url}/#/s/${encodeURIComponent(session)}`;
  // Every visit is a return visit: the Activity briefing says "Since your last visit" like the references.
  await page.goto(missionId === undefined ? `${base}/missions` : `${base}/missions/${missionId}`);
  await page.evaluate((s: string) => {
    const leftAt = Date.now() - 3_600_000;
    localStorage.setItem(`hw.room.away.@activity:${s}`, JSON.stringify({ leftAt }));
    localStorage.setItem("hw.room.away.@activity:all", JSON.stringify({ leftAt }));
  }, session);
  return { page, context, problems };
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined)).catch(() => undefined);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), undefined, { timeout: 5_000 }).catch(() => undefined);
  await sleep(150);
}

async function shootOne(page: Page, path: string): Promise<void> {
  await settle(page);
  await page.screenshot({ path, fullPage: false });
  process.stdout.write(`shot ${path}\n`);
}

const toTop = (page: Page): Promise<void> => page.evaluate(() => window.scrollTo(0, 0)).then(() => undefined);

async function shootBase(r: WorkRig, team: Team, v: Variant): Promise<void> {
  const session = r.s.name;
  const base = `${r.h.url}/#/s/${encodeURIComponent(session)}`;
  const { page, context, problems } = await openVariant(r, v, session, team.missionId);
  try {
    // 01 — New assignment on the Guest checkout mission
    await page.goto(`${base}/missions/${team.missionId}`);
    await page.getByTestId("mission-detail").waitFor({ state: "visible" });
    await page.getByTestId("mission-add").click();
    await page.getByTestId("assign-dialog").waitFor({ state: "visible" });
    await waitUntil("the mission picker to hold the mission", async () => (await page.getByTestId("assign-mission").inputValue()) === team.missionId, 15_000);
    await page.getByTestId("assign-text").fill(BRIEF);
    await page.getByTestId("assign-team").click();
    for (const key of ["backend", "frontend", "tests"]) await page.getByTestId(`assign-member-${key}`).click();
    await page.getByTestId("assign-member-tests").waitFor({ state: "visible" });
    await shootOne(page, join(OUT, `01-assignment-${v.name}.png`));
    await page.getByTestId("assign-cancel").click();
    await page.getByTestId("assign-confirm").click();
    await page.getByTestId("assign-dialog").waitFor({ state: "hidden" });

    // 02 — the mission
    await page.goto(`${base}/missions/${team.missionId}`);
    await page.getByTestId("mission-detail").waitFor({ state: "visible" });
    await page.getByTestId("mission-row").first().waitFor({ state: "visible" });
    await waitUntil("all five mission rows", async () => (await page.getByTestId("mission-row").count()) >= 5, 20_000);
    await page.getByTestId("mission-briefing").waitFor({ state: "visible" });
    if (v.width <= 390) await page.getByTestId("mission-detail").evaluate((el) => { el.scrollTop = 0; });
    await toTop(page);
    await shootOne(page, join(OUT, `02-mission-${v.name}.png`));

    // 03 — the deliverable viewer (screenshot tab)
    await page.goto(`${base}/deliverables/${team.viewerId}`);
    await page.getByTestId("deliverable-viewer").waitFor({ state: "visible" });
    await waitUntil("the three file tabs and the picture in the viewer", async () => {
      if ((await page.locator('[data-testid^="deliverable-file-"]').count()) !== 3) return false;
      const img = page.locator('[data-testid="deliverable-viewer"] img').first();
      if ((await img.count()) === 0) return false;
      return await img.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0);
    }, 20_000);
    await toTop(page);
    await shootOne(page, join(OUT, `03-deliverables-${v.name}.png`));

    // 04 — Activity: Highlights
    await page.goto(`${r.h.url}/#/activity`);
    await page.getByTestId("activity-page").waitFor({ state: "visible" });
    await page.getByTestId("activity-brief").waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("the Activity entries", async () => {
      const n = await page.getByTestId("activity-entry").count();
      return n >= 4 && (await page.getByTestId("activity-page").innerText()).includes("Test desktop checkout");
    }, 30_000);
    await toTop(page);
    await shootOne(page, join(OUT, `04-highlights-${v.name}.png`));

    // 05 — the same page with the result entry open
    const entry = page.getByTestId("activity-entry").filter({ hasText: "Test desktop checkout" }).first();
    await entry.getByTestId("activity-toggle").click();
    await entry.getByTestId("activity-body").waitFor({ state: "visible" });
    await entry.getByTestId("activity-review").waitFor({ state: "visible", timeout: 20_000 });
    if (v.width <= 390) await entry.evaluate((el) => el.scrollIntoView({ block: "start" }));
    else await toTop(page);
    await shootOne(page, join(OUT, `05-expanded-${v.name}.png`));
    if (problems.length > 0) throw new Error(`${v.name}: console/page errors: ${JSON.stringify(problems)}`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function shootTimeline(r: WorkRig, v: Variant): Promise<void> {
  const session = r.s.name;
  const { page, context, problems } = await openVariant(r, v, session);
  try {
    await page.goto(`${r.h.url}/#/timeline`);
    await page.getByTestId("timeline-view").waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("the planted timeline bars", async () => (await page.getByTestId("timeline-bar").count()) >= 4, 30_000);
    const bar = page.locator('[data-testid="timeline-bar"][aria-label^="Test desktop checkout"]').first();
    await bar.waitFor({ state: "attached", timeout: 20_000 });
    await bar.evaluate((el) => { (el as Element).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await page.getByTestId("activity-body").waitFor({ state: "visible", timeout: 20_000 });
    await waitUntil("the selected bar's result details", async () => {
      const t = await page.getByTestId("activity-body").innerText();
      return t.includes("Pip") && t.includes("handed in");
    }, 20_000);
    await toTop(page);
    if (v.width <= 390) await page.getByTestId("timeline-view").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await shootOne(page, join(OUT, `06-timeline-${v.name}.png`));
    if (problems.length > 0) throw new Error(`${v.name}: console/page errors: ${JSON.stringify(problems)}`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function shootIndexShots(r: WorkRig, team: Team, v: Variant): Promise<void> {
  const session = r.s.name;
  const base = `${r.h.url}/#/s/${encodeURIComponent(session)}`;
  const { page, context, problems } = await openVariant(r, v, session, team.missionId);
  try {
    // 07 — mission list
    await page.goto(`${base}/missions`);
    await page.getByTestId("missions-page").waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("the mission list card", async () => (await page.getByTestId("mission-card").count()) >= 1
      && (await page.getByTestId("missions-page").innerText()).includes("Guest checkout"), 25_000);
    await toTop(page);
    await shootOne(page, join(OUT, `07-missions-${v.name}.png`));

    // 08 — deliverable library
    await page.goto(`${base}/deliverables`);
    await page.getByTestId("deliverables-page").waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("the deliverable library rows", async () => (await page.getByTestId("deliverable-row").count()) >= 1
      && (await page.getByTestId("deliverables-page").innerText()).includes("Test desktop checkout"), 25_000);
    await toTop(page);
    await shootOne(page, join(OUT, `08-deliverables-library-${v.name}.png`));

    // 09 — Activity: By mission
    await page.goto(`${r.h.url}/#/activity?view=mission`);
    await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("the By mission groups", async () => (await page.getByTestId("activity-mission-group").count()) >= 1
      && (await page.getByTestId("activity-page").innerText()).includes("Guest checkout"), 25_000);
    await toTop(page);
    await shootOne(page, join(OUT, `09-by-mission-${v.name}.png`));
    if (problems.length > 0) throw new Error(`${v.name}: console/page errors: ${JSON.stringify(problems)}`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function shootEmptyShots(r: WorkRig, v: Variant): Promise<void> {
  const session = r.s.name;
  const base = `${r.h.url}/#/s/${encodeURIComponent(session)}`;
  const { page, context, problems } = await openVariant(r, v, session);
  try {
    // 10 — empty mission list
    await page.goto(`${base}/missions`);
    await page.getByTestId("missions-page").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("mission-empty").waitFor({ state: "visible", timeout: 25_000 });
    await toTop(page);
    await shootOne(page, join(OUT, `10-empty-missions-${v.name}.png`));

    // 11 — empty deliverable library
    await page.goto(`${base}/deliverables`);
    await page.getByTestId("deliverables-page").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("deliverable-none").waitFor({ state: "visible", timeout: 25_000 });
    await toTop(page);
    await shootOne(page, join(OUT, `11-empty-deliverables-library-${v.name}.png`));

    // 12 — empty By mission
    await page.goto(`${r.h.url}/#/activity?view=mission`);
    await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("activity-none").waitFor({ state: "visible", timeout: 25_000 });
    await toTop(page);
    await shootOne(page, join(OUT, `12-empty-by-mission-${v.name}.png`));
    if (problems.length > 0) throw new Error(`${v.name}: console/page errors: ${JSON.stringify(problems)}`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

const waitBigTeam = async (r: WorkRig): Promise<void> => {
  await waitUntil("the server to see the 12-person team", async () => (await askMembers(r)).members.length === 11, 25_000);
};

async function shootBigShots(r: WorkRig, team: Team, v: Variant): Promise<void> {
  const session = r.s.name;
  const base = `${r.h.url}/#/s/${encodeURIComponent(session)}`;
  const { page, context, problems } = await openVariant(r, v, session, team.missionId);
  try {
    // 13 — big team room
    await page.goto(`${base}/room`);
    await page.getByTestId("room-page").waitFor({ state: "visible", timeout: 35_000 });
    await page.getByTestId("room-roster").waitFor({ state: "visible", timeout: 35_000 });
    await waitUntil("the big team roster members", async () => (await page.getByTestId("room-page").innerText()).includes("Ben"), 25_000);
    await page.locator(".r-rest").waitFor({ state: "visible", timeout: 20_000 });
    await page.locator(".r-rest").evaluate((el) => { el.scrollIntoView({ block: "start" }); window.scrollBy(0, -56); });
    await shootOne(page, join(OUT, `13-big-team-room-${v.name}.png`));

    // 14 — big assignment dialog (on the Guest checkout mission)
    await page.goto(`${base}/missions/${team.missionId}`);
    await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("mission-row").first().waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("mission-add").click();
    await page.getByTestId("assign-dialog").waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("the mission picker to hold the mission", async () => (await page.getByTestId("assign-mission").inputValue()) === team.missionId, 15_000);
    await page.getByTestId("assign-text").fill(BRIEF);
    await page.getByTestId("assign-team").click();
    for (const key of ["backend", "frontend", "tests"]) await page.getByTestId(`assign-member-${key}`).click();
    await page.getByTestId("assign-member-tests").waitFor({ state: "visible", timeout: 20_000 });
    await shootOne(page, join(OUT, `14-big-assignment-dialog-${v.name}.png`));
    await page.getByTestId("assign-cancel").click();
    await page.getByTestId("assign-confirm").click();
    await page.getByTestId("assign-dialog").waitFor({ state: "hidden", timeout: 20_000 });

    // 15 — big mission
    await page.goto(`${base}/missions/${team.missionId}`);
    await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("mission-row").first().waitFor({ state: "visible", timeout: 30_000 });
    await waitUntil("all five mission rows", async () => (await page.getByTestId("mission-row").count()) >= 5, 20_000);
    await page.getByTestId("mission-briefing").waitFor({ state: "visible", timeout: 20_000 });
    if (v.width <= 390) await page.getByTestId("mission-detail").evaluate((el) => { el.scrollTop = 0; });
    await toTop(page);
    await shootOne(page, join(OUT, `15-big-mission-${v.name}.png`));
    if (problems.length > 0) throw new Error(`${v.name}: console/page errors: ${JSON.stringify(problems)}`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** The fake pi session files of the four agents: one minutes-long period per lane, inside the matching assignment's span. */
function plantLanes(r: WorkRig, clock: DemoClock): void {
  const root = join(r.home, ".pi", "agent", "sessions");
  const iso = (ms: number): string => new Date(ms).toISOString();
  const L = (o: unknown): string => JSON.stringify(o);
  for (const role of ["lead", "backend", "frontend", "tests"] as const) {
    const mine = clock.bars[role];
    const dir = join(root, `shoot-${role}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const first = Math.min(...mine.map((b) => b.s));
    const out: string[] = [
      L({ type: "session", version: 3, id: `shoot-${role}`, timestamp: iso(first), cwd: r.project }),
      L({ type: "session_info", name: `${r.s.name}.${role}`, timestamp: iso(first) }),
    ];
    for (const b of mine) {
      const mid = b.s + (b.e - b.s) * 0.2;
      out.push(L({ type: "message", timestamp: iso(b.s), message: { role: "user" } }));
      out.push(L({ type: "message", timestamp: iso(mid), message: { role: "assistant", stopReason: "toolUse", model: role === "backend" ? "deepseek-v4.1-flash" : "claude-sonnet-4-5", usage: { cost: { total: b.usd * 0.4 } } } }));
      out.push(L({ type: "message", timestamp: iso(b.e), message: { role: "assistant", stopReason: "stop", model: role === "backend" ? "deepseek-v4.1-flash" : "claude-sonnet-4-5", usage: { cost: { total: b.usd * 0.6 } } } }));
    }
    writeFileSync(join(dir, `0001_${role}.jsonl`), out.join("\n") + "\n", { mode: 0o600 });
  }
}

// ---- main --------------------------------------------------------------------------------------------------

let rig: WorkRig | undefined;
let emptyRig: WorkRig | undefined;
let bigRig: WorkRig | undefined;
try {
  rig = await createWorkRig({ unit: true, extraRoles: [PIP] });
  const team = await seedDemo(rig);
  const clock = await backdateDemo(rig);
  for (const v of VARIANTS) await shootBase(rig, team, v);
  for (const v of EXTRA_VARIANTS) await shootIndexShots(rig, team, v);
  plantLanes(rig, clock);
  await sleep(5_500); // the timeline scanner caches its walk for 5 seconds
  for (const v of VARIANTS) await shootTimeline(rig, v);
  await rig.stop();
  rig = undefined;

  emptyRig = await createWorkRig();
  for (const v of EXTRA_VARIANTS) await shootEmptyShots(emptyRig, v);
  await emptyRig.stop();
  emptyRig = undefined;

  bigRig = await createWorkRig({ extraRoles: BIG_EXTRA });
  const bigTeam = await seedDemo(bigRig);
  await waitBigTeam(bigRig);
  for (const v of EXTRA_VARIANTS) await shootBigShots(bigRig, bigTeam, v);
  await bigRig.stop();
  bigRig = undefined;

  process.stdout.write(`done: ${OUT}\n`);
} catch (e) {
  process.stderr.write(`shoot-work failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
  process.exitCode = 1;
} finally {
  await rig?.stop().catch(() => undefined);
  await emptyRig?.stop().catch(() => undefined);
  await bigRig?.stop().catch(() => undefined);
}
