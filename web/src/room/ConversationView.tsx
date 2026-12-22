// The team conversation of one agent [lc64 F5b; lc74 T5]: the drawer's Conversation tab and the phone chat's body. It never scrolls itself [lc74]: the surrounding body does. `useThreadHold` is the ONE hold site of the thread poll.
// Everything in it is the agent's private output: text nodes with dir="auto", never markup. A message whose sender the relay could not confirm is tagged "unconfirmed" and has no persona.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { SessionTree } from "../../../src/shared/protocol.ts";
import { nowMs } from "../clock.ts";
import type { FeedState } from "../feedstore.ts";
import { Markdown } from "../Markdown.tsx";
import { echoesFor, echoVersion } from "../sentecho.ts";
import { THREAD_HELD_MAX } from "../threadmerge.ts";
import { holdThread, loadOlder, threadOf, threads } from "../threadstore.ts";
import { useSignal } from "../useSignal.ts";
import { Icon } from "./Icon.tsx";
import { convBody } from "./convview.ts";
import { avatarUrl } from "./personas.ts";
import { rowKeys } from "./readingpos.ts";
import { personasOf } from "./roomview.ts";
import { clock, groupHeads, threadItems, type ThreadItem } from "./threadview.ts";
import { useReadingPosition, type ReadPos } from "./useReadingPosition.ts";

const LONG_LINES = 12;
const LONG_UNITS = 900;

function Time({ at, now }: { at: number; now: number }) {
  const short = clock(at, now);
  return short === "" ? null : <small><time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{short}</time></small>;
}

/** A message between agents: a long one is folded until "Show all". */
function LongText({ text, truncated, onToggle }: { text: string; truncated: boolean; onToggle: (from: Element, collapsing: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_UNITS || text.split("\n").length > LONG_LINES;
  return (
    <>
      <div class={long && !open ? "r-conv-clamp" : undefined}><Markdown text={text} copy={!long || open} truncated={truncated} links={!long || open} /></div>
      {long && <button type="button" class="r-link r-conv-more" aria-expanded={open} onClick={(e) => { onToggle(e.currentTarget, open); setOpen(!open); }}>{open ? "Show less" : "Show all"}</button>}
    </>
  );
}

function Tools({ row, id, testId, item, onToggle }: { row: string; id: string; testId: string; item: Extract<ThreadItem, { kind: "tools" }>; onToggle: (from: Element) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="r-conv-tools" data-row={row}>
      <button type="button" data-testid={testId} aria-expanded={open} aria-controls={id} onClick={(e) => { onToggle(e.currentTarget); setOpen(!open); }}><Icon name={open ? "chevron-down" : "chevron-right"} /><span dir="auto">{`${item.count} tool ${item.count === 1 ? "call" : "calls"}: ${item.summary}`}</span></button>
      {open && <ul id={id}>{item.items.map((x, i) => <li key={i}><strong dir="auto">{x.name}</strong>{x.gist !== undefined && <span dir="auto">{x.gist}</span>}</li>)}</ul>}
    </div>
  );
}

/** Mounted = polling, unmounted = released (counted). The drawer takes it too, so a tab switch never reloads; the view's own use serves the phone chat. */
export function useThreadHold(session: string, pane: string): void {
  useEffect(() => holdThread(session, pane), [session, pane]);
}

export function ConversationView({ session, pane, tree, feed, label, position, fallback }: { session: string; pane: string; tree: SessionTree; feed: FeedState | undefined; label: string; position?: ReadPos; fallback?: ComponentChildren }) {
  useThreadHold(session, pane);
  const t = threadOf(useSignal(threads), session, pane);
  const body = convBody(t);
  useSignal(echoVersion); // a confirmed send redraws
  const echoes = body === "items" || body === "empty" ? echoesFor(session, pane, t?.entries ?? []) : [];
  const own = useRef<ReadPos>({ stuck: true });
  const pos = position ?? own.current; // the drawer keeps it over its tab switches
  const sentAt = echoes[echoes.length - 1]?.sentAt;
  if (sentAt !== undefined && sentAt > (pos.sentAt ?? 0)) { pos.sentAt = sentAt; pos.stuck = true; } // what the owner just sent comes into view
  const items = body === "items" && t !== undefined ? threadItems(t.entries, feed, tree, pane) : [];
  const keys = rowKeys(items);
  const root = useRef<HTMLDivElement>(null);
  const reading = useReadingPosition(root, items, pos, body === "items", `${items.length}:${keys[0]}:${keys[keys.length - 1]}:${echoes.length}:${t?.older ?? ""}`);

  const sent = echoes.map((e, i) => (
    <div key={`echo:${i}`} class="r-conv-b is-you" data-testid="conv-echo">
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
  const heads = groupHeads(items);
  const personas = personasOf(tree);
  const face = personas.get(pane);
  return (
    <div class="r-conv" data-testid="conv-view" ref={root}>
      <div class="r-conv-list" role="region" aria-label={`Conversation with ${label}`}>
        {t?.more !== true ? <p class="r-conv-note r-conv-top">No earlier messages available</p>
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
              <div key={key} data-row={key} class={`r-conv-b is-${it.who}`} data-testid={`conv-bubble-${i}`}>
                {head && <strong class="r-conv-who" dir="auto">{it.who === "assistant" && face !== undefined && <img class="r-conv-av" src={avatarUrl(face)} alt="" width={28} height={28} draggable={false} />}{it.who === "you" ? "You" : label}</strong>}
                <Markdown text={it.text} copy truncated={it.truncated} />
                {it.truncated && <small class="r-conv-note">… (cut)</small>}
                <Time at={it.at} now={now} />
              </div>
            );
          }
          if (it.kind === "msg") {
            const persona = it.pane === undefined ? undefined : personas.get(it.pane); // confirmed senders only (threadview.ts)
            return (
              <div key={key} data-row={key} class="r-conv-sys" data-testid={`conv-msg-${i}`}>
                {head && persona !== undefined && <img class="r-conv-av" src={avatarUrl(persona)} alt="" width={28} height={28} draggable={false} />}
                {head && <strong dir="auto">{`Message ${it.dir === "in" ? "from" : "to"} ${it.persona ?? it.name}`}</strong>}
                {it.unconfirmed && <span class="r-conv-tag">unconfirmed</span>}
                {it.unchecked && <span class="r-conv-tag">not checked</span>}
                <LongText text={it.text} truncated={it.truncated} onToggle={reading.hold} />
                {it.truncated && <small class="r-conv-note">… (cut)</small>}
                <Time at={it.at} now={now} />
              </div>
            );
          }
          return <Tools key={key} row={key} id={`r-conv-tools-${i}`} testId={`conv-tools-${i}`} item={it} onToggle={reading.hold} />;
        })}
        {sent}
      </div>
      {reading.away && (
        <div class="r-conv-newrow">
          <button type="button" class={`r-conv-new${reading.below > 0 ? "" : " is-latest"}`} data-testid={reading.below > 0 ? "conv-new" : "conv-latest"} onClick={(e) => reading.toBottom(e.currentTarget)}>{reading.below > 0 ? `↓ ${reading.below} new ${reading.below === 1 ? "message" : "messages"}` : "↓ Latest"}</button>
        </div>
      )}
    </div>
  );
}
