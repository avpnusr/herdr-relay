// What a chosen command item does [lc67 C2-T3]. The caller closes the menu FIRST; the dependencies are the Shell's own functions (a test passes stubs).
import type { CommandRun } from "./commanditems.ts";
import { openAgent } from "./room/openagent.ts";
import { askRoom } from "./room/roomrequest.ts";
import { roomHref, roomQueueHref } from "./route.ts";
import { openAssign } from "./work/workclient.ts";

export interface RunDeps {
  setHash(hash: string): void;
  newSession(): void;
  settings(): void;
  panel(section: string): void;
  signOut(): void;
  agent(session: string, pane: string): void;
}

/** The real `setHash`: one history entry, like a link click. */
export const assignHash = (hash: string): void => { location.hash = hash; };

export function runCommand(run: CommandRun, d: RunDeps): void {
  if ("href" in run) { if (run.href.startsWith("#/")) d.setHash(run.href); return; } // only an in-app hash is ever assigned
  switch (run.call) {
    case "newSession": return d.newSession();
    case "settings": return d.settings();
    case "signout": return d.signOut();
    case "panel": return d.panel(run.arg);
    case "agent": return d.agent(run.session, run.pane);
    case "reports": return askRoom("reports", run.session, roomQueueHref(run.session), d.setHash);
    case "models": return askRoom("models", run.session, roomHref(run.session), d.setHash);
    case "assign": return openAssign(run.session);
    case "bookmark": openAgent(run.session, run.pane, Date.now(), run.key); return d.setHash(roomHref(run.session));
  }
}
