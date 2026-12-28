// w99197bf0-b2 S4: core writes cookieSecure only when config.json has no such key
// (a core-only change on an https install must never drop the Secure cookie).
import { test } from "node:test";
import assert from "node:assert/strict";
import { feature } from "./features/core.ts";
import { fakeFs } from "./testkit.ts";
import type { Ctx } from "./types.ts";

const mk = (config: Record<string, unknown> | undefined): Ctx => {
  const table: Record<string, never> = {};
  const fs = fakeFs({ "/home/u": { kind: "dir", mode: 0o755, uid: 1000 }, ...table }, 1000);
  if (config !== undefined) {
    return {
      home: "/home/u", repo: "/home/u/repo", configDir: "/home/u/.config/herdr-webui", dataDir: "/home/u/.local/share/herdr-webui",
      uid: 1000, env: { HOME: "/home/u", PATH: "/usr/bin:/bin" }, fs,
      runner: { probe: async () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} }), apply: async () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} }) },
      prompt: { interactive: false, ask: async () => undefined } as never,
      bins: { npm: "/usr/bin/npm", bash: "/usr/bin/bash", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl" },
      now: () => 1_700_000_000_000, fetch: (async () => { throw new Error("no"); }) as unknown as typeof fetch,
      io: { out: () => {}, err: () => {}, isTty: true },
      flags: { command: "install", yes: true, features: ["core"], noFeatures: false, acceptRisk: [], dryRun: false, noStart: true, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
      answers: {}, consent: new Set(), state: { selected: ["core"] }, lockHeld: true, dryRun: false,
    };
  }
  return {
    home: "/home/u", repo: "/home/u/repo", configDir: "/home/u/.config/herdr-webui", dataDir: "/home/u/.local/share/herdr-webui",
    uid: 1000, env: { HOME: "/home/u", PATH: "/usr/bin:/bin" }, fs,
    runner: { probe: async () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} }), apply: async () => ({ code: 0, timedOut: false, stdout: "", stderr: "", truncated: false, facts: {} }) },
    prompt: { interactive: false, ask: async () => undefined } as never,
    bins: { npm: "/usr/bin/npm", bash: "/usr/bin/bash", systemctl: "/usr/bin/systemctl", loginctl: "/usr/bin/loginctl" },
    now: () => 1_700_000_000_000, fetch: (async () => { throw new Error("no"); }) as unknown as typeof fetch,
    io: { out: () => {}, err: () => {}, isTty: true },
    flags: { command: "install", yes: true, features: ["core"], noFeatures: false, acceptRisk: [], dryRun: false, noStart: true, noRestart: false, pull: "ask", force: false, pulled: false, help: false },
    answers: {}, consent: new Set(), state: { selected: ["core"] }, lockHeld: true, dryRun: false,
  };
};

test("[w99197bf0-b2 S4] core writes cookieSecure only when config.json has no such key", async () => {
  // a config WITH the key (an https install): a core-only change keeps the key untouched
  const fsWith = fakeFs({ "/home/u": { kind: "dir", mode: 0o755, uid: 1000 }, "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ port: 8787, herdrBin: "/old/herdr", cookieSecure: true }) } }, 1000);
  const ctx1 = { ...mk(undefined), fs: fsWith };
  const steps1 = await feature.plan({ herdrBin: "/new/herdr" }, ctx1);
  const cfg1 = steps1.find((s) => s.kind === "config");
  assert.ok(cfg1 !== undefined && cfg1.kind === "config");
  assert.equal(Object.hasOwn(cfg1.patch.set ?? {}, "cookieSecure"), false, "cookieSecure true is not overwritten");
  assert.equal(cfg1.patch.set?.herdrBin, "/new/herdr");
  // the key false: also untouched
  const fsFalse = fakeFs({ "/home/u": { kind: "dir", mode: 0o755, uid: 1000 }, "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ cookieSecure: false }) } }, 1000);
  const stepsF = await feature.plan({ herdrBin: "/new/herdr" }, { ...mk(undefined), fs: fsFalse });
  const cfgF = stepsF.find((s) => s.kind === "config");
  assert.ok(cfgF !== undefined && cfgF.kind === "config");
  assert.equal(Object.hasOwn(cfgF.patch.set ?? {}, "cookieSecure"), false);
  // a config WITHOUT the key: safe default false is written
  const fsNo = fakeFs({ "/home/u": { kind: "dir", mode: 0o755, uid: 1000 }, "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ port: 8787 }) } }, 1000);
  const stepsN = await feature.plan({ herdrBin: "/new/herdr" }, { ...mk(undefined), fs: fsNo });
  const cfgN = stepsN.find((s) => s.kind === "config");
  assert.ok(cfgN !== undefined && cfgN.kind === "config");
  assert.equal(cfgN.patch.set?.cookieSecure, false);
  // no config file at all: the fresh install still writes cookieSecure false
  const steps0 = await feature.plan({ herdrBin: "/new/herdr" }, mk(undefined));
  const cfg0 = steps0.find((s) => s.kind === "config");
  assert.ok(cfg0 !== undefined && cfg0.kind === "config");
  assert.equal(cfg0.patch.set?.cookieSecure, false);
});
