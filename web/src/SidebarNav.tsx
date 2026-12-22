// The workspace navigation of the sidebar [lc63 T1a-2a, 2.0 look lc67 C1-T4b]: plain links to the places of the selected session (what `workspaceEntries` lists). No handler but the drawer closing.
import type { WorkspaceEntry } from "./sidebarview.ts";
import { Icon } from "./room/Icon.tsx";

export function SidebarNav({ entries, onNavigate }: { entries: WorkspaceEntry[]; onNavigate(): void }) {
  if (entries.length === 0) return null;
  return (
    <section class="side-nav" aria-label="workspace">
      <div class="side-sec"><span class="lbl">Workspace</span></div>
      {entries.map((e) => (
        <a key={e.testid} class={`side-i${e.current ? " is-on" : ""}`} data-testid={e.testid} href={e.href} aria-current={e.current ? "page" : undefined} onClick={onNavigate}>
          <Icon name={e.icon} />
          <span class="lbl">{e.label}</span>
          {e.count !== undefined && <span class="side-bdg" data-testid={`${e.testid}-count`}>{e.count}</span>}
        </a>
      ))}
    </section>
  );
}
