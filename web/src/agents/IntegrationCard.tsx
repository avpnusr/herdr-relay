// [w114e39fb-f1] One connected assistant: what it may do, and what the owner can do about it.
import { useRef, useState } from "preact/hooks";
import type { AgentsIntegration, AgentsStateMsg } from "../../../src/shared/agentui.ts";
import { nowMs } from "../clock.ts";
import { useConfirmFocus } from "../setup/confirmfocus.ts";
import { dateText, grantWord, lifeOf, rightsText, timeText } from "./agentslogic.ts";
import { ExtendForm, LimitsForm, NarrowForm, RotateForm, WidenForm, type Done } from "./forms.tsx";
import { opStatus, useOp } from "./useOp.ts";

const ACTS = [["widen", "Add access"], ["narrow", "Remove access"], ["limits", "Raise limits"], ["extend", "Extend"], ["rotate", "New token"]] as const;
type Act = (typeof ACTS)[number][0];
const CONSEQUENCE = {
  revoke: "Its token stops working and its unfinished requests are cancelled. Work already running goes on: stop it from the request.",
  delete: "It is removed from this list. This cannot be undone.",
} as const;
const LIFE = { active: "Active", expired: "Expired", revoked: "Revoked" } as const;

export function IntegrationCard({ it, state, onToken }: { it: AgentsIntegration; state: AgentsStateMsg; onToken(a: Done, label: string): void }) {
  const [act, setAct] = useState<Act>();
  const [ask, setAsk] = useState<"revoke" | "delete">();
  const op = useOp();
  const focus = useConfirmFocus(ask !== undefined);
  const asked = useRef<"revoke" | "delete" | undefined>(undefined);
  const begin = (a: "revoke" | "delete") => { asked.current = a; setAct(undefined); setAsk(a); };
  const now = nowMs();
  const life = lifeOf(it, now);
  // an https proxy on this computer also arrives from here (design 7)
  const local = state.listen?.publicName === undefined ? "from this computer" : "through this computer (its own programs or its https proxy)";
  const done = (a: Done) => { setAct(undefined); if (a.clientToken !== undefined) onToken(a, it.label); };
  const open = (a: Act) => { setAsk(undefined); setAct(act === a ? undefined : a); };
  const confirm = () => {
    if (ask !== undefined) op.run((id) => ({ t: `agents.${ask}`, op: id, integration: it.id }));
    focus.closing("row"); // the button that asked is gone once it is revoked or deleted
    setAsk(undefined);
  };
  return (
    <li class="ag-card" ref={focus.row} tabIndex={-1} data-testid={`agents-card-${it.id}`}>
      <p class="ag-head"><strong dir="auto">{it.label}</strong><span class="ag-tag" data-life={life}>{LIFE[life]}</span></p>
      <p class="ag-note">
        {life === "revoked" ? `Revoked ${dateText(it.revokedAt!)}` : `${life === "expired" ? "Expired" : "Expires"} ${dateText(it.expiresAt)}`}
        {" · "}{it.lastUse === undefined ? "Not used yet" : `Last used ${timeText(it.lastUse.at)} ${it.lastUse.peer === "proxy" ? "through the proxy" : local}`}
      </p>
      {it.previousTokenEndsAt !== undefined && it.previousTokenEndsAt > now && <p class="ag-note">The old token still works until {timeText(it.previousTokenEndsAt)}.</p>}
      <p class="ag-note">Open requests {it.openNow} of {it.limits.open} · new today {it.dayNow} of {it.limits.perDay}</p>
      {it.grants.length === 0 ? <p class="ag-note">No session is granted: it can do nothing.</p> : (
        <ul class="ag-grants">
          {it.grants.map((g) => {
            const word = grantWord(g.state, state.on);
            return <li key={g.sid}><b dir="auto">{g.session}</b> {word !== undefined && <span class="ag-tag" data-grant={g.state}>{word}</span>}<br />{rightsText(g.scopes)}</li>;
          })}
        </ul>
      )}
      <div class="ag-actions">
        {life !== "revoked" && ACTS.map(([a, label]) => (
          <button key={a} type="button" data-testid={`agents-act-${a}`} aria-label={`${label}: ${it.label}`} aria-expanded={act === a ? "true" : "false"} onClick={() => open(a)}>{label}</button>
        ))}
        {life !== "revoked" && <button type="button" ref={asked.current === "revoke" ? focus.start : undefined} data-testid="agents-revoke" aria-label={`Revoke: ${it.label}`} onClick={() => begin("revoke")}>Revoke</button>}
        {life !== "active" && <button type="button" ref={asked.current === "delete" ? focus.start : undefined} data-testid="agents-delete" aria-label={`Delete: ${it.label}`} onClick={() => begin("delete")}>Delete</button>}
      </div>
      {ask !== undefined && (
        <div class="ag-ask" role="group" aria-label="Confirm">
          <p id={`ag-ask-${it.id}`}>{CONSEQUENCE[ask]}</p>
          <div class="ag-actions">
            <button type="button" ref={focus.yes} data-testid="agents-confirm" aria-describedby={`ag-ask-${it.id}`} class="ag-danger" onClick={confirm}>{ask === "revoke" ? "Revoke it" : "Delete it"}</button>
            <button type="button" onClick={() => { focus.closing("start"); setAsk(undefined); }}>Keep it</button>
          </div>
        </div>
      )}
      {opStatus(op)}
      {act === "widen" && <WidenForm it={it} sessions={state.sessions} switchedOn={state.on} onDone={done} />}
      {act === "narrow" && <NarrowForm it={it} switchedOn={state.on} />}
      {/* new limits start the form again, so the rev sent is the rev of the values shown */}
      {act === "limits" && <LimitsForm key={`${it.limits.open}-${it.limits.perDay}`} it={it} onDone={done} />}
      {act === "extend" && <ExtendForm it={it} onDone={done} />}
      {act === "rotate" && <RotateForm it={it} onDone={done} />}
    </li>
  );
}
