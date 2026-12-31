// Entrypoint. `main.ts init` / `rotate` create the login token (run by the user in a terminal: the plaintext is shown once);
// `main.ts serve` runs the web app. The service never creates a token itself, and no token is ever read from an env var or a CLI flag.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initToken, loadTokenHash, rotateToken } from "./auth.ts";
import { accessLists, configWarnings, loadConfig } from "./config.ts";
import { createAudit } from "./audit.ts";
import { readPrivateFile } from "./privatefile.ts";
import { createHub } from "./hub.ts";
import { createWorkerQueue } from "./workerqueue.ts";
import { createQueueView } from "./queueview.ts";
import { queueCliInstalled, queueDir } from "./queuefile.ts";
import { createSessionLeftovers } from "./sessionleftovers.ts";
import { createConversationReader } from "./conversation.ts";
import { createThreadService } from "./threadservice.ts";
import { createFeedScanner } from "./feedscan.ts";
import { createFeedService } from "./feedservice.ts";
import { createActivityScanner } from "./activityscan.ts";
import { createActivityService } from "./activityservice.ts";
import { createLifecycle } from "./lifecycle.ts";
import { collisionEpisodeAudit, containersFor, mergeSessionLists } from "./containers.ts";
import { listSessions, paneProcessInfo } from "./herdr/cli.ts";
import { sttyOnFd } from "./ptysize.ts";
import { realOpenPty } from "./containerseams.ts";
import { isPtyMajorDefault } from "./containerproc.ts";
import { createStreamManager } from "./streams.ts";
import { createInputLog } from "./inputlog.ts";
import { createSettingsStore } from "./settingsstore.ts";
import { createUsageService } from "./usage.ts"; // SPIKE usage meters
import { resolvePushSubject } from "./config.ts";
import { alertDelayMs } from "../shared/settings.ts";
import { SETUP_BUILTIN_PROVIDERS } from "../shared/setup.ts";
import { loadOrCreateVapid } from "./vapid.ts";
import { createPushStore } from "./pushstore.ts";
import { createBudget, createNotifier } from "./notify.ts";
import { createDecisionAlerts } from "./decisionalerts.ts";
import { createPushSender } from "./pushsender.ts";
import { createPushService } from "./pushservice.ts";
import { createViewRegistry } from "./views.ts";
import { createQuietGate } from "./quietgate.ts";
import { createUsageAlerts } from "./usagealert.ts";
import { createServer } from "./http.ts";
import { startSetupGate, type SetupGate } from "./setupgate.ts";
import { removeSetupCode } from "./setupcode.ts";
import { createTeamService } from "./team.ts";
import { createMemberStore } from "./memberstore.ts";
import { createMemberWiring } from "./memberwiring.ts";
import { createMemberOps, type MemberOps } from "./memberops.ts";
import { createTemplateService } from "./templateservice.ts";
import { templatesFileFor } from "./templatestore.ts";
import { createModelProbe } from "./modelprobe.ts";
import { createModelLink } from "./modellink.ts";
import { createIdeasStore } from "./ideasstore.ts";
import { backgroundStoreFor } from "./backgroundstore.ts";
import { uploadStoreFor } from "./uploadstore.ts";
import { activityFor } from "./activityrecorder.ts";
import { readCheckoutCommit, readReleaseCommit } from "./gitcommit.ts";
import { createDiag, gitFlagsOf } from "./diagnostics.ts";
import { createDayScanner } from "./usagetoday.ts";
import { createTimelineService } from "./timelineservice.ts";
import { createMonthScanner } from "./usagemonth.ts";
import { createBudgetService } from "./budgetservice.ts";
import { createDayMapper, panesOfHost, type PaneDirs } from "./usagemap.ts";
import type { DayUsage } from "../shared/usageday.ts";
import { createWorkStore, workDir } from "./workstore.ts";
import { createQueueHistory } from "./queuehistory.ts";
import { createWorkService } from "./workservice.ts";
import { createPromptLimiter } from "./promptlimits.ts";
import { createProviderCheck } from "./providercheck.ts";
import { createSetupService, dropLoginsIfMarked } from "./setupservice.ts";
import { createProvidersService } from "./providers/service.ts";
import { createKeyLogin } from "./providers/keylogin.ts";
import { collectRunningSessionRefs } from "./providers/sessions.ts";
import { createAgentRuntime, type AgentRuntime } from "./agentapi/runtime.ts";
import { agentRuntimeDeps, agentWorkHooks } from "./agentapi/hostdeps.ts";

const configPath = process.env.HERDR_WEBUI_CONFIG ?? join(homedir(), ".config", "herdr-webui", "config.json");
const authDir = dirname(configPath); // token.hash lives next to config.json
const staticDir = fileURLToPath(new URL("../../dist/web", import.meta.url));

function die(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

// The token goes to stdout alone (so `init` can be captured), the explanation to stderr.
function showToken(plaintext: string, note: string): void {
  process.stderr.write(`${note} It is shown only now and cannot be displayed again; only a hash is stored in ${join(authDir, "token.hash")}.\n`);
  process.stdout.write(`${plaintext}\n`);
}

/** The first 8 hex of the sha256 of the stored token hash file: a changed fingerprint in the journal means the token was replaced. */
function tokenFingerprint(dir: string): string {
  return createHash("sha256").update(readFileSync(join(dir, "token.hash"))).digest("hex").slice(0, 8);
}

async function serve(): Promise<void> {
  process.umask(0o077); // everything the server creates is private
  const tokenPath = join(authDir, "token.hash");
  const setupCodePath = join(authDir, "setup.code");
  const hasToken = existsSync(tokenPath);
  if (!hasToken && !existsSync(setupCodePath)) die(`No login token yet. Run once in a terminal: node ${process.argv[1]} init`);
  let cfg;
  try { cfg = loadConfig(configPath); } catch (err) { return die((err as Error).message); }
  for (const w of configWarnings(cfg)) console.warn(`warning: ${w}`);
  // a missing systemd binary is a warning, never a refusal: the app still serves
  // terminals; only starting/stopping sessions from the browser fails until it appears
  if (!existsSync(cfg.systemdRunBin)) console.warn(`warning: systemdRunBin does not exist: ${cfg.systemdRunBin} (new sessions cannot be started from the app)`);
  if (!existsSync(cfg.systemctlBin)) console.warn(`warning: systemctlBin does not exist: ${cfg.systemctlBin} (web-started sessions cannot be stopped or checked)`);
  if (!existsSync("/sys/fs/cgroup/cgroup.controllers")) console.warn("warning: no unified cgroup v2 at /sys/fs/cgroup: the app cannot prove a web-started session is ours, so creating and starting sessions is refused with failed before anything is started");
  const audit = createAudit((line) => console.log(line));
  // [w99197bf0-b2] no token yet but setup.code exists: run the gate on ONE listening
  // socket bound to 127.0.0.1 (S1/S3); after confirm or token.hash appearing the app's
  // handlers move onto that same server (createServer below takes it as `existing`).
  let gate: SetupGate | undefined;
  if (!hasToken) {
    try {
      const { allowedHosts, allowedOrigins } = accessLists(cfg);
      gate = await startSetupGate({ authDir, staticDir, allowedHosts, allowedOrigins, port: cfg.port, audit, now: Date.now });
    } catch (err) { return die((err as Error).message); }
    console.log(`listening on 127.0.0.1:${gate.port}`);
    await gate.ended;
  } else if (existsSync(setupCodePath)) {
    try { removeSetupCode(authDir); } catch { /* best effort: a token exists */ } // [P2-10] never leave a stale code
  }
  let fingerprint = ""; // reused for the push store: a rotated token empties it at the next start
  try { fingerprint = tokenFingerprint(authDir); } catch { /* unreadable hash file: createServer reports it below */ }
  audit.log("token_fingerprint", { fingerprint });
  // [lc35 T17] the circularity: containersFor needs the hub (running check) and the hub
  // needs containers.reachOf - a late-bound holder breaks the cycle
  const hubRef: { sessions(): ReturnType<typeof createHub> extends { sessions(): infer S } ? S : never } = { sessions: () => hub.sessions() } as never;
  const containers = containersFor({ cfg, hub: hubRef as never, audit, env: process.env });
  // [T17-fix4 G1] the HUB DISCOVERY: with containers configured the hub's list is the
  // HOST list MERGED with the container half (the mode-file entries + the unit state,
  // the reach socket) - a container session lives OUTSIDE the real config root, so the
  // host `herdr session list` alone never sees it. A name in BOTH resolves to the
  // container session (the T7 rule: the mode file wins, ONE watcher with the reach env),
  // audited. A STOPPED container session stays listed (as stopped) like a host one, so
  // the UI can Start it. WITHOUT containers: deps.list stays undefined and the hub uses
  // the host listSessions byte for byte (the GUARD).
  const auditCollisions = collisionEpisodeAudit((name) => audit.log("container_list_collision", { name }));
  const hub = createHub({
    bin: cfg.herdrBin,
    ...(containers !== undefined ? {
      reachOf: (name: string) => { const r = containers.reachOf(name); return r !== undefined ? { root: r.root, dataDir: r.dataDir } : undefined; },
      // [secrev final m1] ONE audit line per collision EPISODE, never per 5 s tick
      list: async (_bin: string) => {
        const collided: string[] = [];
        const merged = mergeSessionLists(await listSessions(cfg.herdrBin), containers.runtime.list(), (name) => { collided.push(name); });
        auditCollisions(collided);
        return merged;
      },
    } : {}),
  });
  // [lc90-t5b] the server link to the running agents' model-switch sockets (dir derived from claudeUsageFile)
  const modelLink = createModelLink({ hub, linkDir: join(dirname(cfg.claudeUsageFile), "agent-links"), now: Date.now });
  // the team start feature: off unless teamSetupDir is configured (start team spec);
  // the lifecycle pre-flights with it, the ws catalogue asks it, the startup ask warms the cache
  // [lc90-t2] ONE model probe for the whole server: the team start gate and models.list share it; never periodic
  const modelProbe = createModelProbe({ systemdRunBin: cfg.systemdRunBin, sessionPath: cfg.sessionPath });
  const team = createTeamService({ cfg, env: process.env, now: Date.now, audit, models: modelProbe, ...(containers !== undefined ? { overlaps: (dir: string) => containers.runtime.overlapsDir?.(dir) === true } : {}) }); // [lc40] T6-FIX 6, decision 2] the runtime's own overlap predicate (in depth)
  const teamsDir = join(dirname(queueDir(homedir())), "teams");
  const memberStore = createMemberStore({ dir: teamsDir, log: (event, fields) => audit.log(event, fields) });
  let memberOps: MemberOps;
  // [lc94-p7w] r6 P2-2: ONE overlap predicate for the wiring and member operations: corrupt modes count as overlap
  const memberOverlaps = (dir: string): boolean => containers?.modes.state() === "corrupt" || containers?.runtime.overlapsDir?.(dir) === true;
  const memberWiring = createMemberWiring({
    hub, store: memberStore, teamsDir, cfg, audit,
    catalog: () => team.catalog(),
    env: process.env,
    isContainer: (n: string) => containers?.reachOf(n) !== undefined,
    ...(containers !== undefined ? { overlaps: memberOverlaps } : {}),
    onChange: (s) => memberOps.notifyChange?.(s),
  });
  // [lc94-p7w] personal templates + trusted built-in specialists on the websocket
  const templates = createTemplateService({
    file: templatesFileFor(homedir()),
    cfg,
    catalog: () => team.catalog(),
    audit,
  });
  let agentRuntime: AgentRuntime | undefined;
  const lifecycle = createLifecycle({
    cfg, hub, audit, team,
    memberWiring: {
      teamStarting: (name) => memberWiring.teamStarting(name),
      teamStarted: (name) => memberWiring.teamStarted(name),
      sessionCreating: (name) => { memberWiring.sessionCreating(name); agentRuntime?.sessionCreating(name); },
      sessionDeleted: (name) => { memberWiring.sessionDeleted(name); agentRuntime?.sessionDeleted(name); },
    },
    templates,
    modelDefault: () => settings.get().modelDefault, // [lc130-p1/L]
    leftovers: createSessionLeftovers({ queueDir: queueDir(homedir()), store: memberStore }),
    members: { add: (input) => memberOps.add({ ...input, internal: true }) },
    ...(containers !== undefined ? { containers: containers.runtime } : {}),
  });
  memberOps = createMemberOps({
    hub, store: memberStore, teamsDir, cfg, catalog: () => team.catalog(), models: modelProbe, modelLink, lifecycle, templates, audit,
    env: process.env, queueDir: queueDir(homedir()),
    isContainer: (n: string) => containers?.reachOf(n) !== undefined,
    ...(containers !== undefined ? { containers: containers.runtime, overlaps: memberOverlaps } : {}),
  });
  // [lc58] when the owner last typed into a pane: the lead notice never lands on a half-typed draft
  const inputLog = createInputLog(Date.now);
  const streams = createStreamManager({
    bin: cfg.herdrBin, hub, audit, onInput: (s, p) => inputLog.touch(s, p),
    // [T17-fix M4] the container sizer + reach: keyed on containers.mode(name) === 'podman'
    // (NEVER the in-memory state: a podman session without an init still gets a PROMISE
    // resolving undefined - the host livePtySize must never run on container pids)
    ...(containers !== undefined ? {
      // [T17-fix2] the REAL container sizer: a podman session WITH a proven init goes
      // through the runtime's paneSize (containerPaneSize: the init's NSpid chain, the
      // scope's cgroup.procs, ONE stty attempt through the opened fd, close in the
      // finally); without an init (a stopped/adopted session) the PROMISE resolves
      // undefined - the host livePtySize must never run on container pids
      containerSize: (session: string, pane: string) => containers.runtime.mode(session) === "podman" ? containers.runtime.paneSize(session, pane, {
        processInfo: (s, p, reach) => paneProcessInfo(cfg.herdrBin, s, p, reach), // [BUG #9] the runtime passes the session's reach
        stty: sttyOnFd,
        openPty: realOpenPty,
        close: (fd: number) => { try { closeSync(fd); } catch { /* never fatal */ } },
        isPtyMajor: isPtyMajorDefault,
      }) : undefined,
      reachOf: (session: string) => { const r = containers.reachOf(session); return r !== undefined ? { root: r.root, dataDir: r.dataDir } : undefined; },
    } : {}),
  });
  const settings = createSettingsStore({ dir: authDir, log: (event, fields) => audit.log(event, fields) });
  const usage = createUsageService({
    keyFile: cfg.ollamaKeyFile,
    claudeFile: cfg.claudeUsageFile,
    ...(cfg.claudeCredentialsFile !== undefined ? { claudeCredentialsFile: cfg.claudeCredentialsFile } : {}),
    ...(cfg.radiusKeyFile !== undefined ? { radiusKeyFile: cfg.radiusKeyFile } : {}), // [lc42] unset = no radius poll at all
    ...(cfg.openaiAuthFile !== undefined ? { openaiAuthFile: cfg.openaiAuthFile } : {}), // [lc68] unset = no OpenAI poll at all (memory only, no usage file)
    ollamaUsageFile: join(dirname(cfg.claudeUsageFile), "ollama-usage.json"), // next to the Claude file: no new config key
    radiusUsageFile: join(dirname(cfg.claudeUsageFile), "radius-usage.json"), // [lc42] same derivation, no new config key
    guardPercent: () => { const g = settings.get().quotaGuard; return g.on ? g.percent : undefined; }, // the SAME percent source the Ollama near logic and the radius near callback use
    log: (event, fields) => audit.log(event, fields),
  });
  usage.start(); // the Ollama poll (60 s near the guard threshold, else 5 min; only with a key file), the 10 s Claude mtime check and the Claude usage poller (only with claudeCredentialsFile)
  // push spec: VAPID keys + a sub claim decide availability; a missing piece is a warning, never a refusal
  const vapid = loadOrCreateVapid({ dir: authDir, log: (event, fields) => audit.log(event, fields) });
  const subject = resolvePushSubject(cfg);
  if (vapid === undefined || subject === undefined) {
    audit.log("push_unavailable", { why: vapid === undefined ? "vapid_file" : "no_subject" });
  }
  const pushStore = createPushStore({ dir: authDir, fingerprint, log: (event, fields) => audit.log(event, fields) });
  const pushBudget = createBudget({ now: Date.now });
  const pushSender = vapid !== undefined && subject !== undefined
    ? createPushSender({ subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey }) // the private key reaches ONLY the sender
    : undefined;
  const push = createPushService({ store: pushStore, sender: pushSender, publicKey: vapid?.publicKey, audit: (event, fields) => audit.log(event, fields), budget: pushBudget });
  const views = createViewRegistry({ now: Date.now });
  // the ideas store: the ONE derivation from the home dir, no config key (ideas view spec)
  const ideas = createIdeasStore({ home: homedir(), log: (event, fields) => audit.log(event, fields) });
  // the background picture store: the same home derivation; the GC reads the live settings value
  const backgrounds = backgroundStoreFor(settings, homedir());
  // the reply-picture store (attach picture spec): the same home derivation, one wiring
  const uploads = uploadStoreFor(homedir());
  // the activity log (activity feed spec): created OUTSIDE the push block - the store exists
  // with or without push (T4 wires it into createServer); only `record` feeds the alert paths,
  // and those only exist when push is configured (no feed without push: documented)
  const { store: activity, record } = activityFor(homedir(), audit, Date.now);
  // [lc55 T4] the quiet gate is HOISTED out of the push block: the notifier, the usage alerts
  // AND the budget service reuse the SAME instance, with or without push
  const quietReason = createQuietGate({ settings, now: Date.now, audit: (event, fields) => audit.log(event, fields) });
  let notifier: ReturnType<typeof createNotifier> | undefined;
  let usageAlerts: { close(): void } | undefined;
  let decisionAlerts: ReturnType<typeof createDecisionAlerts> | undefined;
  if (push.available()) {
    notifier = createNotifier({
      hub,
      deliver: (a) => void push.deliver(a),
      views,
      budget: pushBudget,
      audit: (event, fields) => audit.log(event, fields),
      now: Date.now,
      setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
      clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
      finishedDelayMs: () => alertDelayMs(settings.get()),
      quietReason,
      record,
      watch: (n) => !cfg.alertIgnoreSessions.some((p) => n.startsWith(p)), // [lc30-fix] the e2e throwaway sessions never push
    });
    decisionAlerts = createDecisionAlerts({
      settings,
      quietReason,
      budget: pushBudget,
      views,
      deliver: (a) => { push.deliverDecision(a); },
      questionPushed: (session, askedAt) => notifier?.questionPushed(session, askedAt),
      now: Date.now,
      watch: (n) => !cfg.alertIgnoreSessions.some((p) => n.startsWith(p)),
    });
    usageAlerts = createUsageAlerts({
      usage, settings, quietReason, budget: pushBudget, now: Date.now,
      deliver: (w, p, seq) => void push.deliverUsage(w, p, seq),
      audit: (event, fields) => audit.log(event, fields),
      record,
    });
  }
  const { allowedHosts, allowedOrigins } = accessLists(cfg);
  // [lc49] the diag snapshot: repoRoot from THIS module's URL (never cwd); running is read
  // ONCE at boot, so a later pull in the checkout makes checkout differ from running -
  // that difference is exactly what the Diagnostics tab must surface.
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const ownReleaseFile = fileURLToPath(new URL("../../release.json", import.meta.url));
  const currentReleaseFile = join(homedir(), ".local", "share", "herdr-webui", "app", "current", "release.json");
  const runningCommit = readReleaseCommit(ownReleaseFile) ?? (existsSync(ownReleaseFile) ? undefined : readCheckoutCommit(repoRoot));
  const diag = createDiag({ running: runningCommit, repoRoot, buildFile: fileURLToPath(new URL("../../dist/build.json", import.meta.url)), currentFile: currentReleaseFile, ...(containers !== undefined ? { gitFlags: () => gitFlagsOf(containers.modes) } : {}) });
  // [lc50] the Quota tab's "today by session": ONE scanner over the pi sessions root (the
  // conversation reader's root) and ONE mapper; panesOf maps the RUNNING sessions' pane cwds
  // to their session names (never SessionSummary.directory: that is herdr's own session folder).
  const sessionsRoot = join(homedir(), ".pi", "agent", "sessions");
  const usageScanner = createDayScanner({ root: sessionsRoot });
  const usageMapper = createDayMapper();
  // [lc50 T4b P2-A] container sessions are OUT of the usage mapping (an adversarial herdr server
  // could push cwd "/" as the catch-all key and steal every host dollar from Other)
  const panesOf = (): PaneDirs[] => {
    try {
      return panesOfHost(hub.sessions(), (n) => hub.tree(n), (n) => containers?.reachOf(n) !== undefined);
    } catch { /* a failing hub read yields an empty mapping, never a throw */ }
    return [];
  };
  const usageToday = async (): Promise<DayUsage> => {
    const r = await usageScanner.scan(); // never throws (T2b), single-flight + 5 s cache live in there
    return usageMapper.map(r.dirs, panesOf(), r.partial, r.unpricedReplies); // pure, never throws (T3)
  };
  // [lc50 T4c] the mapper learns at background speed: a session that ran and stopped BEFORE
  // anyone opened the Quota tab still owns its spend (observe is the memory half of map).
  const usageTimer = setInterval(() => { usageMapper.observe(panesOf()); }, 60_000);
  usageTimer.unref(); // the timer never holds the process open
  // [lc54 B6] the work timeline: ONE scanner over the pi sessions root, the activity log as
  // the alert source (snapshot().events carries exactly {kind, ts, session?} rows)
  const timeline = createTimelineService({ root: sessionsRoot, alerts: () => activity.snapshot().events });
  const stopTimelineWarm = timeline.warm(); // the first click on Timeline finds the sessions already read
  // [lc55 T4] the spend limits: ONE monthly scanner over the same sessions root and ONE
  // service; the state file lives next to the pi extension's usage cache it obeys
  const budgetService = createBudgetService({
    scanner: createMonthScanner({ root: sessionsRoot }),
    settings,
    stateDir: dirname(cfg.claudeUsageFile),
    sessions: () => {
      try {
        return hub.sessions().map((n) => ({ name: n.name, container: containers?.reachOf(n.name) !== undefined }));
      } catch { /* a failing hub read yields no rows, never a throw */ }
      return [];
    },
    quietReason,
    pushAvailable: () => push.available() && push.count() > 0,
    budget: pushBudget,
    deliver: (e) => push.deliverBudget(e),
    audit: (event, fields) => audit.log(event, fields),
  });
  const stopBudgetWarm = budgetService.warm(); // the first budget.get finds the month already read
  const convReader = createConversationReader();
  const threadService = createThreadService({ reader: convReader, root: sessionsRoot, now: Date.now });
  const feedService = createFeedService({ scanner: createFeedScanner({ reader: convReader, root: sessionsRoot }), hub, now: Date.now, pending: (session, pane) => modelLink.pendingOf(session, pane) });
  const activityService = createActivityService({ scanner: createActivityScanner({ reader: convReader, root: sessionsRoot }), hub, now: Date.now });
  const dataDir = join(homedir(), ".local", "share", "herdr-webui");
  // [lc98-w4e] the work screens: one service over the queue (live + history), work store and team record.
  const workStore = createWorkStore({ dir: workDir(homedir()) });
  const queueHistory = createQueueHistory({ dir: queueDir(homedir()) });
  const workPromptLimiter = createPromptLimiter({ now: Date.now, perMin: 6, gapMs: 1500, globalPerMin: 30 });
  let workerQueueRef: ReturnType<typeof createWorkerQueue> | undefined;
  const works = createWorkService({
    dir: queueDir(homedir()), workDir: workDir(homedir()), work: workStore, history: queueHistory,
    hub: {
      sessions: () => hub.sessions(), tree: (n) => hub.tree(n),
      workedAt: (n, p) => hub.workedAt?.(n, p),
      prompt: (n, p, i, g, t, o) => hub.prompt(n, p, i, g, t, o),
    },
    record: (session) => {
      const r = memberStore.read(session);
      if (r.ok) return r.record;
      if (r.code === "missing") return null;
      return r.code === "other_project" ? "other-project" : "unusable";
    },
    isContainer: (n) => containers?.reachOf(n) !== undefined,
    hideSessions: cfg.hideSessions,
    hasQueueCli: () => queueCliInstalled(homedir()),
    paused: (s, p) => memberOps.paused?.(s, p) === true,
    pausedSessions: () => budgetService.pausedSessions(),
    promptLimiter: workPromptLimiter,
    waitingOf: (s, w) => workerQueueRef?.waitingOf(s, w),
    ideas: { read: (s) => ideas.read(s), append: (s, input) => ideas.append(s, input) },
    now: Date.now,
    feed: feedService,
    audit: (event, fields, login) => audit.log(event, fields, login),
    ...agentWorkHooks(() => agentRuntime),
    ...(decisionAlerts !== undefined ? { decisionAlerts } : {}),
  });
  agentRuntime = createAgentRuntime(agentRuntimeDeps({
    configDir: authDir, dataDir, home: homedir(), uid: process.getuid?.() ?? 0,
    loadHostSessions: () => listSessions(cfg.herdrBin),
    hub,
    pausedSessions: () => budgetService.pausedSessions(),
    paused: (s, p) => memberOps.paused?.(s, p) === true,
    promptLimiter: workPromptLimiter,
    members: memberStore,
    hideSessions: cfg.hideSessions,
    isContainer: (n) => containers?.reachOf(n) !== undefined,
    work: workStore, works,
    proxyHost: cfg.host,
    workAudit: (event, fields, login) => audit.log(event, fields, login),
    onPending: () => { if (quietReason() === undefined) void push?.deliverAgent(); },
    log: (event, fields) => audit.log(event, fields),
  }));
  // [lc56] the worker-queue delivery service: reads the queue logs, decides, prompts the worker panes.
  const workerQueue = createWorkerQueue({
    dir: queueDir(homedir()),
    hub,
    now: Date.now,
    isContainer: (n: string) => containers?.reachOf(n) !== undefined,
    pausedSessions: () => budgetService.pausedSessions(),
    audit: (event, fields) => audit.log(event, fields),
    inputLog,
    paused: (s, p) => memberOps.paused?.(s, p) === true,
    settleLeaving: (s) => memberOps.settleLeaving?.(s) ?? Promise.resolve(),
    briefCheck: (session, entry) => works.briefCheck(session, entry),
    gate: agentRuntime.approval.gate,
    onTick: (live) => {
      works.tick(live);
      agentRuntime?.tick();
    },
  });
  workerQueueRef = workerQueue;
  const stopWorkerQueue = workerQueue.start(); // the first tick finds the budget state unknown and delivers nothing
  const queueView = createQueueView({ dir: queueDir(homedir()), hub, isContainer: (n: string) => containers?.reachOf(n) !== undefined, decided: (s) => works.decided(s), waitingOf: (n, w) => workerQueue.waitingOf(n, w) });
  // [w99197bf0-b4] the setup wizard: the engine and the team catalogue are this release's own files
  const catalogue = cfg.teamSetupDir !== undefined ? team : createTeamService({ cfg: { ...cfg, teamSetupDir: join(repoRoot, "team-setup") }, env: process.env, now: Date.now, audit, models: modelProbe });
  // q1 rule 6: container roots, the data folder, mode-file folders, the config dir and Relay's own trees
  const keyRefuseDirs = [dataDir, join(repoRoot, "dist"), join(repoRoot, "node_modules"), authDir, ...(cfg.containers?.roots ?? [])];
  const modeRead = readPrivateFile(join(dataDir, "session-backends.json"), 1024 * 1024, { requireUid: process.getuid?.() ?? 0 });
  if (modeRead.ok) {
    try {
      const parsed = JSON.parse(modeRead.text) as { sessions?: Record<string, { dir?: unknown }> };
      for (const e of Object.values(parsed.sessions ?? {})) if (typeof e?.dir === "string" && e.dir !== "") keyRefuseDirs.push(e.dir);
    } catch { keyRefuseDirs.push("/"); } // fail closed like refusedDirs
  }
  const providerCheck = createProviderCheck({ systemdRunBin: cfg.systemdRunBin, sessionPath: cfg.sessionPath, home: homedir(), workDir: join(dataDir, "setup", "test"), marksFile: join(authDir, "provider-marks.json") });
  const keyLogin = createKeyLogin({ home: homedir(), configDir: authDir, env: process.env, now: Date.now, refuse: keyRefuseDirs, models: modelProbe, clearMarks: (id) => providerCheck.clearMarks(id) });
  const setup = createSetupService({
    cfg, root: repoRoot.replace(/\/$/, ""), home: homedir(), configDir: authDir, configPath, dataDir, hub, lifecycle, models: modelProbe, catalogue, audit,
    providers: providerCheck,
    modelDefault: () => settings.get().modelDefault,
  });
  const providers = createProvidersService({
    home: homedir(), configDir: authDir, ownPort: cfg.port, systemdRunBin: cfg.systemdRunBin, sessionPath: cfg.sessionPath,
    audit, env: process.env, now: Date.now, models: modelProbe, keys: keyLogin,
    // [lc130-p2b] who uses a provider: settings default/presets, templates, running sessions' roles
    settings: () => { const s = settings.get(); return { modelDefault: s.modelDefault, teamPresets: s.teamPresets }; },
    templates: async () => { const st = await templates.state(); return { personal: st.personal, builtins: st.builtins }; },
    sessions: async () => collectRunningSessionRefs(hub.sessions().map((s) => {
      const rec = memberStore.read(s.name);
      const tree = hub.tree(s.name);
      return {
        name: s.name, state: s.state,
        ...(rec.ok ? { record: { members: rec.record.members.map((m) => ({ key: m.key, ...(m.model !== undefined ? { model: m.model } : {}) })), lead: { pane: rec.record.lead.pane } } } : {}),
        ...(tree !== undefined ? { tree: { panes: tree.panes } } : {}),
      };
    })),
    // [lc130-p2b] M22 redacted diagnostics: fixed fields only from the shared provider probe and check
    summary: async (endpointIds) => {
      const reply = await modelProbe.get();
      const list = reply.state === "ok" ? reply.list : undefined;
      const md = settings.get().modelDefault;
      const def = list?.default;
      const piDefault = def !== undefined && def.p !== "unknown" && def.id !== "unknown" ? `${def.p}/${def.id}` : undefined;
      const prefer = [...new Set([md.mode === "model" ? md.ref : undefined, piDefault].filter((x): x is string => x !== undefined))];
      const ids = [...new Set([
        ...SETUP_BUILTIN_PROVIDERS,
        ...(list?.providers.map((p) => p.p) ?? []),
        ...(reply.state === "ok" && reply.extensions !== undefined ? reply.extensions : []),
        ...(list?.models.map((m) => m.p) ?? []),
        ...endpointIds,
      ])].slice(0, 64);
      const modelsProblem = reply.state === "ok" && reply.problem === "models_json";
      const rows = await providerCheck.rows(ids, list, prefer, {
        ...(reply.state === "ok" && reply.extensions !== undefined ? { extensions: reply.extensions } : {}),
        ...(modelsProblem ? { modelsProblem: true as const } : {}),
      });
      return { rows };
    },
  });
  dropLoginsIfMarked(dataDir, authDir, cfg.cookieSecure); // before createServer loads the logins
  let server: ReturnType<typeof createServer>;
  try {
    server = createServer({ inputLog, queue: queueView, setup, providers, agents: agentRuntime, providerKey: keyLogin, hideSessions: cfg.hideSessions, hub, lifecycle, streams, audit, settings, usage, authDir, allowedHosts, allowedOrigins, staticDir, cookieSecure: cfg.cookieSecure, push, views, team, models: modelProbe, modelLink, members: memberOps, templates, ideas, backgrounds, activity, uploads, diag, usageToday, timeline: (range) => timeline.get(range), budget: () => budgetService.get(), works, artifacts: { workDir: workDir(homedir()), lookup: (s, a, rev, idx) => works.artifactLookup(s, a, rev, idx) }, promptLimiter: workPromptLimiter, ...(containers !== undefined ? { containers } : {}), conversation: { reader: convReader, root: sessionsRoot, thread: threadService, feed: feedService, activity: activityService } }, gate?.server);
  // [T17] the startup reconcile: after the server is up (the hub can prove ownership), adopt
  // the running net units + sweep this instance's orphans; a restart never stops a session
  } catch (err) { hub.close(); gate?.close(); return die((err as Error).message); }
  if (gate !== undefined) gate.detach(); // S1: the app's listeners now serve the gate's listening socket
  if (gate !== undefined && cfg.host !== "127.0.0.1") {
    console.log(`note: the unlock kept 127.0.0.1 as the bind address; restart the service to listen on ${cfg.host}:${cfg.port}`);
  }
  server.on("error", (err: NodeJS.ErrnoException) => die(`cannot listen on ${gate !== undefined ? "127.0.0.1" : cfg.host}:${cfg.port}: ${err.code ?? "error"}`));
  if (gate === undefined) await new Promise<void>((resolve) => server.listen(cfg.port, cfg.host, resolve));
  // [w114e39fb-b8b] the agent API composition: off, on or paused from its own files; binds nothing while off
  try { await agentRuntime.start(); } catch { audit.log("agent_start_failed", { reason: "failed" }); }
  // [T17-fix m5] the startup reconcile runs AFTER listen, IN THE BACKGROUND: the 10 s
  // unit-state runners must not delay the listen; the status says why 'net' until adopt ran
  if (containers !== undefined) void containers.reconcile().catch(() => { /* the app still serves; the status says why */ });
  const stopMemberWiring = memberWiring.start(); // [lc94-p4b] event-driven seeding/adopt for running host sessions
  void memberOps.settleJoining().catch(() => { /* boot settle is best effort; a later start or reconnect settles */ });

  let stopping = false;
  const stop = async () => {
    if (stopping) process.exit(0); // a SECOND signal during the drain exits at once
    stopping = true;
    console.log("shutting down");
    // refuse first, then drain: while the drain waits, no browser may start a NEW
    // lifecycle operation that the drain would cut in half
    lifecycle.closing(); // new lifecycle ops answer busy
    try { server.close(); } catch { /* already closed */ } // no new connections or WS upgrades; live ones drain
    // an in-flight lifecycle operation (create with cleanup, stop) finishes or cleans
    // up on its own: bounded by 15 s, well under the unit's TimeoutStopSec=20
    try { await lifecycle.waitIdle(15_000); } catch { /* the app exits anyway */ }
    try { await agentRuntime?.stop(); } catch { /* the app exits anyway */ }
    try { await settings.flush(); } catch { /* the value stays in memory; never block the exit */ }
    usage.stop(); // SPIKE usage meters: no poll outlives the shutdown
    clearInterval(usageTimer); // the usage observer's background timer is gone before exit
    stopTimelineWarm();
    stopBudgetWarm(); // [lc55] the budget loop stops with the timeline loop
    budgetService.close(); // and the settings subscription goes with it
    stopWorkerQueue(); // [lc56] the queue timer stops; close makes later ticks no-ops (before the hub closes)
    workerQueue.close();
    stopMemberWiring();
    try { server.closeWebSockets(); } catch { /* already closed */ }
    try { server.close(); } catch { /* already closed */ }
    try { server.closeAllConnections(); } catch { /* already closed */ }
    try { streams.closeAll(); } catch { /* already closed */ }
    try { usageAlerts?.close(); } catch { /* already closed */ } // before the hub, like the notifier
    try { notifier?.close(); } catch { /* already closed */ } // pending debounced alerts never fire after the hub is gone
    try { modelLink.close(); } catch { /* already closed */ } // [lc90-t5b] pending switches answer lost
    try { hub.close(); } catch { /* already closed */ }
    try { void containers?.close(); } catch { /* already closed */ }
    process.exit(0);
  };
  process.on("SIGINT", () => { void stop(); });
  process.on("SIGTERM", () => { void stop(); });
  // the handlers are registered BEFORE the listening line: a parent that reads the log and
  // signals at once must hit them, never the default kill action (the log write is sync)
  if (gate === undefined) console.log(`listening on ${cfg.host}:${cfg.port}`);
  void team.catalog(); // warm the cache; a failure writes the one team_unavailable line
}

/** [lc109 B2] `main.ts check`: prove a release copy can load its modules, config,
 *  token file and dist/web, then exit without listening, writing or touching the service. */
async function check(): Promise<void> {
  // main.ts's static imports loaded every server module; load the one lazy module too
  await import("./backup/cli.ts");
  if (existsSync(configPath)) {
    try { loadConfig(configPath); } catch (err) { die(`check failed: ${(err as Error).message}`); }
  }
  const tokenHash = join(authDir, "token.hash");
  if (existsSync(tokenHash)) {
    try { loadTokenHash(authDir); } catch (err) { die(`check failed: ${(err as Error).message}`); }
  }
  let html: string;
  try { html = readFileSync(join(staticDir, "index.html"), "utf8"); } catch {
    die(`check failed: dist/web/index.html cannot be read at ${staticDir}`);
  }
  const refs = [...html.matchAll(/(?:src|href)="([^"']*assets\/[^"']+\.(?:js|css))"/g)]
    .map((m) => m[1]!.replace(/^[.][/]?/, "").replace(/^\//, ""));
  if (refs.length === 0) die("check failed: dist/web/index.html has no assets/ reference");
  for (const ref of refs) {
    if (!existsSync(join(staticDir, ref))) die(`check failed: dist/web/${ref} is missing`);
  }
  process.stdout.write("check ok\n");
}

const command = process.argv[2];
if (command === "check") {
  await check();
} else if (command === "init") {
  const { created, plaintext } = initToken(authDir);
  try { removeSetupCode(authDir); } catch { /* [P2-10] the token makes any setup code stale */ }
  if (created) showToken(plaintext!, "Login token created.");
  else process.stderr.write(`A token already exists in ${authDir}. It cannot be shown again; run "rotate" to replace it.\n`);
} else if (command === "rotate") {
  const plaintext = rotateToken(authDir);
  try { removeSetupCode(authDir); } catch { /* a stale setup code never survives a rotated token */ }
  showToken(plaintext, "New login token created. The running service keeps the old one until it is restarted (systemctl --user restart herdr-webui).");
} else if (command === "backup" || command === "restore") {
  const { runBackupCli } = await import("./backup/cli.ts");
  process.exitCode = await runBackupCli(process.argv.slice(2), process.env, {
    out: (s) => process.stdout.write(s.endsWith("\n") ? s : `${s}\n`),
    err: (s) => process.stderr.write(s.endsWith("\n") ? s : `${s}\n`),
  });
} else if (command === undefined || command === "serve") {
  await serve();
} else {
  die(`usage: main.ts [serve | init | rotate | backup | restore | check]`);
}
