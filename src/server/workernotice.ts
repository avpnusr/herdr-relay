// lc58: the PURE decision and text code of the lead notice. No fs, no clock, no process.
import { QUEUE_WORKERS, TASK_RE } from "../shared/queue.ts";

export const NOTICE_FREE_MS = 120_000;
export const NOTICE_STUCK_MS = 600_000;
export const NOTICE_REMIND_IDLE_MS = 600_000;
export const NOTICE_REMIND_WAIT_MS = 1_800_000;
export const NOTICE_DOWN_MS = 120_000;
export const NOTICE_BLOCKED_MS = 120_000;
export const NOTICE_LEAD_IDLE_MS = 120_000;
export const NOTICE_GAP_MS = 600_000;
export const NOTICE_LINE_MAX = 400;
export const SCREEN_MAX_CHARS = 262_144;

export type NoticeKind = "free" | "stuck" | "down" | "blocked" | "owner" | "remind";

export interface NoticeFacts {
  worker: string;
  panes: number; // matching pi panes at the recorded pane + gen
  status: "idle" | "done" | "working" | "blocked" | "unknown" | undefined;
  idleMs: number;
  lastSent?: { id: string; task: string; done: boolean };
  open: number; // open (unsent, undropped) entries
  openTotal?: number; // [lc109 r2 b] open entries + open assign work, used only by down (free uses `open`)
  held: boolean;
  absentMs: number; // how long it had no single matching pane (0 when it has)
  blockedMs: number; // how long the head brief was refused by the delivery recheck (0 when not)
  headId?: string; // id of the head open entry
  /** [lc98-w3a] open owner-assigned entries for this worker and the newest one's id (the key). */
  owner?: number;
  ownerKey?: string;
  /** [lc109] open work for this worker (all open assigns of the team dir + lastSent without assign). */
  remind?: { count: number; tasks: string[]; newestId: string; newestAgeMs: number };
}

export interface NoticeItem {
  worker: string;
  kind: NoticeKind;
  key: string;
  task?: string;
  minutes?: number;
  count?: number; // owner: how many direct tasks; remind: how many open tasks
  tasks?: string[]; // remind only: the first two open task names
}

type TextItem = { worker: string; kind: NoticeKind; key?: string; task?: string; minutes?: number; count?: number; tasks?: string[] };

export function noticeKinds(f: NoticeFacts): NoticeItem[] {
  const out: NoticeItem[] = [];
  const settled = f.panes === 1 && (f.status === "idle" || f.status === "done");
  const l = f.lastSent;
  if (l !== undefined && settled) {
    const key = `${f.worker}|sent:${l.id}`;
    if (l.done && f.open === 0 && !f.held && f.idleMs >= NOTICE_FREE_MS) {
      out.push({ worker: f.worker, kind: "free", key, task: l.task });
    }
    if (!l.done && f.idleMs >= NOTICE_STUCK_MS) {
      out.push({ worker: f.worker, kind: "stuck", key, task: l.task, minutes: Math.floor(f.idleMs / 60000) });
    }
  }
  if ((f.open > 0 || (f.openTotal ?? 0) > 0 || (l !== undefined && !l.done)) && f.panes !== 1 && f.absentMs >= NOTICE_DOWN_MS) {
    out.push({ worker: f.worker, kind: "down", key: `${f.worker}|down` });
  }
  if (f.headId !== undefined && f.blockedMs >= NOTICE_BLOCKED_MS) {
    out.push({ worker: f.worker, kind: "blocked", key: `${f.worker}|blocked:${f.headId}` });
  }
  if (f.owner !== undefined && f.owner > 0) {
    out.push({ worker: f.worker, kind: "owner", key: `${f.worker}|owner:${f.ownerKey ?? f.owner}`, count: f.owner });
  }
  if (
    f.remind !== undefined && f.panes === 1 && (f.status === "idle" || f.status === "done")
    && f.idleMs >= NOTICE_REMIND_IDLE_MS && f.remind.newestAgeMs >= NOTICE_REMIND_IDLE_MS
  ) {
    out.push({
      worker: f.worker, kind: "remind", key: `${f.worker}|open:${f.remind.newestId}`,
      count: f.remind.count, tasks: f.remind.tasks, minutes: Math.floor(f.idleMs / 60000),
    });
  }
  return out;
}

const BAD = "bad noticeText input";
// validates and joins; the length and first-char rules are in noticeText so fitNotice can tell them apart
function compose(items: TextItem[], names: readonly string[]): string {
  if (!Array.isArray(items) || items.length === 0) throw new Error(BAD);
  const parts: { i: number; s: string }[] = [];
  const remindWorkers = new Set(items.filter((it) => it.kind === "remind").map((it) => it.worker));
  for (const it of items) {
    const i = names.indexOf(it.worker);
    if (i < 0) throw new Error(BAD);
    if (it.task !== undefined && !(typeof it.task === "string" && TASK_RE.test(it.task))) throw new Error(BAD);
    if (it.minutes !== undefined && !(Number.isSafeInteger(it.minutes) && it.minutes >= 0)) throw new Error(BAD);
    if (it.count !== undefined && !(Number.isSafeInteger(it.count) && it.count >= 1)) throw new Error(BAD);
    if (it.tasks !== undefined && !(Array.isArray(it.tasks) && it.tasks.length >= 1 && it.tasks.length <= 2 && it.tasks.every((t) => typeof t === "string" && TASK_RE.test(t)))) throw new Error(BAD);
    let s: string;
    switch (it.kind) {
      case "free":
        s = `${it.worker}: free, queue empty`;
        break;
      case "stuck":
        if (it.task === undefined || it.minutes === undefined) throw new Error(BAD);
        s = `${it.worker}: no done for ${it.task}, idle ${it.minutes} min`;
        break;
      case "down":
        s = `${it.worker}: not running or duplicated`;
        break;
      case "blocked":
        s = `${it.worker}: next brief cannot be delivered`;
        break;
      case "owner":
        if (it.count === undefined) throw new Error(BAD);
        s = `${it.worker}: the owner assigned ${it.count} ${it.count === 1 ? "task" : "tasks"} directly`;
        break;
      case "remind": {
        if (it.count === undefined || it.minutes === undefined || it.tasks === undefined || it.tasks.length > it.count) throw new Error(BAD);
        const more = it.count - it.tasks.length;
        s = `${it.worker}: ${it.count} open (${it.tasks.join(", ")}${more > 0 ? `, +${more}` : ""}), idle ${it.minutes} min`;
        break;
      }
      default:
        throw new Error(BAD);
    }
    // [lc109 r2 d] a remind line already says the role is idle; leave out its stuck line, key stays in used
    if (it.kind === "stuck" && remindWorkers.has(it.worker)) continue;
    parts.push({ i, s });
  }
  parts.sort((a, b) => a.i - b.i); // Array.prototype.sort is stable: input order holds inside a worker
  const suffix = items.some((it) => it.kind === "remind")
    ? ". Close finished work with herdr-queue done <task> --for <role>."
    : ". Run herdr-queue list.";
  return `[queue] ${parts.map((p) => p.s).join("; ")}${suffix}`;
}

function checked(text: string): string {
  if (text.length > NOTICE_LINE_MAX || text.startsWith("/") || text.startsWith("!")) throw new Error(BAD);
  return text;
}

export function noticeText(items: TextItem[], names: readonly string[] = QUEUE_WORKERS): string {
  return checked(compose(items, names));
}

export function fitNotice(items: NoticeItem[], names: readonly string[] = QUEUE_WORKERS): { text: string; used: NoticeItem[] } {
  const full = compose(items, names); // any validation throw propagates
  if (full.length <= NOTICE_LINE_MAX) return { text: checked(full), used: items };
  // [lc109] fill as many roles as fit (whole roles in names order, then single items if the first role
  // alone is too long) instead of falling back to one role.
  const used: NoticeItem[] = [];
  const fits = (cand: NoticeItem[]): string | undefined => {
    try { return noticeText(cand, names); } catch { return undefined; }
  };
  // [lc109 r2 f] roles with a non-remind item fill first; within each group names order holds
  const present = names.filter((w) => items.some((it) => it.worker === w));
  const nonRemind = present.filter((w) => items.some((it) => it.worker === w && it.kind !== "remind"));
  const order = [...nonRemind, ...present.filter((w) => !nonRemind.includes(w))];
  for (const w of order) {
    const group = items.filter((it) => it.worker === w);
    if (group.length === 0) continue;
    const cand = [...used, ...group];
    if (fits(cand) !== undefined) { used.push(...group); continue; }
    if (used.length === 0) {
      for (const it of group) {
        const one = [...used, it];
        if (fits(one) !== undefined) used.push(it); else break;
      }
    }
  }
  if (used.length === 0) noticeText([items[0]!], names); // throws the validation/length error
  return { text: noticeText(used, names), used };
}

const HINT_RE = /\b(?:escape|esc)(?:\/ctrl\+c)?\s+(?:to\s+)?(?:cancel|close|go back)\b/i;
const FORK_RE = /^\s*Message \d+ of \d+\s*$/;

// true when one of the last 8 non-empty lines (of the last 200) looks like an open pi dialog's hint
export function dialogOpen(text: string): boolean {
  const tail = text.split("\n").slice(-200).filter((l) => l.trim() !== "").slice(-8);
  return tail.some((l) => HINT_RE.test(l) || FORK_RE.test(l));
}
