// The foot of the 2.0 sidebar [lc67 C1-T4a, mounted by T4b]: Usage & budget (a link to #/usage), Settings, Diagnostics, Terminals, the connection and the account menu.
import { useRef, useState } from "preact/hooks";
import { Icon } from "./room/Icon.tsx";
import { openPanel } from "./panelstate.ts";
import { usageHref } from "./route.ts";
import { connection } from "./store.ts";
import type { NavEntry } from "./sidebarview.ts";
import { logoutAllLabel } from "./sidebarview.ts";
import { useDismiss } from "./useDismiss.ts";
import { useSignal } from "./useSignal.ts";

export interface SidebarFootProps {
  /** The Terminals entry (`terminalsEntry`), none without a showable session. */
  terminals: NavEntry | undefined;
  browsers: number;
  /** The Usage & budget page is the current route. */
  usageCurrent: boolean;
  /** The shell's own: closes the phone drawer and opens the panel. */
  onSettings(): void;
  onLogout(all: boolean): void;
  /** Closes the phone drawer. */
  onNavigate(): void;
}

export function SidebarFoot({ terminals, browsers, usageCurrent, onSettings, onLogout, onNavigate }: SidebarFootProps) {
  const conn = useSignal(connection);
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const close = () => setMenu(false);
  useDismiss(menu, wrap, close); // Escape or a press outside closes the menu
  const panel = (section: string) => () => { onNavigate(); openPanel(section); };
  return (
    <div class="side-foot">
      <a class={`side-i${usageCurrent ? " is-on" : ""}`} data-testid="side-usage" href={usageHref()} aria-current={usageCurrent ? "page" : undefined} onClick={onNavigate}><Icon name="usage" /><span>Usage &amp; budget</span></a>
      <button type="button" class="side-i" data-testid="settings-open" onClick={onSettings}><Icon name="settings" /><span>Settings</span></button>
      <button type="button" class="side-i" data-testid="side-diagnostics" onClick={panel("diagnostics")}><Icon name="diagnostics" /><span>Diagnostics</span></button>
      {terminals !== undefined && (
        <a class={`side-i${terminals.current ? " is-on" : ""}`} data-testid={terminals.testid} href={terminals.href}
          aria-current={terminals.current ? "page" : undefined} onClick={onNavigate}><Icon name="terminal" /><span>Terminals</span></a>
      )}
      <div class={`side-conn${conn === "up" ? "" : " is-down"}`} role="status" data-testid="sidebar-conn"><b aria-hidden="true" /><span>{conn === "up" ? "Connected" : "Reconnecting…"}</span></div>
      <div class="side-acct-wrap" ref={wrap}>
        <button type="button" class="side-i side-acct" data-testid="side-account" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          <span class="side-me" aria-hidden="true">You</span><span>Account</span><Icon name="chevron-down" />
        </button>
        {menu && (
          <div class="side-menu" role="menu" aria-label="Account menu">
            <button type="button" class="side-i" role="menuitem" data-testid="side-logout" onClick={() => { close(); onLogout(false); }}>Log out</button>
            <button type="button" class="side-i" role="menuitem" data-testid="side-logout-all" onClick={() => { close(); onLogout(true); }}>{logoutAllLabel(browsers)}</button>
          </div>
        )}
      </div>
    </div>
  );
}
