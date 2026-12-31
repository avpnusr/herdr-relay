// Shared fixture for http.test.ts and ws.test.ts: a real server on an ephemeral
// port, a controllable fake Hub and fake StreamManager, a real Audit collector.
// The real hub/stream manager are covered by hub.test.ts / streams.test.ts.
import type { SetupService } from "./setupservice.ts";
import type { AgentRuntime } from "./agentapi/runtime.ts";
import type { ProvidersService } from "./providers/service.ts";
import { after } from "node:test";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { initToken } from "./auth.ts";
import { createServer, type Limits } from "./http.ts";
import type { WorkService } from "./workservice.ts";
import type { PromptLimiter } from "./promptlimits.ts";
import { createAudit } from "./audit.ts";
import type { Diag } from "../shared/diag.ts";
import type { DayUsage } from "../shared/usageday.ts";
import type { TimelineAnswer, TimelineRange } from "../shared/timeline.ts";
import type { BudgetAnswer } from "../shared/budgets.ts";
import type { QueueAnswer } from "../shared/queueview.ts";

/** [lc50 T4] the fixture's fake today's-usage: a fixed GOOD DayUsage (sorted names, no paths). */
export const fakeDay = (): DayUsage => ({
  totalUsd: 1.25,
  rows: [ { names: ["backend", "lead"], usd: 1 }, { names: ["frontend"], usd: 0.25 } ],
  otherUsd: 0,
  partial: false,
  unpricedReplies: 0,
});
/** [lc49 T4] the fixture's fake diag collector: a fixed GOOD snapshot (all fields, 7-hex), no paths. */
export const fakeDiag = (): Diag => ({
  uptimeS: 63.5,
  versions: { running: "aaa1111", checkout: "bbb2222", build: "ccc3333" },
  disks: [ { id: "home", usedB: 12, freeB: 34, totalB: 56 }, { id: "root", usedB: 78, freeB: 90, totalB: 12 } ],
  load5: 0.25,
  cores: 8,
  memFreeB: 512,
  memTotalB: 4096,
});

import type { Hub, ModelGate, PromptGate, TabGate } from "./hub.ts";
import { createSettingsStore, type SettingsStore } from "./settingsstore.ts";
import { createUsageService, type UsageService } from "./usage.ts"; // SPIKE usage meters
import { writePrivateFile } from "./privatefile.ts";
import { createPushStore } from "./pushstore.ts";
import { createIdeasStore, type IdeasStore } from "./ideasstore.ts";
import { backgroundStoreFor, type BackgroundStore } from "./backgroundstore.ts";
import { activityFor } from "./activityrecorder.ts";
import { uploadStoreFor, type UploadStore } from "./uploadstore.ts";
import type { ActivityStore } from "./activitystore.ts";
import { createPushService, type PushService } from "./pushservice.ts";
import { createViewRegistry, type ViewRegistry } from "./views.ts";
import type { TeamService } from "./team.ts";
import type { ModelProbeReply } from "./modelprobe.ts";
import type { ModelLinkService } from "./modellink.ts";
import type { MemberOps } from "./memberops.ts";
import type { TemplatesService } from "./templateservice.ts";
import { createBudget } from "./notify.ts";
import type { PushSender, SendOptions, SendOutcome, PushTarget } from "./pushsender.ts";
import type { Lifecycle, SessionProgress } from "./lifecycle.ts";
import type { ConnStreams, StreamManager } from "./streams.ts";
import type { ServerMsg, SessionSummary, SessionTree } from "../shared/protocol.ts";

export type Frame = Record<string, any>;
export const HOST = "hw.test";
export const ORIGIN = "https://hw.test";
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const cleanups: Array<() => unknown> = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});
export const nap = (ms = 40) => new Promise((r) => setTimeout(r, ms));
export const until = async (cond: () => boolean, what: string, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await nap(5);
  }
};

export const TREE: SessionTree = {
  name: "webui-test-1",
  instance: "inst-1",
  workspaces: [{ workspaceId: "w1", label: "main", tabs: [{ tabId: "w1:t1", label: "tab 1", paneIds: ["w1:p1"] }] }],
  panes: {
    "w1:p1": { paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: "pi" },
    "w1:p2": { paneId: "w1:p2", tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: "pi 2" },
    "w1:p3": { paneId: "w1:p3", tabId: "w1:t1", workspaceId: "w1", cwd: "/d", title: "pi 3" },
  },
};

export interface FakeHub {
  summaries: SessionSummary[];
  trees: Record<string, SessionTree | undefined>;
  historyHold?: Promise<void>; // when set, hub.history waits for this before resolving
  paneReadText?: string; // what hub.history returns without ansi
  paneReadAnsiText?: string; // what hub.history returns with {ansi:true} (scroll spike)
  hasScrollback?: boolean | undefined; // what hub.hasScrollback reports; undefined = as today (ansi reads proceed)
  agentSessionPath?: string; // what hub.agentSessionPath reports; undefined = no session file for the pane
  agentSessionPaths?: Record<string, string>; // [lc64 F3c] per-pane paths; undefined = use agentSessionPath
  agentSessionPathCalls: Array<[string, string, string]>; // every agentSessionPath(name, pane, instance) call, in order
  modelGateCalls: Array<[string, string, string, string]>; // [lc90-t5b] every modelGate(session, pane, instance, gen) call
  modelGateResult?: ModelGate; // default { ok: true }
  historyCalls: Array<{ name: string; pane: string; instance: string; opts: { ansi?: boolean } | undefined }>; // scroll spike: what the handler asked for
  /** reply-box T4: every promptGate/prompt call, args included (the text too, so tests can assert what arrived) */
  calls: { gate: Array<[string, string, string, string]>; prompt: Array<{ name: string; pane: string; instance: string; gen: string; text: string }> };
  promptGateResult?: PromptGate; // default { ok: true }
  promptOutcome?: "ok" | "bad_request" | "not_found" | "blocked" | "limit" | "failed" | "unconfirmed" | "draft"; // default "ok"
  promptHold?: Promise<void>; // when set, hub.prompt waits for this before settling
  /** tab rename R2: every tabGate/renameTab call, the normalised label included */
  tabCalls: { gate: Array<[string, string, string, string, string | undefined]>; rename: Array<{ name: string; tab: string; instance: string; label: string; from: string | undefined }> };
  tabGateResult?: TabGate; // default { ok: true, unchanged: false }
  renameOutcome?: "ok" | "bad_request" | "not_found" | "exists" | "limit" | "failed" | "unconfirmed"; // default "ok"
  renameHold?: Promise<void>; // when set, hub.renameTab waits for this before settling
  fireList(): void;
  fireTree(session: string, tree?: SessionTree | { disconnected: true }): void;
  hub: Hub;
}

export function fakeHub(): FakeHub {
  const listSubs = new Set<(s: SessionSummary[]) => void>();
  const treeSubs = new Map<string, Set<(t: unknown) => void>>();
  const f: FakeHub = {
    summaries: [
      { name: "webui-test-1", state: "running", directory: "/d", counts: { idle: 1, working: 0, blocked: 0, done: 0, unknown: 0 } },
    ],
    trees: { "webui-test-1": TREE },
    historyCalls: [],
    agentSessionPathCalls: [],
    modelGateCalls: [],
    calls: { gate: [], prompt: [] },
    tabCalls: { gate: [], rename: [] },
    fireList() {
      for (const fn of [...listSubs]) fn(f.summaries);
    },
    fireTree(session, tree) {
      for (const fn of [...(treeSubs.get(session) ?? [])]) fn(tree ?? f.trees[session] ?? { disconnected: true });
    },
    hub: {
      sessions: () => f.summaries,
      tree: (name: string) => f.trees[name],
      onList: (fn: (s: SessionSummary[]) => void) => {
        listSubs.add(fn);
        return () => void listSubs.delete(fn);
      },
      onTree: (name: string, fn: (t: unknown) => void) => {
        if (!treeSubs.has(name)) treeSubs.set(name, new Set());
        treeSubs.get(name)!.add(fn);
        return () => {
          treeSubs.get(name)!.delete(fn);
        };
      },
      instanceOf: (name: string) => f.trees[name]?.instance,
      paneExists: (name: string, pane: string, instance: string) =>
        !!f.trees[name] && f.trees[name]!.instance === instance && pane in f.trees[name]!.panes,
      paneSize: () => ({ cols: 80, rows: 24 }),
      refresh: () => {}, // the real hub queues a poll; ws tests never need it (the lifecycle is faked)
      promptGate: (name: string, pane: string, instance: string, gen: string) => {
        f.calls.gate.push([name, pane, instance, gen]);
        return f.promptGateResult ?? { ok: true };
      },
      prompt: async (name: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }) => {
        if (opts?.paused?.() === true) throw new Error("busy"); // [lc94-r10fix N2] after the screen read, before typing
        f.calls.prompt.push({ name, pane, instance, gen, text });
        if (f.promptHold) await f.promptHold;
        const oc = f.promptOutcome ?? "ok";
        if (oc !== "ok") throw new Error(oc);
      },
      tabGate: (name: string, tab: string, instance: string, label: string, from?: string) => {
        f.tabCalls.gate.push([name, tab, instance, label, from]);
        return f.tabGateResult ?? { ok: true, unchanged: false };
      },
      renameTab: async (name: string, tab: string, instance: string, label: string, from?: string) => {
        f.tabCalls.rename.push({ name, tab, instance, label, from });
        if (f.renameHold) await f.renameHold;
        const oc = f.renameOutcome ?? "ok";
        if (oc !== "ok") throw new Error(oc);
      },
      // mimics the real hub: the instance gate, then the raw pane.read text
      history: async (name: string, pane: string, instance: string, opts?: { ansi?: boolean }) => {
        f.historyCalls.push({ name, pane, instance, opts });
        if (!f.trees[name] || f.trees[name]!.instance !== instance || !(pane in f.trees[name]!.panes)) throw new Error("not_found");
        await f.historyHold;
        if (opts?.ansi) return f.paneReadAnsiText ?? f.paneReadText ?? "canned history\n";
        return f.paneReadText ?? "canned history\n";
      },
      hasScrollback: () => f.hasScrollback,
      agentSessionPath: (name: string, pane: string, instance: string) => {
        f.agentSessionPathCalls.push([name, pane, instance]);
        if (f.agentSessionPaths !== undefined && Object.hasOwn(f.agentSessionPaths, pane)) return f.agentSessionPaths[pane];
        return f.agentSessionPath;
      },
      modelGate: (name: string, pane: string, instance: string, gen: string) => {
        f.modelGateCalls.push([name, pane, instance, gen]);
        return f.modelGateResult ?? { ok: true };
      },
      close: () => {},
    } as unknown as Hub,
  };
  return f;
}

export interface FakeConn {
  fp: string;
  calls: Array<[string, ...unknown[]]>;
  disposed: boolean;
  send: (m: ServerMsg) => void; // the connection's send path: lets tests emit server messages
}
export interface FakeStreams {
  conns: FakeConn[];
  mgr: StreamManager;
}

export function fakeStreams(getHub: () => Hub): FakeStreams {
  const f: FakeStreams = { conns: [], mgr: null as unknown as StreamManager };
  f.mgr = {
    connection(fp: string, send: (m: ServerMsg) => void, _bufferedAmount: () => number) {
      const rec: FakeConn = { fp, calls: [], disposed: false, send };
      f.conns.push(rec);
      const record = (op: string) => (...a: unknown[]) => {
        rec.calls.push([op, ...a] as [string, ...unknown[]]);
        return true; // the fake never refuses; the real manager returns false on error
      };
      const cs: ConnStreams = {
        // mimics the real manager's gate: a pane the hub does not know is refused
        // with {t:"error", ref} and open returns false (the sid must not count as open)
        open: (sid: number, session: string, pane: string, instance: string) => {
          if (!getHub().paneExists(session, pane, instance)) {
            send({ t: "error", code: "not_found", ref: String(sid) });
            return false;
          }
          rec.calls.push(["open", sid, session, pane, instance]);
          return true;
        },
        control: record("control"), input: record("input"),
        resize: record("resize"), release: record("release"), close: record("close"),
        dispose: () => {
          rec.disposed = true;
        },
      };
      void send;
      return cs;
    },
    closeAll: () => {},
  } as unknown as StreamManager;
  return f;
}

export interface FakeLifecycle {
  calls: Array<[string, ...unknown[]]>;
  newModels: Array<{ name: string; model: string }>; // [lc90-t2] solo model values that reached newSession
  newScript: SessionProgress[]; // progress steps the fake emits for new/start
  err?: Error; // when set, every op rejects with it AFTER the hold
  hold?: Promise<void>; // when set, every op waits for it first
  release?: () => void;
  lifecycle: Lifecycle;
  cancelTeams: () => Promise<void>; // B5c: recorded for the logout-all test
  cancelCalls: () => number;
}

export function fakeLifecycle(now?: () => number): FakeLifecycle {
  const cancelCalls: number[] = [];
  const f: FakeLifecycle = { calls: [], newScript: [], newModels: [], lifecycle: null as unknown as Lifecycle, cancelTeams: async () => { cancelCalls.push(1); }, cancelCalls: () => cancelCalls.length };
  let stopInFlight = false;
  let newInFlight = false;
  let lastStopAt = -Infinity; // mimics the real global cooldown for stop (answers limit)
  f.lifecycle = {
    // mimics the real lifecycle: a second create while one runs is busy at once
    async newSession(req, onProgress, fp) {
      if (newInFlight) throw new Error("busy");
      newInFlight = true;
      try {
        f.calls.push(["new", req.name, req.cwd, fp, ...("team" in req && req.team !== undefined ? [req.team] : [])]);
        if (req.model !== undefined) f.newModels.push({ name: req.name, model: req.model });
        await f.hold;
        for (const p of f.newScript) onProgress(p);
        if (f.err) throw f.err;
        f.calls.push(["new-done", req.name]);
      } finally {
        newInFlight = false;
      }
    },
    async startSession(name, onProgress, fp) {
      f.calls.push(["start", name, fp]);
      await f.hold;
      for (const p of f.newScript) onProgress(p);
      if (f.err) throw f.err;
      f.calls.push(["start-done", name]);
    },
    async deleteSession(name, typedName, fp) {
      f.calls.push(["delete", name, typedName, fp]);
      await f.hold;
      if (f.err) throw f.err;
      f.calls.push(["delete-done", name]);
    },
    // mimics the real lifecycle: typedName mismatch is forbidden before anything runs,
    // a stop while one is in flight is busy, and the 2 s cooldown answers limit (pinned)
    async stopSession(name, typedName, fp) {
      if (stopInFlight) throw new Error("busy");
      if (typedName !== name) throw new Error("forbidden");
      if (now && now() - lastStopAt < 2_000) throw new Error("limit");
      f.calls.push(["stop", name, typedName, fp]);
      stopInFlight = true;
      try {
        await f.hold;
        if (f.err) throw f.err;
        if (now) lastStopAt = now();
        f.calls.push(["stop-done", name]);
      } finally {
        stopInFlight = false;
      }
    },
    waitIdle: async () => true,
    closing: () => {},
    cancelTeams: async () => { cancelCalls.push(1); },
    withMutex: async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      if (newInFlight || stopInFlight) throw new Error("busy");
      f.calls.push(["withMutex", name]);
      return await fn();
    },
  };
  return f;
}

export interface PushF {
  store: ReturnType<typeof createPushStore>;
  calls: Array<{ target: PushTarget; payload: string; options: SendOptions }>;
  setOutcome(o: SendOutcome): void;
  failWrites(on: boolean): void; // toggle the store's disk write (tests the failed-revoke audit)
}

export async function start(over: { setup?: SetupService; agents?: AgentRuntime | ((auth: { authDir: string; token: string }) => AgentRuntime); providers?: ProvidersService; providerKey?: import("./providers/keylogin.ts").KeyLoginService; allowedOrigins?: string[]; works?: WorkService; promptLimiter?: PromptLimiter; hideSessions?: readonly string[]; limits?: Partial<Limits>; cookieSecure?: boolean; settings?: SettingsStore; usage?: UsageService; push?: PushService; views?: ViewRegistry; team?: TeamService; models?: { get(refresh?: boolean, maxAgeMs?: number): Promise<ModelProbeReply> }; modelLink?: ModelLinkService; /** [lc94-p5a] the membership surface: undefined = members.get answers manageable off */ members?: MemberOps; /** [lc94-p7w] the templates surface: undefined = templates.* answer off */ templates?: TemplatesService; ideas?: IdeasStore; backgrounds?: BackgroundStore; activity?: ActivityStore; uploads?: UploadStore; /** [T17] the container feature: undefined by default (the host-only fixture, byte for byte) */ containers?: import("./containers.ts").Containers; /** [lc44 P2d] the Conversation view: undefined = pane.conversation answers no_conversation */ conversation?: { reader: import("./conversation.ts").ConversationReader; root: string; thread?: import("./threadservice.ts").ThreadService; feed?: import("./feedservice.ts").FeedService; activity?: import("./activityservice.ts").ActivityService };
/** [lc49 T4] the diagnostics collector: undefined by default (the surface off, byte for byte) */ diag?: () => Diag;
/** [lc50 T4] today's usage collector: undefined by default (the surface off, byte for byte) */ usageToday?: () => Promise<DayUsage>;
  /** [lc54 B6] the timeline: undefined by default (the surface off, byte for byte) */ timeline?: (range: TimelineRange) => Promise<TimelineAnswer>;
  /** [lc55 T4] the budget service: undefined by default (the surface off, byte for byte) */ budget?: () => Promise<BudgetAnswer>;
  /** [lc59] the queue page view: undefined by default (the surface off, byte for byte) */ queue?: (session: string) => QueueAnswer;
  /** [lc58 N1] the input log: undefined by default (not tracked) */ inputLog?: { touch(session: string, pane: string): void }; } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hw-http-")));
  const authDir = join(dir, "auth");
  const token = initToken(authDir).plaintext!;
  const staticDir = join(dir, "static");
  mkdirSync(join(staticDir, "assets"), { recursive: true });
  // the real built page's shape, so the index rendering (settings panel spec) is exercised end to end
  writeFileSync(join(staticDir, "index.html"),
    '<!doctype html>\n<html lang="en" data-palette="auto">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">\n  <meta name="theme-color" content="#fffcfa" media="(prefers-color-scheme: light)">\n  <meta name="theme-color" content="#0f1218" media="(prefers-color-scheme: dark)">\n  <title>hw — ünïcode ✓</title>\n  <link rel="manifest" href="./manifest.webmanifest">\n  <link rel="icon" href="./icon-192.png" type="image/png">\n</head>\n<body>\n  <div id="app"></div>\n</body>\n</html>\n');
  writeFileSync(join(staticDir, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(staticDir, ".env"), "DOTFILE-CONTENT");
  mkdirSync(join(dir, "outside-dir"));
  writeFileSync(join(dir, "secret.txt"), "OUTSIDE-SECRET-CONTENT");
  symlinkSync(join(dir, "secret.txt"), join(staticDir, "link.txt"));
  const hubF = fakeHub();
  const streamsF = fakeStreams(() => hubF.hub);
  const lifecycleF = fakeLifecycle(() => clock.t);
  const clock = { t: 1_000_000 };
  const auditLines: string[] = [];
  const audit = createAudit((l) => auditLines.push(l));
  const settings = over.settings ?? createSettingsStore({ dir: join(dir, "settings"), log: (e, fl) => audit.log(e, fl) });
  // SPIKE usage meters: the fixture service has NO key file (unconfigured, zero network) and a temp Claude file
  const usage = over.usage ?? createUsageService({ claudeFile: join(dir, "claude-usage.json"), ollamaUsageFile: undefined, log: (e, fl) => audit.log(e, fl) });
  // push spec: the default is a real store in the fixture's temp dir behind a recording fake sender
  let pushWritesFail = false;
  const pushStore = createPushStore({ dir: join(dir, "push"), fingerprint: "fixture-fp", log: (e, fl) => audit.log(e, fl), writer: (json) => {
    if (pushWritesFail) throw new Error("disk full (fixture)");
    writePrivateFile(join(dir, "push"), "push.json", json);
  } });
  let pushOutcome: SendOutcome = "ok";
  const pushF: PushF = {
    store: pushStore,
    calls: [],
    setOutcome: (o: SendOutcome) => { pushOutcome = o; },
    failWrites: (on: boolean) => { pushWritesFail = on; },
  };
  const fakePushSender: PushSender = {
    send: async (target: PushTarget, payload: string, options: SendOptions) => {
      pushF.calls.push({ target, payload, options });
      return pushOutcome;
    },
  };
  const views = over.views ?? createViewRegistry({ now: () => clock.t });
  // the ideas store: a real store in the fixture's temp dir unless a test injects one
  const ideas = over.ideas ?? createIdeasStore({ home: dir, now: () => clock.t, log: (e, fl) => audit.log(e, fl) });
  // the background store: the SAME helper main.ts uses, wired to the fixture's settings and
  // clock, so the GC-through-the-server rows prove the closure reads the live settings value
  const backgrounds = over.backgrounds ?? backgroundStoreFor(settings, dir, () => clock.t);
  // the activity store + recorder: the same wiring main.ts uses (the fixture's temp home and
  // clock); an injected store replaces the listener surface for the cleanup rows
  const { store: activityDefault, record } = activityFor(dir, audit, () => clock.t);
  const activity = over.activity ?? activityDefault;
  // the reply-picture store: the same wiring main.ts uses (the fixture's temp home and clock)
  const uploads = over.uploads ?? uploadStoreFor(dir, () => clock.t);
  // the team service: a disabled fake unless a test injects one
  const team: TeamService = over.team ?? { enabled: () => false, catalog: async () => null, leadModel: async () => undefined, prepare: async () => ({ ok: false as const, why: "off" as const }), take: () => undefined, refund: () => {}, start: async () => undefined };
  // [lc90-t2] the model probe: always a fake here; NO test runs the real pi or systemd-run
  const models = over.models ?? { get: async (): Promise<ModelProbeReply> => ({ state: "failed", at: clock.t }) };
  // [lc90-t5b] the model-switch link: a fake here; NO test opens a real agent socket unless it injects one
  const modelLink: ModelLinkService = over.modelLink ?? {
    get: async () => ({ ok: false as const, code: "not_loaded" as const }),
    set: async (input, cb) => { cb.onEvent({ kind: "failed", id: input.id, code: "not_loaded" }); },
    cancel: async () => "not_loaded",
    pendingOf: () => undefined,
    close: () => {},
  };
  const push = over.push ?? createPushService({
    store: pushStore,
    sender: fakePushSender,
    publicKey: "K".repeat(87),
    audit: (e, fl) => audit.log(e, fl),
    budget: createBudget({ now: () => clock.t }),
  });
  const agents = typeof over.agents === "function" ? over.agents({ authDir, token }) : over.agents;
  const server = createServer({
    hub: hubF.hub, streams: streamsF.mgr, lifecycle: lifecycleF.lifecycle, audit, settings, usage, authDir,
    allowedHosts: [HOST], allowedOrigins: over.allowedOrigins ?? [ORIGIN], staticDir,
    cookieSecure: over.cookieSecure, limits: over.limits, now: () => clock.t,
    push, views, team, models, modelLink, ideas, backgrounds, activity, uploads,
    ...(over.containers !== undefined ? { containers: over.containers } : {}), // [T17] the pass-through
    ...(over.conversation !== undefined ? { conversation: over.conversation } : {}), // [lc44] the pane.conversation pass-through
    ...(over.diag !== undefined ? { diag: over.diag } : {}), // [lc49] the diag.get pass-through
    ...(over.usageToday !== undefined ? { usageToday: over.usageToday } : {}), // [lc50] the usage.today pass-through
    ...(over.timeline !== undefined ? { timeline: over.timeline } : {}), // [lc54] the timeline pass-through
    ...(over.budget !== undefined ? { budget: over.budget } : {}), // [lc55] the budget pass-through
    ...(over.queue !== undefined ? { queue: over.queue } : {}), // [lc59] the queue.get pass-through
    ...(over.hideSessions !== undefined ? { hideSessions: over.hideSessions } : {}),
    ...(over.inputLog !== undefined ? { inputLog: over.inputLog } : {}), // [lc58 N1] the input log pass-through
    ...(over.members !== undefined ? { members: over.members } : {}), // [lc94-p5a] the membership pass-through
    ...(over.templates !== undefined ? { templates: over.templates } : {}), // [lc94-p7w] the templates pass-through
    ...(over.works !== undefined ? { works: over.works } : {}), // [lc98-w4e] the work.* pass-through
    ...(over.promptLimiter !== undefined ? { promptLimiter: over.promptLimiter } : {}), // [lc98-w4e]
    ...(over.setup !== undefined ? { setup: over.setup } : {}), // [w99197bf0-b4] the setup.* surface
    ...(over.providers !== undefined ? { providers: over.providers } : {}), // [lc130-p2a] the providers.* surface
    ...(agents !== undefined ? { agents } : {}), // [w114e39fb-b8b] the Integrations surface
    ...(over.providerKey !== undefined ? { providerKey: over.providerKey } : {}), // [lc130-p3] the key route
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(async () => {
    server.closeWebSockets();
    await new Promise((r) => {
      server.close(r);
      server.closeAllConnections();
    });
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir, authDir, token, staticDir, hubF, streamsF, lifecycleF, clock, auditLines, settings, usage,
    server: server as Server & { closeWebSockets(): void }, port,
    pushF, views, push, ideas, backgrounds, activity, record, uploads, modelLink, members: over.members, templates: over.templates,
    uploadsInFlight: () => server.uploadsInFlight(),
  };
}
export type F = Awaited<ReturnType<typeof start>>;

export interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
export function req(f: F, method: string, path: string, opts: { headers?: Record<string, string>; body?: string | Buffer; noOrigin?: boolean; cookie?: string; json?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = {
    host: HOST,
    ...(method !== "GET" && method !== "HEAD" && !opts.noOrigin ? { origin: ORIGIN } : {}),
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    ...opts.headers,
  };
  let body = opts.body;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers["content-type"] ??= "application/json";
  }
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: "127.0.0.1", port: f.port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    r.on("error", reject);
    r.end(body);
  });
}
export const login = async (f: F, token = f.token): Promise<Res> => req(f, "POST", "/api/login", { json: { token } });
export const cookieOf = (res: Res): string => String((res.headers["set-cookie"] as string[])[0]).split(";")[0];

export interface Client { ws: WebSocket; frames: Frame[]; closed: Promise<number>; send(m: unknown): void; waitFor(pred: (f: Frame) => boolean, what?: string): Promise<Frame> }
export async function wsOpen(f: F, opts: { cookie?: string; origin?: string | null; host?: string; path?: string; autoPong?: boolean } = {}): Promise<Client> {
  const cookie = opts.cookie ?? cookieOf(await login(f));
  const headers: Record<string, string> = { Host: opts.host ?? HOST, Cookie: cookie };
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  const ws = new WebSocket(`ws://127.0.0.1:${f.port}${opts.path ?? "/ws"}`, { headers, ...(opts.autoPong === undefined ? {} : { autoPong: opts.autoPong }) });
  const frames: Frame[] = [];
  ws.on("message", (d) => frames.push(JSON.parse(String(d))));
  const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
  ws.on("error", () => {});
  await new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("unexpected-response", (_q, r) => rej(new Error(`status ${r.statusCode}`)));
    ws.once("error", rej);
  });
  cleanups.push(() => ws.terminate());
  const c: Client = {
    ws, frames, closed,
    send(m) {
      ws.send(typeof m === "string" ? m : JSON.stringify(m));
    },
    async waitFor(pred, what = "frame") {
      await until(() => frames.some(pred), what);
      return frames.find(pred)!;
    },
  };
  return c;
}
export const wsReject = (f: F, opts: { cookie?: string; origin?: string | null; host?: string; path?: string } = {}): Promise<{ status: number; body: string }> => {
  const headers: Record<string, string> = { Host: opts.host ?? HOST };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  const ws = new WebSocket(`ws://127.0.0.1:${f.port}${opts.path ?? "/ws"}`, { headers });
  return new Promise((resolve, reject) => {
    ws.on("unexpected-response", (_q, res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString("utf8") }));
    });
    ws.on("open", () => {
      ws.terminate();
      reject(new Error("upgrade was accepted"));
    });
    ws.on("error", (e) => reject(e));
  });
};
