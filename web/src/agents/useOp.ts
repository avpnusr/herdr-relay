// [w114e39fb-f1] One socket action: its op, and what became of it.
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AgentsClientMsg } from "../../../src/shared/agentui.ts";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { agents, agentsIo, newOp } from "./agentsclient.ts";
import { RESULT_WORDS } from "./agentslogic.ts";

/** A button is never disabled by this: an action that takes access away must stay usable, and each click has its own op. */
export function useOp() {
  const { results, refused } = useSignal(agents);
  const conn = useSignal(connection);
  const [sent, setSent] = useState<{ op: string; lost: boolean }>();
  const lose = () => setSent((s) => s && { ...s, lost: true });
  // a socket answer is not replayed: after a lost connection, or a refusal that names no op, none is sure to come
  useEffect(() => { if (conn !== "up") lose(); }, [conn]);
  useEffect(() => { if (refused !== undefined) lose(); }, [refused]);
  const mine = sent === undefined ? undefined : results?.[sent.op];
  return {
    waiting: sent !== undefined && mine === undefined && !sent.lost,
    done: mine?.ok === true,
    code: mine !== undefined && !mine.ok ? mine.code : undefined,
    problem: mine !== undefined ? (mine.ok ? undefined : RESULT_WORDS[mine.code]) : sent?.lost ? "No answer: it is not known whether this arrived." : undefined,
    run(msg: (op: string) => AgentsClientMsg): void {
      const op = newOp();
      setSent({ op, lost: false });
      if (!agentsIo.send(msg(op))) setSent({ op, lost: true });
    },
  };
}

export const opStatus = (op: ReturnType<typeof useOp>) =>
  op.problem !== undefined ? h("p", { class: "ag-bad", role: "alert" }, op.problem) : op.done ? h("p", { class: "ag-note", role: "status" }, "Done.")
    : op.waiting ? h("p", { class: "ag-note", role: "status" }, "Sent. Waiting for Relay's answer.") : null;
