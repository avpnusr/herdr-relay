// The Diagnostics tab [lc49]: one verdict line (Ready / Busy / Not ready / Unknown) with its reasons, then the real numbers and the versions. Advice only: nothing here blocks anything.
// Every value (disk numbers, commits, counts) is a text node; the dot is decoration, the word next to it carries the meaning.
import { Ago } from "./Ago.tsx";
import { useEffect } from "preact/hooks";
import { nowMs } from "./clock.ts";
import { ageText, diagSnapshot, diagState, refreshDiag, startDiag } from "./diag.ts";
import { agentTotals, diskLine, gb, gitLines, queueLine, quotaReadings, uptimeText, verdict, versionSummary, nextStep, type Level, type VersionSummary } from "./diagverdict.ts";
import { closePanelThen } from "./panelstate.ts";
import { DiagSummary } from "./providers/DiagSummary.tsx";
import { queueAnswer } from "./queueview.ts";
import { connection, sessions, trees, usage } from "./store.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";
import { members, roleIn } from "./members.ts";
import { roleLabel } from "./room/rolelabel.ts";
import { goToAgent } from "./room/openagent.ts";
import { roomHref, setupHref, terminalsHref } from "./route.ts";
import { rerunSetup } from "./setup/setupstore.ts";
import { sanitizeLabel } from "../../src/shared/text.ts";

export const LEVEL_TEXT: Record<Level, string> = { ready: "Ready", busy: "Busy", notready: "Not ready", unknown: "Unknown" };
export const SUMMARY_TEXT: Record<VersionSummary, string> = {
  restart: "A newer release is deployed but not running yet, restart needed",
  rebuild: "The web build is not from the running code, rebuild and restart",
  reload: "Reload this app",
  unreadable: "Version could not be read",
  same: "Everything is the same version",
};
const NA = "n/a";

/** The commit baked into the app this browser loaded; undefined in the dev server, in unit tests and when git failed at build time (null). */
export function browserCommit(): string | undefined {
  return typeof __BUILD_COMMIT__ === "undefined" || __BUILD_COMMIT__ === null ? undefined : __BUILD_COMMIT__;
}

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div class="diag-row" data-testid={testId}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function DiagLink({ href, go, children }: { href: string; go?: () => void; children: string }) {
  return (
    <a class="link diag-link" href={href} onClick={(e) => { e.preventDefault(); closePanelThen(() => { if (go !== undefined) go(); else location.hash = href; }); }}>{children}</a>
  );
}

interface RouteLink { id: string; text: string; href: string; label: string; pane?: { session: string; pane: string } }
const paneRole = (session: string, p: { agentName?: string }): string => roleLabel(roleIn(session, p.agentName !== undefined && p.agentName !== "" ? p.agentName : "lead"));

export function DiagnosticsTab() {
  useSignal(members);
  const snap = useSignal(diagSnapshot);
  const state = useSignal(diagState);
  const conn = useSignal(connection);
  const sess = useSignal(sessions);
  const treeMap = useSignal(trees);
  const u = useSignal(usage);
  const qa = useSignal(queueAnswer); // read only: the Shell owns the loop (the selected session's answer)
  useNow(5_000); // re-render every 5 s so a snapshot that went old flips the verdict to Unknown
  const now = nowMs();
  useEffect(() => startDiag(), []); // asks at once, loops while visible, the disposer stops it

  const v = verdict({ diag: snap?.diag, snapshotAt: snap?.at, now, connection: conn, sessions: sess, usage: u });
  const d = snap?.diag;
  const q = quotaReadings(u, now);
  const git = gitLines(d);
  const pct = (x: { percent: number } | undefined): string => (x ? `${Math.round(x.percent)} %` : NA);
  const totals = agentTotals(sess);
  const count = (s: string) => sess.filter((x) => x.state === s).length;
  const herdr = sess.length === 0 ? NA : [["running", count("running")], ["stopped", count("stopped")], ["lost", count("disconnected") + count("incompatible")]].filter(([, n]) => n !== 0).map(([w, n]) => `${n} ${w}`).join(", ");
  const versions = { ...d?.versions, browser: browserCommit() };
  const status = state === "noanswer" ? "No answer: the server is probably older than this app, restart it" : snap === undefined ? (state === "waiting" ? "Loading" : "No reading yet") : <>Updated <Ago at={snap.at} text={ageText(now, snap.at)} /></>;
  const routes: RouteLink[] = [];
  for (const s of sess) {
    if (s.state === "disconnected" || s.state === "incompatible") {
      routes.push({ id: `lost-${s.name}`, text: `Session ${sanitizeLabel(s.name)} is lost`, href: terminalsHref(s.name), label: "Open terminals" });
    }
    if (s.state !== "running") continue;
    const tree = treeMap.get(s.name);
    if (tree === undefined) continue;
    for (const p of Object.values(tree.panes)) {
      if (p.status !== "blocked") continue;
      routes.push({ id: `blocked-${s.name}-${p.paneId}`, text: `${sanitizeLabel(s.name)}: ${paneRole(s.name, p)} needs attention`, href: roomHref(s.name), label: "Open agent", pane: { session: s.name, pane: p.paneId } });
    }
  }

  const queue = qa === undefined ? undefined : queueLine(qa.a);
  const clear = routes.length === 0 && conn === "up" && sess.length > 0 && totals.blocked === 0 && count("disconnected") + count("incompatible") === 0;

  return (
    <div class="diag">
      <div class="diag-verdict" data-testid="diag-verdict" data-level={v.level}>
        <p class="diag-verdict-line"><span class="diag-dot" aria-hidden="true" /><strong>{LEVEL_TEXT[v.level]}</strong></p>
        {v.reasons.length > 0 && <ul class="diag-reasons">{v.reasons.map((r) => <li key={r}>{r} <span class="diag-next">{nextStep(r)}</span></li>)}</ul>}
      </div>
      {(routes.length > 0 || clear) && <h5 class="diag-head">Problems now</h5>}
      {clear && <p class="diag-summary" data-testid="diag-clear">No agent is blocked and no session is lost.</p>}
      {routes.length > 0 && (
        <ul class="diag-routes" data-testid="diag-routes">
          {routes.map((r) => {
            const pane = r.pane;
            const go = pane === undefined ? undefined : () => goToAgent(pane.session, pane.pane, false);
            return (
              <li key={r.id} data-testid="diag-route">
                <span>{r.text}</span>{" "}
                <DiagLink href={r.href} go={go}>{r.label}</DiagLink>
              </li>
            );
          })}
        </ul>
      )}
      {git.length > 0 && (
        <div class="diag-git" data-testid="diag-git">
          <h3>Container projects to review</h3>
          <ul>{git.map((g) => <li key={g.name} data-testid="diag-git-row"><strong>{g.name}</strong> {g.text} {sess.some((s) => s.name === g.name && s.state === "running") && <DiagLink href={terminalsHref(g.name)}>Open terminals</DiagLink>}</li>)}</ul>
        </div>
      )}
      <dl class="diag-list">
        {d?.disks.map((k) => <Row key={k.id} label={`Disk ${k.id}`} value={diskLine(k)} testId="diag-disk" />)}
        {d !== undefined && d.disks.length === 0 && <Row label="Disk" value={NA} />}
        <Row label="Claude" value={pct(q.claude)} />
        <Row label="Ollama" value={pct(q.ollama)} />
        <Row label="Radius" value={pct(q.radius)} />
        <Row label="OpenAI" value={pct(q.openai)} />
        <Row label="Load (5 min)" value={d?.load5 === undefined || d.cores <= 0 ? NA : `${(d.load5 / d.cores).toFixed(2)} per core, ${d.cores} cores`} />
        <Row label="Memory" value={d === undefined || d.memTotalB <= 0 ? NA : `${gb(d.memFreeB)} free of ${gb(d.memTotalB)}`} />
        <Row label="herdr" value={herdr} />
        {qa !== undefined && queue !== undefined && <Row label="Worker queue" testId="diag-queue" value={`${sanitizeLabel(qa.session)}: ${queue} (${ageText(now, qa.at)})`} />}
        <Row label="Agents" value={sess.length === 0 ? NA : `${totals.working} working / ${totals.blocked} blocked`} />
        <Row label="Uptime" value={d === undefined ? NA : uptimeText(d.uptimeS)} />
      </dl>
      <p><DiagLink href={setupHref} go={rerunSetup}>Run setup again</DiagLink></p>
      <DiagSummary />
      <div class="diag-versions" data-testid="diag-versions">
        <dl class="diag-list">
          <Row label="Server running" value={versions.running ?? NA} />
          <Row label="Deployed" value={versions.checkout ?? NA} />
          <Row label="Web build on disk" value={versions.build ?? NA} />
          <Row label="This browser" value={versions.browser ?? NA} />
        </dl>
        {d !== undefined && <p class="diag-summary">{SUMMARY_TEXT[versionSummary(versions)]}</p>}
      </div>
      <p class="diag-status" data-testid="diag-status" role="status">{status}</p>
      <button type="button" class="diag-refresh" data-testid="diag-refresh" disabled={state === "waiting"} onClick={() => { refreshDiag(); }}>Refresh</button>
    </div>
  );
}
