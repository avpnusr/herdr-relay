// The fixed head of the agent drawer [lc74 T1, T8; lc76]: who it is, the state, the model, the menu, expand, close. Read only: it takes no hold on the thread.
// The menu uses the drawer's `pop` state, so the drawer's Escape closes it first; the model is the shared Popover (focus, tap, hover; its own Escape).
import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { QueueAnswer } from "../../../src/shared/queueview.ts";
import type { PaneModel } from "../../../src/shared/teamfeed.ts";
import { openPanel } from "../panelstate.ts";
import { tabHref } from "../route.ts";
import { threadOf, threads } from "../threadstore.ts";
import { Popover } from "../ui/Popover.tsx";
import { ProviderMark } from "../ui/ProviderMark.tsx";
import { useSignal } from "../useSignal.ts";
import { Avatar } from "./Avatar.tsx";
import { Icon } from "./Icon.tsx";
import { configuredModelOf, modelFacts } from "./modelfacts.ts";
import { roleLine } from "./rolelabel.ts";
import { chipText, chipWord } from "./roomchip.ts";
import type { Card } from "./roomview.ts";

export type DrawerTab = "conversation" | "overview" | "activity";
export type DrawerPop = "menu" | "quick" | undefined;

export interface DrawerHeaderProps {
  card: Card; session: string; tabId: string; narrow: boolean; closeRef: RefObject<HTMLButtonElement | null>;
  wide: boolean; onWide: (wide: boolean) => void;
  queue: QueueAnswer | undefined;
  pop: DrawerPop; onPop: (pop: DrawerPop) => void;
  onTab: (tab: DrawerTab, details?: boolean) => void;
  onDetails?: () => void; // without it: the Overview tab with the details open
  onClose: () => void;
}

export function DrawerHeader({ card, session, tabId, narrow, closeRef, wide, onWide, queue, pop, onPop, onTab, onDetails, onClose }: DrawerHeaderProps) {
  const role = roleLine(card.label, card.role);
  const ts = threadOf(useSignal(threads), session, card.paneId); // validated by the store
  const paneModel: PaneModel | undefined = ts === undefined ? undefined : { pane: card.paneId, ...(ts.used !== undefined ? { used: ts.used } : {}), ...(ts.home !== undefined ? { home: ts.home } : {}) };
  // ONE rule for the model (room/modelfacts.ts): the logo from the confirmed provider only; configured and last used are text only
  const facts = modelFacts(paneModel, configuredModelOf(queue, card.role), card.model);
  const { model, fallback, configured, lastUsed } = facts;
  const summary = model === undefined ? "No model confirmed yet" : `${facts.providerName} ${model.id}${fallback !== undefined ? `. ${fallback}` : ""}`;

  const menuWrap = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const startAtEnd = useRef(false); // ArrowUp on the menu button
  const was = useRef<DrawerPop>(undefined);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = pop;
    if (pop === "menu") {
      const items = menuWrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
      items?.[startAtEnd.current ? items.length - 1 : 0]?.focus();
      startAtEnd.current = false;
    } else if (pop === undefined && (document.activeElement === null || document.activeElement === document.body)) {
      // the focused item is gone: back to the button that opened it
      (before === "menu" ? menuBtn : undefined)?.current?.focus({ preventScroll: true });
    }
  }, [pop]);
  useEffect(() => {
    if (pop !== "menu") return;
    const outside = (e: Event): void => { if (!(e.target instanceof Node && menuWrap.current?.contains(e.target) === true)) onPop(undefined); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [pop, onPop]);

  const menuKey = (e: KeyboardEvent): void => {
    if (e.key === "Tab") { onPop(undefined); return; }
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const i = items.indexOf(e.target as HTMLElement);
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };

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
          <Popover class="r-dh-model" label={`Model: ${summary}. Details`} trigger={
            <span class="r-dh-mdl" data-testid="room-drawer-model">
              <span class="r-mdl" data-testid="card-model" title={model?.id ?? configured}><ProviderMark provider={facts.provider} /><span class="r-mdl-nm" dir="auto">{facts.line.text}</span></span>
              {fallback !== undefined && <span class="r-dh-fb" data-testid="room-drawer-fallback" title={fallback}>fallback</span>}
            </span>
          }>
            <p class={`r-pm-head r-prov-${facts.mark}`}><ProviderMark provider={facts.provider} /><b dir="auto">{model === undefined ? "No model confirmed yet" : facts.providerName}</b></p>
            {model !== undefined && <p class="r-pm-id" dir="auto">{model.id}</p>}
            {model !== undefined && model.short !== model.id && <p dir="auto">{model.short}</p>}
            {fallback !== undefined && <p>{fallback}</p>}
            {configured !== undefined && <p class="r-pm-id" dir="auto">Configured: {configured}</p>}
            {lastUsed !== undefined && <p class="r-pm-id" dir="auto">Last used: {lastUsed}</p>}
          </Popover>
        </div>
      </div>
      <div class="r-dh-acts">
        <div ref={menuWrap}>
          <button type="button" class="r-dx" ref={menuBtn} data-testid="room-drawer-menu" aria-label="More actions" aria-haspopup="menu" aria-expanded={pop === "menu"} aria-controls={pop === "menu" ? "r-dh-menu" : undefined}
            onClick={() => onPop(pop === "menu" ? undefined : "menu")}
            onKeyDown={(e: KeyboardEvent) => { if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); startAtEnd.current = e.key === "ArrowUp"; onPop("menu"); }}><Icon name="more" /></button>
          {pop === "menu" && (
            <div class="r-dh-pop r-dh-menu" id="r-dh-menu" role="menu" aria-label="More actions" onKeyDown={menuKey}>
              <button type="button" role="menuitem" tabIndex={-1} data-testid="room-drawer-menu-details" onClick={() => { onPop(undefined); if (onDetails !== undefined) onDetails(); else onTab("overview", true); }}>View technical details</button>
              <button type="button" role="menuitem" tabIndex={-1} data-testid="room-drawer-menu-diagnostics" onClick={() => { onPop(undefined); openPanel("diagnostics"); }}>Open diagnostics</button>
              <a role="menuitem" tabIndex={-1} data-testid="room-drawer-menu-terminal" href={tabHref(session, tabId, card.paneId)} onClick={() => onPop(undefined)}>Open live terminal</a>
            </div>
          )}
        </div>
        {!narrow && <button type="button" class="r-dx" data-testid="room-drawer-expand" aria-label={wide ? "Restore size" : "Expand"} onClick={() => onWide(!wide)}><Icon name={wide ? "restore" : "expand"} /></button>}
        {!narrow && close}
      </div>
    </div>
  );
}
