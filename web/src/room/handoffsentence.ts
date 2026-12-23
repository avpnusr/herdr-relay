// lc67 e2: Handoff sentences and labels (pure; names are passed in).
import { iso } from "./away.ts";
import type { Handoff, HandoffRef } from "./handoffmodel.ts";

const SUBJECT_MAX = 80;

const cap = (s: string | undefined): string => (s ?? "").slice(0, SUBJECT_MAX);
const subjectOrTask = (h: Handoff): string => cap(h.subject) || "a task";

const refOf = (h: Handoff): Partial<HandoffRef> => {
  const r = (h as { ref?: unknown })?.ref;
  return r !== null && typeof r === "object" ? (r as Partial<HandoffRef>) : {};
};

/** One sentence for a Handoff. A handover names both sides BEFORE the subject: a long title is cut at its end, never the receiver [lc76 p1]. */
export function handoffSentence(h: Handoff, fromName: string, toName: string): string {
  try {
    if (h === null || h === undefined || typeof h !== "object") return "";
    const ref = refOf(h);
    const t = ref.t;
    if (t === "messages" || h.state === "message") {
      const rawN = (ref as { n?: unknown }).n;
      const n = typeof rawN === "number" && Number.isFinite(rawN) && rawN >= 1 ? Math.floor(rawN) : 1;
      return n === 1 ? `${fromName} sent a message to ${toName}` : `${fromName} sent ${n} messages to ${toName}`;
    }
    if (h.state === "waiting") {
      if (t === "wait") return `${toName} waits for ${fromName}: ${cap(h.subject)}`;
      return `${toName} waits for ${fromName} to finish ${subjectOrTask(h)}`;
    }
    if (h.state === "reported") return `${fromName} reported done to ${toName} (not recorded)`;
    if (h.state === "result") {
      if (t === "queue") return `${fromName} → ${toName}: ${subjectOrTask(h)}`;
      if (t === "assign" && ref.review === true) {
        const v = (ref as { verdict?: unknown }).verdict;
        const what = cap(h.subject) === "" ? "" : `: ${iso(cap(h.subject))}`; // named by what was reviewed [lc85 d1]
        if (v === "approved") return `${fromName} approved the review${what}`;
        if (v === "changes") return `${fromName} requested changes${what}`;
        return `${fromName} completed the review${what}`;
      }
      return `${fromName} delivered the result to ${toName}`;
    }
    if (h.state === "assigned") {
      if (t === "assign" && ref.review === true) return `${fromName} asked ${toName} to review ${subjectOrTask(h)}`;
      return `${fromName} → ${toName}: ${subjectOrTask(h)}`;
    }
    return "";
  } catch {
    return "";
  }
}

/** Short state label for a Handoff row/chip. */
export function handoffLabel(h: Handoff): string {
  try {
    if (h === null || h === undefined || typeof h !== "object") return "";
    const ref = refOf(h);
    const review = ref.t === "assign" && ref.review === true;
    switch (h.state) {
      case "assigned": return review ? "Review requested" : "Assigned";
      case "waiting": return "Waiting for dependency";
      case "reported": return "Reported done (not recorded)";
      case "result": {
        if (review) {
          const v = (ref as { verdict?: unknown }).verdict;
          if (v === "approved") return h.life?.afterChanges === true ? "Approved after changes" : "Review approved";
          if (v === "changes") return "Changes requested";
          return "Review completed";
        }
        return "Result delivered · recorded";
      }
      case "message": return "Message";
      default: return "";
    }
  } catch {
    return "";
  }
}
