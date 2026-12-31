// The rules of the deliverable viewer [lc98-f1a]: pure.
import type { IconName } from "../room/icons.ts";
import { STATE_TAGS } from "./missionlogic.ts";
import type { StatusTone } from "./parts.tsx";
import type { DeliverableView, FileType, FileView, ReviewState } from "./types.ts";
import type { ReviewEvidence } from "./workmap.ts";

export const TYPE_LABEL: Record<FileType, string> = { markdown: "Report", image: "Screenshot", code: "Code", diff: "Changes", pdf: "PDF", text: "Text", binary: "File" };
const ICON: Record<FileType, IconName> = { markdown: "doc", image: "camera", code: "session", diff: "session", pdf: "copy", text: "copy", binary: "copy" };

/** The file tabs, the report first (G20). `index` is the file's own: URLs use it. */
export function tabsOf(files: readonly FileView[]): { index: number; label: string; icon: IconName }[] {
  const seen = new Map<FileType, number>();
  for (const f of files) seen.set(f.type, (seen.get(f.type) ?? 0) + 1);
  return files
    .map((f, index) => ({ index, label: seen.get(f.type) === 1 ? TYPE_LABEL[f.type] : f.name, icon: ICON[f.type], first: f.type === "markdown" ? 0 : 1 }))
    .sort((a, b) => a.first - b.first || a.index - b.index)
    .map(({ index, label, icon }) => ({ index, label, icon }));
}

/** The file a viewer opens on: the report when there is one (G20). */
export const firstFile = (files: readonly FileView[]): number => tabsOf(files)[0]?.index ?? 0;

/** Why "Approve" is off, or undefined. An approval is always of the newest revision (design 3.4). */
export function approveBlock(d: DeliverableView): string | undefined {
  if (d.newest > d.rev) return "A newer version exists. Review that one.";
  if (d.state === "working") return "Still working: it can be approved once it is handed in.";
  if (d.state === "approved") return "This version is approved.";
  return undefined;
}

/** What Approve does that is not obvious [lc114-b1]: an unanswered review stays queued, and a reviewer's "changes" can be overruled. */
export function approveWarnings(state: ReviewState, reviews: readonly ReviewEvidence[]): string[] {
  const out: string[] = [];
  if (state === "in_review") {
    const who = reviews.filter((r) => r.open === true).at(-1)?.name;
    out.push(who !== undefined ? `${who} has not answered yet. Approving accepts it without that review; a review already queued still runs.`
      : reviews.some((r) => r.verdict === undefined) ? "The review ended without a verdict. Approving accepts this version anyway."
      : "The requested review has no answer yet. Approving accepts it without that review.");
  }
  const newest = reviews.filter((r) => r.verdict !== undefined).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).at(-1);
  if (newest?.verdict === "changes") out.push(`${newest.name} asked for changes. Approving accepts this version anyway.`);
  return out;
}

const TAGS: Record<ReviewState, { tone: StatusTone; word: string }> = {
  working: { tone: "neutral", word: "Handed in, still working" },
  none: { tone: "neutral", word: "No review requested" },
  ready: { tone: STATE_TAGS.ready_for_review.tone, word: STATE_TAGS.ready_for_review.label },
  in_review: { tone: STATE_TAGS.in_review.tone, word: STATE_TAGS.in_review.label },
  changes: { tone: "attention", word: "Changes requested" },
  approved: { tone: "done", word: "Approved" },
};
export const reviewTag = (state: ReviewState): { tone: StatusTone; word: string } => TAGS[state];

/** Characters a person does not see on a page and a model reads: zero width, direction, tags. The set the MCP adapter warns the assistant about (deploy/agent-mcp/relay-mcp.ts). */
export const HIDDEN_CHARACTERS = /[\u200B\u202A-\u202E\u2060-\u2064\u2066-\u2069\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
