// [w114e39fb-f2] #/agents/<request id>: one request from a connected assistant, and the owner's decision (design 9.1, 10, 11).
// Every word of a client (title, text, label, file name) is a text node. Only the actions the view lists get a button; Withdraw stands on every release.
import { useEffect, useState } from "preact/hooks";
import type { AgentsRequestMsg, AgentsStateMsg } from "../../../src/shared/agentui.ts";
import { openPanel } from "../panelstate.ts";
import { buttonClass } from "../ui/uiview.ts";
import { useSignal } from "../useSignal.ts";
import { agents } from "./agentsclient.ts";
import { ACTION_WORDS, CANCEL_EFFECT, CANCEL_STOPPED, dateText, NOTE_WORDS, rightsText, stateWords, textSize, timeText, unconfirmed } from "./agentslogic.ts";
import { useOp } from "./useOp.ts";
import { readStatus, useRelease } from "./useRelease.tsx";
import { useRequest } from "./useRequest.ts";
import "./agents.css";

type Op = ReturnType<typeof useOp>;

function facts(v: AgentsRequestMsg, s: AgentsStateMsg | undefined) {
  const who = s?.integrations.find((i) => i.id === v.integration);
  const grant = who?.grants.find((g) => g.sid === v.sid);
  const rows: [string, string | undefined][] = [
    ["From", v.label ?? "Deleted assistant"],
    ["Session", v.session],
    ["Its rights there", grant === undefined ? undefined : rightsText(grant.scopes)],
    ["Its limits", who === undefined ? undefined : `${who.limits.open} open requests at once (now ${who.openNow}), ${who.limits.perDay} new a day (today ${who.dayNow})`],
    ["Its access ends", who === undefined ? undefined : dateText(who.expiresAt)],
    ["Received", timeText(v.createdAt)],
    ["Expires", v.expiresAt === null ? undefined : timeText(v.expiresAt)],
    ["Priority", v.content?.priority],
    ["Parts done", v.progress === undefined ? undefined : `${v.progress.partsDone} of ${v.progress.partsTotal}`],
  ];
  return <dl class="ag-facts">{rows.map(([k, x]) => x !== undefined && <div key={k}><dt>{k}</dt><dd dir="auto">{x}</dd></div>)}</dl>;
}

export function RequestPage({ id }: { id: string }) {
  const { state: s } = useSignal(agents);
  const { view, row, noView, conn, ask } = useRequest(id);
  const act = useOp(), take = useOp(); // `take`: Stop, so its answer is not lost to another button
  const release = useRelease(view, ask, { title: "Files", link: true });
  const [how, setHow] = useState<string>();
  const [reviewer, setReviewer] = useState<string>();
  const [askClose, setAskClose] = useState(false);
  for (const op of [act, take]) useEffect(() => { if (op.done || op.code === "changed") ask(); }, [op.done, op.code]);

  const has = (a: AgentsRequestMsg["actions"][number]) => view?.actions.includes(a) === true;
  const run = (name: string, op: Op, msg: Parameters<Op["run"]>[0]) => { setHow(name); op.run(msg); };

  const body = (v: AgentsRequestMsg) => {
    const c = v.content;
    const chosen = reviewer !== undefined && (reviewer === "" || v.reviewers.some((r) => r.key === reviewer))
      ? reviewer
      : c?.review ? (v.reviewers.find((r) => r.key === "reviewer") ?? v.reviewers[0])?.key ?? "" : "";
    const resolve = (name: "running" | "again" | "close") => run(name, act, (op) => ({ t: "agents.resolve", op, id, rev: v.rev, how: name }));
    const approval = v.approval;
    return (
      <>
        <h2 dir="auto">{c?.title ?? "Text not available"}</h2>
        <p role="status">{[stateWords(v.state, row?.workUnread), v.requiredAction === null ? undefined : ACTION_WORDS[v.requiredAction], v.note === undefined ? undefined : NOTE_WORDS[v.note], unconfirmed(v.state, v.delivery)].filter(Boolean).join(" · ")}</p>
        <p class="ag-warn">It runs with your user's rights on this computer. A spend limit is only a soft brake.</p>
        {facts(v, s)}
        {c === null ? <p class="ag-bad">The request's text is lost or cannot be shown, so it cannot be approved.</p> : (
          <>
            <h3>Request</h3>
            <p class="ag-note">{textSize(c.brief)}</p>
            <div class="ag-text" dir="auto">{c.brief}</div>
            {c.expectedOutcome !== "" && <><h3>Expected outcome</h3><p class="ag-note">{textSize(c.expectedOutcome)}</p><div class="ag-text" dir="auto">{c.expectedOutcome}</div></>}
            {c.review && <p class="ag-note">The assistant asks for an independent review.</p>}
          </>
        )}
        {approval !== undefined && <p class="ag-note" dir="auto">Approved {timeText(approval.at)}: {approval.closeApproval ? "your approval is required before closing" : "it closes without your approval"}, {approval.reviewer === undefined ? "no reviewer" : `reviewer ${v.reviewers.find((r) => r.key === approval.reviewer)?.name ?? approval.reviewer}`}.</p>}
        {v.cancel !== undefined && <p class="ag-note">Cancel asked by {v.cancel.by === "owner" ? "you" : "the assistant"} on {timeText(v.cancel.at)}. {[v.cancel.effect === undefined ? undefined : CANCEL_EFFECT[v.cancel.effect], v.cancel.stopped === undefined ? undefined : CANCEL_STOPPED[v.cancel.stopped]].filter(Boolean).join(" ")}</p>}

        {has("approve") && v.digest !== undefined && (
          <div class="ag-block" data-held={reviewer === undefined ? undefined : ""}>
            {v.reviewers.length > 0 && (
              <label class="ag-field">
                <span>Reviewer</span>
                <select data-testid="agents-reviewer" value={chosen} onChange={(e) => setReviewer((e.target as HTMLSelectElement).value)}>
                  <option value="">No reviewer</option>
                  {v.reviewers.map((r) => <option key={r.key} value={r.key}>{r.name} ({r.role})</option>)}
                </select>
              </label>
            )}
            <label class="ag-tick"><input type="checkbox" data-testid="agents-ask-close" checked={askClose} onChange={(e) => setAskClose((e.target as HTMLInputElement).checked)} />Require my approval before closing</label>
            <div class="ag-actions">
              <button type="button" class={buttonClass("primary")} data-testid="agents-approve" disabled={act.waiting}
                onClick={() => run("approve", act, (op) => ({ t: "agents.approve", op, id, rev: v.rev, digest: v.digest!, closeApproval: askClose, ...(chosen !== "" ? { reviewer: chosen } : {}) }))}>Approve</button>
            </div>
          </div>
        )}
        {(has("running") || has("again") || has("close")) && (
          <div class="ag-block">
            <p class="ag-note">Relay cannot tell what happened. It is running: wait for the result. Ask me again: back to your approval. Close: end it as failed.</p>
            <div class="ag-actions">
              {has("running") && <button type="button" data-testid="agents-running" disabled={act.waiting} onClick={() => resolve("running")}>It is running</button>}
              {has("again") && <button type="button" data-testid="agents-again" disabled={act.waiting} onClick={() => resolve("again")}>Ask me again</button>}
              {has("close") && <button type="button" data-testid="agents-close" onClick={() => resolve("close")}>Close</button>}
            </div>
          </div>
        )}
        {has("stop") && (
          <div class="ag-block">
            <div class="ag-actions"><button type="button" data-testid="agents-stop" onClick={() => run("stop", take, (op) => ({ t: "agents.stop", op, id }))}>Stop</button></div>
            <p class="ag-note">Sends the lead a stop for this work.</p>
          </div>
        )}
        {release.files}
        {release.released}
        {v.more === true && <p class="ag-note">Not every file is listed.</p>}

        {release.status}
        {readStatus(act)}
        {readStatus(take)}
        {act.done && (how === "again" || how === "close") && <p class="ag-note" role="status">If the old assignment is still on the board, mark it as done there.</p>}
        {has("reject") && (
          // far from Approve on purpose: a rejection is final
          <div class="ag-reject">
            <button type="button" data-testid="agents-reject" onClick={() => run("reject", act, (op) => ({ t: "agents.reject", op, id, rev: v.rev }))}>Reject</button>
            <p class="ag-note">Ends the request. The assistant sees it was rejected.</p>
          </div>
        )}
      </>
    );
  };

  return (
    <div class="main-area ag ag-page" data-testid="agents-page">
      <div class="ag-actions"><button type="button" data-testid="agents-back" onClick={() => openPanel("integrations")}>All integrations</button></div>
      {conn !== "up" && <p class="ag-bad" role="status">Not connected: what is shown may be out of date.</p>}
      {noView !== undefined && (
        <>
          <p class="ag-bad" role="alert">{noView}</p>
          <div class="ag-actions"><button type="button" data-testid="agents-retry" onClick={ask}>Try again</button></div>
        </>
      )}
      {view !== undefined ? body(view) : noView === undefined && <p class="ag-note" role="status">Waiting for Relay's answer…</p>}
    </div>
  );
}
