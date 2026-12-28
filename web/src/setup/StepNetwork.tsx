// Step 3: where the app will be opened. Nothing is applied here; what a choice will stop is said before the apply in step 7.
import { validSetupAnswers, type SetupAccessMode } from "../../../src/shared/setup.ts";
import { useCheck, type Run } from "./asks.ts";
import { CheckList, CopyButton } from "./CheckList.tsx";
import { QuestionField } from "./QuestionField.tsx";
import { setup, type SetupView } from "./setupstore.ts";
import { ACCESS, accessChange, errorText, itemsFor, proxyTexts } from "./steplogic.ts";

/** The server's port: the answered one, else the real config port from setup.state, else the one in the address when the page is opened on the machine itself (or through `ssh -L`). */
function portOf(answered: number | undefined, known: number | undefined): number {
  if (answered !== undefined) return answered;
  if (known !== undefined) return known;
  const l = (globalThis as { location?: { hostname?: string; port?: string } }).location;
  return (l?.hostname === "127.0.0.1" || l?.hostname === "localhost") && l.port ? Number(l.port) : 8787;
}

const Command = ({ text }: { text: string }) => <div class="setup-actions"><code class="setup-command">{text}</code><CopyButton text={text} /></div>;

export function StepNetwork({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const a = view.answers;
  const mode: SetupAccessMode | undefined = a["access.mode"];
  const answered = typeof a.port === "number" ? a.port : undefined;
  const port = portOf(answered, view.port);
  const guessed = answered === undefined && view.port === undefined && port === 8787;
  const url = a["origin.url"];
  const host = a["origin.host"];
  const invalid = (key: "origin.url" | "origin.host", v: string | undefined) => v !== undefined && validSetupAnswers({ [key]: v }) === undefined;
  const address = host !== undefined && !invalid("origin.host", host) ? host : undefined;

  return (
    <>
      <p>Administrator access: set up. Lost the login token? Run this in your checkout, then <code>systemctl --user restart herdr-webui</code>.</p>
      <Command text="node src/server/main.ts rotate" />
      <QuestionField question={{ id: "access", kind: "choice", label: "Where will you open Herdr Relay?", options: ACCESS }} value={mode} onChange={(v) => setup.update(accessChange(v as SetupAccessMode, view.features))} />
      {mode === "local" && view.installed.includes("origin") && (
        <p class="setup-error" role="alert">The https address that is set up now stops answering after the last Apply. If this page is open on it, open it afterwards on the server itself, or through ssh -L.</p>
      )}
      {mode !== undefined && mode !== "local" && guessed && <p class="hint">The texts below assume port 8787. If your server uses another port, enter it in step 2.</p>}
      {mode !== undefined && mode !== "local" && (
        <>
          <QuestionField
            question={{ id: "originUrl", kind: "text", label: "The https address you will type", help: "For example https://relay.example.lan, without a slash at the end." }}
            value={url}
            error={invalid("origin.url", url) ? "Use an https:// address without a trailing slash." : undefined}
            onChange={(v) => setup.update({ answers: { "origin.url": v as string | undefined } })}
          />
          <QuestionField
            question={{ id: "pushSubject", kind: "text", label: "Contact for push messages (optional)", help: "A mailto: or https: address." }}
            value={a["origin.pushSubject"]}
            onChange={(v) => setup.update({ answers: { "origin.pushSubject": v as string | undefined } })}
          />
        </>
      )}
      {mode === "other-machine" && (
        <>
          <QuestionField
            question={{ id: "originHost", kind: "text", label: "Address of this server to listen on", help: "Its address in your network. Apply asks for your consent to open it." }}
            value={host}
            error={invalid("origin.host", host) ? "Use a host name or an IP address." : undefined}
            onChange={(v) => setup.update({ answers: { "origin.host": v as string | undefined } })}
          />
          <div class="setup-card">
            <p><strong>Before you apply:</strong> http://127.0.0.1:{port} stops answering, and the login cookie works only over https.</p>
            <p>Only the proxy may reach port {port}: close it to everyone else in your firewall.</p>
            <p>Way back, from your own computer through SSH (put your own login for user@server):</p>
            {address !== undefined ? <Command text={`ssh -L ${port}:${address}:${port} user@server`} /> : <p><code>ssh -L {port}:ADDRESS:{port} user@server</code></p>}
            <p>Or on the server, which also takes the address off the network again:</p>
            <Command text="deploy/setup.sh web --local" />
          </div>
        </>
      )}
      {(mode === "tailscale" || mode === "same-host") && (
        <p>The first Apply adds the address and keeps today's access. In the last step you open the new address and sign in there; then "Finish securing" limits the login cookie to https.</p>
      )}
      {mode !== undefined && proxyTexts(mode, url, host, port).map((t) => (
        <div class="setup-card" key={t.title}>
          <p><strong>{t.title}</strong></p>
          <Command text={t.text} />
        </div>
      ))}
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <CheckList items={itemsFor(3, check.items ?? [])} busy={run.busy} note={check.note} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={check.recheck} />
    </>
  );
}
