// Reading preferences of the conversations [lc85 D3, D7]: this device only. The reading mode, the drawer tab a card opens, and the newest message this device has seen per agent.
// [lc89] Also how much the robots move and whether long messages start expanded.
// Written only on a choice (or on reading); blocked or full storage keeps the value for this page.
import { nowMs } from "../clock.ts";
import { browserStore } from "../sidebarwidth.ts";
import { signal, type Signal } from "../store.ts";
import type { DrawerTab } from "./DrawerHeader.tsx";

export const READ_MODES = ["clean", "detailed", "technical"] as const;
export type ReadMode = (typeof READ_MODES)[number];
export const READ_MODE_LABELS: Record<ReadMode, string> = { clean: "Clean", detailed: "Detailed", technical: "Technical" };
export const DRAWER_TABS = ["conversation", "overview", "activity"] as const;
export const DRAWER_TAB_LABELS: Record<DrawerTab, string> = { conversation: "Conversation", overview: "Overview", activity: "Activity" };
export const READ_MODE_KEY = "hw.readmode";
export const DRAWER_TAB_KEY = "hw.drawertab";

const read = (key: string): string | null => { try { return browserStore().getItem(key); } catch { return null; } };
const write = (key: string, value: string): void => { try { browserStore().setItem(key, value); } catch { /* blocked or full */ } };

export const parseReadMode = (raw: string | null | undefined): ReadMode => ((READ_MODES as readonly unknown[]).includes(raw) ? (raw as ReadMode) : "clean");
export const parseDrawerTab = (raw: string | null | undefined): DrawerTab => ((DRAWER_TABS as readonly unknown[]).includes(raw) ? (raw as DrawerTab) : "conversation");

export const readMode: Signal<ReadMode> = signal(parseReadMode(read(READ_MODE_KEY)));
export const drawerTabPref: Signal<DrawerTab> = signal(parseDrawerTab(read(DRAWER_TAB_KEY)));

export function setReadMode(id: ReadMode): void {
  if (!(READ_MODES as readonly unknown[]).includes(id)) return;
  readMode.set(id);
  write(READ_MODE_KEY, id);
}

export function setDrawerTabPref(id: DrawerTab): void {
  if (!(DRAWER_TABS as readonly unknown[]).includes(id)) return;
  drawerTabPref.set(id);
  write(DRAWER_TAB_KEY, id);
}

export const ANIM_LEVELS = ["off", "calm", "full"] as const;
export type AnimLevel = (typeof ANIM_LEVELS)[number];
export const ANIM_LABELS: Record<AnimLevel, string> = { off: "Off", calm: "Calm", full: "Full" };
export const LONG_MESSAGES = ["folded", "open"] as const;
export type LongMessages = (typeof LONG_MESSAGES)[number];
export const LONG_MESSAGES_LABELS: Record<LongMessages, string> = { folded: "Folded", open: "Expanded" };
const ANIM_KEY = "hw.anim";
const LONG_KEY = "hw.longmessages";

export const parseAnim = (raw: string | null | undefined): AnimLevel => ((ANIM_LEVELS as readonly unknown[]).includes(raw) ? (raw as AnimLevel) : "full");
export const parseLongMessages = (raw: string | null | undefined): LongMessages => (raw === "open" ? "open" : "folded");

export const animLevel: Signal<AnimLevel> = signal(parseAnim(read(ANIM_KEY)));
export const longMessages: Signal<LongMessages> = signal(parseLongMessages(read(LONG_KEY)));
export const messagesExpanded = (): boolean => longMessages.get() === "open";

// `data-anim` on the root: base.css stops motion by it
const applyAnim = (id: AnimLevel): void => { if (typeof document !== "undefined" && document.documentElement?.dataset !== undefined) document.documentElement.dataset.anim = id; };
applyAnim(animLevel.get());

export function setAnimLevel(id: AnimLevel): void {
  if (!(ANIM_LEVELS as readonly unknown[]).includes(id)) return;
  animLevel.set(id);
  applyAnim(id);
  write(ANIM_KEY, id);
}

export function setLongMessages(id: LongMessages): void {
  if (!(LONG_MESSAGES as readonly unknown[]).includes(id)) return;
  longMessages.set(id);
  write(LONG_KEY, id);
}

/** A roster card passes "conversation" for a plain click: that one gives way to the preference. A named block or a targeted open keeps its tab. */
export const cardOpenTab = (tab: DrawerTab | undefined, latest?: boolean): DrawerTab | undefined => (tab === "conversation" && !latest ? undefined : tab);

/** A tool group's one line. Clean only counts: tool entries carry no error flag, so it claims nothing about them. */
export const toolLine = (mode: ReadMode, t: { count: number; summary: string }): string => `${t.count} tool ${t.count === 1 ? "call" : "calls"}${mode === "clean" ? "" : `: ${t.summary}`}`;

const SEEN_MAX = 100; // agents per session
const held = new Map<string, Map<string, number>>(); // by storage key: `kind` keeps the drawer's marks ("seen") apart from the Conversations page's

function seenOf(key: string): Map<string, number> {
  let m = held.get(key);
  if (m !== undefined) return m;
  m = new Map();
  try {
    const raw: unknown = JSON.parse(read(key) ?? "{}");
    if (typeof raw === "object" && raw !== null) for (const [pane, at] of Object.entries(raw).slice(-SEEN_MAX)) if (Number.isFinite(at) && (at as number) <= nowMs()) m.set(pane, at as number);
  } catch { /* broken: nothing seen */ }
  held.set(key, m);
  return m;
}

export const seenAt = (session: string, pane: string, kind = "seen"): number | undefined => seenOf(`hw.${kind}.${session}`).get(pane);

export function markSeen(session: string, pane: string, at: number, kind = "seen"): void {
  const key = `hw.${kind}.${session}`;
  const m = seenOf(key);
  const when = Math.min(at, nowMs()); // a message dated in the future would hide every later one
  if (!Number.isFinite(at) || when <= (m.get(pane) ?? -Infinity)) return;
  m.delete(pane);
  m.set(pane, when); // the newest write is last: the cap drops the longest unread
  if (m.size > SEEN_MAX) m.delete(m.keys().next().value!);
  write(key, JSON.stringify(Object.fromEntries(m)));
}
