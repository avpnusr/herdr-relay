// [lc94-p2] A pi extension that gives a team member its role text and roster (Team Room 2.5).
// It only acts in the interactive TUI of a herdr pane whose record binds that pane by name, session
// file or previous session file. Team files are read once, at bind (session_start,
// or the first run start that finds a record for this pane); the record and role file are re-read at every run start. After a good read, a later failed read keeps the last good text in
// memory and reports not confirmed (B8). Nothing is ever thrown into pi. Never reads state.json.
// [lc109] A read-only member also gets `hand_in`: it writes its own report file and closes its own task with the installed `herdr-queue done`.
import { execFile } from "node:child_process";
import { closeSync, constants as fsConst, fstatSync, lstatSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readBounded } from "../lib/readbounded.ts";
import { RECORD_MAX_BYTES, composeAddendum, composeRoster, parseRecord } from "../../src/shared/members.ts";
import type { LeadEntry, Member, TeamRecord } from "../../src/shared/members.ts";
import { BRIEF_MAX_BYTES, TASK_RE } from "../../src/shared/queue.ts";
import { isSummary, isVerdict } from "../../src/shared/queueassign.ts";
import { PATHS } from "./paths.ts";

export interface MemberPaths { readonly teams: string; readonly queue: string }
export interface RegisterOpts {
  paths: MemberPaths | undefined;
  env?: Record<string, string | undefined>;
  home?: string;
  uid?: number;
  now?: () => number;
  /** `process.argv` by default; injected for tests (Remy R2 P1: an explicit --model wins). */
  argv?: readonly string[];
}

const OTHER_MAX_BYTES = 64 * 1024;
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PANE_RE = /^w[0-9A-Z]+:p[0-9A-Z]+$/;
const KEY_RE = /^[a-z][a-z0-9]{0,19}$/;
const PERSONA_RE = /^[a-z][a-z0-9-]{0,40}$/;
const RECORD_MASK = 0o022; // record, role and persona: never group/world writable
const TEAM_MASK = 0o002; // .herdr-team files are often 664 (umask 002): refuse world-writable only

type Base = { readonly session: string; readonly pane: string; readonly cwd: string };
type Matched = { readonly lead: true; readonly byPrev: boolean; readonly byName: boolean } | { readonly lead: false; readonly member: Member; readonly byPrev: boolean; readonly byName: boolean };
type TeamBase = { readonly teamMd: string; readonly leadMd?: string; readonly projectMd?: string };
type Loaded = { readonly key: string; readonly promptRev: number; readonly rosterRev: number; readonly addendum: string | undefined; readonly roster: string };
type StartLoaded = { readonly loaded: Loaded; readonly team: TeamBase | undefined };

const HAND_IN = "hand_in";
const CLI_TIMEOUT_MS = 10_000;
const HAND_IN_TOOL = {
  name: HAND_IN,
  label: "Hand in",
  description: "Close your assignment and hand in the result. Call once, only when the result is complete. Never when you are blocked or have a question. Then report DONE to the lead as usual.",
  promptSnippet: "Close your finished assignment and hand in its report",
  parameters: {
    type: "object",
    properties: {
      task: { type: "string", description: "The task id of your brief" },
      summary: { type: "string", description: "One line, 1 to 200 characters: letters, digits, spaces and . , : ; ' ( ) / + _ & ! ? % # @ - (no quotes, no line breaks, not starting with -)" },
      verdict: { type: "string", enum: ["approved", "changes"], description: "Only for a review assignment" },
      report: { type: "string", description: "The full report (markdown, at most 256 KiB). It is saved as .herdr-team/reports/<task>.md" },
    },
    required: ["task", "summary"],
    additionalProperties: false,
  },
} as const;

type ReportFile = { readonly name: string; remove(): void; close(): void };

/** Creates `<dir>/.herdr-team/reports/<task>[-n].md`, never over an existing name. Both folders must be real folders of this user
 *  that others cannot write; they are held open, so a swap after the check changes nothing. A string says why not. */
const createReport = (dir: string, task: string, text: string, uid: number | undefined): ReportFile | string => {
  const fds: number[] = [];
  const close = (): void => { for (const fd of fds.splice(0)) closeSync(fd); };
  const hold = (path: string): string => {
    const fd = openSync(path, fsConst.O_RDONLY | fsConst.O_DIRECTORY | fsConst.O_NOFOLLOW);
    fds.push(fd);
    const st = fstatSync(fd);
    if ((uid !== undefined && st.uid !== uid) || (st.mode & TEAM_MASK) !== 0) throw new Error("unsafe folder");
    return `/proc/self/fd/${fd}`;
  };
  let folder: string;
  try {
    const team = hold(join(dir, ".herdr-team"));
    try { mkdirSync(`${team}/reports`, 0o755); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    folder = hold(`${team}/reports`);
  } catch {
    close();
    return "the reports folder .herdr-team/reports is not a usable folder of this user";
  }
  for (let n = 1; n <= 9; n++) {
    const name = n === 1 ? `${task}.md` : `${task.slice(0, 58)}-${n}.md`; // the CLI wants a task id (60) before ".md"
    const path = `${folder}/${name}`;
    let fd: number;
    try {
      fd = openSync(path, fsConst.O_WRONLY | fsConst.O_CREAT | fsConst.O_EXCL | fsConst.O_NOFOLLOW, 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      break;
    }
    let made: ReturnType<typeof fstatSync>;
    try {
      writeFileSync(fd, text);
      made = fstatSync(fd); // after the write: what we left there
    } catch {
      try { unlinkSync(path); } catch { /* already gone */ } // made just now, nothing of anybody else's in it
      closeSync(fd);
      break;
    }
    closeSync(fd);
    // only while it is still exactly what we wrote: another role may have written its own report into this name meanwhile
    const remove = (): void => {
      try {
        const now = lstatSync(path);
        if (now.ino === made.ino && now.dev === made.dev && now.size === made.size && now.mtimeMs === made.mtimeMs) unlinkSync(path);
      } catch { /* already gone */ }
    };
    return { name, remove, close };
  }
  close();
  return "no report file could be created in .herdr-team/reports (all names taken, or the disk refused)";
};

const stripBom = (s: string): string => (s.length > 0 && s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

/** True when pi was started with an explicit `--model` (before the `--` sentinel). */
const hasExplicitModel = (argv: readonly unknown[]): boolean => {
  for (const a of argv) {
    if (a === "--") break;
    if (typeof a !== "string") continue;
    if (a === "--model" || a.startsWith("--model=")) return true;
  }
  return false;
};

const readText = (path: string, maxBytes: number, mask: number, uid: number | undefined): string | undefined => {
  const text = readBounded(path, maxBytes, uid, mask);
  return text === undefined ? undefined : stripBom(text);
};

const fileState = (path: string): "ok" | "missing" | "bad" => {
  try {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (st === undefined) return "missing";
    return st.isFile() ? "ok" : "bad"; // lstat: a symlink is not a file
  } catch {
    return "bad";
  }
};

export function register(pi: any, o: RegisterOpts): void {
  const paths = o.paths;
  if (paths === undefined) return;
  const teams = paths.teams;
  const env = o.env ?? process.env;
  const uid = o.uid ?? process.getuid?.();
  const now = o.now ?? Date.now;
  const home = (o.home ?? env.HOME ?? process.env.HOME ?? homedir()).replace(/\/+$/, "") || homedir();
  const explicitModel = hasExplicitModel(o.argv ?? process.argv);

  let active: { readonly key: string; readonly lead: boolean } | undefined;
  let lastGood: Loaded | undefined;
  let teamBase: TeamBase | undefined;
  let unconfirmed = false;
  // [lc94-s2fix] P1-2: last successfully read access of the matched member; kept when a read fails.
  let readOnly = false;
  // [lc94-live1fix] what the last session_start saw, for a late bind: the server seeds the record after the team started.
  let started: { readonly reason: unknown; readonly prev: string | undefined; readonly chosen: string } | undefined;

  const base = (ctx: any): Base | undefined => {
    if (ctx === null || typeof ctx !== "object" || ctx.mode !== "tui") return undefined;
    const session = env.HERDR_SESSION;
    const pane = env.HERDR_PANE_ID;
    if (typeof session !== "string" || !SESSION_RE.test(session) || session.includes("..")) return undefined;
    if (typeof pane !== "string" || !PANE_RE.test(pane)) return undefined;
    if (typeof ctx.cwd !== "string" || ctx.cwd.length === 0) return undefined;
    return { session, pane, cwd: ctx.cwd };
  };
  const sessionFile = (ctx: any): string | undefined => {
    try {
      const f = ctx.sessionManager?.getSessionFile?.();
      return typeof f === "string" && f.length > 0 ? f : undefined;
    } catch {
      return undefined;
    }
  };
  const sessionName = (): string | undefined => {
    try {
      const n = pi.getSessionName?.();
      return typeof n === "string" && n.length > 0 ? n : undefined;
    } catch {
      return undefined;
    }
  };
  const emit = (applied: boolean): void => {
    if (lastGood === undefined) return;
    try {
      pi.events?.emit?.("herdr:member", { key: lastGood.key, promptRev: lastGood.promptRev, rosterRev: lastGood.rosterRev, applied });
    } catch { /* reporting never breaks a run */ }
  };

  const readRecord = (session: string): TeamRecord | undefined => {
    const dir = join(teams, session);
    try {
      const st = lstatSync(dir, { throwIfNoEntry: false });
      if (st === undefined || !st.isDirectory()) return undefined; // no record dir or a symlink
    } catch {
      return undefined;
    }
    const text = readText(join(dir, "record.json"), RECORD_MAX_BYTES, RECORD_MASK, uid);
    if (text === undefined) return undefined;
    try {
      const record = parseRecord(JSON.parse(text));
      return record !== null && record.session === session ? record : undefined;
    } catch {
      return undefined;
    }
  };

  /** team.md, then lead.md (lead only), then project.md: read at session_start only. */
  const readTeamBase = (cwd: string, lead: boolean): TeamBase | undefined => {
    const dir = join(cwd, ".herdr-team");
    try {
      const st = lstatSync(dir, { throwIfNoEntry: false });
      if (st === undefined || !st.isDirectory()) return undefined; // .herdr-team must not be a symlink
    } catch {
      return undefined;
    }
    const read = (name: string, required: boolean): { ok: true; text?: string } | { ok: false } => {
      const path = join(dir, name);
      const state = fileState(path);
      if (state === "missing") return required ? { ok: false } : { ok: true };
      if (state === "bad") return { ok: false };
      const text = readText(path, OTHER_MAX_BYTES, TEAM_MASK, uid);
      return text === undefined ? { ok: false } : { ok: true, text };
    };
    const t = read("team.md", true);
    if (!t.ok || t.text === undefined) return undefined;
    let leadMd: string | undefined;
    if (lead) {
      const l = read("lead.md", false);
      if (!l.ok) return undefined;
      leadMd = l.text;
    }
    const p = read("project.md", false);
    if (!p.ok) return undefined;
    const projectMd = p.text;
    return {
      teamMd: t.text,
      ...(leadMd !== undefined ? { leadMd } : {}),
      ...(projectMd !== undefined ? { projectMd } : {}),
    };
  };

  const readRole = (session: string, member: Member): string | undefined => {
    if (!KEY_RE.test(member.key)) return undefined;
    if (member.prompt.from === "persona") {
      if (!PERSONA_RE.test(member.prompt.persona)) return undefined;
      return readText(join(home, ".pi", "agent", "agents", `${member.prompt.persona}.md`), OTHER_MAX_BYTES, RECORD_MASK, uid);
    }
    return readText(join(teams, session, "prompts", `${member.key}.md`), OTHER_MAX_BYTES, RECORD_MASK, uid);
  };

  const matchIdentity = (record: TeamRecord, pane: string, name: string | undefined, cur: string | undefined, prev: string | undefined): Matched | undefined => {
    const fileMatches = (recorded: string | undefined): boolean => recorded !== undefined && (recorded === cur || recorded === prev);
    for (const member of record.members) {
      if (member.foreign === true) continue; // [lc94-s2fix] B27: foreign agents are never matched
      const byName = name !== undefined && name === `${record.prefix}.${member.key}`;
      // [lc94-r6fix] F3: the server writes the pane only after member-add returned, i.e. after our session_start
      const pending = byName && member.state === "joining" && member.pane === undefined;
      if (member.pane !== pane && !pending) continue;
      if (byName || fileMatches(member.sessionFile)) return { lead: false, member, byName, byPrev: member.sessionFile !== undefined && member.sessionFile === prev };
    }
    const lead: LeadEntry = record.lead;
    if (lead.pane === pane) {
      const byName = name !== undefined && name === `${record.prefix}.lead`;
      if (byName || fileMatches(lead.sessionFile)) return { lead: true, byName, byPrev: lead.sessionFile !== undefined && lead.sessionFile === prev };
    }
    return undefined;
  };

  const composeLoaded = (record: TeamRecord, key: string, promptRev: number, addendum: string | undefined): Loaded => ({
    key, promptRev, rosterRev: record.rev, addendum, roster: composeRoster(record, now()),
  });

  /** A full load at session_start: record texts (cached team files) plus the role file. */
  const loadAtStart = (record: TeamRecord, matched: Matched, cwd: string): StartLoaded | undefined => {
    if (matched.lead) {
      if (!record.lead.rules) {
        return { loaded: composeLoaded(record, "lead", 0, undefined), team: undefined };
      }
      const team = readTeamBase(cwd, true);
      if (team === undefined) return undefined;
      const addendum = composeAddendum({
        lead: true, teamMd: team.teamMd,
        ...(team.leadMd !== undefined ? { leadMd: team.leadMd } : {}),
        ...(team.projectMd !== undefined ? { projectMd: team.projectMd } : {}),
      });
      return { loaded: composeLoaded(record, "lead", 0, addendum), team };
    }
    const roleText = readRole(record.session, matched.member);
    if (roleText === undefined) return undefined;
    const team = readTeamBase(cwd, false);
    if (team === undefined) return undefined;
    const addendum = composeAddendum({
      roleText, teamMd: team.teamMd,
      ...(team.projectMd !== undefined ? { projectMd: team.projectMd } : {}),
    });
    return { loaded: composeLoaded(record, matched.member.key, matched.member.promptRev, addendum), team };
  };

  /** Per run: record and role file are re-read; team files stay as read at session_start. */
  const loadPerRun = (record: TeamRecord, who: { lead: true } | { lead: false; member: Member }): Loaded | undefined => {
    if (who.lead) {
      if (!record.lead.rules) return composeLoaded(record, "lead", 0, undefined);
      if (teamBase === undefined) return undefined;
      const addendum = composeAddendum({
        lead: true, teamMd: teamBase.teamMd,
        ...(teamBase.leadMd !== undefined ? { leadMd: teamBase.leadMd } : {}),
        ...(teamBase.projectMd !== undefined ? { projectMd: teamBase.projectMd } : {}),
      });
      return composeLoaded(record, "lead", 0, addendum);
    }
    const roleText = readRole(record.session, who.member);
    if (roleText === undefined || teamBase === undefined) return undefined;
    const addendum = composeAddendum({
      roleText, teamMd: teamBase.teamMd,
      ...(teamBase.projectMd !== undefined ? { projectMd: teamBase.projectMd } : {}),
    });
    return composeLoaded(record, who.member.key, who.member.promptRev, addendum);
  };

  const RO_TOOLS = ["read", "grep", "find", "ls", "intercom", HAND_IN];
  const READ_ONLY_REASON = "Team member is read-only";
  const sameTools = (cur: unknown): boolean => {
    if (!Array.isArray(cur) || cur.length !== RO_TOOLS.length) return false;
    const set = new Set(cur);
    return set.size === RO_TOOLS.length && RO_TOOLS.every((t) => set.has(t));
  };
  const hasAssistant = (ctx: any): boolean => {
    try {
      if (typeof ctx?.sessionManager?.getEntries !== "function") return true; // cannot tell: change nothing
      const entries = ctx.sessionManager.getEntries();
      if (!Array.isArray(entries)) return true;
      return entries.some((e: any) => e !== null && typeof e === "object" && e.type === "message" && e.message?.role === "assistant");
    } catch {
      return true;
    }
  };
  const restoreStartup = async (ctx: any, member: Member): Promise<void> => {
    const slash = member.model.indexOf("/");
    if (slash <= 0 || slash === member.model.length - 1) return;
    const provider = member.model.slice(0, slash);
    const id = member.model.slice(slash + 1);
    const cur = ctx.model;
    if (cur === null || typeof cur !== "object" || cur.provider !== provider || cur.id !== id) {
      let found: any;
      try {
        found = ctx.modelRegistry?.find?.(provider, id);
      } catch {
        return;
      }
      if (found === undefined || found === null) return;
      try {
        if (typeof pi.setModel !== "function") return;
        const ok = await pi.setModel(found); // no persist
        if (ok === false) return;
      } catch {
        return;
      }
    }
    let thinking: string | undefined;
    try {
      thinking = typeof pi.getThinkingLevel === "function" ? pi.getThinkingLevel() : ctx.thinkingLevel;
    } catch {
      thinking = ctx.thinkingLevel;
    }
    if (thinking === member.thinking) return;
    try { pi.setThinkingLevel?.(member.thinking); } catch { /* a failure changes nothing */ }
  };

  const on = (event: string, fn: (e: any, ctx: any) => unknown): void => {
    pi.on(event, (e: any, ctx: any) => {
      try {
        const out = fn(e, ctx);
        if (out !== null && typeof out === "object" && typeof (out as any).then === "function") {
          return Promise.resolve(out).catch(() => {});
        }
        return out;
      } catch {
        return undefined; // never throw into pi
      }
    });
  };

  /** [lc109] One call of the installed `herdr-queue done`: the CLI decides whose task it is; here only the input is checked and the report file made. */
  const handIn = async (p: any, ctx: any): Promise<{ content: { type: "text"; text: string }[]; details: Record<string, never>; isError?: true }> => {
    const answer = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
    const no = (why: string) => ({ ...answer(`Not handed in: ${why}`), isError: true as const });
    // bound and read-only NOW: the record is read again, and its dir is where the CLI runs
    const b = base(ctx);
    const record = b === undefined ? undefined : readRecord(b.session);
    const who = b !== undefined && record !== undefined && record.dir === b.cwd
      ? matchIdentity(record, b.pane, sessionName(), sessionFile(ctx), undefined) : undefined;
    if (b === undefined || record === undefined || who === undefined || who.lead || who.member.access !== "read") {
      return no("this pane is not a read-only team member right now. Report to the lead instead.");
    }
    const task: unknown = p?.task;
    const summary: unknown = p?.summary;
    const verdict: unknown = p?.verdict ?? undefined;
    const report: unknown = p?.report ?? undefined;
    if (typeof task !== "string" || !TASK_RE.test(task)) return no("task is not a task id");
    if (!isSummary(summary) || summary.startsWith("-")) return no(`summary: ${HAND_IN_TOOL.parameters.properties.summary.description}`);
    if (verdict !== undefined && !isVerdict(verdict)) return no("verdict is \"approved\" or \"changes\"");
    if (report !== undefined && (typeof report !== "string" || report.trim() === "" || Buffer.byteLength(report) > BRIEF_MAX_BYTES)) {
      return no("report must be 1 byte to 256 KiB of text");
    }
    const file = report === undefined ? undefined : createReport(record.dir, task, report as string, uid);
    if (typeof file === "string") return no(file);
    try {
      const argv = ["done", task, "--summary", summary,
        ...(verdict !== undefined ? ["--verdict", verdict] : []),
        ...(file !== undefined ? ["--report", file.name] : [])];
      const childEnv = { HOME: home, ...(env.PATH !== undefined ? { PATH: env.PATH } : {}), HERDR_SESSION: b.session, HERDR_PANE_ID: b.pane };
      const r = await new Promise<{ error: (Error & { code?: unknown; killed?: boolean }) | null; out: string; err: string }>((resolve) => {
        execFile(paths.queue, argv, { cwd: record.dir, env: childEnv, timeout: CLI_TIMEOUT_MS, maxBuffer: 64 * 1024 },
          (error, stdout, stderr) => resolve({ error, out: String(stdout), err: String(stderr) }));
      });
      const out = r.out.trim();
      if (r.error === null && out.split("\n")[0] === `ok ${task} done`) {
        return answer(`${out}\n${file !== undefined ? `Report: .herdr-team/reports/${file.name}\n` : ""}Now report DONE ${task} to the lead with intercom, as usual.`);
      }
      file?.remove();
      if (r.error === null && out.split("\n")[0] === `ok ${task} already done`) {
        return no(`${out}\nSend the whole result to the lead by intercom.`);
      }
      if (r.error?.code === "ENOENT") return no("the herdr-queue command is not installed. Report to the lead instead.");
      if (r.error?.killed === true) return no("herdr-queue did not answer in time. Tell the lead to check whether the task is closed.");
      return no((r.err.trim() || out || "herdr-queue failed").slice(0, 300));
    } finally {
      file?.close();
    }
  };

  let offered = false;
  const offerHandIn = (): void => {
    if (offered) return;
    try {
      pi.registerTool?.({ ...HAND_IN_TOOL, execute: (_id: unknown, params: unknown, _signal: unknown, _onUpdate: unknown, ctx: unknown) => handIn(params, ctx) });
      offered = true;
    } catch { /* without the tool the member reports by intercom, as before */ }
  };

  const chosenBy = (ctx: any): string => {
    try { return `${ctx.model?.provider}/${ctx.model?.id}/${pi.getThinkingLevel?.()}`; } catch { return ""; }
  };

  /** Matches this pi against the record and, if it is a member or the lead, applies everything. */
  const bind = async (ctx: any, reason: unknown, prev: string | undefined, restore: boolean): Promise<void> => {
    const b = base(ctx);
    if (b === undefined) return;
    const record = readRecord(b.session);
    if (record === undefined || record.dir !== b.cwd) {
      if (lastGood !== undefined) { unconfirmed = true; emit(false); }
      return;
    }
    const matched = matchIdentity(record, b.pane, sessionName(), sessionFile(ctx), prev);
    if (matched === undefined) {
      readOnly = false; // a successfully read record that does not bind this pane never blocks an unmatched session
      if (lastGood !== undefined) { unconfirmed = true; emit(false); }
      return;
    }
    // [lc94-s2fix] P1-1: read-only tools apply right after the identity match, before any team/role load can fail.
    readOnly = !matched.lead && matched.member.access === "read";
    if (readOnly) {
      offerHandIn(); // before setActiveTools: it must be known to be activated
      try {
        if (!sameTools(pi.getActiveTools?.())) pi.setActiveTools?.(RO_TOOLS.slice());
      } catch { /* tools restore is best effort */ }
    }
    // [lc94-s3fix] P2-1: bind and name right after the identity match, before any load can fail.
    active = matched.lead ? { key: "lead", lead: true } : { key: matched.member.key, lead: false };
    if (!matched.lead) {
      const want = `${record.prefix}.${matched.member.key}`;
      if (sessionName() !== want) {
        try { pi.setSessionName?.(want); } catch { /* naming is optional */ }
      }
    } else if (sessionName() === undefined && record.lead.rules) {
      try { pi.setSessionName?.(`${record.prefix}.lead`); } catch { /* naming is optional */ }
    }
    const started = loadAtStart(record, matched, b.cwd);
    if (started === undefined) {
      if (lastGood !== undefined) { unconfirmed = true; emit(false); }
      return;
    }
    teamBase = started.team;
    lastGood = started.loaded;
    unconfirmed = false;
    // B19: never-turned member gets the record model and thinking back on startup.
    if (restore && !matched.lead && reason === "startup" && !hasAssistant(ctx) && !explicitModel) {
      await restoreStartup(ctx, matched.member);
    }
    emit(false); // loaded at bind; applied is checked on agent_start
  };

  on("session_start", (e, ctx) => {
    const prev = typeof e?.previousSessionFile === "string" && e.previousSessionFile.length > 0 ? e.previousSessionFile : undefined;
    started = { reason: e?.reason, prev, chosen: chosenBy(ctx) };
    return bind(ctx, e?.reason, prev, true);
  });

  on("before_agent_start", async (e, ctx) => {
    // [lc94-live1fix] one record read per run while unbound; a model picked since the start is never restored over.
    if (active === undefined) await bind(ctx, started?.reason, started?.prev, started?.chosen === chosenBy(ctx));
    if (active === undefined) return;
    const b = base(ctx);
    if (b === undefined) return;
    const record = readRecord(b.session);
    let fresh: Loaded | undefined;
    if (record !== undefined && record.dir === b.cwd) {
      let who: { lead: true } | { lead: false; member: Member } | undefined;
      if (active.lead) {
        if (record.lead.pane === b.pane) {
          readOnly = false;
          who = { lead: true };
        }
      } else {
        const member = record.members.find((m) => m.key === active!.key);
        if (member !== undefined && member.foreign === true) {
          readOnly = false; // B27: a foreign member is never matched, so its shell stays usable
        } else if (member !== undefined && member.pane === b.pane) {
          readOnly = member.access === "read";
          who = { lead: false, member };
        }
      }
      if (who !== undefined) fresh = loadPerRun(record, who);
    }
    // P2-1: the access update above applies even when the first load failed (no lastGood yet).
    if (lastGood === undefined) return;
    if (fresh === undefined) {
      unconfirmed = true;
      emit(false); // keep the last good text, report not confirmed
    } else {
      lastGood = fresh;
      unconfirmed = false;
    }
    const sections = e?.systemPromptOptions?.sections;
    if (sections === null || typeof sections !== "object") return;
    if (lastGood.addendum !== undefined) sections.addendum = lastGood.addendum;
    sections.team_roster = lastGood.roster;
  });

  on("agent_start", (_e, ctx) => {
    if (lastGood === undefined) return;
    let prompt: unknown = "";
    try { prompt = typeof ctx?.getSystemPrompt === "function" ? ctx.getSystemPrompt() : ""; } catch { prompt = ""; }
    const applied = !unconfirmed && (lastGood.addendum === undefined || (typeof prompt === "string" && prompt.includes(lastGood.addendum)));
    emit(applied);
  });

  // [lc94-s2fix] P1-2: later package extensions can add tools after session_start; gate every call too.
  on("tool_call", (e) => {
    if (!readOnly) return undefined;
    const name = e !== null && typeof e === "object" ? (e as any).toolName : undefined;
    if (typeof name === "string" && RO_TOOLS.includes(name)) return undefined;
    return { block: true, reason: READ_ONLY_REASON };
  });
}

export default function (pi: any): void {
  register(pi, { paths: PATHS });
}
