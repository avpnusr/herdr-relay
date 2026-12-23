// lc74: pure scroll/reading-position helpers for the room timeline (no DOM, no imports).
export interface Anchor { key: string; offset: number; scrollTop: number }

/** One stable key per item: `${kind}:${at}:${n}`, n counted among items with the same kind AND at. */
export function rowKeys(items: readonly { kind: string; at: number }[]): string[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    const base = `${it.kind}:${it.at}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}:${n}`;
  });
}

/** Items after lastSeen (by rowKeys), not counting kind "tools"; lastSeen undefined -> 0, unknown -> all non-tools. */
export function newCount(items: readonly { kind: string; at: number }[], lastSeen: string | undefined): number {
  if (lastSeen === undefined) return 0;
  const idx = rowKeys(items).indexOf(lastSeen);
  const after = idx === -1 ? items : items.slice(idx + 1);
  let n = 0;
  for (const it of after) if (it.kind !== "tools") n++;
  return n;
}

/** The scrollTop to restore: stuck at the bottom, else the anchored row's new top (or the old scrollTop when the row is gone). */
export function restoreTop(a: {
  stuck: boolean;
  anchor: Anchor | undefined;
  rowTop: (key: string) => number | undefined;
  scrollHeight: number;
  clientHeight: number;
}): number | undefined {
  if (a.stuck) return Math.max(0, a.scrollHeight - a.clientHeight);
  if (a.anchor === undefined) return undefined;
  const top = a.rowTop(a.anchor.key);
  return top === undefined ? a.anchor.scrollTop : top - a.anchor.offset;
}

/** A bookmark whose row is not in the loaded messages shows the newest [lc89]: say so, and offer only what can be done. */
export function lostMarkText(mark: string | undefined, keys: readonly string[], canLoad: boolean): string | undefined {
  if (mark === undefined || keys.includes(mark)) return undefined;
  return `The bookmarked message is not loaded.${canLoad ? " Load earlier messages to find it." : ""}`;
}
