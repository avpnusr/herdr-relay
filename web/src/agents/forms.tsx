// [w114e39fb-f1] The forms. The left column of design 8.2 asks for the login token in the same step (LoginConfirm); narrowing goes over the socket.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AGENT_API_SCOPES, NEW_REQUESTS_DAY_CLIENT_MAX, OPEN_REQUESTS_CLIENT_MAX, type AgentScope } from "../../../src/shared/agentapi.ts";
import {
  AGENTS_DAYS_MAX, AGENTS_GRANTS_MAX, AGENTS_LABEL_MAX, AGENTS_OVERLAP_HOURS, AGENTS_PORT_MAX, AGENTS_PORT_MIN, AGENTS_PROXIES_MAX, parseAgentsChangeBody,
  type AgentsChange, type AgentsIntegration, type AgentsListen, type AgentsProxy, type AgentsSessionGrant, type AgentsStateMsg,
} from "../../../src/shared/agentui.ts";
import { nowMs } from "../clock.ts";
import { buttonClass } from "../ui/uiview.ts";
import { sendChange, type ChangeAnswer } from "./agentsclient.ts";
import { addresses, grantWord, PROXY_WHY, RIGHTS, whole } from "./agentslogic.ts";
import { opStatus, useOp } from "./useOp.ts";

export type Done = Extract<ChangeAnswer, { ok: true }>;
const DAY = 86_400_000;
const input = (set: (v: string) => void) => (e: Event) => set((e.target as HTMLInputElement).value);

/**
 * The login token and the button of one change. The token stays in the field, is read at the click, emptied, and sent once.
 * `change` returns what to send, or why the form is not ready.
 */
export function LoginConfirm({ label, change, onDone }: { label: string; change(): AgentsChange | string; onDone(a: Done): void }) {
  const box = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(false);
  useEffect(() => () => { if (box.current) box.current.value = ""; }, []); // leaving with a typed token
  const submit = async (e: Event) => {
    e.preventDefault();
    const el = box.current;
    if (el === null || sending.current) return;
    const c = change();
    if (typeof c === "string") { setProblem(c); return; }
    const loginToken = el.value;
    if (loginToken === "") { setProblem("Enter your login token."); return; }
    el.value = "";
    // the server refuses a wrong shape without saying which field; nothing secret is checked twice
    if (parseAgentsChangeBody(JSON.stringify({ loginToken, change: c })) === undefined) { setProblem("Check the fields: a value is not allowed."); return; }
    sending.current = true;
    setBusy(true);
    setProblem(undefined);
    setSaved(false);
    const a = await sendChange(loginToken, c);
    sending.current = false;
    setBusy(false);
    if (a.ok) { setSaved(true); onDone(a); }
    else setProblem(a.text);
  };
  return (
    <form class="ag-confirm" onSubmit={submit}>
      <label class="ag-field">
        <span>Your Relay login token</span>
        <input ref={box} type="password" autocomplete="off" autocapitalize="off" spellcheck={false} data-testid="agents-login" />
      </label>
      {problem !== undefined && <p class="ag-bad" role="alert">{problem}</p>}
      <button type="submit" class={buttonClass("primary")} disabled={busy}>{busy ? "Sending…" : label}</button>
      {saved && <p class="ag-note" role="status">Saved.</p>}
    </form>
  );
}

function Field({ label, children }: { label: string; children: ComponentChildren }) {
  return <label class="ag-field"><span>{label}</span>{children}</label>;
}

type Ticks = Record<string, boolean>;
const tickKey = (key: string, scope: AgentScope): string => `${key}-${scope}`;

/** Rights per row, as checkboxes (a plain function: it has no state of its own). `key` is the session name, or the grant's sid. */
function rights(rows: { key: string; session: string; note?: string; scopes: readonly AgentScope[] }[], ticks: (key: string, scope: AgentScope) => boolean, set: (key: string, scope: AgentScope, on: boolean) => void) {
  return (
    <>
      {rows.map((r) => (
        <fieldset key={r.key} class="ag-rights">
          <legend dir="auto">{r.session}{r.note !== undefined && <small> ({r.note})</small>}</legend>
          {r.scopes.map((s) => (
            <label key={s} class="ag-tick">
              <input type="checkbox" data-testid={`agents-grant-${tickKey(r.key, s)}`} checked={ticks(r.key, s)} onChange={(e) => set(r.key, s, (e.target as HTMLInputElement).checked)} />
              <span>{RIGHTS[s]}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </>
  );
}
const picked = (rows: { session: string; scopes: readonly AgentScope[] }[], ticks: Ticks): AgentsSessionGrant[] =>
  rows.map((r) => ({ session: r.session, scopes: r.scopes.filter((s) => ticks[tickKey(r.session, s)] === true) })).filter((g) => g.scopes.length > 0);
const notReady = (ready: boolean): { note?: string } => (ready ? {} : { note: "not ready" });

const daysProblem = `Days: a number from 1 to ${AGENTS_DAYS_MAX}.`;
const limitsProblem = `Limits: open requests 1 to ${OPEN_REQUESTS_CLIENT_MAX}, new requests a day 1 to ${NEW_REQUESTS_DAY_CLIENT_MAX}.`;

export function AddForm({ sessions, onDone }: { sessions: AgentsStateMsg["sessions"]; onDone(a: Done, label: string): void }) {
  const [label, setLabel] = useState("");
  const [days, setDays] = useState("90");
  const [open, setOpen] = useState("");
  const [perDay, setPerDay] = useState("");
  const [ticks, setTicks] = useState<Ticks>({});
  const rows = sessions.map((s) => ({ key: s.name, session: s.name, ...notReady(s.ready), scopes: AGENT_API_SCOPES }));
  const change = (): AgentsChange | string => {
    if (label.trim() === "") return "Give the assistant a name.";
    const d = whole(days, 1, AGENTS_DAYS_MAX);
    if (d === undefined) return daysProblem;
    const grants = picked(rows, ticks);
    if (grants.length > AGENTS_GRANTS_MAX) return `At most ${AGENTS_GRANTS_MAX} sessions.`;
    if ((open === "") !== (perDay === "")) return "Give both limits, or leave both empty.";
    const o = whole(open, 1, OPEN_REQUESTS_CLIENT_MAX), p = whole(perDay, 1, NEW_REQUESTS_DAY_CLIENT_MAX);
    if (open !== "" && (o === undefined || p === undefined)) return limitsProblem;
    return { kind: "create", label: label.trim(), days: d, grants, ...(o !== undefined && p !== undefined ? { limits: { open: o, perDay: p } } : {}) };
  };
  return (
    <div class="ag-form">
      <Field label="Name"><input type="text" data-testid="agents-add-label" maxLength={AGENTS_LABEL_MAX} autocomplete="off" value={label} onInput={input(setLabel)} /></Field>
      <Field label="Token is valid for (days)"><input type="number" inputMode="numeric" data-testid="agents-add-days" min={1} max={AGENTS_DAYS_MAX} value={days} onInput={input(setDays)} /></Field>
      {rights(rows, (s, c) => ticks[tickKey(s, c)] === true, (s, c, on) => setTicks((t) => ({ ...t, [tickKey(s, c)]: on })))}
      <Field label="Open requests at once (empty: default)"><input type="number" inputMode="numeric" data-testid="agents-add-open" min={1} max={OPEN_REQUESTS_CLIENT_MAX} value={open} onInput={input(setOpen)} /></Field>
      <Field label="New requests a day (empty: default)"><input type="number" inputMode="numeric" data-testid="agents-add-perDay" min={1} max={NEW_REQUESTS_DAY_CLIENT_MAX} value={perDay} onInput={input(setPerDay)} /></Field>
      <LoginConfirm label="Add assistant" change={change} onDone={(a) => onDone(a, label.trim())} />
    </div>
  );
}

interface CardForm { it: AgentsIntegration; onDone(a: Done): void }
const target = (it: AgentsIntegration) => ({ integration: it.id, rev: it.rev });

export function WidenForm({ it, sessions, switchedOn, onDone }: CardForm & { sessions: AgentsStateMsg["sessions"]; switchedOn: boolean }) {
  const [ticks, setTicks] = useState<Ticks>({});
  const rows = sessions
    .map((s) => ({ key: s.name, session: s.name, ...notReady(s.ready), scopes: AGENT_API_SCOPES.filter((c) => !it.grants.some((g) => g.session === s.name && g.state !== "ended" && g.scopes.includes(c))) }))
    .filter((r) => r.scopes.length > 0);
  const change = (): AgentsChange | string => {
    const grants = picked(rows, ticks);
    return grants.length === 0 ? "Choose at least one right to add." : { kind: "widen", ...target(it), grants };
  };
  // while off Relay may have no session list: an empty form then says nothing about what is left
  if (rows.length === 0) return <p class="ag-note">{switchedOn ? "There is nothing left to add." : "Turn Integrations on to add access."}</p>;
  return (
    <div class="ag-form">
      {rights(rows, (s, c) => ticks[tickKey(s, c)] === true, (s, c, on) => setTicks((t) => ({ ...t, [tickKey(s, c)]: on })))}
      <LoginConfirm label="Add access" change={change} onDone={onDone} />
    </div>
  );
}

export function ExtendForm({ it, onDone }: CardForm) {
  const [days, setDays] = useState("90");
  const change = (): AgentsChange | string => {
    const d = whole(days, 1, AGENTS_DAYS_MAX);
    if (d === undefined) return daysProblem;
    if (nowMs() + d * DAY <= it.expiresAt) return "That is sooner than the current end. Use Remove access.";
    return { kind: "extend", ...target(it), days: d };
  };
  return (
    <div class="ag-form">
      <Field label="Valid for this many days from now"><input type="number" inputMode="numeric" data-testid="agents-extend-days" min={1} max={AGENTS_DAYS_MAX} value={days} onInput={input(setDays)} /></Field>
      <LoginConfirm label="Extend" change={change} onDone={onDone} />
    </div>
  );
}

const OVERLAP = { 0: "at once", 1: "after 1 hour", 24: "after 24 hours" } as const;

export function RotateForm({ it, onDone }: CardForm) {
  const [overlap, setOverlap] = useState("0");
  const [days, setDays] = useState("");
  const change = (): AgentsChange | string => {
    const d = whole(days, 1, AGENTS_DAYS_MAX);
    if (days !== "" && d === undefined) return daysProblem;
    return { kind: "rotate", ...target(it), overlapHours: Number(overlap) as (typeof AGENTS_OVERLAP_HOURS)[number], ...(d !== undefined ? { days: d } : {}) };
  };
  return (
    <div class="ag-form">
      <Field label="The old token stops">
        <select data-testid="agents-rotate-overlap" value={overlap} onChange={input(setOverlap)}>
          {AGENTS_OVERLAP_HOURS.map((h) => <option key={h} value={String(h)}>{OVERLAP[h]}</option>)}
        </select>
      </Field>
      <p class="ag-note">This does not extend the assistant's own access. Use Extend for that.</p>
      <Field label="New token is valid for (days, empty: default)"><input type="number" inputMode="numeric" data-testid="agents-rotate-days" min={1} max={AGENTS_DAYS_MAX} value={days} onInput={input(setDays)} /></Field>
      <LoginConfirm label="Make a new token" change={change} onDone={onDone} />
    </div>
  );
}

export function LimitsForm({ it, onDone }: CardForm) {
  const [open, setOpen] = useState(String(it.limits.open));
  const [perDay, setPerDay] = useState(String(it.limits.perDay));
  const change = (): AgentsChange | string => {
    const o = whole(open, 1, OPEN_REQUESTS_CLIENT_MAX), p = whole(perDay, 1, NEW_REQUESTS_DAY_CLIENT_MAX);
    return o === undefined || p === undefined ? limitsProblem : { kind: "limits", ...target(it), open: o, perDay: p };
  };
  return (
    <div class="ag-form">
      <Field label="Open requests at once"><input type="number" inputMode="numeric" data-testid="agents-limits-open" min={1} max={OPEN_REQUESTS_CLIENT_MAX} value={open} onInput={input(setOpen)} /></Field>
      <Field label="New requests a day"><input type="number" inputMode="numeric" data-testid="agents-limits-perDay" min={1} max={NEW_REQUESTS_DAY_CLIENT_MAX} value={perDay} onInput={input(setPerDay)} /></Field>
      <LoginConfirm label="Set limits" change={change} onDone={onDone} />
    </div>
  );
}

/** Less access only, so the logged-in browser is enough. Empty fields change nothing. */
export function NarrowForm({ it, switchedOn }: { it: AgentsIntegration; switchedOn: boolean }) {
  const [off, setOff] = useState<Ticks>({});
  const [open, setOpen] = useState("");
  const [perDay, setPerDay] = useState("");
  const [days, setDays] = useState("");
  const [problem, setProblem] = useState<string>();
  const op = useOp();
  // days left in the field would refuse the next removal ("not sooner than now")
  useEffect(() => { if (op.done) { setOpen(""); setPerDay(""); setDays(""); } }, [op.done]);
  const save = () => {
    const o = open === "" ? it.limits.open : whole(open, 1, OPEN_REQUESTS_CLIENT_MAX);
    const p = perDay === "" ? it.limits.perDay : whole(perDay, 1, NEW_REQUESTS_DAY_CLIENT_MAX);
    if (o === undefined || p === undefined) { setProblem(limitsProblem); return; }
    if (o > it.limits.open || p > it.limits.perDay) { setProblem("To allow more, use Raise limits."); return; }
    const d = whole(days, 1, AGENTS_DAYS_MAX);
    if (days !== "" && d === undefined) { setProblem(daysProblem); return; }
    const expiresAt = d === undefined ? undefined : nowMs() + d * DAY;
    if (expiresAt !== undefined && expiresAt >= it.expiresAt) { setProblem("That is not sooner than now. To allow longer, use Extend."); return; }
    const cut = it.grants.some((g) => g.scopes.some((s) => off[tickKey(g.sid, s)] === true));
    const grants = it.grants.map((g) => ({ sid: g.sid, scopes: g.scopes.filter((s) => off[tickKey(g.sid, s)] !== true) })).filter((g) => g.scopes.length > 0);
    const limits = o < it.limits.open || p < it.limits.perDay ? { open: o, perDay: p } : undefined;
    if (!cut && limits === undefined && expiresAt === undefined) { setProblem("Nothing to remove yet."); return; }
    setProblem(undefined);
    op.run((id) => ({ t: "agents.narrow", op: id, ...target(it), ...(cut ? { grants } : {}), ...(limits !== undefined ? { limits } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}) }));
  };
  return (
    <div class="ag-form">
      <p class="ag-note">Untick what it should lose. Approved requests that have not started are not sent. Work already running goes on: stop it from the request.</p>
      {rights(it.grants.map((g) => ({ key: g.sid, session: g.session, note: grantWord(g.state, switchedOn), scopes: g.scopes })), (k, c) => off[tickKey(k, c)] !== true, (k, c, on) => setOff((t) => ({ ...t, [tickKey(k, c)]: !on })))}
      <Field label="Open requests at once (empty: unchanged)"><input type="number" inputMode="numeric" data-testid="agents-narrow-open" min={1} max={it.limits.open} value={open} onInput={input(setOpen)} /></Field>
      <Field label="New requests a day (empty: unchanged)"><input type="number" inputMode="numeric" data-testid="agents-narrow-perDay" min={1} max={it.limits.perDay} value={perDay} onInput={input(setPerDay)} /></Field>
      <Field label="End it sooner: in this many days (empty: unchanged)"><input type="number" inputMode="numeric" data-testid="agents-narrow-days" min={1} max={AGENTS_DAYS_MAX} value={days} onInput={input(setDays)} /></Field>
      {problem !== undefined && <p class="ag-bad" role="alert">{problem}</p>}
      {opStatus(op)}
      <button type="button" class={buttonClass("primary")} data-testid="agents-narrow-save" onClick={save}>Remove access</button>
    </div>
  );
}

export function ListenForm({ listen, proxy, remoteOn, onDone }: { listen: AgentsListen | undefined; proxy: AgentsProxy; remoteOn?: boolean; onDone(a: Done): void }) {
  const [port, setPort] = useState(listen === undefined ? "" : String(listen.port));
  const [name, setName] = useState(listen?.publicName ?? "");
  const [proxies, setProxies] = useState(listen?.proxies.join(", ") ?? "");
  const change = (): AgentsChange | string => {
    const n = whole(port, AGENTS_PORT_MIN, AGENTS_PORT_MAX);
    if (n === undefined) return `Port: a number from ${AGENTS_PORT_MIN} to ${AGENTS_PORT_MAX}.`;
    const list = addresses(proxies);
    if (list.length > AGENTS_PROXIES_MAX) return `At most ${AGENTS_PROXIES_MAX} proxy addresses.`;
    const publicName = name.trim().toLowerCase();
    if (list.length > 0 && publicName === "") return "Proxy addresses need a public name.";
    return { kind: "listen", port: n, ...(publicName !== "" ? { publicName } : {}), proxies: list };
  };
  // an address that is already saved can still be taken out
  const blocked = !proxy.usable && proxies === "";
  return (
    <div class="ag-form">
      <Field label="Port for assistants"><input type="number" inputMode="numeric" data-testid="agents-listen-port" min={AGENTS_PORT_MIN} max={AGENTS_PORT_MAX} value={port} onInput={input(setPort)} /></Field>
      <Field label="Public name of your https proxy (empty: none)"><input type="text" data-testid="agents-listen-name" autocomplete="off" autocapitalize="off" spellcheck={false} value={name} onInput={input(setName)} /></Field>
      <Field label="Proxy addresses (empty: this computer only)"><input type="text" data-testid="agents-listen-proxies" autocomplete="off" autocapitalize="off" spellcheck={false} disabled={blocked} value={proxies} onInput={input(setProxies)} /></Field>
      <p class="ag-note" dir="auto">
        {proxy.why === undefined ? "A proxy on another computer reaches Relay over WireGuard" : `Proxy addresses are not possible: ${PROXY_WHY[proxy.why]} They need Relay's own address (host in config.json) on WireGuard`}
        {proxy.address !== undefined && ` (now ${proxy.address})`}.
      </p>
      {remoteOn === true && <p class="ag-note">Another public name ends every remote sign-in and changes the address.</p>}
      <LoginConfirm label="Save port and proxy" change={change} onDone={onDone} />
    </div>
  );
}
