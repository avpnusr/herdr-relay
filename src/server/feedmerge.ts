// lc64 F3a: the pure merge of per-pane message files into the team feed. Confirmation
// needs the sender's own msg-out with the same id naming the receiver's pane; any
// ambiguity/conflict is unconfirmed; text on confirmed entries comes from the sender.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { PaneNode, SessionTree } from "../shared/protocol.ts";
import { FEED_ANSWER_MAX, FEED_MAX_ENTRIES, FEED_WINDOW_MS, isThreadEntry, validPaneModels, type FeedEntry, type PaneModel, type ThreadEntry, type ThreadPending } from "../shared/teamfeed.ts";
import { leadPaneOf, paneOfName } from "../shared/teamnames.ts";

export interface FeedFile { pane: string; fileKey: string; entries: ThreadEntry[]; marks?: Record<string, unknown> } // entries oldest first
export interface MergedFeed { entries: FeedEntry[]; leadPane?: string; models?: PaneModel[]; version: string }

type MsgIn = Extract<ThreadEntry, { k: "msg-in" }>;
type MsgOut = Extract<ThreadEntry, { k: "msg-out" }>;
type PreEntry = { entry: FeedEntry; baseId: string; pane: string };

const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const paneNodeOf = (tree: SessionTree | undefined, session: string, pane: string): PaneNode | undefined => {
  if (tree === undefined || tree === null || typeof tree !== "object" || tree.name !== session) return undefined;
  const panes = (tree as { panes?: unknown }).panes;
  if (panes === null || typeof panes !== "object" || Array.isArray(panes)) return undefined;
  if (!Object.hasOwn(panes, pane)) return undefined;
  const p = (panes as Record<string, unknown>)[pane];
  return p !== null && typeof p === "object" ? (p as PaneNode) : undefined;
};

// agent panes of this session's tree; the pending switch row only belongs to an agent pane
const agentPanesOf = (tree: SessionTree | undefined, session: string): string[] => {
  if (tree === undefined || tree === null || typeof tree !== "object" || tree.name !== session) return [];
  const panes = (tree as { panes?: unknown }).panes;
  if (panes === null || typeof panes !== "object" || Array.isArray(panes)) return [];
  const out: string[] = [];
  for (const pane of Object.keys(panes as Record<string, unknown>)) {
    const p = (panes as Record<string, unknown>)[pane];
    if (p !== null && typeof p === "object" && (p as PaneNode).agent !== undefined) out.push(pane);
  }
  return out;
};

// build the FeedEntry literal key by key; optional keys are only added when set
const makeFeed = (p: {
  id: string; at: number; from: string; text: string; state: "confirmed" | "unconfirmed" | "sent";
  to?: string; fromPane?: string; toPane?: string; truncated?: true;
}): FeedEntry => {
  const e: FeedEntry = { id: p.id, at: p.at, from: p.from, text: p.text, state: p.state };
  if (p.to !== undefined) e.to = p.to;
  if (p.fromPane !== undefined) e.fromPane = p.fromPane;
  if (p.toPane !== undefined) e.toPane = p.toPane;
  if (p.truncated === true) e.truncated = true;
  return e;
};

/** stable feed version over the sorted input files, the lead pane, the models and the entries actually sent */
export function feedVersion(
  files: FeedFile[], tree: SessionTree | undefined, session: string, leadPane: string | undefined, kept: FeedEntry[],
  models: PaneModel[] = [],
): string {
  const versionLines: string[] = [];
  const orderedInput = files.slice().sort((a, b) => strCmp(a.pane, b.pane) || strCmp(a.fileKey, b.fileKey));
  for (const f of orderedInput) {
    const node = paneNodeOf(tree, session, f.pane);
    const an = node !== undefined && typeof node.agentName === "string" ? node.agentName : "";
    versionLines.push(`${f.pane}|${f.fileKey}|${an}`);
  }
  versionLines.push(`lead|${leadPane ?? ""}`);
  for (const m of models) versionLines.push(`model|${JSON.stringify(m)}`);
  for (const e of kept) versionLines.push(JSON.stringify(e));
  return createHash("sha256").update(versionLines.join("\n")).digest("hex").slice(0, 32);
}

export function mergeFeed(files: FeedFile[], tree: SessionTree | undefined, session: string, now: number, pending?: (pane: string) => ThreadPending | undefined): MergedFeed {
  // 1. a fileKey claimed by 2+ different panes: ALL those files contribute nothing
  const panesByKey = new Map<string, Set<string>>();
  for (const f of files) {
    let set = panesByKey.get(f.fileKey);
    if (set === undefined) panesByKey.set(f.fileKey, set = new Set());
    set.add(f.pane);
  }
  const claimedTwice = new Set<string>();
  for (const [k, panes] of panesByKey) if (panes.size >= 2) claimedTwice.add(k);
  const active = files
    .filter((f) => !claimedTwice.has(f.fileKey))
    .slice()
    .sort((a, b) => strCmp(a.pane, b.pane) || strCmp(a.fileKey, b.fileKey));

  // 2-3. keep the FIRST msg-in / msg-out per id per PANE across all its files; index receivers and sender outs
  type Rec = { pane: string; ins: MsgIn[]; outs: MsgOut[] };
  const recs: Rec[] = [];
  const recvById = new Map<string, Array<{ pane: string; e: MsgIn }>>();
  const outByPane = new Map<string, Map<string, MsgOut>>();
  const seenIns = new Map<string, Set<string>>();
  const seenOuts = new Map<string, Set<string>>();
  for (const f of active) {
    const rec: Rec = { pane: f.pane, ins: [], outs: [] };
    let seenIn = seenIns.get(f.pane);
    if (seenIn === undefined) seenIns.set(f.pane, seenIn = new Set());
    let seenOut = seenOuts.get(f.pane);
    if (seenOut === undefined) seenOuts.set(f.pane, seenOut = new Set());
    for (const raw of f.entries) {
      if (!isThreadEntry(raw)) continue;
      if (raw.k === "msg-in") {
        if (seenIn.has(raw.id)) continue;
        seenIn.add(raw.id);
        rec.ins.push(raw);
      } else if (raw.k === "msg-out") {
        if (seenOut.has(raw.id)) continue;
        seenOut.add(raw.id);
        rec.outs.push(raw);
      }
    }
    recs.push(rec);
    for (const e of rec.ins) {
      let list = recvById.get(e.id);
      if (list === undefined) recvById.set(e.id, list = []);
      list.push({ pane: f.pane, e });
    }
    let outs = outByPane.get(f.pane);
    if (outs === undefined) outByPane.set(f.pane, outs = new Map());
    for (const o of rec.outs) if (!outs.has(o.id)) outs.set(o.id, o);
  }

  // 4-5. confirmation rule, unconfirmed receivers, then sent-only markers
  const confirmed: PreEntry[] = [];
  const sent: PreEntry[] = [];
  const unconfirmed: PreEntry[] = [];
  const consumed = new Set<MsgOut>();

  for (const [id, recv] of recvById) {
    const panes = new Set(recv.map((r) => r.pane));
    if (panes.size >= 2 || recv.length !== 1) {
      // conflict (2+ different panes) / duplicate receivers: one unconfirmed per receiving entry, no confirmation attempted
      for (const { pane: R, e } of recv) {
        unconfirmed.push({
          baseId: id,
          pane: R,
          entry: makeFeed({
            id, at: e.at, from: e.from, toPane: R,
            text: e.text, state: "unconfirmed", truncated: e.truncated,
          }),
        });
      }
      continue;
    }
    const { pane: R, e } = recv[0]!;
    const Sname = e.from;
    const sp = paneOfName(tree, session, Sname);
    const o = sp !== undefined ? outByPane.get(sp)?.get(id) : undefined;
    if (o !== undefined && paneOfName(tree, session, o.to) === R) {
      consumed.add(o);
      confirmed.push({
        baseId: id,
        pane: R,
        entry: makeFeed({
          id, at: o.at, from: Sname, to: o.to, fromPane: sp, toPane: R,
          text: o.text, state: "confirmed", truncated: o.truncated,
        }),
      });
    } else {
      unconfirmed.push({
        baseId: id,
        pane: R,
        entry: makeFeed({
          id, at: e.at, from: Sname, toPane: R,
          text: e.text, state: "unconfirmed", truncated: e.truncated,
        }),
      });
    }
  }

  for (const rec of recs) {
    for (const o of rec.outs) {
      if (consumed.has(o)) continue;
      const node = paneNodeOf(tree, session, rec.pane);
      if (node === undefined) continue; // the file's pane is not in the tree -> skipped
      const role = typeof node.agentName === "string" && node.agentName !== "" ? node.agentName : "lead";
      const from = `${session}.${role}`;
      const toPane = paneOfName(tree, session, o.to);
      sent.push({
        baseId: o.id,
        pane: rec.pane,
        entry: makeFeed({
          id: o.id, at: o.at, from, to: o.to, fromPane: rec.pane, toPane,
          text: o.text, state: "sent", truncated: o.truncated,
        }),
      });
    }
  }
  // 6. unique ids in build order confirmed, sent, unconfirmed
  const usedIds = new Set<string>();
  const merged: FeedEntry[] = [];
  const addAll = (list: PreEntry[]): void => {
    for (const p of list) {
      let id = p.baseId;
      if (usedIds.has(id)) {
        id = `${p.baseId}#${p.pane}`;
        if (usedIds.has(id)) continue; // colliding twice -> dropped
      }
      usedIds.add(id);
      p.entry.id = id;
      merged.push(p.entry);
    }
  };
  addAll(confirmed);
  addAll(sent);
  addAll(unconfirmed);

  // 7. window, ascending sort (ties by id), newest cap, then byte cap (drop oldest)
  const minAt = now - FEED_WINDOW_MS;
  const maxAt = now + 300_000;
  let kept = merged.filter((e) => e.at >= minAt && e.at <= maxAt);
  kept.sort((a, b) => (a.at !== b.at ? (a.at < b.at ? -1 : 1) : strCmp(a.id, b.id)));
  if (kept.length > FEED_MAX_ENTRIES) kept = kept.slice(kept.length - FEED_MAX_ENTRIES);
  const weight = (e: FeedEntry): number => Buffer.byteLength(JSON.stringify(e)) + 100;
  let total = 0;
  for (const e of kept) total += weight(e);
  while (kept.length > 0 && total > FEED_ANSWER_MAX) {
    const dropped = kept.shift()!;
    total -= weight(dropped);
  }

  // 8-9. lead pane and stable version (input files sorted by pane; entries in output order)
  const leadPane = leadPaneOf(tree, session);
  // [lc90-t15] an agent pane without an active file still shows its pending switch (no used marker)
  const activePanes = new Set(active.map((f) => f.pane));
  const missingPending = agentPanesOf(tree, session)
    .filter((pane) => !activePanes.has(pane))
    .sort(strCmp)
    .flatMap((pane) => {
      const p = pending?.(pane);
      return p !== undefined ? [{ pane, pending: p }] : [];
    });
  const models = validPaneModels([
    ...active
      .filter((f) => paneNodeOf(tree, session, f.pane) !== undefined)
      .map((f) => ({ pane: f.pane, used: f.marks?.used, home: f.marks?.home, pending: pending?.(f.pane) ?? f.marks?.pending })),
    ...missingPending,
  ].sort((a, b) => strCmp(a.pane, b.pane)));
  const version = feedVersion(files, tree, session, leadPane, kept, models);
  return { entries: kept, ...(leadPane !== undefined ? { leadPane } : {}), ...(models.length > 0 ? { models } : {}), version };
}
