// Shared rig for the thread/feed store tests [lc64 F4a]: a captured send seam, a visibility seam, mocked timers and a one-pane tree. Test helper, not shipped code.
import { mock } from "node:test";
import type { ClientMsg, PaneNode } from "../../src/shared/protocol.ts";
import { diagEnv } from "./diag.ts";
import { resetOnLogout, setConnection, setTransport, trees } from "./store.ts";

const origEnv = { ...diagEnv };
export const rig = { sent: [] as ClientMsg[], visible: true, up: true, listeners: new Set<() => void>() };

export function setup(): void {
  resetOnLogout();
  Object.assign(rig, { sent: [], visible: true, up: true, listeners: new Set<() => void>() });
  diagEnv.visible = () => rig.visible;
  diagEnv.onChange = (fn) => { rig.listeners.add(fn); return () => { rig.listeners.delete(fn); }; };
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  setTransport({ send: (m) => { if (rig.up) rig.sent.push(m); return rig.up; } });
  setConnection("up");
}
export function teardown(): void { mock.timers.reset(); resetOnLogout(); Object.assign(diagEnv, origEnv); }
export const setVisible = (v: boolean): void => { rig.visible = v; for (const f of [...rig.listeners]) f(); };
export const asks = (t: string): number => rig.sent.filter((m) => m.t === t).length;

export function putTree(session: string, pane: string, agent: string | undefined, instance = "inst-1"): void {
  const node: PaneNode = { paneId: pane, tabId: "t1", workspaceId: "w1", cwd: "/x", title: "t", ...(agent !== undefined ? { agent } : {}) };
  const panes = { ...(trees.get().get(session)?.panes ?? {}), [pane]: node };
  trees.set(new Map(trees.get()).set(session, { name: session, instance, workspaces: [], panes }));
}
