// The fixed head of the agent drawer [lc74 T1, T8; lc76]: who it is, the state, the model, the menu, expand, close. Read only: it takes no hold on the thread.
// The menu is the shared Menu (top layer: nothing of the drawer can cover it) on the drawer's `pop` state, so the drawer's Escape closes it first; the model is the shared Popover (focus, tap, hover; its own Escape).
import type { LinkRef } from "../../../src/shared/modellink.ts";
import type { RefObject } from "preact";
import { useRef, useState } from "preact/hooks";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import { feeds } from "../feedstore.ts";
import { openPanel } from "../panelstate.ts";
import { tabHref } from "../route.ts";
import { trees } from "../store.ts";
import { threadOf, threads } from "../threadstore.ts";
import { Menu, MenuItem, MenuSep } from "../ui/Menu.tsx";
import { Popover } from "../ui/Popover.tsx";
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import { READ_MODE_LABELS, READ_MODES, readMode, setReadMode } from "./convprefs.ts";
import { Icon } from "./Icon.tsx";
import { configuredModelOf, modelFacts, SET_NOTE, shownModel } from "./modelfacts.ts";
import { roleLine } from "./rolelabel.ts";
import { CompletedLine } from "./RosterTile.tsx";
import { completedLine } from "./cardview.ts";
import type { Action, ActionId } from "../sidebarteam.ts";
import { chipText, chipWord } from "./roomchip.ts";
import type { Card } from "./roomview.ts";

export type DrawerTab = "conversation" | "overview" | "activity";
export type DrawerPop = "menu" | "quick" | undefined;

export interface DrawerHeaderProps {
  card: Card; now: number; session: string; tabId: string; narrow: boolean; closeRef: RefObject<HTMLButtonElement | null>;
  wide: boolean; onWide: (wide: boolean) => void;
  queue: QueueAnswer | undefined;
  pop: DrawerPop; onPop: (pop: DrawerPop) => void;
  onTab: (tab: DrawerTab, details?: boolean) => void;
  onDetails?: () => void; // without it: the Overview tab with the details open
  find?: boolean; onFind?: () => void; // the search toolbar of the conversation [lc85 D3]
  onMode?: () => void; // before the reading mode changes: the conversation keeps its place
  onClose: () => void;
  onModel?: () => void; // the model can be changed [lc90-t9]: opens the picker
  noModel?: string; // why it cannot, in plain words
  said?: LinkRef; // what the agent itself answered to this drawer; a record wins [lc90]
  team?: { actions: readonly Action[]; run(id: ActionId): void }; // the same items as the row menu of My team [lc94-p10b]
}

export function DrawerHeader({ card, now, session, tabId, narrow, closeRef, wide, onWide, queue, pop, onPop, onTab, onDetails, find = false, onFind, onMode, onClose, onModel, noModel, said, team }: DrawerHeaderProps) {
  const role = roleLine(card.label, card.roleName ?? card.role);
  const done = completedLine(card, now);
  const ts = threadOf(useSignal(threads), session, card.paneId); // validated by the store
  const feed = useSignal(feeds).get(session);
  // the open thread is the fresher record; where it knows no model (a container, still loading) the cards' feed does [lc90-t9]
  const rec = ts?.used !== undefined ? ts : feed?.models?.find((m) => m.pane === card.paneId);
  const used = rec?.used ?? (said !== undefined ? { ...said, set: true as const } : undefined); // the agent's answer is no reply
  const paneModel = shownModel(card.paneId, { ...(used !== undefined ? { used } : {}), ...(rec?.home !== undefined ? { home: rec.home } : {}) }, useSignal(trees).get(session));
  // ONE rule for the model (room/modelfacts.ts): the logo from the current provider only; configured and last used are text only
  const facts = modelFacts(paneModel, configuredModelOf(queue, card.role), card.model);
  const { model, set, lastReply, fallback, configured, lastUsed } = facts;
  const summary = model === undefined ? "No model confirmed yet" : `${set === true ? "Set to " : ""}${facts.provider} ${model.id}${fallback !== undefined ? `. ${fallback}` : ""}`;

  const menuWrap = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const startAtEnd = useRef(false); // ArrowUp on the menu button
  const [reading, setReading] = useState(false); // the "Reading mode" group of the menu; closed again at every opening
  const mode = useSignal(readMode);
  const openMenu = (atEnd: boolean): void => { startAtEnd.current = atEnd; setReading(false); onPop("menu"); };
  const item = (run: () => void) => (): void => { onPop(undefined); run(); };

  const close = <button type="button" class="r-dx" ref={closeRef} data-testid="room-drawer-close" aria-label="Back to the team" onClick={onClose}><Icon name={narrow ? "chevron-left" : "close"} /></button>;
  return (
    <div class="r-dh">
      {narrow && close}
      <Avatar card={card} size={narrow ? 40 : 64} />
      <div class="r-dh-id">
        <h2 id="r-drawer-title" title={card.label}>{card.label}</h2>
        {role !== undefined && <div class="r-dh-sub">{role}</div>}
        <div class="r-dh-line">
          <span class={`r-chip r-s-${card.state}`}><i aria-hidden="true" />{narrow ? chipWord(card) : chipText(card)}</span>
        </div>
      </div>
      <div class="r-dh-acts">
        <button type="button" class="r-dx" data-testid="room-drawer-search" aria-label="Search this conversation" aria-pressed={find} onClick={() => onFind?.()}><Icon name="search" /></button>
        <div ref={menuWrap}>
          <button type="button" class="r-dx" ref={menuBtn} data-testid="room-drawer-menu" aria-label="More actions" aria-haspopup="menu" aria-expanded={pop === "menu"} aria-controls={pop === "menu" ? "r-dh-menu" : undefined}
            onClick={() => { if (pop === "menu") onPop(undefined); else openMenu(false); }}
            onKeyDown={(e: KeyboardEvent) => { if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); openMenu(e.key === "ArrowUp"); }}><Icon name="more" /></button>
          {pop === "menu" && (
            <Menu id="r-dh-menu" label="More actions" anchor={menuBtn} within={menuWrap} last={startAtEnd.current} onClose={() => onPop(undefined)}>
              <MenuItem icon="sliders" trail={READ_MODE_LABELS[mode]} expanded={reading} data-testid="room-drawer-menu-reading" onClick={() => setReading(!reading)}>Reading mode</MenuItem>
              {reading && READ_MODES.map((id) => <MenuItem key={id} checked={mode === id} data-testid={`conv-mode-${id}`} onClick={item(() => { onMode?.(); setReadMode(id); })}>{READ_MODE_LABELS[id]}</MenuItem>)}
              <MenuSep />
              {team !== undefined && team.actions.length > 0 && (
                <>
                  {team.actions.map((a) => <MenuItem key={a.id} icon={a.icon} data-testid={`member-menu-${a.id}`} danger={a.danger} onClick={item(() => team.run(a.id))}>{a.label}</MenuItem>)}
                  <MenuSep />
                </>
              )}
              <MenuItem icon="info" data-testid="room-drawer-menu-details" onClick={item(() => { if (onDetails !== undefined) onDetails(); else onTab("overview", true); })}>View technical details</MenuItem>
              <MenuItem icon="diagnostics" data-testid="room-drawer-menu-diagnostics" onClick={item(() => openPanel("diagnostics"))}>Open diagnostics</MenuItem>
              <MenuItem icon="terminal" href={tabHref(session, tabId, card.paneId)} data-testid="room-drawer-menu-terminal" onClick={() => onPop(undefined)}>Open live terminal</MenuItem>
            </Menu>
          )}
        </div>
        {!narrow && <button type="button" class="r-dx" data-testid="room-drawer-expand" aria-label={wide ? "Restore size" : "Expand"} onClick={() => onWide(!wide)}><Icon name={wide ? "restore" : "expand"} /></button>}
        {!narrow && close}
      </div>
      {done !== undefined && <div class="r-dh-line r-dh-done" data-testid="drawer-completed"><CompletedLine done={done} /></div>}
      {/* its own full-width line under the header: the name is readable and Change keeps its full size [lc90-t14] */}
      <div class="r-dh-line r-dh-mrow">
        <Popover class="r-dh-model" label={`Model: ${summary}. ${onModel !== undefined ? "Change" : "Details"}`} {...(onModel !== undefined ? { onPress: onModel } : {})} trigger={
          <span class="r-dh-mdl" data-testid="room-drawer-model">
            <span class="r-mdl" data-testid="card-model" title={model?.id ?? configured}><ProviderMark provider={facts.provider} /><span class="r-mdl-nm" dir="auto">{model === undefined ? facts.line.text : `${facts.provider} · ${facts.line.text}`}</span></span>
            {fallback !== undefined && <span class="r-dh-fb" data-testid="room-drawer-fallback" title={fallback}>fallback</span>}
          </span>
        }>
          <p class={`r-pm-head r-prov-${facts.mark}`}><ProviderMark provider={facts.provider} /><b dir="auto">{model === undefined ? "No model confirmed yet" : facts.provider}</b></p>
          {model !== undefined && <p class="r-pm-id" dir="auto">{model.id}</p>}
          {model !== undefined && model.short !== model.id && <p dir="auto">{model.short}</p>}
          {set === true && <p>{SET_NOTE}</p>}
          {lastReply !== undefined && <p class="r-pm-id" dir="auto">Last reply: {lastReply}</p>}
          {fallback !== undefined && <p>{fallback}</p>}
          {configured !== undefined && <p class="r-pm-id" dir="auto">Configured: {configured}</p>}
          {lastUsed !== undefined && <p class="r-pm-id" dir="auto">Last used: {lastUsed}</p>}
          {noModel !== undefined && <p>{noModel}</p>}
        </Popover>
        {onModel !== undefined && <button type="button" class="r-btn r-dh-change" data-testid="drawer-model-change" aria-label="Change model" onClick={onModel}>Change</button>}
      </div>
    </div>
  );
}
