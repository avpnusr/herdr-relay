// [lc90-t1] The one-shot `pi` model probe (lc90-t0 measured argv) and its small service:
// single-flight, success cached 10 min, failure 30 s, the last good list served stale after a
// failure, Refresh at most 1 per 30 s, never periodic. Injected spawn and clock; never logs
// stdout/stderr content.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./herdr/env.ts";
import { parseModelList, type ModelList } from "../shared/models.ts";

export const PROBE_DEADLINE_MS = 15_000;
export const REFRESH_DEADLINE_MS = 45_000;
export const PROBE_STDOUT_MAX = 1024 * 1024;
export const GOOD_CACHE_MS = 10 * 60_000;
export const FAIL_CACHE_MS = 30_000;
export const REFRESH_GAP_MS = 30_000;
export const PROBE_EXT = fileURLToPath(new URL("./modelprobe-ext.ts", import.meta.url));

/** The exact argv (never a shell): systemd-run scope first, then the offline one-shot pi probe. */
export function probeArgv(o: { refresh: boolean; deadlineMs?: number }): string[] {
  const deadline = o.deadlineMs ?? (o.refresh ? REFRESH_DEADLINE_MS : PROBE_DEADLINE_MS);
  return [
    "--user", "--scope", "--quiet", "--collect",
    "-p", "MemoryMax=600M",
    "-p", "MemorySwapMax=0",
    "-p", `RuntimeMaxSec=${Math.ceil(deadline / 1000) + 5}`,
    "-p", "TasksMax=64",
    "--",
    "pi", "--mode", "rpc", "--offline", "--no-session", "--no-tools", "--no-skills",
    "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve",
    "-e", PROBE_EXT,
  ];
}

/** [lc130-p1] Metadata the probe reports beside the catalogue: a broken models.json (boolean only)
 *  and the provider ids that extensions registered (for the provider rows). */
export interface ProbeInfo {
  readonly list: ModelList;
  readonly problem?: "models_json";
  readonly extensions?: readonly string[];
}
const PROBE_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const parseProbeInfo = (text: string): ProbeInfo | undefined => {
  const line = text.split("\n").find((l) => l.startsWith("HERDR-MODELS "));
  if (line === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(line.slice("HERDR-MODELS ".length));
    const list = parseModelList(raw);
    if (list === undefined || typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const r = raw as Record<string, unknown>;
    const problem = r.modelsError === true ? { problem: "models_json" as const } : {};
    let extensions: string[] | undefined;
    if (Array.isArray(r.extensions)) {
      const out: string[] = [];
      for (const x of r.extensions.slice(0, 64)) {
        if (typeof x === "string" && PROBE_PROVIDER_RE.test(x) && !out.includes(x)) out.push(x);
      }
      if (out.length > 0) extensions = out;
    }
    return { list, ...problem, ...(extensions !== undefined ? { extensions } : {}) };
  } catch {
    return undefined;
  }
};

/** Only the `HERDR-MODELS ` line is parsed; everything else on stdout is ignored. */
export function parseProbeOutput(text: string): ModelList | undefined {
  return parseProbeInfo(text)?.list;
}

export type ProbeSpawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface RunProbeOpts {
  systemdRunBin: string;
  sessionPath: string;
  refresh: boolean;
  deadlineMs: number;
  stdoutMax: number;
  spawn: ProbeSpawn;
  env: NodeJS.ProcessEnv;
}

function runProbe(o: RunProbeOpts): Promise<ProbeInfo | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess | undefined;
    let dir: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;

    const done = (list: ProbeInfo | undefined): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (dir !== undefined) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ }
      }
      resolve(list);
    };
    const killAndFail = (): void => {
      try { if (child?.pid !== undefined) process.kill(-child.pid, "SIGKILL"); } catch { try { child?.kill("SIGKILL"); } catch { /* gone */ } }
      done(undefined);
    };

    try {
      dir = mkdtempSync(join(tmpdir(), "herdr-models-"));
      chmodSync(dir, 0o700); // empty private cwd
      const env = childEnv(o.env);
      env.PATH = o.sessionPath;
      if (o.refresh) env.HERDR_MODELS_REFRESH = "1";
      child = o.spawn(o.systemdRunBin, probeArgv({ refresh: o.refresh, deadlineMs: o.deadlineMs }), {
        cwd: dir, env, stdio: ["pipe", "pipe", "ignore"], detached: true,
      });
      child.on("error", () => done(undefined));
      child.stdout?.on("data", (d: Buffer) => {
        if (settled || overflow) return;
        size += d.length;
        if (size > o.stdoutMax) { overflow = true; killAndFail(); return; }
        chunks.push(d);
      });
      child.on("close", () => {
        if (settled || overflow) return;
        done(parseProbeInfo(Buffer.concat(chunks).toString("utf8")));
      });
      timer = setTimeout(() => { if (!settled) killAndFail(); }, o.deadlineMs);
    } catch {
      done(undefined);
    }
  });
}

export type ModelProbeReply =
  | { state: "ok"; at: number; stale?: true; list: ModelList; problem?: "models_json"; extensions?: readonly string[] }
  | { state: "failed"; at: number };

export interface ModelProbeOpts {
  systemdRunBin: string;
  sessionPath: string;
  spawn?: ProbeSpawn;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  probeDeadlineMs?: number;
  refreshDeadlineMs?: number;
  goodCacheMs?: number;
  failCacheMs?: number;
  refreshGapMs?: number;
  stdoutMax?: number;
}

export interface ModelProbeService {
  /** [lc90-t2] maxAgeMs: the caller needs a list at most this old (probe again when older). */
  get(refresh?: boolean, maxAgeMs?: number): Promise<ModelProbeReply>;
  stats(): { probes: number; lastGoodAt?: number; lastFailAt?: number; lastRefreshAt?: number };
}

export function createModelProbe(o: ModelProbeOpts): ModelProbeService {
  const now = o.now ?? Date.now;
  const spawn = o.spawn ?? (nodeSpawn as ProbeSpawn);
  const env = o.env ?? process.env;
  const probeDeadlineMs = o.probeDeadlineMs ?? PROBE_DEADLINE_MS;
  const refreshDeadlineMs = o.refreshDeadlineMs ?? REFRESH_DEADLINE_MS;
  const goodCacheMs = o.goodCacheMs ?? GOOD_CACHE_MS;
  const failCacheMs = o.failCacheMs ?? FAIL_CACHE_MS;
  const refreshGapMs = o.refreshGapMs ?? REFRESH_GAP_MS;
  const stdoutMax = o.stdoutMax ?? PROBE_STDOUT_MAX;

  let lastGood: { list: ModelList; at: number; problem?: "models_json"; extensions?: readonly string[] } | undefined;
  let lastFailAt: number | undefined;
  let lastRefreshAt: number | undefined;
  let stale = false;
  let inflight: Promise<ProbeInfo | undefined> | undefined;
  let inflightRefresh = false;
  let probes = 0;

  const reply = (): ModelProbeReply => {
    if (lastGood !== undefined) {
      return {
        state: "ok", at: lastGood.at, ...(stale ? { stale: true as const } : {}), list: lastGood.list,
        ...(lastGood.problem !== undefined ? { problem: lastGood.problem } : {}),
        ...(lastGood.extensions !== undefined ? { extensions: lastGood.extensions } : {}),
      };
    }
    return { state: "failed", at: lastFailAt ?? now() };
  };

  return {
    async get(refresh = false, maxAgeMs?: number): Promise<ModelProbeReply> {
      const t = now();
      const exact = !refresh && maxAgeMs === 0;
      if (refresh) {
        if (lastRefreshAt !== undefined && t - lastRefreshAt < refreshGapMs) return reply(); // 1 refresh per 30 s
        lastRefreshAt = t;
      } else if (!exact) {
        if (lastGood !== undefined && t - lastGood.at < (maxAgeMs ?? goodCacheMs)) return reply(); // fresh enough
        if (lastFailAt !== undefined && t - lastFailAt < failCacheMs) return reply(); // failure cached 30 s
      }
      // a normal probe is offline: its list cannot answer a Refresh, so wait and ask again
      while (refresh && inflight !== undefined && !inflightRefresh) await inflight;
      // [lc130-p2d] maxAge 0 means now: wait for a probe that started before, then ask again
      if (exact) while (inflight !== undefined) await inflight;
      if (inflight === undefined) {
        probes++;
        inflightRefresh = refresh;
        const p = runProbe({
          systemdRunBin: o.systemdRunBin, sessionPath: o.sessionPath, refresh,
          deadlineMs: refresh ? refreshDeadlineMs : probeDeadlineMs,
          stdoutMax, spawn, env,
        }).then((info) => {
          const doneAt = now();
          if (info !== undefined) {
            lastGood = {
              list: info.list, at: doneAt,
              ...(info.problem !== undefined ? { problem: info.problem } : {}),
              ...(info.extensions !== undefined ? { extensions: info.extensions } : {}),
            };
            lastFailAt = undefined;
            stale = false;
          } else {
            lastFailAt = doneAt;
            if (lastGood !== undefined) stale = true;
          }
          return info;
        });
        inflight = p;
        void p.then(() => { if (inflight === p) inflight = undefined; }, () => { if (inflight === p) inflight = undefined; });
      }
      await inflight;
      return reply();
    },
    stats() {
      return {
        probes,
        ...(lastGood !== undefined ? { lastGoodAt: lastGood.at } : {}),
        ...(lastFailAt !== undefined ? { lastFailAt } : {}),
        ...(lastRefreshAt !== undefined ? { lastRefreshAt } : {}),
      };
    },
  };
}
