// "My team" of the 2.0 sidebar [lc67 C1-T4a, mounted by T4b]: a collapsible list of the session's agents. A row opens that agent's drawer in the Team Room; it is never a link (and never to a terminal).
// [lc94-p10b] With a team record: each row's "..." menu, the team menu (order, activate) and the members who have no running agent.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Avatar } from "./room/Avatar.tsx";
import { Icon } from "./room/Icon.tsx";
import { CompletedLine } from "./room/RosterTile.tsx";
import { goToAgent } from "./room/openagent.ts";
import { avatarUrl } from "./room/personas.ts";
import { roleLine } from "./room/rolelabel.ts";
import { canMessage, type Card } from "./room/roomview.ts";
import { browserStore } from "./sidebarwidth.ts";
import { commitTeamOpen, filterEntries, keepOrder, memberActions, readTeamOpen, teamEntries, teamRows, type ActionId, type TeamEntry } from "./sidebarteam.ts";
import { adding, addShown, CODE_TEXT, leadPaneFor, openAdd, usedFaces } from "./memberadd.ts";
import { keepMember, openDuplicate, openEdit, sendOrder } from "./memberedit.ts";
import { openRemove } from "./memberremove.ts";
import { MemberMenu } from "./MemberMenu.tsx";
import { members, membersUnsupported, requestMembers } from "./members.ts";
import { feeds } from "./feedstore.ts";
import { trees } from "./store.ts";
import { ReorderControls, TeamMenu, TeamNotes, useReorder, type Sort } from "./TeamControls.tsx";
import { draftFromMember } from "./templatedraft.ts";
import { templatesUnsupported } from "./templatestate.ts";
import { MenuItem } from "./ui/Menu.tsx";
import { useSignal } from "./useSignal.ts";
import { openAssign } from "./work/workclient.ts";
import { FILTER_FROM } from "./sidebarview.ts";

/** `roomHome`: the plain room page is already on screen. `onNavigate` closes the phone drawer. */
/** `unfolded`: the More sheet was opened for this list, so it starts open whatever the sidebar's fold says. `rail`: the sidebar is collapsed to avatars. */
export function SidebarTeam({ session, cards, now, roomHome, onNavigate, unfolded, rail }: { session: string; cards: readonly Card[]; now: number; roomHome: boolean; onNavigate: () => void; unfolded?: boolean; rail?: boolean }) {
  const [open, setOpen] = useState(() => unfolded === true || readTeamOpen(browserStore()));
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [why, setWhy] = useState(false); // "+" was pressed where no member can be added
  const [menu, setMenu] = useState<string>(); // the one open menu: a row id, or "team"
  const [restarting, setRestarting] = useState<string>(); // the member whose restart asks first
  const state = useSignal(members).get(session);
  const unsupported = useSignal(membersUnsupported);
  const noTemplates = useSignal(templatesUnsupported);
  const add = useSignal(adding);
  const addOpen = useSignal(addShown);
  const tree = useSignal(trees).get(session);
  const feed = useSignal(feeds).get(session);
  const manageable = state?.manageable;
  const findButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const held = useRef<string[]>([]);
  const leadPane = leadPaneFor(tree, session, state);
  const all = teamEntries(teamRows(cards, now), state, tree, leadPane);
  const filterable = open && all.length >= FILTER_FROM;
  const filtering = finding && filterable;
  // "by activity" must not move a row away from under the focus or an open menu
  const inList = typeof document !== "undefined" && document.activeElement?.closest("#side-team-list") != null;
  const listed = state?.sort === "activity" && (menu !== undefined || inList) ? keepOrder(held.current, all) : all;
  held.current = listed.map((e) => e.id);
  const reorder = useReorder(session, state, listed.flatMap((e) => (e.member !== undefined ? [e.member.key] : [])));
  const { order, root } = reorder;
  const at = (e: TeamEntry): number => (e.member !== undefined ? 1 + order!.indexOf(e.member.key) : e.key === "lead" || e.id === leadPane ? 0 : Number.MAX_SAFE_INTEGER);
  const rows = order !== undefined ? [...listed].sort((a, b) => at(a) - at(b)) : filtering ? filterEntries(listed, query) : listed;
  useLayoutEffect(() => { if (filtering) field.current?.focus(); }, [filtering]);
  // shortcut: a stored rail flag on a window then widened keeps the filter until the rail is toggled; watch the media query if that ever shows
  useEffect(() => { setFinding(false); setQuery(""); setMenu(undefined); reorder.reset(); }, [rail]);
  useEffect(() => { setWhy(false); setMenu(undefined); setRestarting(undefined); reorder.reset(); }, [session]);
  const onAdd = () => {
    if (manageable === true) {
      openAdd(session, usedFaces(state));
      onNavigate(); // the phone drawer makes way for the dialog
      return;
    }
    setWhy(!why);
    requestMembers(session); // ask again: "busy" and "not connected" pass
  };
  const unfinished = add !== undefined && !addOpen && add.session === session ? add : undefined;
  const closeFind = () => {
    setFinding(false);
    setQuery("");
    findButton.current?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || (!filtering && order === undefined)) return;
    e.preventDefault();
    e.stopPropagation(); // the phone drawer behind closes on Escape too
    if (order !== undefined) reorder.end(false);
    else closeFind();
  };
  const toggle = () => { commitTeamOpen(browserStore(), !open); setOpen(!open); };
  const go = (paneId: string) => {
    goToAgent(session, paneId, roomHome);
    onNavigate();
  };
  const run = (id: ActionId, e: TeamEntry) => {
    const key = e.key;
    if (id === "open") go(e.row!.paneId);
    else if (id === "message") { goToAgent(session, e.row!.paneId, roomHome, undefined, true); onNavigate(); }
    else if (id === "assign") { openAssign(session, { members: [key!] }); onNavigate(); }
    else if (id === "restart") setRestarting(key);
    else if (id === "keep") keepMember(session, key!);
    else if (id === "remove") { if (tree === undefined) return; openRemove(session, key!, tree.instance); onNavigate(); }
    else if (id === "duplicate") { openDuplicate(session, e.member!, usedFaces(state)); onNavigate(); }
    else if (id === "template") { draftFromMember(session, e.member!); onNavigate(); }
    else { // edit, model
      const used = key === "lead" ? feed?.models?.find((m) => m.pane === leadPane)?.used : undefined;
      if (openEdit(session, key!, state, used === undefined ? undefined : `${used.provider}/${used.model}`, id === "model")) onNavigate();
    }
  };
  const sortBy = (sort: Sort) => sendOrder(session, state!.rev, sort, teamEntries(teamRows(cards, now), { ...state!, sort }, tree, leadPane).flatMap((e) => (e.member !== undefined ? [e.member.key] : [])));
  const startReorder = () => { setOpen(true); setFinding(false); setQuery(""); reorder.start(); };
  return (
    <section ref={root} class="side-team" aria-label="My team" onKeyDown={onKey}>
      <div class="side-sec">
        <span>My team</span>
        <span class="side-bdg" data-testid="team-count">{all.length}</span>
        <span class="side-grow" />
        {order === undefined ? (
          <>
            <button type="button" class="side-sec-btn" data-testid="team-add" aria-haspopup="dialog" aria-label="Add team member" title="Add team member" onClick={onAdd}><Icon name="plus" /></button>
            {filterable && <button ref={findButton} type="button" class="side-sec-btn" data-testid="team-find" aria-expanded={filtering} aria-label="Filter my team" title="Filter my team" onClick={() => (filtering ? closeFind() : setFinding(true))}><Icon name="search" /></button>}
            <TeamMenu open={menu === "team"} onOpen={(on) => setMenu(on ? "team" : undefined)} session={session} state={state} tree={tree} templates={!noTemplates} onAdd={onAdd} onTemplates={onNavigate} onReorder={startReorder} onSort={sortBy} />
          </>
        ) : (
          <>
            <button type="button" class="link order-ctl" data-testid="team-order-cancel" onClick={() => reorder.end(false)}>Cancel</button>
            <button type="button" class="link order-ctl" data-testid="team-order-done" onClick={() => reorder.end(true)}>Done</button>
          </>
        )}
        <button type="button" class="side-sec-btn" data-testid="side-team-toggle" aria-expanded={open} aria-controls="side-team-list" aria-label={open ? "Collapse my team" : "Expand my team"} disabled={order !== undefined} onClick={toggle}><Icon name={open ? "chevron-down" : "chevron-right"} /></button>
      </div>
      {why && manageable !== true && (
        <p class="hint sidebar-hint" data-testid="team-add-why" role="status">
          {manageable !== undefined ? CODE_TEXT[manageable] : unsupported ? "This server is too old to add team members. Restart it after the update." : "The team details have not arrived yet."}
        </p>
      )}
      {unfinished !== undefined && (
        <button type="button" class="side-team-pending" data-testid="team-add-pending" onClick={() => { openAdd(session, []); onNavigate(); }}>
          {unfinished.phase === "sending" ? "Adding" : unfinished.phase === "joined" ? "Joined:" : "Not finished:"} <bdi>{unfinished.fields.name.trim()}</bdi>
        </button>
      )}
      {order !== undefined && <p class="hint sidebar-hint" data-testid="team-order-live" aria-live="polite">{reorder.live ?? "Move members with the arrows, or drag the handle."}</p>}
      <TeamNotes session={session} state={state} tree={tree} restarting={restarting} onRestarting={setRestarting} />
      <div id="side-team-list" class="side-team-list" hidden={!open}>
        {filtering && <input ref={field} type="search" class="side-filter" data-testid="team-filter" aria-label="Filter my team by name or role" placeholder="Filter my team" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />}
        {rows.map((e) => {
          const r = e.row;
          const role = roleLine(e.label, e.role); // the friendly name; nothing when it only repeats the person's
          const key = e.member?.key;
          const movable = order !== undefined && key !== undefined;
          const leaving = e.member?.state === "leaving";
          const items = order !== undefined ? [] : memberActions(e, { state, canMessage: r !== undefined && canMessage(r.card, true), templates: !noTemplates });
          return (
            <div class="side-row" key={e.id} data-member={movable ? key : undefined}>
              {movable && <span class="side-handle" aria-hidden="true" data-testid={`team-handle-${key}`} {...reorder.handle(key)}><Icon name="menu" /></span>}
              {r !== undefined ? (
                <button type="button" class="side-tm" data-testid={r.testid} aria-label={leaving ? `Leaving when done. ${r.name}` : r.name} disabled={order !== undefined} onClick={() => go(r.paneId)}>
                  <Avatar card={r.card} size={28} badge={r.badge} />
                  <span class="side-tm-nm">
                    <span class="side-tm-top"><b dir="auto">{r.label}</b><span class="side-tm-st">{r.word}</span></span>
                    {role !== undefined && <span class="side-tm-role" dir="auto">{role}</span>}
                    {leaving && <span class="side-tm-role">Leaving when done</span>}
                    {r.done !== undefined && <CompletedLine done={r.done} />}
                  </span>
                </button>
              ) : (
                <div class="side-tm side-tm-away" data-testid={`team-away-${key}`}>
                  <img class="side-tm-face" src={avatarUrl({ file: e.member!.avatar })} alt="" width={28} height={28} />
                  <span class="side-tm-nm">
                    <span class="side-tm-top"><b dir="auto">{e.label}</b><span class="side-tm-st">{e.away}</span></span>
                    {role !== undefined && <span class="side-tm-role" dir="auto">{role}</span>}
                  </span>
                </div>
              )}
              {items.length > 0 && (
                <MemberMenu id="side-member-menu" label={`Actions for ${e.label}`} testid={`team-row-menu-${e.id}`} buttonClass="side-more" open={menu === e.id} onOpen={(on) => setMenu(on ? e.id : undefined)}>
                  {items.map((a) => <MenuItem key={a.id} icon={a.icon} data-testid={`member-menu-${a.id}`} danger={a.danger} onClick={() => { root.current?.querySelector<HTMLElement>(`[data-testid="team-row-menu-${e.id}"]`)?.focus(); setMenu(undefined); run(a.id, e); }}>{a.label}</MenuItem>)}
                </MemberMenu>
              )}
              {movable && <ReorderControls entry={e} order={order} move={reorder.move} />}
            </div>
          );
        })}
        {filtering && rows.length === 0 && <p class="hint sidebar-hint" role="status">No team member matches</p>}
      </div>
    </section>
  );
}
