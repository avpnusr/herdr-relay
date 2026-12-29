// The terminals page [lc63 T1a-5]: the team room frame and the tab strip over the main area. Only a tab route renders it; Ideas and Timeline have their own pages without a strip, and the queue is a view of the room.
import { MainArea } from "./MainArea.tsx";
import { tabRows, type Selection } from "./shellstate.ts";
import { TabStrip } from "./TabStrip.tsx";
import { TerminalsFrame } from "./TerminalsFrame.tsx";
import { SignInBar } from "./providers/signinway.tsx";
import type { SessionTree } from "../../src/shared/protocol.ts";
import { SETUP_SIGNIN_SESSION_RE } from "../../src/shared/setup.ts";

export function TerminalsPage({ session, tab, pane, tree, sel, drawerOpen, onDrawer }: { session: string; tab: string; pane?: string; tree: SessionTree | undefined; sel: Selection; drawerOpen: boolean; onDrawer(): void }) {
  return (
    <>
      {SETUP_SIGNIN_SESSION_RE.test(session) && <SignInBar session={session} />}
      <TerminalsFrame session={session} tree={tree} sel={sel} />
      <TabStrip session={session} tabs={tabRows(tree, sel)} sel={sel} drawerOpen={drawerOpen} onDrawer={onDrawer} />
      <MainArea session={session} tab={tab} pane={pane} />
    </>
  );
}
