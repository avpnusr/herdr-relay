// [lc74 T3] The Activity events of one agent, newest first: pure (no DOM, no signals, no clock). Only what the queue, the handoff model, the loaded thread and today's timeline say; nothing is inferred.
import type { AssignmentView } from "../../../src/shared/assignview.ts";
import { ACTIVITY_KIND_TEXT } from "../../../src/shared/activity.ts";
import type { TimelineAnswer } from "../../../src/shared/timeline.ts";
import { lineOf } from "./cardlines.ts";
import { nameOf } from "./collabrow.ts";
import { cardOf } from "./collabview.ts";
import { handoffSentence } from "./handoffsentence.ts";
import type { Handoff } from "./handoffmodel.ts";
import { countText } from "./progressview.ts";
import { modelChip } from "./modelview.ts";
import type { Card } from "./roomview.ts";
import type { ThreadItem } from "./threadview.ts";

export type AgentEventKind = "assigned" | "sent" | "progress" | "done" | "handoff" | "msg" | "tools" | "blocked" | "finished" | "cancelled" | "model";
export interface AgentEvent { key: string; at: number; kind: AgentEventKind; text: string; detail?: string; tools?: { name: string; gist?: string }[]; unconfirmed?: boolean; unchecked?: boolean }

export interface AgentEventsInput {
  role: string;
  session: string;
  cards: readonly Card[];
  assignments?: readonly AssignmentView[];
  handoffs?: readonly Handoff[];
  items?: readonly ThreadItem[];
  timeline?: TimelineAnswer;
}

export const sameRole = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const toolsText = (tools: readonly { name: string }[]): string => {
  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  return `${tools.length} tool call${tools.length === 1 ? "" : "s"}: ${[...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ")}`;
};

export function agentEvents(a: AgentEventsInput): AgentEvent[] {
  const out: AgentEvent[] = [];
  const seen = new Map<string, number>(); // keys never hold a list index: the thread window slides and an opened row must stay open
  const add = (base: string, at: number, kind: AgentEventKind, text: string, more: Partial<AgentEvent> = {}): void => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push({ key: `${base}#${n}`, at, kind, text, ...more });
  };
  const name = (role: string): string => nameOf(cardOf(a.cards, role), role, a.session);

  const own = new Set<string>(); // "worker|task" of this agent's assignments: their handoffs say the same thing again
  for (const x of a.assignments ?? []) {
    if (!sameRole(x.worker, a.role)) continue;
    own.add(`${x.worker}|${x.task}`);
    const id = `${x.task}:${x.at}`;
    const self = x.worker === "lead" && x.from === "lead";
    const by = self ? "Started" : x.recordedFor ? `Recorded by ${name("lead")} for ${name(x.from)}` : `${x.state === "queued" ? "Queued" : "Assigned"} by ${name(x.from)}`;
    add(`a:${id}`, x.at, "assigned", `${by}: ${x.title}`);
    if (x.sentAt !== undefined && x.sentAt > x.at) add(`s:${id}`, x.sentAt, "sent", `Brief sent: ${x.title}`);
    if (x.doneAt !== undefined) {
      const what = x.verdict === "approved" ? "Approved the review" : x.verdict === "changes" ? "Requested changes" : "Completed";
      const detail = [x.doneSummary, x.report !== undefined ? `Report: ${x.report}` : undefined].filter((s) => s !== undefined).join(" · ");
      add(`d:${id}`, x.doneAt, "done", `${what}: ${x.title}`, detail === "" ? {} : { detail });
    }
    if (x.progress !== undefined) add(`p:${id}`, x.progress.at, "progress", `Progress: ${x.title}`, { detail: [`\u2068${x.progress.label}\u2069`, countText(x.progress), x.progress.by === "lead" ? `Reported by ${name("lead")}` : undefined].filter((s) => s !== undefined).join(" · ") });
  }

  for (const h of a.handoffs ?? []) {
    if (h.state === "message" || h.state === "reported" || !(sameRole(h.from, a.role) || sameRole(h.to, a.role))) continue; // messages are in the thread; a reported done has no queue record
    if ((h.ref.t === "assign" || h.ref.t === "queue") && own.has(`${h.ref.worker}|${h.ref.task}`)) continue;
    add(`h:${h.id}`, h.at, "handoff", handoffSentence(h, name(h.from), name(h.to)));
  }

  for (const it of a.items ?? []) {
    if (it.kind === "tools") add(`t:${it.at}`, it.at, "tools", "", { tools: it.items });
    else if (it.kind === "msg") add(`m:${it.id}:${it.dir}`, it.at, "msg", `Message ${it.dir === "in" ? "from" : "to"} ${it.persona ?? it.name}`, { detail: lineOf(it.text), ...(it.unconfirmed ? { unconfirmed: true } : {}), ...(it.unchecked ? { unchecked: true } : {}) });
    else if (it.who === "you") add(`y:${it.at}`, it.at, "msg", "Message from you", { detail: lineOf(it.text) }); // the agent's own replies are the conversation, not activity
  }

  const lanes = (a.timeline?.lanes ?? []).filter((l) => l.group === a.session && l.role === a.role);
  for (const m of lanes.flatMap((l) => l.marks)) add(`k:${m.kind}:${m.ts}`, m.ts, m.kind, ACTIVITY_KIND_TEXT[m.kind]);
  let model: string | undefined;
  for (const b of lanes.flatMap((l) => l.bars).sort((x, y) => x.s - y.s)) {
    if (b.cancelled === true) add(`c:${b.e}`, b.e, "cancelled", "Last reply aborted or ended with an error");
    if (b.model === undefined) continue;
    if (model !== undefined && b.model !== model) add(`n:${b.s}`, b.e, "model", `Now using ${modelChip(b.model).short}`); // the bar records only its LAST model: the end is the time we know it
    model = b.model;
  }

  // newest first; equal times: the later entry first. Then neighbouring tool runs fold into one row (its calls in the order they ran).
  const sorted = out.map((e, i) => ({ e, i })).sort((x, y) => y.e.at - x.e.at || y.i - x.i).map((x) => x.e);
  const folded: AgentEvent[] = [];
  for (const e of sorted) {
    const last = folded[folded.length - 1];
    if (e.kind === "tools" && last?.kind === "tools") { last.tools = [...e.tools!, ...last.tools!]; last.key = e.key; } // the oldest call names the group
    else folded.push(e);
  }
  for (const e of folded) if (e.kind === "tools") e.text = toolsText(e.tools!);
  return folded;
}
