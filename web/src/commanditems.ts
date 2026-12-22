// The command menu's items [lc67 C2-T2]: plain data built from what the sidebar, the top bar and the room already compute (same labels, same hrefs).
// Every label is herdr or agent text: sanitized here once, rendered by the UI as a text node. An agent item is NEVER an href (it carries the data for `goToAgent`).
import type { SessionSummary } from "../../src/shared/protocol.ts";
import type { Idea } from "../../src/shared/ideas.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { IconName } from "./room/icons.ts";
import type { Card } from "./room/roomview.ts";
import { ideasHref, usageHref } from "./route.ts";
import { TABS } from "./settingstabs.ts";
import { roleLabel } from "./room/rolelabel.ts";
import { teamRows } from "./sidebarteam.ts";
import { terminalsEntry, workspaceEntries } from "./sidebarview.ts";
import { switchItems } from "./topbarview.ts";

export const GROUPS = ["Actions", "Pages", "Sessions", "Agents", "Settings", "Ideas"] as const;
export type CommandGroup = (typeof GROUPS)[number];
export type CommandRun = { href: string } | { call: "newSession" | "settings" | "signout" } | { call: "panel"; arg: string } | { call: "agent"; session: string; pane: string };
export interface CommandItem { id: string; group: CommandGroup; label: string; hint?: string; keywords?: string; icon: IconName; run: CommandRun }

export const LABEL_MAX = 80;
export const CARD_CAP = 200; // inputs per group before ranking: a session with thousands of ideas must not make every keystroke slow

export interface CommandInput {
  sessions: readonly SessionSummary[];
  order: readonly string[];
  /** As `workspaceEntries` takes it; `nav.session` is the selected session (agents and ideas belong to it). */
  nav: Parameters<typeof workspaceEntries>[0];
  cards: readonly Card[];
  ideas: readonly Idea[];
  now: number;
}

/** A label from herdr text: control characters, bidi overrides and zero-width marks gone, any run of white space one space, cut at 80; `fallback` when nothing is left. */
export function cleanLabel(s: unknown, fallback: string): string {
  const flat = (typeof s === "string" ? s : "").slice(0, 1000).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ");
  const text = sanitizeLabel(sanitizeLabel(flat, 1000).replace(/\s+/g, " ").trim(), LABEL_MAX).trim();
  return text === "" ? fallback : text;
}
const hintOf = (s: string): { hint?: string } => { const h = cleanLabel(s, ""); return h === "" ? {} : { hint: h }; };

const actions = (): CommandItem[] => [
  { id: "act:new", group: "Actions", label: "New session", icon: "plus", run: { call: "newSession" } },
  { id: "act:settings", group: "Actions", label: "Settings", icon: "settings", run: { call: "settings" } },
  { id: "act:usage", group: "Actions", label: "Usage & budget", icon: "usage", keywords: "quota limits spend", run: { href: usageHref() } },
  { id: "act:diagnostics", group: "Actions", label: "Diagnostics", icon: "diagnostics", run: { call: "panel", arg: "diagnostics" } },
  { id: "act:signout", group: "Actions", label: "Sign out", icon: "logout", keywords: "log out logout", run: { call: "signout" } },
];

export function buildItems(i: CommandInput): CommandItem[] {
  const session = i.nav.session;
  const term = terminalsEntry(i.nav);
  const pages: CommandItem[] = [
    ...workspaceEntries(i.nav).map((e): CommandItem => ({ id: `page:${e.testid}`, group: "Pages", label: e.label, icon: e.icon, ...(e.testid === "timeline-open" ? { keywords: "timeline work history" } : {}), run: { href: e.href } })),
    ...(term === undefined ? [] : [{ id: `page:${term.testid}`, group: "Pages", label: term.label, icon: "terminal", run: { href: term.href } } satisfies CommandItem]),
  ];
  const sessions = switchItems(i.sessions.slice(0, CARD_CAP), i.order, session).map((s): CommandItem => ({
    id: `ses:${s.name}`, group: "Sessions", label: cleanLabel(s.label, "Session"), icon: "session", run: { href: s.href },
    ...(s.current ? { hint: "current" } : s.dot === "disconnected" ? { hint: "disconnected" } : {}),
  }));
  const agents = session === undefined ? [] : teamRows(i.cards.slice(0, CARD_CAP), i.now).map((r): CommandItem => ({
    id: `agent:${r.paneId}`, group: "Agents", label: cleanLabel(r.label, "Agent"), icon: "team", keywords: cleanLabel(r.role, ""),
    ...hintOf(`${roleLabel(r.role)} · ${r.status}`), run: { call: "agent", session, pane: r.paneId },
  }));
  const settings = TABS.map((t): CommandItem => ({ id: `set:${t.sections[0]}`, group: "Settings", label: `${t.title} settings`, icon: "settings", run: { call: "panel", arg: t.sections[0]! } }));
  const ideas = session === undefined ? [] : i.ideas.slice(0, CARD_CAP).map((d): CommandItem => ({
    id: `idea:${d.id}`, group: "Ideas", label: cleanLabel(d.text, "Idea"), icon: "ideas", run: { href: ideasHref(session) }, ...hintOf(d.status),
  }));
  return [...actions(), ...pages, ...sessions, ...agents, ...settings, ...ideas];
}
