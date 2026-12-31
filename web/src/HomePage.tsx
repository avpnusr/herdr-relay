// Home [lc130]: `#/`, all sessions, what waits and the way into each one, with health and spend beside it. It only reads: the `needs` and assistants' state subscriptions and the ask loops of HomeFacts.
// The owner's Start and New session are the Shell's.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../src/shared/text.ts";
import type { SessionSummary, SessionTree } from "../../src/shared/protocol.ts";
import type { AgentsRequestRow } from "../../src/shared/agentui.ts";
import { agents } from "./agents/agentsclient.ts";
import { homeRequests, requestsRead, rowWords, UNREAD_TEXT } from "./agents/agentslogic.ts";
import { useRequest } from "./agents/useRequest.ts";
import { homeModel, type HomeRow, type NeedItem } from "./home.ts";
import { HomeHealth, HomeSpend } from "./HomeFacts.tsx";
import { needs, wantNeeds } from "./needs.ts";
import { openPanel } from "./panelstate.ts";
import { agentsHref } from "./route.ts";
import { SessionIcon } from "./SessionIcon.tsx";
import { setup } from "./setup/setupstore.ts";
import { StatusPill } from "./StatusPill.tsx";
import { homeView, type HomeFilter, type Progress } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { FaceImg } from "./work/parts.tsx";

export interface HomePageProps {
  sessions: SessionSummary[];
  order: readonly string[];
  trees: ReadonlyMap<string, SessionTree>;
  progress: ReadonlyMap<string, Progress>;
  now: number;
  /** the session list and the owner's order have arrived */
  loaded: boolean;
  /** the socket is open */
  up: boolean;
  phone: boolean;
  onStart(name: string): void;
  onNew(): void;
}

const CHIPS: readonly [HomeFilter, string][] = [["all", "All"], ["running", "Running"], ["working", "Working"], ["needs", "Needs you"]];

/** A render helper, not a component: the key is the list item's. */
function row(r: HomeRow, up: boolean, onStart: (name: string) => void) {
  const sub = [r.project, r.latest].filter((x) => x !== undefined).join(" · ");
  const body = (
    <>
      <SessionIcon name={r.name} size="row" />
      <span class="home-text">
        <span class="home-line">
          <span class="home-name">{r.label}</span> <StatusPill state={r.state} />
          {r.summary !== undefined && <span class="home-dim">{r.summary}</span>}
          {r.waiting !== undefined && <span class="badge badge-wait">{r.waiting}</span>}
        </span>
        {r.current !== undefined && <span class="home-dim">{r.current}</span>}
        {sub !== "" && <span class="home-dim">{sub}</span>}
      </span>
    </>
  );
  return (
    <li key={r.name} class="home-row" data-testid="home-row" data-session={r.name} data-state={r.state}>
      {r.room !== undefined ? <a class="home-main" data-testid="home-open" href={r.room}>{body}</a> : <div class="home-main">{body}</div>}
      <span class="home-acts">
        {r.terminals !== undefined && <a class="home-act" data-testid="home-terminals" href={r.terminals} aria-label={`Terminals of ${r.label}`}>Terminals</a>}
        {r.start && <button type="button" data-testid="home-start" aria-label={`Start ${r.label}`} disabled={!up} onClick={() => onStart(r.name)}>Start</button>}
        {r.diagnostics && <button type="button" class="home-act link" data-testid="home-diagnostics" onClick={() => openPanel("diagnostics")}>Diagnostics</button>}
      </span>
      {r.step !== undefined && <p class="hint" role="status">{r.step}…</p>}
      {r.note !== undefined && <p class="hint">{r.note}</p>}
    </li>
  );
}

/** One request; without a link (a stopped or unreadable session) it says why. */
function need(i: NeedItem) {
  const body = (
    <>
      {i.face === undefined ? <SessionIcon name={i.session} size="row" /> : <FaceImg face={{ file: i.face }} />}
      <span class="home-text">
        <span class="home-name">{i.label}{i.agent !== undefined && ` · ${i.agent}`}</span>
        <span class="home-dim">{i.reason}{i.age !== undefined && ` · ${i.age}`}</span>
        {i.note !== undefined && <span class="home-dim">{i.note}</span>}
      </span>
    </>
  );
  return (
    <li key={i.key}>
      {i.href !== undefined ? <a class="home-main home-need" data-testid="home-need" href={i.href}>{body}</a> : <div class="home-main home-need" data-testid="home-need">{body}</div>}
    </li>
  );
}

const ASSISTANT_ROWS = 5;

/** One request from an assistant. Title and label come from outside: text only. */
function request(r: AgentsRequestRow) {
  return (
    <li key={r.id}>
      <a class="home-main home-need" data-testid="home-agent" href={`${agentsHref}/${r.id}`}>
        <SessionIcon name={r.session} size="row" />
        <span class="home-text">
          <span class="home-name" dir="auto">{r.title ?? "Text not available"}</span>
          <span class="home-dim">From <bdi>{r.label ?? "a removed assistant"}</bdi> · <bdi>{sanitizeLabel(r.session)}</bdi></span>
          <span class="home-dim">{rowWords(r)}</span>
        </span>
      </a>
    </li>
  );
}

export function HomePage({ sessions, order, trees, progress, now, loaded, up, phone, onStart, onNew }: HomePageProps) {
  const [query, setQuery] = useState(homeView.query);
  const [filter, setFilter] = useState<HomeFilter>(homeView.filter);
  const [showAll, setShowAll] = useState(homeView.all);
  const answer = useSignal(needs);
  // [lc130-u3a] an unfinished first run no longer takes over the root: it is offered here
  const wizard = useSignal(setup.view);
  const unfinished = wizard.phase === "ready" && wizard.draft === "open" && !wizard.rerunDraft;
  const { state: assistantState, unreadable, refused } = useSignal(agents);
  useRequest(undefined); // the state only
  useEffect(() => wantNeeds(), []);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (loaded && root.current) root.current.scrollTop = homeView.scroll; }, [loaded]); // back from a session: where you were
  const search = (v: string) => { homeView.query = v; setQuery(v); };
  const pick = (f: HomeFilter) => { homeView.filter = f; setFilter(f); };
  const from = homeRequests(assistantState);
  const fromRows = [...from.waiting, ...from.running];
  const requests = requestsRead({ state: assistantState, unreadable, refused }); // not read is not "none"
  const fromRead = requests === "read";
  const m = homeModel({ sessions, order, trees, progress, now, query, filter, requests: from.waiting, ...(answer.rows === undefined ? {} : { needs: answer.rows }), ...(answer.failed ? { needsFailed: true } : {}) });
  // a number only when everything was read (a zero also needs the connection); otherwise "at least N", or no number at all
  const waiting = m.check === "done" && m.unchecked === 0 && fromRead && (up || m.needs > 0) ? m.needs
    : m.needs > 0 ? `${m.needs}+` : m.check === "pending" || requests === "pending" ? "…" : "?";
  const count: Record<HomeFilter, number | string> = { all: m.total, running: m.running, working: m.working, needs: waiting };
  const limit = showAll ? m.items.length : phone ? 3 : 5;
  const filtered = filter !== "all" || query !== "";
  const assistants = fromRows.length > 0 && (
    <section class="home-sec" aria-label="From your assistants">
      <h2>From your assistants</h2>
      <ul class="home-list">{fromRows.slice(0, ASSISTANT_ROWS).map(request)}</ul>
      {fromRows.length > ASSISTANT_ROWS && <a class="home-act" href={agentsHref}>All {fromRows.length} in Integrations</a>}
    </section>
  );
  return (
    <div ref={root} class="main-area home-page" data-testid="home-page" onScroll={(e) => { homeView.scroll = e.currentTarget.scrollTop; }}>
      <header class="home-head">
        <h1>Home</h1>
        <button type="button" class="primary" data-testid="home-new" onClick={onNew}>New session</button>
      </header>
      {unfinished && <p class="home-setup" data-testid="home-finish-setup">Setup is not finished. <a class="home-act" href="#/setup">Finish setup</a></p>}
      {!up && loaded && <p class="hint" role="status" data-testid="home-stale">Connection lost. This is the last list received.</p>}
      <div class="home-body">
        <HomeHealth fold={phone} />
        <div class="home-col">
          <div class="home-chips" role="group" aria-label="Filter sessions">
            {CHIPS.map(([f, label]) => (
              <button key={f} type="button" data-testid={`home-chip-${f}`} aria-pressed={filter === f} disabled={!loaded} onClick={() => pick(f)}>
                {label} <b>{loaded ? count[f] : "…"}</b>
              </button>
            ))}
          </div>
          {!loaded ? <p class="empty" role="status">Loading sessions…</p>
            : m.total === 0 && m.pending.length === 0 ? (
              <>
                {assistants}
                <div class="empty">
                  <p>No herdr sessions on this host.</p>
                  {!unfinished && <p><a class="home-act" href="#/setup">Set up providers</a></p>}
                </div>
              </>
            ) : (
              <>
                {!(m.clear && up && fromRead) && (
                  <section class="home-sec" aria-label="Needs you">
                    <h2>Needs you</h2>
                    {m.items.length > 0 && <ul class="home-list">{m.items.slice(0, limit).map(need)}</ul>}
                    {m.items.length > limit && <button type="button" data-testid="home-need-all" onClick={() => { homeView.all = true; setShowAll(true); }}>Show all {m.items.length}</button>}
                    {(m.items.length === 0 || m.check !== "done" || !fromRead) && <p class="hint">
                      {m.items.length === 0 && (up ? "No agent is blocked. " : m.check === "done" && m.unchecked === 0 && fromRead && from.waiting.length === 0 ? "Nothing was waiting when the connection was lost. " : "No agent was blocked when the connection was lost. ")}
                      {m.check === "pending" && "Checking questions and results…"}
                      {m.check === "cannot" && "Questions and results cannot be checked on this server."}
                      {requests !== "read" && ` ${UNREAD_TEXT[requests]}`}
                    </p>}
                    {m.unchecked > 0 && <p class="hint">Could not check {m.unchecked} session{m.unchecked === 1 ? "" : "s"}. This is not an all-clear.</p>}
                  </section>
                )}
                {assistants}
                <section class="home-sec" aria-label="Sessions">
                  <h2>Sessions</h2>
                  <div class="home-search">
                    <input type="search" data-testid="home-search" aria-label="Search sessions" placeholder="Search sessions" value={query} onInput={(e) => search(e.currentTarget.value)} />
                    {filtered && <button type="button" data-testid="home-reset" onClick={() => { search(""); pick("all"); }}>Reset</button>}
                  </div>
                  <p class="sr-only" aria-live="polite">{filtered ? `${m.rows.length} of ${m.total} sessions shown` : ""}</p>
                  <ul class="home-list">
                    {m.rows.map((r) => row(r, up, onStart))}
                    {m.pending.map((p) => <li key={p.name} class="home-row" role="status"><span class="home-main"><span class="home-name">{sanitizeLabel(p.name)}</span> <span class="home-dim">{p.step}…</span></span></li>)}
                  </ul>
                  {m.rows.length === 0 && filtered && <p class="hint">No session matches.</p>}
                </section>
              </>
            )}
        </div>
        <HomeSpend fold={phone} />
      </div>
    </div>
  );
}
