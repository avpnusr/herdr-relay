// Step 2: where herdr and pi are, the working folder, the port, staying up after logout; "Save and check" applies what step 4 needs.
import { useRef, useState } from "preact/hooks";
import { SETUP_PATH_RE, SETUP_PATHS_MAX } from "../../../src/shared/setup.ts";
import { ApplyPanel } from "./ApplyPanel.tsx";
import { useCheck, type Run } from "./asks.ts";
import { CheckList } from "./CheckList.tsx";
import { QuestionField } from "./QuestionField.tsx";
import { setup, type SetupView } from "./setupstore.ts";
import { errorText, HERDR_PINNED, isPiRow, itemsFor, parsePort } from "./steplogic.ts";
import { PI_FIRST } from "./StepSystem.tsx";

export function StepHerdr({ view, run }: { view: SetupView; run: Run }) {
  const check = useCheck(run);
  const [folder, setFolder] = useState("");
  const [folderError, setFolderError] = useState<string>();
  const folderInput = useRef<HTMLInputElement>(null);
  const a = view.answers;
  const items = itemsFor(2, check.items ?? []);
  // the engine takes core.sessionPath as the whole tool path, so the list starts from what was found
  const folders = a["core.sessionPath"] ?? check.folders ?? [];
  const otherVersion = items.some((i) => i.id === "herdr-version" && i.state !== "ok") || a["core.herdrVersionOk"] !== undefined;

  const removeFolder = (f: string) => {
    const rest = folders.filter((x) => x !== f);
    folderInput.current?.focus(); // its button is gone
    setup.update({ answers: { "core.sessionPath": rest.length > 0 ? rest : undefined } });
    if (rest.length === 0) check.recheck(); // no choice any more: show what is found
  };
  const addFolder = () => {
    const f = folder.trim();
    if (!SETUP_PATH_RE.test(f) || folders.length >= SETUP_PATHS_MAX) { setFolderError("Use an absolute path: letters, digits and . _ + - / only."); return; }
    setFolderError(undefined);
    setFolder("");
    if (!folders.includes(f)) setup.update({ answers: { "core.sessionPath": [...folders, f] } });
  };

  return (
    <>
      <p>This build is made for herdr {HERDR_PINNED}.</p>
      <div class="setup-actions"><a class="setup-link" href="https://herdr.dev/" target="_blank" rel="noopener noreferrer">Get herdr from herdr.dev</a></div>
      <p><strong>{PI_FIRST}</strong> herdr also needs its pi integration, or no conversation, activity or team feed appears.</p>
      {check.problem !== undefined && <p class="setup-error" role="alert">{errorText(check.problem, check.why)}</p>}
      <CheckList items={[...items.filter(isPiRow), ...items.filter((i) => !isPiRow(i))]} busy={run.busy} note={check.note} onFix={(m) => { if (m.t === "setup.fix") run.start(m); }} onRecheck={check.recheck} />

      <QuestionField
        question={{ id: "herdrBin", kind: "path", label: "Path to herdr", help: "Leave it empty to use the herdr that was found." }}
        value={a.herdrBin}
        onChange={(v) => setup.update({ answers: { herdrBin: v as string | undefined } })}
      />
      {otherVersion && (
        <QuestionField
          question={{ id: "herdrVersionOk", kind: "yesno", label: `Continue with a herdr that is not ${HERDR_PINNED}?`, help: "No is the safe answer. Yes only if you know they match." }}
          value={a["core.herdrVersionOk"]}
          onChange={(v) => setup.update({ answers: { "core.herdrVersionOk": v as boolean } })}
        />
      )}
      <QuestionField
        question={{ id: "writeSessionPath", kind: "yesno", label: "Add the folders where pi, jq and claude were found, so herdr sessions find them?" }}
        value={a["core.writeSessionPath"]}
        onChange={(v) => setup.update({ answers: { "core.writeSessionPath": v as boolean } })}
      />
      <div class="setup-question">
        <label for="setup-folder">Tool folders (herdr sessions look for pi, jq and claude there)</label>
        {folders.length > 0 && (
          <ul class="setup-folders">
            {folders.map((f) => (
              <li key={f}>
                <code>{f}</code>
                <button type="button" aria-label={`Remove ${f}`} onClick={() => removeFolder(f)}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        <div class="setup-actions">
          <input id="setup-folder" ref={folderInput} type="text" class="mono" value={folder} autocomplete="off" autocapitalize="off" spellcheck={false} aria-invalid={folderError !== undefined} aria-describedby={folderError !== undefined ? "setup-folder-error" : undefined} onInput={(e) => setFolder((e.target as HTMLInputElement).value)} />
          <button type="button" disabled={check.folders === undefined} onClick={addFolder}>Add a folder</button>
        </div>
        {/* the list replaces the whole tool path: without the folders in use and found, an added one would drop them */}
        {check.folders === undefined && <p class="hint">Waiting for the check: the folders in use come first.</p>}
        {folderError !== undefined && <p class="setup-error" id="setup-folder-error" role="alert">{folderError}</p>}
      </div>
      <QuestionField
        question={{ id: "workingDir", kind: "path", label: "Working folder for projects", help: "Empty: the projects folder in your home. Inside your home, not a dot folder; created on Apply if it is missing." }}
        value={a.workingDir}
        onChange={(v) => setup.update({ answers: { workingDir: v as string | undefined } })}
      />
      <QuestionField
        question={{ id: "port", kind: "text", label: "Port", help: "Empty: keep the current port. Changing it moves the service: the old address stops answering after the last Apply." }}
        value={a.port === undefined ? undefined : String(a.port)}
        error={a.port !== undefined && typeof a.port !== "number" ? "A port is a number from 1 to 65535." : undefined}
        // a wrong one stays in the draft view (never sent), so nothing goes on as if it were saved
        onChange={(v) => setup.update({ answers: { port: v === undefined ? undefined : (parsePort(v as string) ?? (v as unknown as number)) } })}
      />
      <QuestionField
        question={{ id: "linger", kind: "yesno", label: "Keep running after you log out?", help: "Recommended on a server. Apply asks for your consent." }}
        value={a["core.linger"]}
        onChange={(v) => setup.update({ answers: { "core.linger": v as boolean } })}
      />

      <p>The Providers step needs a working herdr and pi: apply these settings first if you changed them.</p>
      <p class="hint">"Save and check" applies only the path to herdr and the tool folders. The port, the working folder and keeping it running after logout wait for the last Apply.</p>
      <ApplyPanel run={run} label="Save and check" scope="herdr" />
    </>
  );
}
