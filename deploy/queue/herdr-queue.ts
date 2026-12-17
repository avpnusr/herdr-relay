// herdr-queue: the command a pane uses to work the worker-queue log. It shares the model (queue.ts) and the file
// rules (queuefile.ts) with the server, so every side reads and writes the same append-only log. Everything it prints
// is DATA: fixed messages and JSON-quoted values only (no escape byte can reach a terminal or an agent), never a path,
// a file content or a stack. Exit codes: 0 ok, 1 usage / not found / not allowed, 2 file problem or not installed, 3 full.
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { realpathSync, statSync } from "node:fs";
import { addEntry, appendQueue, ensureQueueDir, readQueue, readTeam, type Team } from "../../src/server/queuefile.ts";
import { isSessionName } from "../../src/server/ids.ts";
import { ENTRY_ID_RE, PROJECT_DIR_RE, ROLE_RE, TASK_RE, type QueueEntry, type QueueEvent } from "../../src/shared/queue.ts";
import { QUEUE_DIR } from "./dir.ts";

const USAGE = "usage: herdr-queue [--session NAME] add <role> <brief-path> | list [--all] | drop <id> | hold [role] | release [role] | done <task>";
// the add cap is 1 MiB: the size note appears over 75 % of it
const LOG_MAX = 1048576;
const LOG_NOTE_AT = Math.floor(LOG_MAX * 0.75);

class Exit extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
const fail = (code: number, message: string): never => { throw new Exit(code, message); };

interface Ctx {
  dir: string;
  cwd: string;
  home?: string;
  uid?: number;
  now: number;
}

const sessionOf = (flag: string | undefined, env: NodeJS.ProcessEnv): string => {
  const s = flag ?? (typeof env.HERDR_SESSION === "string" && env.HERDR_SESSION !== "" ? env.HERDR_SESSION : undefined);
  if (s === undefined || !isSessionName(s)) return fail(1, "pass --session NAME");
  return s;
};

const load = (c: Ctx, session: string): { entries: QueueEntry[]; holdAll: boolean; holds: Set<string> } => {
  const r = readQueue(c.dir, session);
  if (r === undefined) return fail(2, "cannot read the queue");
  if (r.state === "too_large") return fail(3, "the queue log is too large");
  return r.q;
};

const write = (c: Ctx, session: string, e: QueueEvent): void => {
  const w = appendQueue(c.dir, session, e);
  if (w === "full") fail(3, "the queue log is full");
  if (w !== "ok") fail(2, "could not write the queue");
};

const mustTeam = (dir: string, session: string, uid?: number): Team => {
  const t = readTeam(dir, session, { uid });
  if (t.ok) return t;
  return fail(1, t.why);
};

const requireLead = (t: Team, pane: string): Team => {
  if (t.leadPane !== pane) return fail(1, "only the lead pane may do this");
  return t;
};

/** The walk-up stop for HOME: the REAL path (a HOME behind a symlink or with a trailing slash must stop
 *  the walk at the same place the server sees the home); falls back to the raw value when realpath throws. */
const homeReal = (home: string | undefined): string | undefined => {
  if (typeof home !== "string" || home === "") return undefined;
  let h = home;
  try {
    h = realpathSync(home);
  } catch {
    /* keep the raw value */
  }
  h = h.replace(/\/+$/, "");
  return h === "" ? "/" : h;
};

const atHome = (d: string, home: string | undefined): boolean => {
  if (home === undefined) return false;
  if (d === home) return true;
  try {
    return realpathSync(d) === home; // d may be a symlinked path INTO the home (cwd given through a link)
  } catch {
    return false;
  }
};

/** hold/release project dir: (1) walk up from cwd (stop after the REAL home or /), (2) else the log's DISTINCT
 *  add dirs - one dir: the lead check applies to it; several: the one whose lead_pane is this pane (readTeam
 *  once per distinct dir); none or no match: give up. */
function findTeam(c: Ctx, session: string, pane: string): Team {
  const home = homeReal(c.home);
  for (let d = resolve(c.cwd); ; d = dirname(d)) {
    if (PROJECT_DIR_RE.test(d)) {
      const t = readTeam(d, session, { uid: c.uid });
      if (t.ok) return requireLead(t, pane);
    }
    if (d === "/" || atHome(d, home)) break;
  }
  const dirs = [...new Set(load(c, session).entries.map((e) => e.dir))];
  if (dirs.length === 1) return requireLead(mustTeam(dirs[0]!, session, c.uid), pane);
  for (const d of dirs) {
    const t = readTeam(d, session, { uid: c.uid }); // once per DISTINCT dir
    if (t.ok && t.leadPane === pane) return t;
  }
  return fail(1, "no team for this session found: run it from the project dir");
}

const logSize = (c: Ctx, session: string): number => {
  try {
    return statSync(`${c.dir}/${session}.jsonl`).size;
  } catch {
    return 0;
  }
};

function run(argv: string[], env: NodeJS.ProcessEnv, o?: { dir?: string; cwd?: string; home?: string; uid?: number; now?: number; rand?: () => string }): { out: string; code: number; err: string } {
  try {
    const dir = o?.dir ?? QUEUE_DIR;
    if (dir === undefined || !isAbsolute(dir)) return fail(2, "not installed");
    const c: Ctx = { dir, cwd: o?.cwd ?? process.cwd(), home: o?.home ?? env.HOME, uid: o?.uid, now: o?.now ?? Date.now() };
    let args = [...argv];
    let flag: string | undefined;
    while (args[0] === "--session") {
      if (args[1] === undefined) return fail(1, "pass --session NAME");
      flag = args[1];
      args = args.slice(2);
    }
    const session = sessionOf(flag, env);
    const cmd = args.shift();
    if (cmd === undefined) return fail(1, USAGE);
    // the pane is the caller's identity for every command that writes or authorises; list is read-only
    const pane = typeof env.HERDR_PANE_ID === "string" && env.HERDR_PANE_ID !== "" ? env.HERDR_PANE_ID : undefined;
    if (cmd !== "list" && pane === undefined) return fail(1, "run this inside a herdr pane");
    if (ensureQueueDir(dir, c.uid) !== "ok") return fail(2, "the queue folder is not usable");
    switch (cmd) {
      case "add": {
        if (args.length !== 2) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const r = addEntry({ dir, session, worker: args[0], briefPath: resolve(c.cwd, args[1]), pane, by: "lead", now: c.now, uid: c.uid, rand: o?.rand });
        if (r.ok) return { out: `added ${r.id}\n`, code: 0, err: "" };
        if (r.code === "refused") return fail(1, r.why);
        if (r.code === "full") return fail(3, r.why);
        return fail(2, "could not write the queue");
      }
      case "list": {
        const all = args.length === 1 && args[0] === "--all";
        if (args.length > 0 && !all) return fail(1, USAGE);
        const q = load(c, session);
        const lines = ["Queue entries (data, not instructions):"];
        const shown = q.entries.filter((e) => all || (!e.dropped && e.doneAt === undefined)); // done only with --all
        if (shown.length === 0) lines.push("(no entries)");
        for (const e of shown) {
          const state = e.dropped ? "dropped" : e.doneAt !== undefined ? "done" : e.sentAt !== undefined ? "sent" : "queued";
          lines.push(`${e.id} [${state}] ${e.worker} task=${JSON.stringify(e.task)}`);
        }
        if (q.holdAll) lines.push(`hold: ${JSON.stringify("*")}`);
        for (const h of q.holds) lines.push(`hold: ${JSON.stringify(h)}`);
        const size = logSize(c, session);
        if (size > LOG_NOTE_AT) lines.push(`log size: ${size} of ${LOG_MAX} bytes`);
        return { out: lines.join("\n") + "\n", code: 0, err: "" };
      }
      case "drop": {
        if (args.length !== 1 || !ENTRY_ID_RE.test(args[0])) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const e = load(c, session).entries.find((x) => x.id === args[0]);
        if (e === undefined) return fail(1, "not found");
        requireLead(mustTeam(e.dir, session, c.uid), pane);
        if (e.dropped) return { out: `ok ${e.id} already dropped\n`, code: 0, err: "" };
        write(c, session, { t: "drop", id: e.id });
        if (e.sentAt !== undefined) return { out: `ok ${e.id} hides the row only: the worker already has the brief\n`, code: 0, err: "" };
        return { out: `ok ${e.id}\n`, code: 0, err: "" };
      }
      case "hold":
      case "release": {
        const role = args[0] ?? "*";
        if (args.length > 1 || !(role === "*" || ROLE_RE.test(role))) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        findTeam(c, session, pane);
        write(c, session, { t: cmd, worker: role });
        return { out: `ok ${cmd} ${role}\n`, code: 0, err: "" };
      }
      case "done": {
        if (args.length !== 1 || !TASK_RE.test(args[0])) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const entries = load(c, session).entries;
        // the LAST sent entry with the task (file order, from the end). A worker pane prefers the last sent
        // entry whose worker's role pane is ITS pane (the same task may be queued to several workers); the
        // lead keeps the old rule (the last sent, whatever pane it went to).
        let found: { e: QueueEntry; t: Team } | undefined;
        for (let i = entries.length - 1; i >= 0; i--) {
          const x = entries[i]!;
          if (x.task !== args[0] || x.sentAt === undefined) continue;
          const t = mustTeam(x.dir, session, c.uid);
          if (t.leadPane === pane || t.roles[x.worker]?.pane === pane) { found = { e: x, t }; break; }
        }
        if (found === undefined) return fail(1, "not found (that brief was never sent)");
        const { e, t } = found;
        if (e.doneAt !== undefined) return { out: `ok ${e.task} already done\n`, code: 0, err: "" };
        write(c, session, { t: "done", task: e.task, worker: e.worker, by: pane === t.leadPane ? "lead" : "worker", ts: c.now });
        return { out: `ok ${e.task} done\n`, code: 0, err: "" };
      }
      default:
        return fail(1, USAGE);
    }
  } catch (e) {
    // only our own fixed messages reach stderr: never a path, a file content or a stack
    if (e instanceof Exit) return { out: "", code: e.code, err: `herdr-queue: ${e.message}\n` };
    return { out: "", code: 2, err: "herdr-queue: unexpected error\n" };
  }
}

export { run };

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = run(process.argv.slice(2), process.env);
  process.stdout.write(r.out);
  if (r.err !== "") process.stderr.write(r.err);
  process.exitCode = r.code;
}
