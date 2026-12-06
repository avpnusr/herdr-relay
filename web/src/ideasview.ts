// Pure helpers of the Ideas UI (no DOM, no signals): grouping, provenance, the chip text and the draft counter.
import { IDEA_TEXT_MAX, normalizeIdeaText, type Idea, type IdeaBy } from "../../src/shared/ideas.ts";

export interface Groups { doing: Idea[]; planned: Idea[]; open: Idea[]; done: Idea[]; doneTotal: number }

/** Each group keeps the list order; `done` is what the server sent (the newest 30), `doneTotal` how many exist. */
export function groupIdeas(items: readonly Idea[], doneTotal: number): Groups {
  const by = (s: Idea["status"]): Idea[] => items.filter((i) => i.status === s);
  return { doing: by("doing"), planned: by("planned"), open: by("open"), done: by("done"), doneTotal };
}

/** `web` items were typed by the owner; `cli` items come from an agent through the command. */
export const provenance = (by: IdeaBy): "you" | "agent" => (by === "web" ? "you" : "agent");

/** The count part of the chip: `7`, `7 ▶2`; `undefined` (no push yet) and nothing open have none. */
export function chipCount(counts: { open: number; doing: number } | undefined): string | undefined {
  if (counts === undefined || counts.open === 0) return undefined;
  return `${counts.open}${counts.doing > 0 ? ` ▶${counts.doing}` : ""}`;
}

/** `Ideas`, `Ideas · 7`, `Ideas · 7 ▶2` (the chip draws the same text as three spans; a phone drops the dot). */
export function chipText(counts: { open: number; doing: number } | undefined): string {
  const c = chipCount(counts);
  return c === undefined ? "Ideas" : `Ideas · ${c}`;
}

/** The counter of a draft: the length of the NORMALISED text (what would be saved) and whether it can be saved (1..500). */
export function draftState(raw: string): { n: number; ok: boolean } {
  const s = normalizeIdeaText(raw, Number.MAX_SAFE_INTEGER);
  const n = s?.length ?? 0;
  return { n, ok: n >= 1 && n <= IDEA_TEXT_MAX };
}

/** An add is confirmed by a push that holds a NEW id (not present at send) whose text is the normalised draft: a foreign push (another writer, the 2 s poll, a re-sub) never confirms it. */
export function addConfirmed(before: ReadonlySet<string>, items: readonly Idea[], draft: string): boolean {
  const t = normalizeIdeaText(draft);
  return t !== undefined && items.some((i) => !before.has(i.id) && i.text === t);
}

/** An edit is confirmed by a push in which that item shows the saved text. */
export function editConfirmed(items: readonly Idea[], id: string, draft: string): boolean {
  const t = normalizeIdeaText(draft);
  return t !== undefined && items.some((i) => i.id === id && i.text === t);
}

/** What a send (add or edit) does next: `close` on the confirming push, `keep` (text stays, the error shows) on an error, `wait` otherwise (a foreign push changes nothing). */
export type Outcome = "close" | "keep" | "wait";
export const addOutcome = (before: ReadonlySet<string>, items: readonly Idea[], draft: string, st: { kind: string } | undefined): Outcome =>
  addConfirmed(before, items, draft) ? "close" : st?.kind === "error" ? "keep" : "wait";
export const editOutcome = (items: readonly Idea[], id: string, draft: string, st: { kind: string } | undefined): Outcome =>
  editConfirmed(items, id, draft) ? "close" : st?.kind === "error" ? "keep" : "wait";
