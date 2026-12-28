// Step 6: optional features, all off and skippable. The first part waits for Apply; the second is the app's own settings, which save at once.
import type { SetupAnswers, SetupFeatureId } from "../../../src/shared/setup.ts";
import { BudgetLimitsControl } from "../BudgetLimits.tsx";
import { QuotaGuardControl } from "../QuotaGuardControl.tsx";
import { DelayControl, NotificationsControl } from "../SettingsPanel.tsx";
import { QuietHoursControl } from "../SnoozeControls.tsx";
import { UsageAlertControl } from "../UsageAlertControl.tsx";
import { useCheck, type Run } from "./asks.ts";
import { CheckList } from "./CheckList.tsx";
import { QuestionField } from "./QuestionField.tsx";
import { setup, type SetupChange, type SetupView } from "./setupstore.ts";
import { errorText, parsePort } from "./steplogic.ts";

export function StepOptional({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const a = view.answers;
  const has = (f: SetupFeatureId) => view.features.includes(f);
  const text = (key: keyof SetupAnswers) => a[key] as string | undefined;
  const put = (answers: SetupChange["answers"]) => setup.update({ answers: answers! });
  /** The box is the feature's choice: nothing else selects it. */
  const toggle = (f: SetupFeatureId, on: boolean, answers: SetupChange["answers"] = {}) => {
    setup.update({ features: on ? [...view.features.filter((x) => x !== f), f] : view.features.filter((x) => x !== f), answers });
    check.recheck(); // each feature brings its own checks
  };
  const [root, ...otherRoots] = a["containers.roots"] ?? [];
  // the field edits the first folder; the others stay
  const putRoot = (v: string | undefined) => {
    const next = v === undefined ? otherRoots : [v, ...otherRoots.filter((x) => x !== v)];
    put({ "containers.roots": next.length > 0 ? next : undefined });
  };
  const gitPort = a["containers.gitHostPort"];
  // each box is a plain choice; the consents are asked in step 7 with their risk texts
  const box = (id: string, label: string, help: string, checked: boolean, onChange: (on: boolean) => void) =>
    <QuestionField question={{ id, kind: "consent", label, help }} value={checked} onChange={(v) => onChange(v === true)} />;

  return (
    <>
      <p>Everything here is off until you choose it. You can set it up later in Settings.</p>
      <h2 class="setup-sub">Set up with Apply</h2>
      {box("containers", "Container sessions", "Sessions that run in podman containers.", has("containers"), (on) => toggle("containers", on, { "containers.enable": on }))}
      {has("containers") && (
        <div class="setup-card">
          <QuestionField question={{ id: "containersRoot", kind: "path", label: "Folder for container projects", help: "Empty: ~/containers." }} value={root} onChange={(v) => putRoot(v as string | undefined)} />
          {otherRoots.length > 0 && <p class="hint">Also kept: {otherRoots.join(", ")}</p>}
          <QuestionField question={{ id: "containersSigning", kind: "yesno", label: "Create one shared SSH signing key for container sessions? (required)", help: "Without Yes, containers are not set up." }} value={a["containers.signing"]} onChange={(v) => put({ "containers.signing": v as boolean })} />
          <QuestionField question={{ id: "containersGitHost", kind: "text", label: "Git host for SSH from containers (optional)" }} value={text("containers.gitHost")} onChange={(v) => put({ "containers.gitHost": v as string | undefined })} />
          <QuestionField
            question={{ id: "containersGitPort", kind: "text", label: "SSH port of that Git host (optional)", help: "Empty: 443." }}
            value={gitPort === undefined ? undefined : String(gitPort)}
            error={gitPort !== undefined && typeof gitPort !== "number" ? "A port is a number from 1 to 65535." : undefined}
            // a wrong one stays in the draft view (never sent), so nothing goes on as if it were saved
            onChange={(v) => put({ "containers.gitHostPort": v === undefined ? undefined : (parsePort(v as string) ?? (v as unknown as number)) })}
          />
          {a["containers.gitHost"] !== undefined && <QuestionField question={{ id: "containersGitPrivate", kind: "yesno", label: "Is that Git host in your own network (a private address)?" }} value={a["containers.gitHostPrivate"]} onChange={(v) => put({ "containers.gitHostPrivate": v as boolean })} />}
          <QuestionField question={{ id: "containersImage", kind: "text", label: "Container image (optional)" }} value={text("containers.image")} onChange={(v) => put({ "containers.image": v as string | undefined })} />
        </div>
      )}
      {box("ollama", "Ollama usage meter", "Shows how much of your Ollama plan is used.", has("ollama"), (on) => toggle("ollama", on, on ? {} : { "ollama.mode": undefined, "ollama.path": undefined }))}
      {has("ollama") && (
        <div class="setup-card">
          <QuestionField question={{ id: "ollamaMode", kind: "choice", label: "Where is the Ollama key?", options: [{ value: "existing", label: "In a key file of its own" }, { value: "create-from-pi", label: "Copy it from pi's login" }] }} value={a["ollama.mode"]} onChange={(v) => put({ "ollama.mode": v as "existing" | "create-from-pi" })} />
          {a["ollama.mode"] !== "create-from-pi" && <QuestionField question={{ id: "ollamaPath", kind: "path", label: "The key file" }} value={a["ollama.path"]} onChange={(v) => put({ "ollama.path": v as string | undefined })} />}
        </div>
      )}
      {box("claude", "Claude usage meter", "Shows how much of your Claude plan is used.", has("claude"), (on) => toggle("claude", on, { "claude.enable": on }))}
      {has("claude") && (
        <div class="setup-card">
          <QuestionField question={{ id: "claudePath", kind: "path", label: "Claude Code's credentials file (optional)", help: "Empty: ~/.claude/.credentials.json." }} value={a["claude.path"]} onChange={(v) => put({ "claude.path": v as string | undefined })} />
        </div>
      )}

      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      {(has("containers") || has("ollama") || has("claude")) && (
        <CheckList
          items={(check.items ?? []).filter((i) => i.step === 6 || (i.id === "podman" && i.state !== "ok" && has("containers")))} busy={run.busy} note={check.note}
          onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={check.recheck}
        />
      )}

      <h2 class="setup-sub">Alerts and limits</h2>
      <p>These are the app's settings: each change is saved at once, without Apply.</p>
      {(view.installed.includes("quota") || view.installed.includes("ideas")) && <p class="hint">An installed quota guard cannot be removed, nor can assignments: switch the guard off below if you do not want it.</p>}
      <h3 class="setup-sub">Alerts on this device</h3>
      {location.protocol === "https:" ? <NotificationsControl /> : <p>Alerts on this device need an https address (step 3).</p>}
      <h3 class="setup-sub">Wait before alerting</h3>
      <DelayControl />
      <h3 class="setup-sub">Quiet hours</h3>
      <QuietHoursControl />
      <h3 class="setup-sub">Pause agents near the quota limit</h3>
      <QuotaGuardControl />
      <h3 class="setup-sub">Alert when a usage limit is nearly used up</h3>
      <UsageAlertControl />
      <h3 class="setup-sub">Spend limits</h3>
      <BudgetLimitsControl />
    </>
  );
}
