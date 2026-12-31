// Pure rules of the settings tabs [lc46 U4]: which tab holds which row, and which tab a section request opens.
export type TabId = "look" | "alerts" | "quota" | "replies" | "models" | "integrations" | "diagnostics";

export const TABS: readonly { id: TabId; title: string; sections: readonly string[] }[] = [
  { id: "look", title: "Appearance", sections: ["you", "appearance", "text", "background", "conversation"] },
  { id: "alerts", title: "Alerts", sections: ["notifications"] },
  { id: "quota", title: "Quota", sections: ["usage"] },
  { id: "replies", title: "Replies", sections: ["quickreplies"] },
  { id: "models", title: "Providers & models", sections: ["providers"] },
  { id: "integrations", title: "Integrations", sections: ["integrations"] },
  { id: "diagnostics", title: "System health", sections: ["diagnostics"] },
];

/** Rows that live in another tab than their section: the two quota settings sit next to the readouts. */
const ROW_TAB: Readonly<Record<string, TabId>> = { "notifications/usage-alert": "quota", "notifications/quota-guard": "quota" };

export function rowTab(section: string, row: string): TabId | undefined {
  return Object.hasOwn(ROW_TAB, `${section}/${row}`) ? ROW_TAB[`${section}/${row}`] : TABS.find((t) => t.sections.includes(section))?.id;
}

/** The tab a section request ("usage" from a meter, "notifications" from the alert chip) opens; anything unknown is the first tab. */
export function tabFor(request: string | undefined): TabId {
  if (request === "quota") return "quota";
  return request === undefined ? "look" : TABS.find((t) => t.sections.includes(request))?.id ?? "look";
}

/** The sections of one tab with only the rows that belong to it; rows from another section (see ROW_TAB) are appended to the tab's last section. */
export function layoutTab<R extends { id: string }, S extends { id: string; rows: R[] }>(tab: TabId, sections: readonly S[]): S[] {
  const own = TABS.find((t) => t.id === tab)!.sections.flatMap((id) => sections.filter((s) => s.id === id));
  const mine = (s: S) => s.rows.filter((r) => rowTab(s.id, r.id) === tab);
  const foreign = sections.filter((s) => !own.includes(s)).flatMap(mine);
  return own.map((s, i) => ({ ...s, rows: [...mine(s), ...(i === own.length - 1 ? foreign : [])] }));
}

/** The tab a key moves to (arrows wrap; Home/End jump), or undefined for any other key. */
export function nextTab(current: TabId, key: string): TabId | undefined {
  const i = TABS.findIndex((t) => t.id === current);
  const n = TABS.length;
  const j = key === "ArrowRight" ? (i + 1) % n : key === "ArrowLeft" ? (i - 1 + n) % n : key === "Home" ? 0 : key === "End" ? n - 1 : undefined;
  return j === undefined ? undefined : TABS[j]!.id;
}
