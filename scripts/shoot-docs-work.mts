// Team Room 3.0 documentation pictures [lc99]: the New assignment dialog, a mission page, the
// Deliverables viewer and Activity Highlights, seeded into the isolated demo (`shop`) through
// the product's own file rules and the real brief writer. No real team or home is touched.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { BrowserContext, Page } from "playwright-core";
import { putBytes } from "../src/server/blobstore.ts";
import { appendQueue, queueDir } from "../src/server/queuefile.ts";
import { briefText, writeBrief } from "../src/server/workbrief.ts";
import { workDir } from "../src/server/workstore.ts";
import { plantRoomFiles } from "./shoot-docs-room.mts";
import { encodeQueueEvent, type QueueEvent } from "../src/shared/queue.ts";
import { encodeWorkEvent, type WorkEvent } from "../src/shared/work.ts";

export interface WorkDocsCtx {
  demo: string;
  project: string;
  session: string;
  url: string;
  open(w: number, h: number, phone: boolean, scale?: number): Promise<{ ctx: BrowserContext; page: Page }>;
  shot(page: Page, name: string, o?: { clip?: { x: number; y: number; width: number; height: number } }): Promise<Buffer>;
  sleep(ms: number): Promise<void>;
  waitUntil(what: string, f: () => Promise<boolean> | boolean, timeout?: number): Promise<void>;
  restartApp(): Promise<void>;
  markWorking(pane: string): void;
}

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
  box(0, 0, w, h, 22, 24, 31);
  box(0, 0, w, 44, 30, 33, 43);
  box(24, 22, 120, 30, 130, 126, 168);
  box(90, 84, w - 90, h - 48, 34, 37, 47);
  box(120, 112, 300, 124, 96, 98, 116);
  box(120, 146, w - 160, 168, 45, 48, 62);
  box(120, 184, w - 230, 206, 45, 48, 62);
  for (let i = 0; i < 3; i++) {
    const y = 236 + i * 34;
    box(120, y, 144, y + 16, 72, 158, 120);
    box(156, y + 4, w - 220, y + 14, 74, 78, 96);
  }
  box(120, h - 92, 252, h - 62, 188, 181, 250);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const MISSION = {
  id: "m-7a1b2c3d",
  title: "Guest checkout",
  objective: "Make checkout work for guests without an account.",
  criteria: ["Guests can pay without an account", "A declined card keeps the cart", "One confirmation email per order"],
};

interface SeedFile { name: string; data: Buffer; ago: number }
interface SeedAssign {
  id: string; task: string; worker: string; title: string; text: string;
  assignAgo: number; sentAgo?: number; doneAgo?: number; summary?: string;
  approval?: boolean; files?: SeedFile[]; queued?: boolean;
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export async function shootWorkDocs(k: WorkDocsCtx): Promise<void> {
  const { session } = k;
  const project = realpathSync(k.project);
  const now = Date.now();
  const MIN = 60_000;
  const at = (m: number): number => now - Math.round(m * MIN);
  const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

  // the room and timeline shots are done: drop their planted queue and session files so the
  // work pictures show only this demo mission (no unrelated queued briefs or idle entries)
  const qdirEarly = queueDir(k.demo);
  rmSync(join(qdirEarly, `${session}.jsonl`), { force: true });
  for (const d of ["shop-room", "shop", "notes"]) rmSync(join(k.demo, ".pi", "agent", "sessions", d), { recursive: true, force: true });

  // 1. the team record and the queue CLI wrapper the work screens expect
  const stateFile = join(project, ".herdr-team", "state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as { lead_pane: string; roles: Record<string, { pane: string }> };
  // the queued pair waits for agents that are busy: the finished tester is shown working so the cards read as waiting, not blocked
  for (const role of ["tests", "frontend"]) if (state.roles[role] !== undefined) k.markWorking(state.roles[role]!.pane);
  await k.sleep(500);
  const teamsDir = join(k.demo, ".local", "share", "herdr-webui", "teams");
  ensureDir(teamsDir);
  const teamDir = join(teamsDir, session);
  ensureDir(teamDir);
  const people = [
    { key: "backend", name: "Kit", avatar: "kit", role: "Backend developer" },
    { key: "frontend", name: "Ada", avatar: "ada", role: "Frontend developer" },
    { key: "tests", name: "Pip", avatar: "pip", role: "Tester" },
    { key: "docs", name: "Nia", avatar: "coral", role: "Documentation writer" },
    { key: "reviewer", name: "Remy", avatar: "peach", role: "Reviewer" },
  ].filter((m) => state.roles[m.key] !== undefined);
  const joinedAt = now - 2 * 3600_000;
  writeFileSync(join(teamDir, "record.json"), JSON.stringify({
    v: 1, session, dir: project, prefix: "lead", rev: 1, order: people.map((p) => p.key), sort: "manual",
    lead: { name: "Milo", avatar: "milo", pane: state.lead_pane, rules: true },
    members: people.map((p) => ({
      key: p.key, name: p.name, avatar: p.avatar, role: p.role, access: "write", model: "a/b", thinking: "low",
      prompt: { from: "own" }, promptRev: 0, pane: state.roles[p.key]!.pane, state: "active", joinedAt,
    })),
    former: [], history: [],
  }), { mode: 0o600 });
  // a member with own instructions needs its prompt file, or the app's team gate refuses every change (no Edit and Remove in the member menu)
  const prompts = join(teamDir, "prompts");
  ensureDir(prompts);
  for (const p of people) writeFileSync(join(prompts, `${p.key}.md`), `You are the ${p.role.toLowerCase()} of the shop team.\n`, { mode: 0o600 });
  const localBin = join(k.demo, ".local", "bin");
  ensureDir(localBin);
  const stub = join(localBin, "herdr-queue");
  writeFileSync(stub, "#!/bin/sh\necho 'herdr-queue: docs demo stub' >&2\nexit 127\n", { mode: 0o700 });
  chmodSync(stub, 0o700);

  // 2. the demo mission, its five assignments (four finished, one queued group) and their files
  const briefs = join(project, ".herdr-team", "briefs");
  const reports = join(project, ".herdr-team", "reports");
  ensureDir(join(project, ".herdr-team"));
  ensureDir(briefs);
  ensureDir(reports);
  const wd = workDir(k.demo);
  ensureDir(wd);
  ensureDir(join(wd, session));
  const qdir = queueDir(k.demo);
  const events: SeedAssign[] = [
    {
      id: "a1b2c3d4", task: "wa1b2c3d4", worker: "lead", title: "Define the guest flow",
      text: "Write down how a guest goes from the cart to the receipt.",
      assignAgo: 47.5, sentAgo: 47.4, doneAgo: 31, summary: "Flow defined",
      files: [{ name: "guest-flow.md", data: Buffer.from("# Guest flow\n\nThe guest path: cart, email, payment, receipt.\n"), ago: 31.2 }],
    },
    {
      id: "a1b2c3d5", task: "wa1b2c3d5-backend", worker: "backend", title: "Allow orders without a login",
      text: "Create guest orders without an account.",
      assignAgo: 45, sentAgo: 44.9, doneAgo: 28, summary: "Guest order API done",
      files: [{ name: "guest-api.md", data: Buffer.from("# Guest order API\n\nPOST /orders now accepts a guest email.\n"), ago: 28.2 }],
    },
    {
      id: "a1b2c3d6", task: "wa1b2c3d6-frontend", worker: "frontend", title: "Build the payment form",
      text: "Add the guest payment form to checkout.",
      assignAgo: 41, sentAgo: 40.9, doneAgo: 24, summary: "Payment form built",
      files: [{ name: "payment-form.md", data: Buffer.from("# Payment form\n\nThe checkout page has email and card fields for guests.\n"), ago: 24.2 }],
    },
    {
      id: "a1b2c3d7", task: "wa1b2c3d7-tests", worker: "tests", title: "Test desktop checkout",
      text: "Test the desktop checkout with a new email address.",
      assignAgo: 37, sentAgo: 36.9, doneAgo: 20, summary: "Desktop checkout tested", approval: true,
      files: [
        {
          name: "desktop-report.md",
          data: Buffer.from([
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
          ].join("\n")),
          ago: 30.2,
        },
        { name: "desktop.png", data: demoPng(640, 360), ago: 30.2 },
        {
          name: "checkout.test.ts",
          data: Buffer.from([
            "// The desktop checkout path a guest takes",
            "test(\"a guest pays with a new email address\", async ({ page }) => {",
            "  await page.goto(\"/checkout\");",
            "  await page.getByLabel(\"Email\").fill(\"guest@example.com\");",
            "  await page.getByRole(\"button\", { name: \"Pay\" }).click();",
            "  await expect(page.getByText(\"Order confirmed\")).toBeVisible();",
            "});",
            "",
          ].join("\n")),
          ago: 30.2,
        },
      ],
    },
    {
      id: "a1b2c3d8", task: "wa1b2c3d8-tests", worker: "tests",
      title: "Verify guest checkout on mobile with a declined card retry",
      text: "Test a declined payment on mobile and confirm the cart survives a retry.",
      assignAgo: 0.3, approval: true, queued: true,
    },
    {
      id: "d1b2c3d8", task: "wa1b2c3d8-frontend", worker: "frontend",
      title: "Verify guest checkout on mobile with a declined card retry",
      text: "Test a declined payment on mobile and confirm the cart survives a retry.",
      assignAgo: 0.25, approval: true, queued: true,
    },
  ];

  let opSeq = 0x2000_0000;
  const nextOp = (): string => (opSeq++).toString(16).padStart(16, "0");
  let deliverSeq = 1;
  const nextDeliver = (): string => `f${(deliverSeq++).toString(16).padStart(7, "0")}`;
  const workEvents: WorkEvent[] = [
    { t: "mission.create", ts: at(50), op: nextOp(), id: MISSION.id, title: MISSION.title, objective: MISSION.objective, criteria: MISSION.criteria },
  ];
  const addQ = (e: QueueEvent): void => {
    if (appendQueue(qdir, session, e) !== "ok") throw new Error(`seeding the docs work queue failed at ${e.t}`);
  };
  for (const e of events) {
    const mission = { title: MISSION.title, criteria: MISSION.criteria };
    const text = briefText({
      kind: "task", task: e.task, prefix: "lead", title: e.title, text: e.text,
      to: e.worker === "lead" ? "lead" : { key: e.worker },
      mission,
    });
    const wr = writeBrief(project, e.task, text);
    if (!wr.ok) throw new Error(`the docs demo brief could not be written: ${wr.why}`);
    const blob = putBytes(wd, session, Buffer.from(text, "utf8"));
    if (!blob.ok || blob.sha !== wr.sha256) throw new Error("the docs demo brief blob could not be stored");
    const briefPath = join(briefs, `${e.task}.md`);
    const ts = at(e.assignAgo);
    workEvents.push({ t: "request", ts, op: nextOp(), hash: sha(`${session}:${e.id}:${e.title}`), planned: [e.id] });
    workEvents.push({ t: "brief", ts, op: nextOp(), a: e.id, sha: wr.sha256 });
    addQ({
      t: "add", id: e.id, worker: e.worker, brief: briefPath, task: e.task, dir: project, by: "lead", ts,
      title: e.title, mission: MISSION.id, owner: true, now: true, ...(e.approval === true ? { approval: true } : {}),
    });
    if (e.sentAgo !== undefined) addQ({ t: "sent", id: e.id, ts: at(e.sentAgo) });
    if (e.files !== undefined && e.files.length > 0) {
      for (const f of e.files) {
        const stored = putBytes(wd, session, f.data);
        if (!stored.ok) throw new Error("the docs demo deliverable could not be stored");
        // one hand-in per file here keeps the deliverable tabs and the report's own time independent
        addQ({
          t: "deliver", id: nextDeliver(), task: e.task, worker: e.worker, a: e.id,
          files: [{ name: f.name, sha: stored.sha, size: stored.size }],
          by: "worker", dir: project, ts: at(f.ago),
        });
      }
    }
    if (e.doneAgo !== undefined) {
      addQ({
        t: "done", task: e.task, worker: e.worker, by: "worker", ts: at(e.doneAgo),
        ...(e.summary !== undefined ? { summary: e.summary } : {}),
      });
    }
  }
  const logFile = join(wd, session, "log.jsonl");
  writeFileSync(logFile, workEvents.map((e) => encodeWorkEvent(e)).join(""), { mode: 0o600 });
  chmodSync(logFile, 0o600);

  // the app caches the work log in memory: restart it so the new mission and records are read fresh
  await k.restartApp();

  // 3. the four new pictures
  const { page, ctx } = await k.open(1280, 900, false);
  try {
    const missionUrl = `${k.url}/#/s/${session}/missions/${MISSION.id}`;
    const readyMission = async (): Promise<void> => {
      await page.getByTestId("mission-detail").waitFor({ state: "visible", timeout: 30_000 });
      await page.getByTestId("mission-row").first().waitFor({ state: "visible", timeout: 30_000 });
      await k.waitUntil("the five mission rows", async () => (await page.getByTestId("mission-row").count()) >= 5, 25_000);
      await page.getByTestId("mission-briefing").waitFor({ state: "visible", timeout: 20_000 });
    };

    // New assignment dialog on Guest checkout
    await page.goto(missionUrl);
    await readyMission();
    await page.getByTestId("mission-add").click();
    await page.getByTestId("assign-dialog").waitFor({ state: "visible", timeout: 20_000 });
    await k.waitUntil("the mission picker", async () => (await page.getByTestId("assign-mission").inputValue()) === MISSION.id, 15_000);
    await page.getByTestId("assign-text").fill("Verify guest checkout on mobile. Test a declined payment and confirm the cart survives a retry.");
    await page.getByTestId("assign-team").click();
    for (const key of ["backend", "frontend", "tests"]) await page.getByTestId(`assign-member-${key}`).click();
    await page.getByTestId("assign-member-tests").waitFor({ state: "visible", timeout: 15_000 });
    await page.mouse.move(2, 2);
    await k.shot(page, "new-assignment-dialog");
    await page.getByTestId("assign-cancel").click();
    if ((await page.getByTestId("assign-confirm").count()) > 0) await page.getByTestId("assign-confirm").click();
    await page.getByTestId("assign-dialog").waitFor({ state: "hidden", timeout: 15_000 });

    // the mission page: tall enough for the Objective and every success criterion, stopping before the Team box
    await page.goto(missionUrl);
    await readyMission();
    await page.evaluate(() => window.scrollTo(0, 0));
    const mBox = await page.evaluate(() => {
      const a = document.querySelector('[data-testid="mission-about"]')!.getBoundingClientRect();
      const n = document.querySelector('[data-testid="mission-people"]')?.getBoundingClientRect();
      return { bottom: Math.ceil(a.bottom), nextTop: n === undefined ? undefined : Math.floor(n.top) };
    });
    const mh = mBox.nextTop !== undefined ? Math.min(mBox.bottom + 28, mBox.nextTop - 10) : mBox.bottom + 28;
    await page.setViewportSize({ width: 1280, height: Math.ceil(Math.max(700, Math.min(1200, mh))) });
    await k.sleep(300);
    await k.shot(page, "mission-page");
    await page.setViewportSize({ width: 1280, height: 900 });

    // the deliverable viewer (Pip's desktop checkout report)
    await page.goto(`${k.url}/#/s/${session}/deliverables/${events[3]!.id}`);
    await page.getByTestId("deliverable-viewer").waitFor({ state: "visible", timeout: 30_000 });
    await k.waitUntil("the delivery report", async () => (await page.getByTestId("deliverable-viewer").innerText()).includes("Guests can now pay without an account"), 25_000);
    await page.evaluate(() => window.scrollTo(0, 0));
    await k.shot(page, "deliverable-viewer");

    // Activity: Highlights
    await page.evaluate((s: string) => {
      const leftAt = Date.now() - 3_600_000;
      localStorage.setItem(`hw.room.away.@activity:${s}`, JSON.stringify({ leftAt }));
      localStorage.setItem("hw.room.away.@activity:all", JSON.stringify({ leftAt }));
    }, session);
    await page.goto(`${k.url}/#/activity`);
    await page.getByTestId("activity-page").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("activity-brief").waitFor({ state: "visible", timeout: 30_000 });
    await k.waitUntil("the Highlights entries", async () => {
      if ((await page.getByTestId("activity-entry").count()) < 4) return false;
      const t = await page.getByTestId("activity-page").innerText();
      return t.includes("Desktop checkout tested") || t.includes("Test desktop checkout");
    }, 30_000);
    await page.evaluate(() => window.scrollTo(0, 0));
    // five complete entries: stop before the sixth rather than cutting it
    const aBox = await page.getByTestId("activity-entry").evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.floor(r.top), bottom: Math.ceil(r.bottom) };
    }));
    const show = Math.min(aBox.length, 5);
    let ah = (aBox[show - 1]?.bottom ?? 900) + 28;
    if (aBox[show] !== undefined) ah = Math.min(ah, aBox[show]!.top - 10);
    await page.setViewportSize({ width: 1280, height: Math.ceil(Math.max(700, Math.min(1200, ah))) });
    await k.sleep(300);
    await k.shot(page, "activity-highlights");
    // the team itself: the menu of one member in My team, and the Add team member window with a built-in specialist chosen
    const docsPane = state.roles["docs"]!.pane;
    plantRoomFiles(k.demo, project); // removed above for the work pictures: without them the room cards say "? model"
    await page.setViewportSize({ width: 1440, height: 1100 }); // tall: the whole sidebar, My team included, without scrolling
    await page.goto(`${k.url}/#/s/${session}/room`);
    await page.getByTestId(`side-team-${docsPane}`).waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId(`side-team-${docsPane}`).hover();
    await page.getByTestId(`team-row-menu-${docsPane}`).click();
    await page.getByTestId("member-menu-remove").waitFor({ timeout: 15_000 });
    await k.shot(page, "team-member-menu");
    await page.keyboard.press("Escape");
    await page.getByTestId("team-add").click();
    const add = page.getByTestId("member-dialog");
    await add.waitFor({ state: "visible", timeout: 20_000 });
    await add.locator("label", { hasText: "Researcher" }).first().click();
    await page.mouse.move(2, 2);
    await k.shot(page, "team-add-member");
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
