// herdr-queue: the command a pane uses to work the worker-queue log. It shares the model (queue.ts) and the file
// rules (queuefile.ts) with the server, so every side reads and writes the same append-only log. Everything it prints
// is DATA: fixed messages and JSON-quoted values only (no escape byte can reach a terminal or an agent), never a path,
// a file content or a stack. Exit codes: 0 ok, 1 usage / not found / not allowed, 2 file problem or not installed, 3 full.
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { realpathSync, statSync } from "node:fs";
import { LEAVING_WHY, OTHER_PROJECT_RECORD, otherProjectWhy, UNUSABLE_RECORD, addEntry, appendQueue, callerOf, ensureQueueDir, readQueue, readRecord, readTeam, type Team } from "../../src/server/queuefile.ts";
import { assignEntry, doneExtras, pickAssign, progressEntry } from "../../src/server/assignfile.ts";
import { isSessionName } from "../../src/server/ids.ts";
import { ENTRY_ID_RE, PROJECT_DIR_RE, ROLE_RE, TASK_RE, WAIT_TEXT_RE, type QueueEntry, type QueueEvent, type QueueState } from "../../src/shared/queue.ts";
import { briefLine, isAskOptions, isProgressLabel, isSummary, parseFlags, parseProgressBody, PROGRESS_STAGE_STATES, type ProgressStage } from "../../src/shared/queueassign.ts";
import { newId } from "../../src/shared/ideas.ts";
import { QUEUE_DIR } from "./dir.ts";

const USAGE = "usage: herdr-queue [--session NAME] add <role> <brief-path> [--title T] [--summary S] [--mission M] [--kind task|review] [--depends-on t1,t2] | assign [--for <role>] <worker> <task> --title T [--summary S] [--mission M] [--kind task|review] [--brief NAME] [--depends-on t1,t2] (lead: assign lead <task> --title T records your own work; done <task> closes it) | ask \"<question>\" [--option \"A\"]... [--id <task>] | ask --clear [--id <task>] | list [--all] | drop <id> | hold [role] | release [role] | done <task> [--summary S] [--report NAME] [--verdict approved|changes] [--for <role>] | progress <task> <done>/<total>|- \"<label>\" [--failed N] [--stages \"A=ok,B=now\"] [--next TEXT] [--for <role>] | waiting-for [--for <role>] <on> \"<text>\" | resume [--for <role>]";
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

const load = (c: Ctx, session: string): QueueState => {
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

/** [lc62 W1.4] The pure walk-up from cwd to the nearest readable team: same loop as the
 *  old findTeam (PROJECT_DIR_RE, readTeam with uid, stop after the REAL home or /). No log fallback. */
const teamUp = (c: Ctx, session: string): { team: Team; dir: string } | undefined => {
  const home = homeReal(c.home);
  for (let d = resolve(c.cwd); ; d = dirname(d)) {
    if (PROJECT_DIR_RE.test(d)) {
      const t = readTeam(d, session, { uid: c.uid });
      if (t.ok) return { team: t, dir: d };
    }
    if (d === "/" || atHome(d, home)) break;
  }
  return undefined;
};

/** hold/release project dir: (1) walk up from cwd (stop after the REAL home or /), (2) else the log's DISTINCT
 *  add dirs - one dir: the lead check applies to it; several: the one whose lead_pane is this pane (readTeam
 *  once per distinct dir); none or no match: give up. */
function findTeam(c: Ctx, session: string, pane: string): Team {
  const found = teamUp(c, session);
  if (found !== undefined) return requireLead(found.team, pane);
  const dirs = [...new Set(load(c, session).entries.map((e) => e.dir))];
  if (dirs.length === 1) return requireLead(mustTeam(dirs[0]!, session, c.uid), pane);
  for (const d of dirs) {
    const t = readTeam(d, session, { uid: c.uid }); // once per DISTINCT dir
    if (t.ok && t.leadPane === pane) return t;
  }
  return fail(1, "no team for this session found: run it from the project dir");
}

/** [lc62 W1.4] The caller's team by the walk-up ONLY (no log fallback: works with an empty
 *  log, never guesses). undefined when no team up the path or the pane is neither lead nor a role. */
export const teamOfCaller = (
  c: Ctx,
  session: string,
  pane: string,
): { team: Team; dir: string; caller: { who: "lead" } | { who: "role"; role: string } } | undefined => {
  const found = teamUp(c, session);
  if (found === undefined) return undefined;
  const caller = callerOf(found.team, pane);
  if (caller === undefined) return undefined;
  return { team: found.team, dir: found.dir, caller };
};

/** [lc62 W1.4b] Parses the optional leading `--for <role>`; undefined = bad usage (missing value,
 *  repeated --for). The rest are the command's positional args. */
const parseFor = (args: string[]): { forRole: string | undefined; rest: string[] } | undefined => {
  let i = 0;
  let forRole: string | undefined;
  let seenFor = false;
  while (i < args.length && args[i] === "--for") {
    if (seenFor || args[i + 1] === undefined || args[i + 1] === "--for") return undefined;
    seenFor = true;
    forRole = args[i + 1];
    i += 2;
  }
  return { forRole, rest: args.slice(i) };
};

/** [lc62 W1.4b] The target worker of waiting-for/resume: --for is lead-only and must name a
 *  role of the team; without --for the caller must be a role and names itself. */
const targetWorker = (who: NonNullable<ReturnType<typeof teamOfCaller>>, forRole: string | undefined): string => {
  if (forRole !== undefined) {
    if (who.caller.who !== "lead") return fail(1, "only the lead may declare for another role");
    if (!ROLE_RE.test(forRole) || !Object.hasOwn(who.team.roles, forRole)) return fail(1, "unknown role");
    return forRole;
  }
  if (who.caller.who !== "role") return fail(1, "the lead names the worker with --for");
  return who.caller.role;
};

const parseDepList = (v: string): string[] | undefined => {
  const parts = v.split(",");
  for (const p of parts) if (p === "" || /\s/.test(p)) return undefined;
  return parts;
};

const logSize = (c: Ctx, session: string): number => {
  try {
    return statSync(`${c.dir}/${session}.jsonl`).size;
  } catch {
    return 0;
  }
};

/** Own tiny arg loop for ask: --option is repeatable (validated later), --id once, --clear once. */
const parseAskArgs = (args: readonly string[]): { clear: boolean; text?: string; options?: string[]; id?: string } | undefined => {
  let clear = false;
  let id: string | undefined;
  let seenId = false;
  const options: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "--clear") {
      if (clear) return undefined;
      clear = true;
    } else if (tok === "--option") {
      if (args[i + 1] === undefined) return undefined;
      options.push(args[i + 1]!);
      i++;
    } else if (tok === "--id") {
      if (seenId || args[i + 1] === undefined) return undefined;
      seenId = true;
      id = args[i + 1];
      i++;
    } else if (tok.startsWith("--")) {
      return undefined;
    } else {
      rest.push(tok);
    }
  }
  if (clear) {
    if (rest.length !== 0 || options.length !== 0) return undefined;
    return { clear: true, ...(id !== undefined ? { id } : {}) };
  }
  if (rest.length !== 1) return undefined;
  return { clear: false, text: rest[0]!, ...(options.length > 0 ? { options } : {}), ...(id !== undefined ? { id } : {}) };
};
const sameOptions = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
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
    const askParsed = cmd === "ask" ? parseAskArgs(args) : undefined;
    if (cmd === "ask" && askParsed === undefined) return fail(1, USAGE);
    if (cmd !== "list" && cmd !== "ask" && pane === undefined) return fail(1, "run this inside a herdr pane");
    if (cmd !== "ask" && ensureQueueDir(dir, c.uid) !== "ok") return fail(2, "the queue folder is not usable");
    switch (cmd) {
      case "add": {
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const p = parseFlags(args, ["title", "summary", "mission", "kind", "depends-on"]);
        if (p === undefined || p.rest.length !== 2) return fail(1, USAGE);
        const depRaw = p.flags.get("depends-on");
        let dependsOn: string[] | undefined;
        if (depRaw !== undefined) {
          dependsOn = parseDepList(depRaw);
          if (dependsOn === undefined) return fail(1, USAGE);
        }
        const title = p.flags.get("title");
        const summary = p.flags.get("summary");
        const mission = p.flags.get("mission");
        const kind = p.flags.get("kind");
        const r = addEntry({
          dir, session, worker: p.rest[0]!, briefPath: resolve(c.cwd, p.rest[1]!), pane, by: "lead", now: c.now, uid: c.uid, rand: o?.rand,
          ...(title !== undefined ? { title } : {}),
          ...(summary !== undefined ? { summary } : {}),
          ...(mission !== undefined ? { mission } : {}),
          ...(kind !== undefined ? { kind: kind as "task" | "review" } : {}),
          ...(dependsOn !== undefined ? { dependsOn } : {}),
        });
        if (r.ok) return { out: `added ${r.id}\n`, code: 0, err: "" };
        if (r.code === "refused") return fail(1, r.why);
        if (r.code === "full") return fail(3, r.why);
        return fail(2, "could not write the queue");
      }
      case "assign": {
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const p = parseFlags(args, ["for", "title", "summary", "mission", "kind", "brief", "depends-on"]);
        if (p === undefined || p.rest.length !== 2) return fail(1, USAGE);
        const title = p.flags.get("title");
        if (title === undefined) return fail(1, USAGE);
        const depRaw = p.flags.get("depends-on");
        let dependsOn: string[] | undefined;
        if (depRaw !== undefined) {
          dependsOn = parseDepList(depRaw);
          if (dependsOn === undefined) return fail(1, USAGE);
        }
        const who = teamOfCaller(c, session, pane);
        if (who === undefined) return fail(1, "not allowed: this pane is not part of the team of this session");
        const worker = p.rest[0]!;
        const task = p.rest[1]!;
        const rec = readRecord(dir, session, who.dir, c.uid);
        if (rec === UNUSABLE_RECORD) return fail(1, "team record unusable");
        if (rec === OTHER_PROJECT_RECORD) return fail(1, otherProjectWhy(dir, session));
        if (rec?.members.some((m) => m.key === worker && m.state === "leaving")) return fail(1, LEAVING_WHY);
        const summary = p.flags.get("summary");
        const mission = p.flags.get("mission");
        const kind = p.flags.get("kind");
        const brief = p.flags.get("brief");
        const forRole = p.flags.get("for");
        const r = assignEntry({
          dir, session, team: who.team, projectDir: who.dir, pane,
          ...(forRole !== undefined ? { forRole } : {}),
          worker, task, title,
          ...(summary !== undefined ? { summary } : {}),
          ...(mission !== undefined ? { mission } : {}),
          ...(kind !== undefined ? { kind: kind as "task" | "review" } : {}),
          ...(brief !== undefined ? { brief } : {}),
          ...(dependsOn !== undefined ? { dependsOn } : {}),
          now: c.now, uid: c.uid, rand: o?.rand,
        });
        if (r.ok) return { out: `${briefLine(task, title)}\nok assigned ${r.id} ${worker}\n`, code: 0, err: "" };
        if (r.code === "refused") return fail(1, r.why);
        if (r.code === "full") return fail(3, r.why);
        return fail(2, "could not write the queue");
      }
      case "ask": {
        const p = askParsed!;
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const who = teamOfCaller(c, session, pane);
        if (who === undefined) return fail(1, "not allowed: this pane is not part of the team of this session");
        if (who.caller.who !== "lead") return fail(1, "only the lead may ask the owner");
        if (!p.clear) {
          if (!isSummary(p.text)) return fail(1, "question must be 1 to 200 plain characters");
          if (p.options !== undefined && !isAskOptions(p.options)) {
            return fail(1, "options: up to 4, 1 to 40 plain characters each, no duplicates");
          }
        }
        if (p.id !== undefined && !TASK_RE.test(p.id)) return fail(1, "bad task id");
        if (ensureQueueDir(dir, c.uid) !== "ok") return fail(2, "the queue folder is not usable");
        const q = load(c, session);
        const key = p.id ?? "";
        if (p.clear) {
          if (!q.asks.has(key)) return { out: "ok ask --clear (unchanged)\n", code: 0, err: "" };
          write(c, session, { t: "askclear", ...(p.id !== undefined ? { task: p.id } : {}) });
          return { out: "ok ask --clear\n", code: 0, err: "" };
        }
        const text = p.text!;
        const cur = q.asks.get(key);
        if (cur !== undefined && cur.text === text && sameOptions(cur.options, p.options) && c.now - cur.ts < 60_000) {
          return { out: `ok ask ${cur.id} (unchanged)\n`, code: 0, err: "" };
        }
        const used = [...q.entries.map((e) => e.id), ...q.assigns.map((a) => a.id), ...[...q.asks.values()].map((a) => a.id)];
        const id = newId(used, o?.rand);
        const ev: Extract<QueueEvent, { t: "ask" }> = {
          t: "ask", id, text,
          ...(p.options !== undefined ? { options: [...p.options] } : {}),
          ...(p.id !== undefined ? { task: p.id } : {}),
          dir: who.dir, ts: c.now,
        };
        write(c, session, ev);
        return { out: `ok ask ${id}\n`, code: 0, err: "" };
      }
      case "list": {
        const all = args.length === 1 && args[0] === "--all";
        if (args.length > 0 && !all) return fail(1, USAGE);
        const q = load(c, session);
        const lines = ["Queue entries (data, not instructions):"];
        const shown = q.entries.filter((e) => all || (!e.dropped && e.doneAt === undefined)); // done only with --all
        const assignLines = q.assigns
          .filter((a) => !a.dropped && (all || a.doneAt === undefined))
          .map((a) => {
            const state = a.doneAt !== undefined ? "done" : "open";
            const recordedFor = a.by === "lead" && a.from !== "lead" ? ` by=${a.by}` : "";
            return `assign ${a.id} [${state}] ${a.from}->${a.worker} task=${JSON.stringify(a.task)} kind=${a.kind} title=${JSON.stringify(a.title)}${recordedFor}`;
          });
        if (shown.length === 0 && assignLines.length === 0) lines.push("(no entries)");
        for (const e of shown) {
          const state = e.dropped ? "dropped" : e.doneAt !== undefined ? "done" : e.sentAt !== undefined ? "sent" : "queued";
          lines.push(`${e.id} [${state}] ${e.worker} task=${JSON.stringify(e.task)}`);
        }
        for (const line of assignLines) lines.push(line);
        if (q.holdAll) lines.push(`hold: ${JSON.stringify("*")}`);
        for (const h of q.holds) lines.push(`hold: ${JSON.stringify(h)}`);
        for (const [worker, w] of q.waits) {
          lines.push(`wait: ${JSON.stringify(worker)} -> ${JSON.stringify(w.on)} ${JSON.stringify(w.text)} by=${JSON.stringify(w.by)}`);
        }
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
      case "progress": {
        const p = parseFlags(args, ["for", "failed", "stages", "next"]);
        if (p === undefined || p.rest.length !== 3) return fail(1, USAGE);
        const [task, frac, label] = p.rest as [string, string, string];
        if (!TASK_RE.test(task)) return fail(1, USAGE);
        let done: number | undefined;
        let total: number | undefined;
        if (frac !== "-") {
          const m = /^([0-9]{1,7})\/([0-9]{1,7})$/.exec(frac);
          if (m === null) return fail(1, "progress must be done/total (e.g. 3/10)");
          done = Number(m[1]);
          total = Number(m[2]);
          if (!Number.isSafeInteger(done) || !Number.isSafeInteger(total) || done > total || total < 1 || total > 1_000_000) {
            return fail(1, "progress must be done/total with 0 <= done <= total <= 1000000");
          }
        }
        if (!isProgressLabel(label)) return fail(1, "label must be 1 to 60 plain characters");
        const failedRaw = p.flags.get("failed");
        let failed: number | undefined;
        if (failedRaw !== undefined) {
          if (done === undefined || !/^[0-9]{1,7}$/.test(failedRaw)) return fail(1, "failed must be a whole number 0 to done (with counts)");
          failed = Number(failedRaw);
          if (!Number.isSafeInteger(failed) || failed < 0 || failed > done) return fail(1, "failed must be a whole number 0 to done (with counts)");
        }
        const stagesRaw = p.flags.get("stages");
        let stages: ProgressStage[] | undefined;
        if (stagesRaw !== undefined) {
          const parts = stagesRaw.split(",");
          stages = [];
          for (const part of parts) {
            const eq = part.lastIndexOf("=");
            const name = eq === -1 ? part : part.slice(0, eq);
            const state = eq === -1 ? "todo" : part.slice(eq + 1);
            if (!(PROGRESS_STAGE_STATES as readonly string[]).includes(state)) {
              return fail(1, "stages must be 2 to 12 unique names=ok|fail|now|todo, at most one now, exactly one now with counts");
            }
            stages.push({ name, state: state as ProgressStage["state"] });
          }
        }
        const next = p.flags.get("next");
        if (next !== undefined && !isProgressLabel(next)) return fail(1, "next must be 1 to 60 plain characters");
        const body = parseProgressBody({
          label,
          ...(done !== undefined && total !== undefined ? { done, total } : {}),
          ...(failed !== undefined ? { failed } : {}),
          ...(stages !== undefined ? { stages } : {}),
          ...(next !== undefined ? { next } : {}),
        }, "");
        if (body === undefined) {
          return fail(1, "stages must be 2 to 12 unique names=ok|fail|now|todo, at most one now, exactly one now with counts");
        }
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const who = teamOfCaller(c, session, pane);
        if (who === undefined) return fail(1, "not allowed: this pane is not part of the team of this session");
        const forRole = p.flags.get("for");
        const r = progressEntry({
          dir, session, team: who.team, projectDir: who.dir, pane,
          ...(forRole !== undefined ? { forRole } : {}),
          task, label: body.label,
          ...(body.done !== undefined && body.total !== undefined ? { done: body.done, total: body.total } : {}),
          ...(body.failed !== undefined ? { failed: body.failed } : {}),
          ...(body.stages !== undefined ? { stages: body.stages } : {}),
          ...(body.next !== undefined ? { next: body.next } : {}),
          now: c.now, uid: c.uid,
        });
        if (r.ok) {
          if (!r.wrote) return { out: `${r.why}\n`, code: 0, err: "" };
          if (body.done !== undefined && body.total !== undefined) return { out: `ok ${task} ${body.done}/${body.total} ${r.worker}\n`, code: 0, err: "" };
          return { out: `ok ${task} ${r.worker}\n`, code: 0, err: "" };
        }
        if (r.code === "refused") return fail(1, r.why);
        if (r.code === "full") return fail(3, r.why);
        return fail(2, "could not write the queue");
      }
      case "waiting-for": {
        const parsed = parseFor(args);
        if (parsed === undefined || parsed.rest.length !== 2) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const [on, text] = parsed.rest as [string, string];
        const who = teamOfCaller(c, session, pane);
        if (who === undefined) return fail(1, "not allowed: this pane is not part of the team of this session");
        const worker = targetWorker(who, parsed.forRole);
        if (!ROLE_RE.test(on) || !(on === "lead" || Object.hasOwn(who.team.roles, on))) return fail(1, "unknown role");
        if (on === worker) return fail(1, "a role cannot wait for itself");
        if (!WAIT_TEXT_RE.test(text)) return fail(1, "text must be 1 to 80 plain characters");
        const by = who.caller.who === "lead" ? "lead" : "worker";
        const cur = load(c, session).waits.get(worker);
        // an identical wait older than 60 s may have been dropped by the server's 6 h rule: re-declare it
        if (cur !== undefined && cur.on === on && cur.text === text && cur.by === by && c.now - cur.ts < 60_000) {
          return { out: `ok waiting-for ${worker} ${on} (unchanged)\n`, code: 0, err: "" };
        }
        write(c, session, { t: "wait", worker, on, text, dir: who.dir, by, ts: c.now });
        return { out: `ok waiting-for ${worker} ${on}\n`, code: 0, err: "" };
      }
      case "resume": {
        const parsed = parseFor(args);
        if (parsed === undefined || parsed.rest.length !== 0) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const who = teamOfCaller(c, session, pane);
        if (who === undefined) return fail(1, "not allowed: this pane is not part of the team of this session");
        const worker = targetWorker(who, parsed.forRole);
        if (!load(c, session).waits.has(worker)) {
          return { out: `ok resume ${worker} (unchanged)\n`, code: 0, err: "" };
        }
        write(c, session, { t: "resume", worker });
        return { out: `ok resume ${worker}\n`, code: 0, err: "" };
      }
      case "done": {
        const p = parseFlags(args, ["summary", "report", "verdict", "for"]);
        if (p === undefined || p.rest.length !== 1) return fail(1, USAGE);
        const task = p.rest[0]!;
        if (!TASK_RE.test(task)) return fail(1, USAGE);
        if (pane === undefined) return fail(1, "run this inside a herdr pane");
        const q = load(c, session);
        const entries = q.entries;
        const summary = p.flags.get("summary");
        const report = p.flags.get("report");
        const verdict = p.flags.get("verdict");
        const forRole = p.flags.get("for");
        const who = teamOfCaller(c, session, pane);
        const leadCaller = who !== undefined && who.caller.who === "lead";
        // the lead's own task (worker lead): --for lead names it explicitly; without --for it is closed
        // ONLY when no other worker has a sent-not-done brief or open assign with the same task id
        const ownLeadPicked = leadCaller && (forRole === undefined || forRole === "lead")
          ? pickAssign(q, task, { who: "lead" }, "lead")
          : undefined;
        const ownLead = ownLeadPicked === "ambiguous" ? undefined : ownLeadPicked;
        if (ownLead !== undefined) {
          if (forRole === undefined) {
            const rivalBrief = entries.some((e) => e.task === task && e.worker !== "lead" && e.sentAt !== undefined && e.doneAt === undefined);
            const rivalAssign = pickAssign(q, task, { who: "lead" }) === "ambiguous";
            if (rivalBrief || rivalAssign) return fail(1, "several roles have this task: pass --for <role>");
          }
          const extras = doneExtras({
            projectDir: ownLead.dir, assign: ownLead,
            ...(summary !== undefined ? { summary } : {}),
            ...(report !== undefined ? { report } : {}),
            ...(verdict !== undefined ? { verdict } : {}),
            uid: c.uid,
          });
          if (!extras.ok) return fail(1, extras.why);
          write(c, session, {
            t: "done", task, worker: "lead", by: "lead", ts: c.now,
            ...(extras.summary !== undefined ? { summary: extras.summary } : {}),
            ...(extras.report !== undefined ? { report: extras.report } : {}),
            ...(extras.verdict !== undefined ? { verdict: extras.verdict } : {}),
          });
          return { out: `ok ${task} done\n`, code: 0, err: "" };
        }
        // the LAST sent entry with the task (file order, from the end). A worker pane prefers the last sent
        // entry whose worker's role pane is ITS pane (the same task may be queued to several workers); the
        // lead keeps the old rule (the last sent, whatever pane it went to).
        let found: { e: QueueEntry; t: Team } | undefined;
        for (let i = entries.length - 1; i >= 0; i--) {
          const x = entries[i]!;
          if (x.task !== task || x.sentAt === undefined) continue;
          if (forRole !== undefined && x.worker !== forRole) continue;
          const t = mustTeam(x.dir, session, c.uid);
          if (t.leadPane === pane || t.roles[x.worker]?.pane === pane) { found = { e: x, t }; break; }
        }
        if (found !== undefined) {
          const { e, t } = found;
          const caller = callerOf(t, pane)!;
          // outside the project dir the own-task check above is skipped: the same id must not close the worker's silently
          if (caller.who === "lead" && forRole === undefined && pickAssign(q, task, caller, "lead") !== undefined) return fail(1, "several roles have this task: pass --for <role>");
          if (forRole !== undefined) {
            if (caller.who !== "lead") return fail(1, "only the lead may name another role");
            // forRole filter in the loop means forRole === e.worker here; kept as a defensive branch
            if (forRole !== e.worker) return fail(1, "that role did not get this task");
          }
          const picked = pickAssign(q, task, caller, e.worker);
          const doneEntry = e.doneAt !== undefined;
          if (doneEntry && (picked === undefined || picked === "ambiguous")) {
            return { out: `ok ${e.task} already done\n`, code: 0, err: "" };
          }
          const assign = picked === "ambiguous" ? undefined : picked;
          // a reused task id: a DONE entry falls through to the NEW open assign (worker/dir from the assign)
          const worker = doneEntry && assign !== undefined ? assign.worker : e.worker;
          const projectDir = doneEntry && assign !== undefined ? assign.dir : e.dir;
          const extras = doneExtras({
            projectDir, assign,
            ...(summary !== undefined ? { summary } : {}),
            ...(report !== undefined ? { report } : {}),
            ...(verdict !== undefined ? { verdict } : {}),
            uid: c.uid,
          });
          if (!extras.ok) return fail(1, extras.why);
          write(c, session, {
            t: "done", task: e.task, worker, by: pane === t.leadPane ? "lead" : "worker", ts: c.now,
            ...(extras.summary !== undefined ? { summary: extras.summary } : {}),
            ...(extras.report !== undefined ? { report: extras.report } : {}),
            ...(extras.verdict !== undefined ? { verdict: extras.verdict } : {}),
          });
          return { out: `ok ${e.task} done\n`, code: 0, err: "" };
        }
        if (who === undefined) return fail(1, "not allowed: this pane is not part of the team of this session");
        if (forRole !== undefined) {
          if (who.caller.who !== "lead") return fail(1, "only the lead may name another role");
          if (forRole !== "lead" && (!ROLE_RE.test(forRole) || !Object.hasOwn(who.team.roles, forRole))) return fail(1, "unknown role");
        }
        const picked = pickAssign(q, task, who.caller, forRole);
        if (picked === undefined) return fail(1, "not found (that brief was never sent)");
        if (picked === "ambiguous") return fail(1, "several roles have this task: pass --for <role>");
        const assign = picked;
        const extras = doneExtras({
          projectDir: assign.dir, assign,
          ...(summary !== undefined ? { summary } : {}),
          ...(report !== undefined ? { report } : {}),
          ...(verdict !== undefined ? { verdict } : {}),
          uid: c.uid,
        });
        if (!extras.ok) return fail(1, extras.why);
        write(c, session, {
          t: "done", task, worker: assign.worker, by: pane === who.team.leadPane ? "lead" : "worker", ts: c.now,
          ...(extras.summary !== undefined ? { summary: extras.summary } : {}),
          ...(extras.report !== undefined ? { report: extras.report } : {}),
          ...(extras.verdict !== undefined ? { verdict: extras.verdict } : {}),
        });
        return { out: `ok ${task} done\n`, code: 0, err: "" };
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
