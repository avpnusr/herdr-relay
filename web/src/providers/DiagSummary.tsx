// [lc130-u3b] System health: the server's redacted summary (labels and fixed words only) with copy, and where each failed requirement is repaired.
import { useState } from "preact/hooks";
import type { ProvidersServerMsg, ProviderSummary } from "../../../src/shared/providers.ts";
import { setupHref } from "../route.ts";
import { closePanelThen } from "../panelstate.ts";
import { useAsk } from "../setup/asks.ts";
import { CopyButton } from "../setup/CheckList.tsx";
import { rerunSetup } from "../setup/setupstore.ts";
import { providersAnswer, send } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { WHERE } from "./endpointlogic.ts";

type Row = ProviderSummary["providers"][number];
const day = (at: number): string => new Date(at).toISOString().slice(0, 10);
const said = (kind: "reply" | "tool", m: Row["reply"]): string => `${kind} test ${m === undefined ? "not run" : `${m.word} (${day(m.at)})`}`;
const LIST_FAILED = { failed: "pi's model list could not be read", models_json: "pi's models.json could not be read" } as const;
const line = (p: Row): string => `${p.label}${p.address === undefined ? "" : ` (${WHERE[p.address].replace(/ \(.*/, "")})`}: ${p.status === undefined ? "" : `status ${p.status}; `}login ${p.login}; ${said("reply", p.reply)}; ${said("tool", p.tools)}`;

/** `read` false = the checks did not answer (yet): the copy says so instead of leaving out what failed [lc130-u3e]. */
export function summaryText(s: ProviderSummary, failed: readonly string[], read: boolean): string {
  return [`Herdr Relay ${s.relayVersion} · pi ${s.piVersion} · model list ${s.modelList}`, ...s.providers.map(line), ...(!read ? ["Checks: not read"] : failed.length > 0 ? [`Failed checks: ${failed.join(", ")}`] : [])].join("\n");
}

export function DiagSummary() {
  const seen = useSignal(providersAnswer);
  const [asked, setAsked] = useState<{ before: ProvidersServerMsg | undefined }>();
  const check = useAsk("setup.check", "setup.check");
  const mine = asked !== undefined && seen !== asked.before ? seen : undefined;
  const summary = mine?.t === "providers.summary" ? mine.summary : undefined;
  const refused = mine?.t === "providers.error" && mine.ref === "providers.summary";
  const items = check.fresh ? check.answer?.items : undefined;
  const failed = items?.filter((i) => i.state === "attention") ?? [];
  const tests = summary === undefined ? [] : [
    ...(summary.modelList === "ok" ? [] : [LIST_FAILED[summary.modelList]]),
    ...summary.providers.flatMap((p) => (["reply", "tools"] as const).flatMap((k) => (p[k] === undefined || p[k]!.word === "ok" ? [] : [`${p.label}: ${k === "tools" ? "tool" : "reply"} test ${p[k]!.word}`]))),
  ];
  const ask = () => {
    setAsked({ before: providersAnswer.get() });
    send({ t: "providers.summary" });
    check.ask({ t: "setup.check" });
  };
  const text = summary === undefined ? undefined : summaryText(summary, failed.map((i) => i.id), items !== undefined);
  // the panel's own tab button: its state lives in the panel
  const toModels = () => { const tab = document.getElementById("settings-tab-models"); tab?.focus(); tab?.click(); };

  return (
    <div class="diag-share">
      <h3>Summary to share</h3>
      <p class="hint">Versions, providers by number and fixed words. No names, addresses, paths or keys.</p>
      <div class="setup-actions">
        <button type="button" onClick={ask}>Show the summary</button>
        {text !== undefined && <CopyButton text={text} />}
      </div>
      {refused && <p class="setup-error" role="alert">The summary could not be made. Try again in a moment.</p>}
      {asked !== undefined && items === undefined && (check.problem === undefined
        ? <p class="setup-said" role="status">Checking…</p>
        : <p class="setup-error" role="alert">The checks could not be read. Press Show the summary again.</p>)}
      {text !== undefined && <pre class="prov-block" tabIndex={0} aria-label="Diagnostics summary">{text}</pre>}
      {(failed.length > 0 || tests.length > 0) && (
        <ul class="setup-checks">
          {failed.map((i) => (
            <li key={i.id} class="setup-check" data-testid="diag-fail">
              <span>{i.text}</span>{" "}
              <a class="link diag-link" href={setupHref} onClick={(e) => { e.preventDefault(); closePanelThen(rerunSetup); }}>{`Fix in setup, step ${i.step}`}</a>
            </li>
          ))}
          {tests.map((t) => (
            <li key={t} class="setup-check" data-testid="diag-fail">
              <span>{t}</span>{" "}
              <button type="button" class="link diag-link" onClick={toModels}>Providers &amp; models</button>
            </li>
          ))}
        </ul>
      )}
      {summary !== undefined && items !== undefined && failed.length === 0 && tests.length === 0 && <p role="status">No failed check or test.</p>}
    </div>
  );
}
