// [w114e39fb-f2f] One request's view: asked for when shown, after a reconnect and when its row in the state differs from what is shown.
import { useEffect } from "preact/hooks";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { agents, agentsIo } from "./agentsclient.ts";

/** `id` undefined: only the state is subscribed. */
export function useRequest(id: string | undefined) {
  const { state: s, view: got, noView } = useSignal(agents);
  const conn = useSignal(connection);
  const view = id !== undefined && got?.id === id ? got : undefined;
  const row = s?.requests.find((r) => r.id === id);
  const ask = () => { if (id !== undefined) agentsIo.send({ t: "agents.request", id }); };
  useEffect(() => { if (conn === "up") agentsIo.send({ t: "agents.sub" }); }, [conn]);
  useEffect(() => { if (conn === "up") ask(); }, [conn, id]);
  // the state carries no text: a row that differs from what is shown means read it again
  useEffect(() => {
    if (row !== undefined && view !== undefined && (row.rev !== view.rev || row.state !== view.state || row.updatedAt !== view.updatedAt)) ask();
  }, [row?.rev, row?.state, row?.updatedAt, view?.rev, view?.state, view?.updatedAt]);
  return { view, row, noView: noView !== undefined && noView.id === id ? noView.text : undefined, conn, ask };
}
