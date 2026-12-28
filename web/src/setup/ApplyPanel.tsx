// Plan, consents, apply. Nothing is pre-ticked and Apply waits for every consent; the server plans again and refuses another hash.
import { useEffect, useRef, useState } from "preact/hooks";
import type { SetupConsent, SetupPlanScope } from "../../../src/shared/setup.ts";
import { connection } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { useAsk, type Run } from "./asks.ts";
import { CopyButton } from "./CheckList.tsx";
import { QuestionField } from "./QuestionField.tsx";
import { setup } from "./setupstore.ts";
import { accessOf, errorText, moveOf } from "./steplogic.ts";

/** `scope`: only that part of the draft is planned. `auto`: planned when the step opens, after a reconnect and after a failed run; never while one goes on. */
export function ApplyPanel({ run, label, scope, auto }: { run: Run; label: string; scope?: SetupPlanScope; auto?: boolean }) {
  const conn = useSignal(connection);
  const view = useSignal(setup.view);
  const plan = useAsk("setup.plan", "setup.plan");
  const [ranBefore, setRanBefore] = useState(run.done);
  const [ticked, setTicked] = useState<{ hash: string; tokens: SetupConsent[] }>({ hash: "", tokens: [] });
  // an edit or an ended run makes the plan (and its ticks) old
  const p = plan.fresh && !plan.changed && ranBefore === run.done ? plan.answer?.plan : undefined;
  const tokens = p !== undefined && ticked.hash === p.hash ? ticked.tokens : [];
  const empty = p !== undefined && p.steps.length === 0 && p.config.length === 0;
  const move = p === undefined ? undefined : moveOf(p.config, view.answers, view.port);
  const access = p === undefined ? undefined : accessOf(p.config);
  // open at an address this plan takes away: this page cannot come back there
  const stranded = access !== undefined && access.removed.includes(location.origin);
  const port = view.answers.port ?? view.port ?? 8787;
  const tunnel = `ssh -L ${port}:127.0.0.1:${port} user@server`;
  const address = access === undefined ? "" : view.answers["origin.url"] ?? location.origin;
  const ask = () => {
    void setup.flush().then((ok) => {
      if (!ok) return;
      setRanBefore(run.done);
      setTicked({ hash: "", tokens: [] });
      plan.ask({ t: "setup.plan", ...(scope !== undefined ? { scope } : {}) });
    });
  };
  const opened = useRef(run.done);
  const asked = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!auto || conn !== "up") { asked.current = undefined; return; }
    if (run.busy || asked.current === run.done) return;
    asked.current = run.done;
    // after a run that went well there is nothing to plan by itself, and a plan would only be in the way of step 8's check
    if (run.done !== opened.current && run.job?.state !== "failed" && run.job?.state !== "rolled_back") return;
    ask();
  }, [conn, run.done, run.busy]);
  return (
    <>
      <div class="setup-actions">
        <button type="button" disabled={run.busy || plan.pending} onClick={ask}>{label}</button>
        {plan.pending && <span class="setup-said" role="status">Planning…</span>}
      </div>
      {plan.problem !== undefined && <p class="setup-error" role="alert">{errorText(plan.problem, plan.why)}</p>}
      {empty && <p role="status">Nothing to apply.</p>}
      {p?.dropped.map((d) => <p key={d.feature}>Left out: {d.feature} ({d.reason})</p>)}
      {p !== undefined && !empty && (
        <section class="setup-card" aria-label="What will change" data-testid="setup-plan">
          <ul class="setup-steps">
            {p.steps.map((s) => (
              <li key={s.id}>
                {s.label}
                {s.command !== undefined && <details><summary>Details</summary><code class="setup-command">{s.command}</code></details>}
              </li>
            ))}
          </ul>
          {p.config.map((c) => <p key={c.key}><code>{c.key}</code>: {c.old ?? "not set"} → {c.new || "removed"}</p>)}
          {access !== undefined && (
            <div class="setup-confirm">
              {access.removed.length > 0 && <p><strong>{access.removed.join(", ")} stops answering</strong> after this Apply.</p>}
              {access.added.length > 0 && <p>The app will {access.removed.length === 0 ? "also " : ""}answer at {access.added.join(", ")}.</p>}
              <p>{access.cookie ? `${access.added.length + access.removed.length === 0 ? `The login cookie of ${address} changes. ` : ""}Everyone signs in again with the token.`
                : access.added.length > 0 ? `At ${access.added.join(", ")} everyone signs in again with the token.`
                  : "Everyone who used it signs in again at another address, with the token."}</p>
            </div>
          )}
          {move !== undefined ? (
            <div class="setup-confirm">
              <p><strong>http://{move.from} stops answering</strong> after this Apply, and this page cannot follow by itself. Open http://{move.to} on the server, or through SSH from your own computer (put your own login for user@server):</p>
              {move.ssh !== undefined && <div class="setup-actions"><code class="setup-command">{move.ssh}</code><CopyButton text={move.ssh} /></div>}
              <p>A proxy that points at the old address must be changed too.</p>
            </div>
          ) : stranded ? (
            <div class="setup-confirm">
              <p>This page is open there and cannot follow. Open http://127.0.0.1:{port} on the server, or through SSH from your own computer (put your own login for user@server):</p>
              <div class="setup-actions"><code class="setup-command">{tunnel}</code><CopyButton text={tunnel} /></div>
            </div>
          ) : p.restart && <p>The service restarts; this page reconnects by itself{access?.cookie === true && ", then asks for the token"}.</p>}
          {p.consents.map((c) => (
            <QuestionField
              key={`${p.hash}-${c.token}`}
              question={{ id: `consent-${c.token}`, kind: "consent", label: c.risk }}
              value={tokens.includes(c.token)}
              onChange={(v) => setTicked({ hash: p.hash, tokens: v === true ? [...tokens, c.token] : tokens.filter((t) => t !== c.token) })}
            />
          ))}
          <div class="setup-actions">
            <button type="button" class="primary" disabled={run.busy || !p.consents.every((c) => tokens.includes(c.token))} onClick={() => run.start({ t: "setup.apply", plan: p.hash, consent: tokens })}>Apply</button>
          </div>
        </section>
      )}
    </>
  );
}
