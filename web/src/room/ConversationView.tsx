// The team conversation of one agent [lc64 F5b; lc74 T5]: the drawer's Conversation tab and the phone chat's body. It never scrolls itself [lc74]: the surrounding body does. `useThreadHold` is the ONE hold site of the thread poll.
// Everything in it is the agent's private output: text nodes with dir="auto", never markup. A message whose sender the relay could not confirm is tagged "unconfirmed" and has no persona.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { Markdown } from "../Markdown.tsx";
import { owner, ownerName } from "../owner.ts";
import { OwnerAvatar } from "../OwnerAvatar.tsx";
import { echoesFor, echoVersion } from "../sentecho.ts";
import { THREAD_HELD_MAX } from "../threadmerge.ts";
import { holdThread, loadOlder, threadOf, threads } from "../threadstore.ts";
import { useSignal } from "../useSignal.ts";
import { Icon } from "./Icon.tsx";
import { marksVersion, readMarks, toggleMark } from "./bookmarks.ts";
import { markSeen, readMode, toolLine, type ReadMode, messagesExpanded } from "./convprefs.ts";
import { matchSpans } from "./convsearch.ts";
import { convBody } from "./convview.ts";
import { avatarUrl } from "./personas.ts";
import { lostMarkText } from "./readingpos.ts";
import { personasOf } from "./roomview.ts";
import { clock, failText, groupHeads, type ThreadItem } from "./threadview.ts";
import { convRows } from "./useConvSearch.ts";
import { useReadingPosition, type ReadPos } from "./useReadingPosition.ts";

const LONG_LINES = 12;
const LONG_UNITS = 900;

function Time({ at, now }: { at: number; now: number }) {
  const short = clock(at, now);
  return short === "" ? null : <small><time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{short}</time></small>;
}

/** A message between agents: a long one is folded until "Show all". */
function LongText({ text, truncated, show, onToggle }: { text: string; truncated: boolean; show: boolean; onToggle: (from: Element, collapsing: boolean) => void }) {
  const [open, setOpen] = useState(show || messagesExpanded());
  useLayoutEffect(() => { if (show) setOpen(true); }, [show]); // the current match or Technical: nothing of it stays hidden
  const long = text.length > LONG_UNITS || text.split("\n").length > LONG_LINES;
  return (
    <>
      <div class={long && !open ? "r-conv-clamp" : undefined}><Markdown text={text} copy={!long || open} truncated={truncated} links={!long || open} /></div>
      {long && <button type="button" class="r-link r-conv-more" aria-expanded={open} onClick={(e) => { onToggle(e.currentTarget, open); setOpen(!open); }}>{open ? "Show less" : "Show all"}</button>}
    </>
  );
}

function Tools({ row, id, testId, item, mode, onToggle }: { row: string; id: string; testId: string; item: Extract<ThreadItem, { kind: "tools" }>; mode: ReadMode; onToggle: (from: Element) => void }) {
  const [open, setOpen] = useState(mode === "technical");
  return (
    <div class="r-conv-tools" data-row={row}>
      <button type="button" data-testid={testId} aria-expanded={open} aria-controls={id} onClick={(e) => { onToggle(e.currentTarget); setOpen(!open); }}><Icon name={open ? "chevron-down" : "chevron-right"} /><span dir="auto">{toolLine(mode, item)}</span></button>
      {open && <ul id={id}>{item.items.map((x, i) => <li key={i}><strong dir="auto">{x.name}</strong>{x.gist !== undefined && <span dir="auto">{x.gist}</span>}</li>)}</ul>}
    </div>
  );
}

/** Marks the matches in the text with the CSS Highlight API (the markdown renderer is not touched). False when the browser has none: the rows are outlined instead. */
function highlight(list: HTMLElement, hits: ReadonlySet<string>, query: string): void {
  const registry = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const Make = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (registry === undefined || Make === undefined) return;
  const q = query.trim().toLocaleLowerCase();
  const ranges: Range[] = [];
  if (q !== "") {
    for (const row of list.querySelectorAll<HTMLElement>("[data-row]")) {
      if (!hits.has(row.dataset.row!)) continue;
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) { // shortcut: a match across two text nodes (bold inside a word) is not marked; its row still is
        for (const [from, to] of matchSpans(n.textContent!, q, 500 - ranges.length)) {
          const r = document.createRange();
          r.setStart(n, from);
          r.setEnd(n, to);
          ranges.push(r);
        }
      }
    }
  }
  registry.set("conv-find", new Make(...ranges));
}
const unhighlight = (): void => { (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights?.delete("conv-find"); };

/** Mounted = polling, unmounted = released (counted). The drawer takes it too, so a tab switch never reloads; the view's own use serves the phone chat. */
export function useThreadHold(session: string, pane: string): void {
  useEffect(() => holdThread(session, pane), [session, pane]);
}

/** What the drawer's search toolbar, which stands outside the scroller, asks of the view [lc91-b]. */
export interface ConvHandle { goTo: (key: string) => void; hold: () => void; toBottom: () => void }
/** What to mark while the search is open. */
export interface ConvMarks { query: string; hits: readonly string[]; hit: string | undefined }

export function ConversationView({ session, pane, tree, feed, label, position, fallback, search, handle, readOnly, face: former }: { session: string; pane: string; tree: SessionTree; feed: FeedState | undefined; label: string; position?: ReadPos; fallback?: ComponentChildren; search?: ConvMarks; handle?: RefObject<ConvHandle | null>; /** a former member's [lc94-p12]: no bookmarks, no older pages, nothing marked as read */ readOnly?: boolean; /** the stored face of an agent that has no pane any more */ face?: Parameters<typeof avatarUrl>[0] }) {
  useThreadHold(session, pane);
  const t = threadOf(useSignal(threads), session, pane);
  const body = convBody(t);
  useSignal(echoVersion); // a confirmed send redraws
  const echoes = body === "items" || body === "empty" ? echoesFor(session, pane, t?.entries ?? []) : [];
  const own = useRef<ReadPos>({ stuck: true });
  const pos = position ?? own.current; // the drawer keeps it over its tab switches
  const sentAt = echoes[echoes.length - 1]?.sentAt;
  if (sentAt !== undefined && sentAt > (pos.sentAt ?? 0)) { pos.sentAt = sentAt; pos.stuck = true; } // what the owner just sent comes into view
  const { items, keys } = convRows(t, feed, tree, pane);
  const [wanted] = useState(() => { const m = pos.mark; delete pos.mark; return m; }); // the bookmark that opened this view
  const root = useRef<HTMLDivElement>(null);
  const sig = `${items.length}:${keys[0]}:${keys[keys.length - 1]}:${echoes.length}:${t?.older ?? ""}`;
  const reading = useReadingPosition(root, items, pos, body === "items", sig);
  const mode = useSignal(readMode);
  const me = useSignal(owner);
  const you = <><OwnerAvatar size={28} />{ownerName(me)}</>;
  useSignal(marksVersion);
  const marks = readMarks(session).filter((m) => m.pane === pane);
  const find = search !== undefined;
  const query = search?.query ?? "";
  const hit = search?.hit;
  const hits = search?.hits ?? [];
  const newest = items[items.length - 1]?.at;
  useEffect(() => { if (newest !== undefined && readOnly !== true) markSeen(session, pane, newest); }, [session, pane, newest]);
  const goTo = (key: string): void => {
    const el = root.current?.closest<HTMLElement>(".r-body");
    const row = [...(root.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].find((r) => r.dataset.row === key);
    if (el === null || el === undefined || row === undefined) return;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
    reading.hold(row);
  };
  useLayoutEffect(() => {
    if (handle === undefined) return;
    handle.current = { goTo, hold: () => reading.hold(), toBottom: () => reading.toBottom() };
    return () => { handle.current = null; };
  });
  useLayoutEffect(() => { if (hit !== undefined) goTo(hit); }, [hit]); // again once the matched message has unfolded
  useLayoutEffect(() => {
    const list = root.current;
    if (!find || list === null) return;
    highlight(list, new Set(hits), query);
    return unhighlight;
  }, [find, query, hits.join(), sig, mode, hit]);
  const found = (key: string): string => (find && key === hit ? " is-hit" : find && query.trim() !== "" && hits.includes(key) ? " is-match" : "");
  const mark = (key: string, when: number, i: number) => {
    if (readOnly === true) return null;
    const on = marks.some((m) => m.key === key);
    return <button type="button" class="r-conv-mark" data-testid={`conv-mark-${i}`} aria-pressed={on} aria-label={on ? "Remove bookmark" : "Bookmark this message"} onClick={() => toggleMark(session, { pane, key, at: when })}><Icon name="bookmark" /></button>;
  };

  const sent = echoes.map((e, i) => (
    <div key={`echo:${i}`} class="r-conv-b is-you" data-testid="conv-echo">
      {i === 0 && <strong class="r-conv-who" dir="auto">{you}</strong>}
      <Markdown text={e.text} />
      <small>{e.queued ? "Queued, read after the current step" : "Delivered"}</small>
    </div>
  ));
  if (body !== "items") {
    if (fallback !== undefined && body !== "loading") return <>{fallback}<div class="r-conv">{sent}</div></>; // the last message, only once it is known that there is no thread (no jump while loading)
    return (
      <div class="r-conv" data-testid="conv-view">
        {body === "loading" ? <p class="r-dp r-dim" role="status" data-testid="conv-loading">Loading the conversation…</p>
          : body === "none" ? <p class="r-dp r-dim" data-testid="conv-none">No conversation available for this agent</p>
          : <p class="r-dp r-dim" data-testid="conv-empty">No conversation yet</p>}
        {sent}
      </div>
    );
  }
  const now = nowMs();
  const lost = lostMarkText(wanted, keys, t?.more === true && t.entries.length < THREAD_HELD_MAX);
  const heads = groupHeads(items);
  const personas = personasOf(tree);
  const face = former ?? personas.get(pane);
  return (
    <div class="r-conv" data-testid="conv-view" ref={root}>
      <div class="r-conv-list" role="region" aria-label={`Conversation with ${label}`}>
        {t?.more !== true ? <p class="r-conv-note r-conv-top">No earlier messages available</p>
          : readOnly === true ? <p class="r-conv-note r-conv-top">Only the latest messages are shown</p>
          : t.entries.length >= THREAD_HELD_MAX ? <p class="r-conv-note r-conv-top">{`Only the latest ${THREAD_HELD_MAX} messages are kept here`}</p>
          : (
            <>
              {/* aria-disabled, not disabled: the focus stays on the button while the page loads */}
              <button type="button" class="r-link r-conv-older" data-testid="conv-older" aria-disabled={t.older === "loading"} onClick={() => { if (t.older === "loading") return; reading.hold(); loadOlder(session, pane); }}>{t.older === "loading" ? "Loading earlier messages…" : "Load earlier messages"}</button>
              {t.older === "failed" && <p class="r-conv-note r-conv-top" role="status">Could not load earlier messages</p>}
            </>
          )}
        {items.map((it, i) => {
          const key = keys[i]!;
          const head = heads[i];
          if (it.kind === "bubble") {
            return (
              <div key={key} data-row={key} class={`r-conv-b is-${it.who}${it.error === true ? " is-error" : ""}${found(key)}`} data-testid={`conv-bubble-${i}`}>
                {head && <strong class="r-conv-who" dir="auto">{it.who === "assistant" && face !== undefined && <img class="r-conv-av" src={avatarUrl(face)} alt="" width={28} height={28} draggable={false} />}{it.who === "you" ? you : label}</strong>}
                {it.error === true && <strong class="r-conv-fail">{failText(it.why, it.tries, it.after)}</strong>}
                {it.text !== "" && <Markdown text={it.text} copy truncated={it.truncated} />}
                {it.truncated && <small class="r-conv-note">… (cut)</small>}
                <div class="r-conv-foot"><Time at={it.at} now={now} />{mark(key, it.at, i)}</div>
              </div>
            );
          }
          if (it.kind === "msg") {
            const persona = it.pane === undefined ? undefined : personas.get(it.pane); // confirmed senders only (threadview.ts)
            return (
              <div key={key} data-row={key} class={`r-conv-sys${found(key)}`} data-testid={`conv-msg-${i}`}>
                {head && persona !== undefined && <img class="r-conv-av" src={avatarUrl(persona)} alt="" width={28} height={28} draggable={false} />}
                {head && <strong dir="auto">{`Message ${it.dir === "in" ? "from" : "to"} ${it.persona ?? it.name}`}</strong>}
                {it.unconfirmed && <span class="r-conv-tag">unconfirmed</span>}
                {it.unchecked && <span class="r-conv-tag">not checked</span>}
                <LongText key={mode} text={it.text} truncated={it.truncated} show={mode === "technical" || (find && key === hit)} onToggle={reading.hold} />
                {it.truncated && <small class="r-conv-note">… (cut)</small>}
                <div class="r-conv-foot"><Time at={it.at} now={now} />{mark(key, it.at, i)}</div>
              </div>
            );
          }
          return <Tools key={`${key}:${mode}`} row={key} id={`r-conv-tools-${i}`} testId={`conv-tools-${i}`} item={it} mode={mode} onToggle={reading.hold} />;
        })}
        {sent}
        {lost !== undefined && <p class="r-conv-note" role="status" data-testid="conv-mark-lost">{lost}</p>} {/* at the end: the view shows the newest */}
      </div>
      {reading.away && (
        <div class="r-conv-newrow">
          <button type="button" class={`r-conv-new${reading.below > 0 ? "" : " is-latest"}`} data-testid={reading.below > 0 ? "conv-new" : "conv-latest"} onClick={(e) => reading.toBottom(e.currentTarget)}>{reading.below > 0 ? `↓ ${reading.below} new ${reading.below === 1 ? "message" : "messages"}` : "↓ Latest"}</button>
        </div>
      )}
    </div>
  );
}
