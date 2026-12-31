// The rules of the New assignment form [lc98-f1a]: pure. The dialog holds an AssignForm and asks these.
import type { WorkResultMsg } from "../../../src/shared/workproto.ts";
import type { QueueReason, WorkStateName } from "../../../src/shared/workstate.ts";
import { REASON_TEXT, STATE_TAGS } from "./missionlogic.ts";
import { safeTitle, type AssignmentDraft, type AssignmentInitial, type LeadChoice, type MemberChoice, type MissionChoice, type Priority, type Start } from "./types.ts";

export const TEXT_TOTAL_MAX = 64_000; // design 6.1: the server's cap over all free text (WORK_TEXT_MAX)
export const MISSION_NAME_MAX = 80; // WORK_TITLE_MAX

export interface AssignForm {
  text: string;
  /** undefined = not edited: the title follows the first line. */
  title: string | undefined;
  expect: string;
  method: "lead" | "team";
  picked: string[];
  parts: Record<string, string>;
  pri: Priority;
  start: Start;
  /** "" = none, "new" = `missionName`, else a mission id. */
  mission: string;
  missionName: string;
  extra: string;
  approval: boolean;
  review: boolean;
  reviewer: string;
  idea?: string;
  /** "Assign again": the cancelled assignment this one takes the place of. */
  replaces?: string;
}

export function initialForm(initial: AssignmentInitial, members: readonly MemberChoice[]): AssignForm {
  const preselected = initial.members ?? [];
  return {
    text: initial.text ?? "", title: initial.title, expect: initial.expect ?? "",
    method: preselected.length > 0 ? "team" : "lead",
    // an empty list means "not read yet": the preselection stays, problemOf and draftOf only use those that exist
    picked: members.length === 0 ? preselected : preselected.filter((k) => members.some((m) => m.key === k && m.disabled === undefined)),
    parts: {}, pri: "normal", start: "now", mission: initial.mission ?? "", missionName: "", extra: initial.extra ?? "", approval: true, review: false, reviewer: "",
    ...(initial.idea !== undefined ? { idea: initial.idea } : {}),
    ...(initial.replaces !== undefined ? { replaces: initial.replaces } : {}),
  };
}

export function titleOf(f: AssignForm): string {
  const own = safeTitle(f.title ?? "");
  if (own !== "") return own;
  // [w613e382e-f1] a loaded Markdown file: "# Title" is the title, a "---" line is not one
  const line = (f.text.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "").replace(/^\s*#{1,6}\s+/, "");
  const whole = [...safeTitle(line, Infinity)];
  const cut = whole.slice(0, 81).join("").lastIndexOf(" ");
  return whole.length <= 80 || cut <= 0 ? safeTitle(line) : safeTitle(line).slice(0, cut).trim(); // a suggestion ends on a whole word
}

/** The one short line of a teammate pill; undefined: free, nothing to say. The full sentence stays on the pill for those who ask. */
export function shortAvailability(m: MemberChoice): string | undefined {
  if (m.disabled !== undefined) return m.disabled;
  return m.availability === "Free" ? undefined : /^(Busy|Offline)\b/.exec(m.availability)?.[1] ?? m.availability;
}

/** The picked teammates that still exist, in team order. */
const pickedOf = (f: AssignForm, members: readonly MemberChoice[]): MemberChoice[] => members.filter((m) => f.picked.includes(m.key));

export function reviewersOf(f: AssignForm, members: readonly MemberChoice[], lead: LeadChoice): { key: string; name: string }[] {
  const assigned = f.method === "lead" ? ["lead"] : f.picked;
  return [{ key: "lead", name: lead.name }, ...members.filter((m) => m.disabled === undefined)]
    .filter((m) => !assigned.includes(m.key))
    .map(({ key, name }) => ({ key, name }));
}

/** The chosen reviewer while still possible, else the `reviewer` role, else the lead, else the first one (G11). */
export function reviewerOf(f: AssignForm, members: readonly MemberChoice[], lead: LeadChoice): string {
  const keys = reviewersOf(f, members, lead).map((r) => r.key);
  return [f.reviewer, "reviewer", "lead"].find((k) => keys.includes(k)) ?? keys[0] ?? "";
}

const lengthOf = (texts: readonly string[]): number => texts.reduce((n, s) => n + s.trim().length, 0);

/** What counts against `TEXT_TOTAL_MAX`. */
function totalOf(f: AssignForm, members: readonly MemberChoice[]): number {
  const parts = f.method === "team" ? pickedOf(f, members).map((m) => f.parts[m.key] ?? "") : [];
  return lengthOf([f.text, f.expect, f.extra, ...parts]);
}

const overText = (total: number): string | undefined => (total > TEXT_TOTAL_MAX ? `Too long: ${total} of ${TEXT_TOTAL_MAX} characters.` : undefined);
/** Why these free texts together are too long, or undefined. */
export const tooLong = (texts: readonly string[]): string | undefined => overText(lengthOf(texts));

// [w613e382e-f1] a text file for the description. A character takes at most three bytes; a BOM three more.
export const FILE_BYTES_MAX = TEXT_TOTAL_MAX * 3 + 3;
/** Asked with the file's size, before a byte of it is read. */
export const tooBigFile = (size: number): string | undefined =>
  size > FILE_BYTES_MAX ? `The file is too large: ${size} bytes. An assignment takes at most ${TEXT_TOTAL_MAX} characters.` : undefined;

/** The description with the file in it (after what is already typed), or why it cannot go in. */
export function withFile(f: AssignForm, members: readonly MemberChoice[], bytes: Uint8Array): { text: string } | { error: string } {
  let file: string;
  try { file = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n"); } catch { return { error: "The file is not UTF-8 text." }; } // the decoder drops a BOM
  // what the server refuses (workproto.ts, wireBody)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(file)) return { error: "The file has control characters, so it is not plain text." };
  // [w613e382e-f2] what the field cannot show but the agent would read. Joiners and direction marks (U+200C-U+200F) stay: emoji and RTL text need them.
  if (/[\u200b\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u.test(file)) return { error: "The file has hidden characters." };
  if (file.trim() === "") return { error: "The file is empty." };
  const text = f.text.trim() === "" ? file : `${f.text.replace(/\n{0,2}$/, "")}\n\n${file}`;
  const total = totalOf({ ...f, text }, members);
  return total > TEXT_TOTAL_MAX ? { error: `Too long with this file: ${total} of ${TEXT_TOTAL_MAX} characters.` } : { text };
}

/** The one thing that keeps the draft from being sent, or undefined. */
export function problemOf(f: AssignForm, members: readonly MemberChoice[], missions: readonly MissionChoice[]): string | undefined {
  if (f.text.trim() === "") return "Describe what the team should accomplish.";
  if (titleOf(f) === "") return "Add a title: letters or digits.";
  if (f.method === "team") {
    const picked = pickedOf(f, members);
    if (picked.length === 0) return "Choose at least one teammate.";
    const off = picked.find((m) => m.disabled !== undefined);
    if (off !== undefined) return `${off.name} cannot be assigned: ${off.disabled}. Unselect them.`;
  }
  if (f.mission === "new" && f.missionName.trim() === "") return "Name the new mission.";
  if (f.mission !== "" && f.mission !== "new" && !missions.some((m) => m.id === f.mission)) return "The chosen mission is no longer there.";
  if (f.review && f.method === "lead" && !members.some((m) => m.disabled === undefined)) return "There is nobody to be the reviewer.";
  return overText(totalOf(f, members));
}

export function draftOf(f: AssignForm, members: readonly MemberChoice[], lead: LeadChoice): AssignmentDraft {
  const expect = f.expect.trim(), extra = f.extra.trim();
  const reviewer = f.review ? reviewerOf(f, members, lead) : "";
  return {
    title: titleOf(f), text: f.text.trim(),
    ...(expect !== "" ? { expect } : {}),
    ...(extra !== "" ? { extra } : {}),
    to: f.method === "lead" ? "lead" : pickedOf(f, members).map(({ key }) => {
      const part = (f.parts[key] ?? "").trim();
      return part === "" ? { key } : { key, part };
    }),
    pri: f.pri, start: f.start,
    ...(f.mission === "new" ? { newMission: f.missionName.trim() } : f.mission !== "" ? { mission: f.mission } : {}),
    ...(f.idea !== undefined ? { idea: f.idea } : {}),
    ...(f.replaces !== undefined ? { replaces: f.replaces } : {}),
    approval: f.approval,
    ...(reviewer !== "" ? { review: reviewer } : {}),
  };
}

/** Design 2.4: "Immediately" into a running turn of the lead is only done when the owner says so. */
export const needsSteer = (f: AssignForm, lead: LeadChoice): boolean => f.method === "lead" && f.start === "now" && lead.working;

/** The two answers to "send it into the running turn?": the same draft, with `steerLead` or without (then the queue delivers it after the turn). */
export const steerDraft = (f: AssignForm, members: readonly MemberChoice[], lead: LeadChoice, steer: boolean): AssignmentDraft => ({ ...draftOf(f, members, lead), ...(steer ? { steerLead: true as const } : {}) });

/** What an ok `assign.create` recorded [lc114-b2]; `name` and `id` are those of the first recipient. */
export interface Receipt { session: string; id: string; name: string; count: number }

export function receiptOf(session: string, perMember: WorkResultMsg["perMember"], members: readonly MemberChoice[], lead: LeadChoice): Receipt | undefined {
  const first = perMember?.[0];
  if (first?.id === undefined || !perMember!.every((p) => p.ok)) return undefined;
  const name = first.key === "lead" ? lead.name : members.find((m) => m.key === first.key)?.name ?? first.key;
  return { session, id: first.id, name, count: perMember!.length };
}

export const recordedText = (r: Receipt): string => `Recorded for ${r.count > 1 ? `${r.count} teammates` : r.name}`;

/** The recorded state of that one assignment in words; undefined: no answer yet, so no line. */
export function receiptLine(a: { state: WorkStateName; reason?: QueueReason } | undefined, name: string): string | undefined {
  if (a === undefined) return undefined;
  if (a.state === "queued") return a.reason === undefined ? "In the queue" : `Waiting: ${REASON_TEXT[a.reason]}`;
  if (a.state === "delivered") return `Delivered to ${name}`;
  if (a.state === "working") return `${name.charAt(0).toUpperCase()}${name.slice(1)} is working on it`;
  return STATE_TAGS[a.state].label;
}

export function receivesLine(f: AssignForm, members: readonly MemberChoice[], lead: LeadChoice): string {
  if (f.method === "lead") return `${lead.name.charAt(0).toUpperCase()}${lead.name.slice(1)} receives it and decides who does what.`; // "the lead" before the team is read
  const names = pickedOf(f, members).map((m) => m.name);
  if (names.length === 0) return "Nobody is selected yet.";
  if (names.length === 1) return `${names[0]} receives it.`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} each receive an assignment.`;
}

/** Whether closing would lose something the person typed or chose. */
export const isDirty = (f: AssignForm, initial: AssignmentInitial, members: readonly MemberChoice[]): boolean => JSON.stringify(f) !== JSON.stringify(initialForm(initial, members));
