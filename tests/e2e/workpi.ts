// The fake pi of the lc98 work rig: a foreground process named `pi` (a symlink to node runs this file).
// It shows an empty pi editor screen (the border `editorState` accepts), records every line typed into it,
// and on a `GO <task>: read <brief> and follow it.` line (or the lead's objective forms, including an
// owner-approved outside request) reads the brief and works a scripted plan:
// `progress` calls, a report under .herdr-team/reports/ and `done <task> --report <name>.md`, all through
// the REAL queue CLI from the checkout (workrig.ts writes the tiny node runner that imports deploy/queue/herdr-queue.ts).
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface CliResult { status: number; stdout: string; stderr: string }
interface ProgressStep { frac?: unknown; label?: unknown; failed?: unknown; stages?: unknown; next?: unknown }
interface ReportSpec { name?: unknown; text?: unknown }
interface Plan { progress?: unknown; commands?: unknown; report?: unknown; summary?: unknown; done?: unknown }

const argv = process.argv.slice(2);
const arg = (name: string): string => {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) {
    process.stderr.write(`workpi: missing ${name}\n`);
    process.exit(1);
  }
  return argv[i + 1]!;
};
const role = arg("--role");
const rig = arg("--rig");
const queue = arg("--queue");
const runner = arg("--runner");
const repo = arg("--repo");
const home = arg("--home");
const session = arg("--session");
const pane = arg("--pane");
const project = arg("--project");
const typedFile = join(rig, `typed-${role}.jsonl`);
const actionsFile = join(rig, `actions-${role}.jsonl`);

const action = (o: Record<string, unknown>): void => {
  appendFileSync(actionsFile, JSON.stringify({ at: Date.now(), ...o }) + "\n");
};
const cliEnv: NodeJS.ProcessEnv = {
  ...process.env,
  HOME: home,
  HERDR_SESSION: session,
  HERDR_PANE_ID: pane,
  WORKRIG_REPO: repo,
  WORKRIG_QUEUE_DIR: queue,
};
const cli = (args: string[]): CliResult => {
  const r = spawnSync(process.execPath, [runner, ...args], { cwd: project, env: cliEnv, encoding: "utf8", timeout: 20_000 });
  return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

// An empty pi editor screen: the same-width top/bottom border with a blank editor between.
const rule = "─".repeat(40);
// Empty pi editor with the cursor between the borders: typed text echoes there (editorState sees a draft) until a line ends.
const drawEmpty = (): void => { process.stdout.write(`\x1b[2J\x1b[H${rule}\n\n${rule}\n\x1b[2;1H`); };
drawEmpty();
writeFileSync(join(rig, `ready-${role}`), "1\n", { mode: 0o600 });
action({ action: "ready" });

const loadPlan = (task: string): Plan => {
  for (const name of [`plan-${role}-${task}.json`, `plan-${role}.json`]) {
    const f = join(rig, name);
    if (!existsSync(f)) continue;
    try {
      const v: unknown = JSON.parse(readFileSync(f, "utf8"));
      if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Plan;
      action({ action: "plan", ok: false, why: "not an object" });
    } catch {
      action({ action: "plan", ok: false, why: "bad json" });
    }
    return {};
  }
  return {};
};

const handleGo = (text: string): void => {
  const m = /^GO ([A-Za-z0-9][A-Za-z0-9._-]{0,63}): (?:read (\/[^\s]+) and follow it\.|(?:the owner gave you an objective\.|a connected assistant asked for this and the owner approved it\.) Read (\/[^\s]+) and coordinate it\.)/.exec(text);
  if (m === null) {
    action({ action: "ignored", text });
    return;
  }
  const task = m[1]!;
  const brief = (m[2] ?? m[3])!;
  try {
    const briefText = readFileSync(brief, "utf8");
    action({ action: "brief", ok: true, bytes: briefText.length });
  } catch {
    action({ action: "brief", ok: false });
    return;
  }
  const plan = loadPlan(task);
  const steps: ProgressStep[] = Array.isArray(plan.progress) ? (plan.progress as ProgressStep[]) : [];
  for (const step of steps) {
    if (typeof step.frac !== "string" || typeof step.label !== "string") {
      action({ action: "progress", ok: false, why: "bad plan step" });
      continue;
    }
    const args = ["progress", task, step.frac, step.label];
    if (typeof step.failed === "number") args.push("--failed", String(step.failed));
    if (typeof step.stages === "string") args.push("--stages", step.stages);
    if (typeof step.next === "string") args.push("--next", step.next);
    const r = cli(args);
    action({ action: "progress", frac: step.frac, label: step.label, status: r.status, out: r.stdout.trim(), err: r.stderr.trim() });
  }
  if (Array.isArray(plan.commands)) {
    for (const raw of plan.commands) {
      if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) {
        action({ action: "command", ok: false, why: "bad plan command" });
        continue;
      }
      const args = raw as string[];
      const r = cli(args);
      action({ action: "command", args, status: r.status, out: r.stdout.trim(), err: r.stderr.trim() });
    }
  }
  let reportName: string | undefined;
  if (plan.report !== false) {
    const spec: ReportSpec = typeof plan.report === "object" && plan.report !== null && !Array.isArray(plan.report) ? (plan.report as ReportSpec) : {};
    reportName = typeof spec.name === "string" && spec.name !== "" ? spec.name : `${task}.md`;
    const reportText = typeof spec.text === "string" ? spec.text : `Report for ${task}\n`;
    try {
      const reports = join(project, ".herdr-team", "reports");
      mkdirSync(reports, { recursive: true, mode: 0o700 });
      const file = join(reports, reportName);
      writeFileSync(file, reportText, { mode: 0o600 });
      chmodSync(file, 0o600);
      action({ action: "report", ok: true, name: reportName, bytes: reportText.length });
    } catch {
      action({ action: "report", ok: false, name: reportName });
      reportName = undefined;
    }
  }
  if (plan.done !== false) {
    const args = ["done", task];
    if (reportName !== undefined) args.push("--report", reportName);
    if (typeof plan.summary === "string") args.push("--summary", plan.summary);
    const r = cli(args);
    action({ action: "done", status: r.status, out: r.stdout.trim(), err: r.stderr.trim() });
  }
};

process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (d: string) => {
  buf += d;
  let i: number;
  while ((i = buf.indexOf("\n")) >= 0) {
    const text = buf.slice(0, i).replace(/\r$/, "");
    buf = buf.slice(i + 1);
    appendFileSync(typedFile, JSON.stringify({ text, at: Date.now() }) + "\n");
    handleGo(text);
    drawEmpty();
  }
});
process.stdin.resume();
setInterval(() => {}, 1 << 30);
