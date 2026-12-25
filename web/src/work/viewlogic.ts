// The rules of the deliverable viewer [lc98-f1a]: pure.
import type { IconName } from "../room/icons.ts";
import { STATE_TAGS } from "./missionlogic.ts";
import type { StatusTone } from "./parts.tsx";
import type { DeliverableView, FileType, FileView, ReviewState } from "./types.ts";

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

const TAGS: Record<ReviewState, { tone: StatusTone; word: string }> = {
  working: { tone: "neutral", word: "Handed in, still working" },
  none: { tone: "neutral", word: "No review requested" },
  ready: { tone: STATE_TAGS.ready_for_review.tone, word: STATE_TAGS.ready_for_review.label },
  in_review: { tone: STATE_TAGS.in_review.tone, word: STATE_TAGS.in_review.label },
  changes: { tone: "attention", word: "Changes requested" },
  approved: { tone: "done", word: "Approved" },
};
export const reviewTag = (state: ReviewState): { tone: StatusTone; word: string } => TAGS[state];
