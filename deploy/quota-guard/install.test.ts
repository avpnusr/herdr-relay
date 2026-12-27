// deploy/quota-guard/install.sh against a TEMP HOME only (nothing real is touched: the OWNER installs it).
// Every spawn gets an explicit environment (no inherited HERDR_WEBUI_CONFIG); fixtures are 0600 via chmod.
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const INSTALL = join(REPO, "deploy", "quota-guard", "install.sh");
const NODE_DIR = dirname(process.execPath);
const BASE_PATH = `${NODE_DIR}:/usr/bin:/bin`;

interface Setup {
  root: string; home: string; outside: string; ext: string; agent: string;
  run(o?: { path?: string; env?: Record<string, string>; home?: string }): ReturnType<typeof spawnSync>;
  cleanup(): void;
}
/** A temp root with a HOME inside it; `outside` is a sentinel dir next to it whose content must never change. */
function setup(prepExt = false): Setup {
  const root = tmpDir("hw-qg-install-");
  const home = join(root, "home");
  mkdirSync(home);
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "sentinel"), "x");
  const agent = join(home, ".pi", "agent");
  const ext = join(agent, "extensions");
  if (prepExt) mkdirSync(ext, { recursive: true });
  const run: Setup["run"] = (o = {}) =>
    spawnSync("bash", [INSTALL], { env: { HOME: o.home ?? home, PATH: o.path ?? BASE_PATH, ...o.env }, cwd: root, encoding: "utf8" });
  return { root, home, outside, ext, agent, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Every path under `dir` with its type, mode and content: a snapshot to prove "nothing changed". */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isDirectory()) { out.push(`d ${p} ${(st.mode & 0o777).toString(8)}`); walk(p); }
      else out.push(`${st.isSymbolicLink() ? "l" : "f"} ${p} ${(st.mode & 0o777).toString(8)} ${st.isSymbolicLink() ? "" : readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out;
}
const put = (file: string, text: string, mode = 0o600): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); chmodSync(file, mode); };
const ok = (r: ReturnType<typeof spawnSync>): void => assert.equal(r.status, 0, String(r.stderr));
const STAGE_RE = /^\.herdr-webui-stage\./;

/** A stub `node`/`mv` dir first on PATH. */
function stubDir(root: string, name: string, script: string): string {
  const d = join(root, `stub-${name}`);
  mkdirSync(d);
  put(join(d, name), script, 0o755);
  return d;
}

/** Drives an INSTALLED entry in a child node process: the default export with a stub pi and a real AbortController. */
const DRIVER = `
const { pathToFileURL } = require("url");
(async () => {
  const m = await import(pathToFileURL(process.argv[1]).href);
  const h = new Map();
  m.default({ on: (ev, fn) => { h.set(ev, fn); } });
  const events = [...h.keys()].sort();
  const calls = [];
  const ctrl = new AbortController();
  const ctx = { model: { provider: process.argv[2] }, signal: ctrl.signal, hasUI: false, ui: { setStatus: (k, t) => calls.push(t === undefined ? "clear" : "set:" + t), notify() {} } };
  const abortAfter = Number(process.argv[3] || 0);
  if (abortAfter > 0) setTimeout(() => ctrl.abort(), abortAfter);
  const t0 = Date.now();
  const turn = h.get("turn_start");
  if (turn) await turn({ turnIndex: 0 }, ctx);
  process.stdout.write(JSON.stringify({ events, elapsed: Date.now() - t0, calls }));
})();
`;
function drive(home: string, entry: string, provider: string, abortAfterMs = 0): Promise<{ events: string[]; elapsed: number; calls: string[] }> {
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, ["--no-warnings", "-e", DRIVER, entry, provider, String(abortAfterMs)], { env: { HOME: home, PATH: BASE_PATH }, cwd: home });
    let out = ""; let err = "";
    c.stdout.on("data", (d) => { out += d; });
    c.stderr.on("data", (d) => { err += d; });
    c.on("close", (code) => (code === 0 ? res(JSON.parse(out)) : rej(new Error(`driver exit ${code}: ${err.slice(0, 300)}`))));
  });
}
const claudeOver = (resetInS: number): string => {
  const now = Date.now() / 1000;
  return JSON.stringify({ updatedAt: now, windows: { "5h": { utilization: 0.99, resetsAt: now + resetInS, readAt: now } } });
};

const GUARD_FILES = ["index.ts", "src/shared/quotaguard.ts", "src/shared/usage.ts", "deploy/lib/readbounded.ts", "deploy/quota-guard/quota-guard.ts", "deploy/quota-guard/paths.ts", ".herdr-webui-installed"];
const EXPORT_FILES = ["index.ts", "src/shared/quotaguard.ts", "src/shared/usage.ts", "deploy/lib/readbounded.ts", "deploy/pi-extension/usage-export.ts", "deploy/pi-extension/paths.ts", ".herdr-webui-installed"];
const MODEL_FILES = ["index.ts", "src/shared/modellink.ts", "deploy/model-switch/model-switch.ts", "deploy/model-switch/paths.ts", ".herdr-webui-installed"];
const BUDGET_FILES = ["index.ts", "src/shared/budgets.ts", "deploy/lib/readbounded.ts", "deploy/budget-guard/budget-guard.ts", "deploy/budget-guard/paths.ts", ".herdr-webui-installed"];
const TEAM_MEMBER_FILES = ["index.ts", "src/shared/members.ts", "src/shared/team.ts", "src/shared/teampresets.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "src/shared/modellink.ts", "deploy/lib/readbounded.ts", "deploy/team-member/member.ts", "deploy/team-member/paths.ts", ".herdr-webui-installed"];

test("install: five dirs, copies, modes, markers, baked default paths, no package.json, nothing else in extensions/", () => {
  const s = setup();
  try {
    const r = s.run();
    ok(r);
    const qg = join(s.ext, "quota-guard");
    const ue = join(s.ext, "usage-export");
    assert.deepEqual(readdirSync(s.ext).sort(), ["budget-guard", "model-switch", "quota-guard", "team-member", "usage-export"], "extensions/ holds only our five dirs");
    assert.deepEqual(readdirSync(s.agent).filter((n) => STAGE_RE.test(n)), [], "no stage dir left");
    const bg = join(s.ext, "budget-guard");
    for (const [dir, files] of [[qg, GUARD_FILES], [ue, EXPORT_FILES], [bg, BUDGET_FILES], [join(s.ext, "model-switch"), MODEL_FILES], [join(s.ext, "team-member"), TEAM_MEMBER_FILES]] as const) {
      for (const f of files) {
        assert.ok(existsSync(join(dir, f)), `${dir}/${f}`);
        assert.equal(lstatSync(join(dir, f)).isSymbolicLink(), false, `${f} is a copy`);
        assert.equal(statSync(join(dir, f)).mode & 0o777, 0o644, f);
      }
      assert.equal(existsSync(join(dir, "package.json")), false, "no package.json");
      assert.equal(statSync(dir).mode & 0o777, 0o755);
      assert.equal(statSync(join(dir, "src")).mode & 0o777, 0o755);
    }
    for (const f of ["src/shared/quotaguard.ts", "src/shared/usage.ts", "deploy/lib/readbounded.ts", "deploy/quota-guard/quota-guard.ts"]) assert.equal(readFileSync(join(qg, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy`);
    for (const f of ["src/shared/quotaguard.ts", "src/shared/usage.ts", "deploy/lib/readbounded.ts", "deploy/pi-extension/usage-export.ts"]) assert.equal(readFileSync(join(ue, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy`);
    for (const f of ["src/shared/budgets.ts", "deploy/lib/readbounded.ts", "deploy/budget-guard/budget-guard.ts"]) assert.equal(readFileSync(join(bg, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy`);
    const ms = join(s.ext, "model-switch");
    for (const f of ["src/shared/modellink.ts", "deploy/model-switch/model-switch.ts"]) assert.equal(readFileSync(join(ms, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy`);
    assert.ok(readFileSync(join(ms, "deploy/model-switch/paths.ts"), "utf8").includes(`PATHS = { links: "${join(s.home, ".cache", "herdr-webui", "agent-links")}" } as const;`));
    assert.match(readFileSync(join(ms, "index.ts"), "utf8"), /export \{ default \} from "\.\/deploy\/model-switch\/model-switch\.ts";/);
    const tm = join(s.ext, "team-member");
    for (const f of ["src/shared/members.ts", "src/shared/team.ts", "src/shared/teampresets.ts", "src/shared/queue.ts", "src/shared/queueassign.ts", "src/shared/modellink.ts", "deploy/lib/readbounded.ts", "deploy/team-member/member.ts"]) assert.equal(readFileSync(join(tm, f), "utf8"), readFileSync(join(REPO, f), "utf8"), `${f} is a byte copy`);
    assert.ok(readFileSync(join(tm, "deploy/team-member/paths.ts"), "utf8").includes(`PATHS = { teams: "${join(s.home, ".local", "share", "herdr-webui", "teams")}", queue: "${join(s.home, ".local", "bin", "herdr-queue")}" } as const;`), "[lc109] the CLI path of hand_in is baked");
    assert.match(readFileSync(join(tm, "index.ts"), "utf8"), /export \{ default \} from "\.\/deploy\/team-member\/member\.ts";/);
    assert.match(readFileSync(join(bg, "deploy/budget-guard/paths.ts"), "utf8"), new RegExp(`PATHS = \\{ state: "${join(s.home, ".cache", "herdr-webui", "budget-state.json")}" \\} as const;`));
    assert.match(readFileSync(join(bg, "index.ts"), "utf8"), /export \{ default \} from "\.\/deploy\/budget-guard\/budget-guard\.ts";/);
    const claude = join(s.home, ".cache", "herdr-webui", "claude-usage.json");
    assert.match(readFileSync(join(qg, "deploy/quota-guard/paths.ts"), "utf8"), new RegExp(`PATHS = \\{ claude: "${claude}", ollama: "${join(s.home, ".cache", "herdr-webui", "ollama-usage.json")}", radius: "${join(s.home, ".cache", "herdr-webui", "radius-usage.json")}", settings: "${join(s.home, ".config", "herdr-webui", "settings.json")}" \\} as const;`));
    assert.match(readFileSync(join(ue, "deploy/pi-extension/paths.ts"), "utf8"), new RegExp(`PATHS = \\{ claude: "${claude}" \\} as const;`));
    assert.match(readFileSync(join(qg, "index.ts"), "utf8"), /export \{ default \} from "\.\/deploy\/quota-guard\/quota-guard\.ts";/);
    assert.match(String(r.stdout), /restart running pis/);
    assert.ok(String(r.stdout).includes(claude), "the printed paths");
  } finally { s.cleanup(); }
});

test("install: the baked paths follow HERDR_WEBUI_CONFIG (claudeUsageFile, settings next to the config)", () => {
  const s = setup();
  try {
    const cfgDir = join(s.root, "cfg");
    const claude = join(s.root, "cache", "my-claude.json");
    put(join(cfgDir, "config.json"), JSON.stringify({ claudeUsageFile: claude, other: 1 }));
    const r = s.run({ env: { HERDR_WEBUI_CONFIG: join(cfgDir, "config.json") } });
    ok(r);
    const baked = readFileSync(join(s.ext, "quota-guard", "deploy/quota-guard/paths.ts"), "utf8");
    assert.ok(baked.includes(`claude: "${claude}"`));
    assert.ok(baked.includes(`ollama: "${join(s.root, "cache", "ollama-usage.json")}"`));
    assert.ok(baked.includes(`radius: "${join(s.root, "cache", "radius-usage.json")}"`), "the radius path moves with the claude file's directory");
    assert.ok(baked.includes(`settings: "${join(cfgDir, "settings.json")}"`));
    assert.ok(readFileSync(join(s.ext, "usage-export", "deploy/pi-extension/paths.ts"), "utf8").includes(`claude: "${claude}"`));
    assert.ok(readFileSync(join(s.ext, "budget-guard", "deploy/budget-guard/paths.ts"), "utf8").includes(`state: "${join(s.root, "cache", "budget-state.json")}"`), "the state file moves with the claude file's directory");
    assert.ok(readFileSync(join(s.ext, "model-switch", "deploy/model-switch/paths.ts"), "utf8").includes(`links: "${join(s.root, "cache", "agent-links")}"`), "the socket directory moves with it");
    assert.ok(readFileSync(join(s.ext, "team-member", "deploy/team-member/paths.ts"), "utf8").includes(`teams: "${join(s.home, ".local", "share", "herdr-webui", "teams")}"`), "the teams dir does not follow the claude file");
    // a config without the key (or a missing config file) bakes the default
    const s2 = setup();
    put(join(s2.root, "c2.json"), "{}");
    ok(s2.run({ env: { HERDR_WEBUI_CONFIG: join(s2.root, "c2.json") } }));
    assert.ok(readFileSync(join(s2.ext, "quota-guard", "deploy/quota-guard/paths.ts"), "utf8").includes(`claude: "${join(s2.home, ".cache", "herdr-webui", "claude-usage.json")}"`));
    assert.ok(readFileSync(join(s2.ext, "budget-guard", "deploy/budget-guard/paths.ts"), "utf8").includes(`state: "${join(s2.home, ".cache", "herdr-webui", "budget-state.json")}"`), "the default state path is baked without a config key");
    s2.cleanup();
  } finally { s.cleanup(); }
});

test("the INSTALLED default export works end to end with the baked temp paths (real timers, real AbortController)", async () => {
  const s = setup();
  try {
    const claude = join(s.root, "cache", "claude-usage.json");
    const cfgDir = join(s.root, "cfg");
    put(join(cfgDir, "config.json"), JSON.stringify({ claudeUsageFile: claude }));
    ok(s.run({ env: { HERDR_WEBUI_CONFIG: join(cfgDir, "config.json") } }));
    const guard = join(s.ext, "quota-guard", "index.ts");
    const ollama = join(s.root, "cache", "ollama-usage.json");
    const settings = join(cfgDir, "settings.json");

    // a 99 % file resetting in 4 s: the handler returns after the reset (1.5 s <= elapsed <= 10 s), the status was set and cleared
    put(claude, claudeOver(4));
    const a = await drive(s.home, guard, "claude-bridge");
    assert.deepEqual(a.events, ["model_select", "session_shutdown", "session_start", "session_tree", "turn_start"], "the events registered are exactly these five ([lc42]: the failover adds model_select, session_start and session_tree)");
    assert.ok(a.elapsed >= 1500 && a.elapsed <= 10_000, `elapsed ${a.elapsed}`);
    assert.match(a.calls[0]!, /^set:Waiting for Claude quota until /);
    assert.equal(a.calls.at(-1), "clear");

    // the baked settings.json switches the guard off: < 300 ms (proves the baked settings path)
    put(claude, claudeOver(60));
    put(settings, JSON.stringify({ quotaGuard: { on: false, percent: 97 } }));
    const b = await drive(s.home, guard, "claude-bridge");
    assert.ok(b.elapsed < 1000, `settings off: ${b.elapsed} ms`);
    rmSync(settings);

    // an over, fresh Ollama file waits for an ollama-cloud model (released here by an abort after 1.2 s) ...
    put(ollama, JSON.stringify({ v: 1, checkedAt: Date.now(), plan: "credits", credits: { balanceUsd: 0, allowanceUsd: 20, purchasedUsd: 0, until: new Date(Date.now() + 3 * 86_400_000).toISOString() } }));
    rmSync(claude);
    const c = await drive(s.home, guard, "ollama-cloud", 1200);
    assert.ok(c.elapsed >= 1000 && c.elapsed < 3000, `ollama waited ${c.elapsed}`);
    assert.match(c.calls[0]!, /^set:Waiting for Ollama quota until /);
    // ... and a Claude model with only the Ollama file over does not wait
    const d = await drive(s.home, guard, "claude-bridge");
    assert.ok(d.elapsed < 1000 && d.calls.length === 0, `claude with an over ollama file: ${d.elapsed} ms`);
    // an unknown provider never waits
    const e = await drive(s.home, guard, "openai");
    assert.ok(e.elapsed < 1000 && e.calls.length === 0);
  } finally { s.cleanup(); }
});

test("the INSTALLED exporter writes to its baked path (merged windows, new fields), not to ~/.cache", async () => {
  const s = setup();
  try {
    const claude = join(s.root, "cache", "claude-usage.json");
    put(join(s.root, "cfg", "config.json"), JSON.stringify({ claudeUsageFile: claude }));
    ok(s.run({ env: { HERDR_WEBUI_CONFIG: join(s.root, "cfg", "config.json") } }));
    const script = `
      const { pathToFileURL } = require("url");
      import(pathToFileURL(process.argv[1]).href).then((m) => {
        const hs = [];
        m.default({ on: (ev, fn) => { hs.push([ev, fn]); } });
        const H = "anthropic-ratelimit-unified-";
        const now = Math.floor(Date.now() / 1000);
        hs.find((h) => h[0] === "after_provider_response")[1]({ headers: { [H + "5h-utilization"]: "0.5", [H + "5h-reset"]: String(now + 3600), [H + "status"]: "allowed", [H + "overage-status"]: "rejected" } }, { model: { provider: "claude-bridge" } });
        process.stdout.write(JSON.stringify(hs.map((h) => h[0])));
      });`;
    const r = spawnSync(process.execPath, ["--no-warnings", "-e", script, join(s.ext, "usage-export", "index.ts")], { env: { HOME: s.home, PATH: BASE_PATH }, encoding: "utf8", cwd: s.home });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), ["after_provider_response"]);
    const f = JSON.parse(readFileSync(claude, "utf8"));
    assert.equal(f.status, "allowed");
    assert.equal(f.overageStatus, "rejected");
    assert.equal(f.windows["5h"].utilization, 0.5);
    assert.ok(f.windows["5h"].readAt > 0);
    assert.equal(existsSync(join(s.home, ".cache")), false, "nothing under the default ~/.cache");
  } finally { s.cleanup(); }
});

test("the import closure of both installed dirs is node:* or a relative file inside the dir", () => {
  const s = setup();
  try {
    ok(s.run());
    for (const name of ["quota-guard", "usage-export", "budget-guard", "model-switch", "team-member"]) {
      const root = join(s.ext, name);
      const seen = new Set<string>();
      const walk = (file: string): void => {
        if (seen.has(file)) return;
        seen.add(file);
        const src = readFileSync(file, "utf8");
        for (const m of src.matchAll(/^(?:import|export)\s[^;]*?from\s+"([^"]+)";/gms)) {
          const spec = m[1]!;
          if (spec.startsWith("node:")) continue;
          assert.ok(spec.startsWith("."), `${file}: ${spec}`);
          const target = resolve(dirname(file), spec);
          assert.ok(target.startsWith(`${root}/`), `${file} reaches outside its dir: ${spec}`);
          assert.ok(existsSync(target), `${file} imports a missing file ${spec}`);
          walk(target);
        }
      };
      walk(join(root, "index.ts"));
      if (name !== "model-switch") assert.ok(seen.has(join(root, "deploy/lib/readbounded.ts")), `${name} carries readbounded.ts`);
    }
  } finally { s.cleanup(); }
});

test("second run succeeds, replaces only our dirs and leaves the owner's other extensions alone", () => {
  const s = setup(true);
  try {
    put(join(s.ext, "mine.ts"), "export default function () {}\n");
    put(join(s.ext, "package.json"), '{"name":"pi-agent-extensions","private":true}\n');
    mkdirSync(join(s.ext, "node_modules"));
    ok(s.run());
    const first = snapshot(s.ext);
    // a stale file in our dir proves the second run replaces the whole dir
    put(join(s.ext, "quota-guard", "stale.ts"), "x");
    ok(s.run());
    assert.deepEqual(snapshot(s.ext), first);
    assert.deepEqual(readdirSync(s.ext).sort(), ["budget-guard", "mine.ts", "model-switch", "node_modules", "package.json", "quota-guard", "team-member", "usage-export"]);
    assert.deepEqual(readdirSync(s.agent).filter((n) => STAGE_RE.test(n)), []);
  } finally { s.cleanup(); }
});

test("an install succeeds, loads and prints no warning with a parent package.json without \"type\" (the real case) and with \"module\"", () => {
  for (const pj of ['{"name":"pi-agent-extensions","private":true}', '{"name":"x","type":"module"}']) {
    const s = setup(true);
    try {
      put(join(s.ext, "package.json"), pj);
      const r = s.run();
      ok(r);
      assert.equal(String(r.stderr).trim(), "", "no warning noise");
      // the moved-in entries load from their FINAL place, under that parent package.json, too
      const load = spawnSync(process.execPath, ["--no-warnings", "-e", 'import(require("url").pathToFileURL(process.argv[1]).href).then((m) => { m.default({ on() {} }); }, (e) => { console.error(String(e)); process.exit(1); })', join(s.ext, "quota-guard", "index.ts")], { encoding: "utf8", env: { PATH: BASE_PATH } });
      assert.equal(load.status, 0, load.stderr);
    } finally { s.cleanup(); }
  }
});

test("a parent package.json with \"type\": \"commonjs\" refuses with a clear message, nothing changed", () => {
  const s = setup(true);
  try {
    put(join(s.ext, "package.json"), '{"name":"x","type":"commonjs"}');
    const before = snapshot(s.home);
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /commonjs/);
    assert.deepEqual(snapshot(s.home), before);
  } finally { s.cleanup(); }
});

test("the usage-export.ts symlink to THIS repo's exporter is replaced; everything else refuses with nothing changed", () => {
  const s = setup(true);
  try {
    symlinkSync(join(REPO, "deploy", "pi-extension", "usage-export.ts"), join(s.ext, "usage-export.ts"));
    const r = s.run();
    ok(r);
    assert.equal(existsSync(join(s.ext, "usage-export.ts")) || (() => { try { lstatSync(join(s.ext, "usage-export.ts")); return true; } catch { return false; } })(), false, "the symlink is gone");
    assert.match(String(r.stdout), /replaced the symlink/);
    assert.ok(existsSync(join(s.ext, "usage-export", "index.ts")));
    // the repo's file itself is untouched
    assert.ok(statSync(join(REPO, "deploy", "pi-extension", "usage-export.ts")).isFile());
  } finally { s.cleanup(); }

  const refusals: Array<[string, (s: Setup) => void, RegExp]> = [
    ["a symlink to another file", (s) => { put(join(s.root, "other.ts"), "x"); symlinkSync(join(s.root, "other.ts"), join(s.ext, "usage-export.ts")); }, /not to this repository's exporter/],
    ["a dangling symlink elsewhere", (s) => symlinkSync(join(s.root, "nowhere.ts"), join(s.ext, "usage-export.ts")), /not to this repository's exporter/],
    ["a regular usage-export.ts", (s) => put(join(s.ext, "usage-export.ts"), "// mine"), /regular file/],
    ["a foreign quota-guard dir", (s) => put(join(s.ext, "quota-guard", "index.ts"), "// mine"), /not installed by this script/],
    ["a foreign usage-export dir", (s) => put(join(s.ext, "usage-export", "index.ts"), "// mine"), /not installed by this script/],
    ["a symlink as quota-guard", (s) => { mkdirSync(join(s.root, "elsewhere")); put(join(s.root, "elsewhere", ".herdr-webui-installed"), "x"); symlinkSync(join(s.root, "elsewhere"), join(s.ext, "quota-guard")); }, /not installed by this script/],
    ["a marker that is a symlink", (s) => { mkdirSync(join(s.ext, "quota-guard")); put(join(s.root, "m"), "x"); symlinkSync(join(s.root, "m"), join(s.ext, "quota-guard", ".herdr-webui-installed")); }, /not installed by this script/],
  ];
  for (const [name, prep, re] of refusals) {
    const s = setup(true);
    try {
      prep(s);
      const before = snapshot(s.root);
      const r = s.run();
      assert.equal(r.status, 1, name);
      assert.match(String(r.stderr), re, name);
      assert.deepEqual(snapshot(s.root), before, `${name}: nothing changed`);
    } finally { s.cleanup(); }
  }
});

test("a refused foreign symlink names what to do: check it, remove it, rerun", () => {
  const s = setup(true);
  try {
    put(join(s.root, "other.ts"), "x");
    symlinkSync(join(s.root, "other.ts"), join(s.ext, "usage-export.ts"));
    const r = s.run();
    assert.match(String(r.stderr), /check it, remove it if it is not needed, and run the installer again/);
  } finally { s.cleanup(); }
});

test("hostile or odd paths and configs refuse (no silent default), nothing changed", () => {
  const cases: Array<[string, (s: Setup) => { home?: string; env?: Record<string, string> }]> = [
    ["HOME with a space", (s) => { const h = join(s.root, "my home"); mkdirSync(h); return { home: h }; }],
    ["HOME with a dollar", (s) => { const h = join(s.root, "h$HOME"); mkdirSync(h); return { home: h }; }],
    ["a relative HERDR_WEBUI_CONFIG", () => ({ env: { HERDR_WEBUI_CONFIG: "relative/config.json" } })],
    ["a config path with a quote", (s) => ({ env: { HERDR_WEBUI_CONFIG: join(s.root, 'c"x.json') } })],
    ["a config path with ..", (s) => ({ env: { HERDR_WEBUI_CONFIG: `${s.root}/a/../c.json` } })],
    ["claudeUsageFile with a double quote", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: '/tmp/a"b.json' })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["claudeUsageFile with a dollar", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: "/tmp/$HOME/a.json" })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["claudeUsageFile with a backtick", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: "/tmp/`id`.json" })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["claudeUsageFile with a newline", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: "/tmp/a\nb.json" })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["a relative claudeUsageFile", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: "rel/usage.json" })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["a non-string claudeUsageFile", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: 5 })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["a claudeUsageFile with ..", (s) => { put(join(s.root, "c.json"), JSON.stringify({ claudeUsageFile: "/tmp/../etc/u.json" })); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["unparsable config.json", (s) => { put(join(s.root, "c.json"), "{not json"); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["a config that is an array", (s) => { put(join(s.root, "c.json"), "[]"); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
    ["a config that is a directory", (s) => { mkdirSync(join(s.root, "c.json")); return { env: { HERDR_WEBUI_CONFIG: join(s.root, "c.json") } }; }],
  ];
  for (const [name, prep] of cases) {
    const s = setup(true);
    try {
      const o = prep(s);
      const before = snapshot(s.root);
      const r = s.run(o);
      assert.equal(r.status, 1, `${name}: ${r.stderr}`);
      assert.equal(existsSync(join(s.ext, "quota-guard")), false, name);
      assert.deepEqual(snapshot(s.root), before, `${name}: nothing changed`);
    } finally { s.cleanup(); }
  }
});

test("the installer creates budget-guard with baked paths.ts and an index that registers turn_start, idempotent on a second run", () => {
  const s = setup(true);
  try {
    ok(s.run());
    const bg = join(s.ext, "budget-guard");
    assert.ok(existsSync(join(bg, "index.ts")));
    // the INSTALLED entry registers turn_start (and the session_start marker) through its default export
    const probe = spawnSync(process.execPath, ["--no-warnings", "-e", `
const { pathToFileURL } = require("url");
import(pathToFileURL(process.argv[1]).href).then((m) => {
  const seen = [];
  m.default({ on: (ev) => seen.push(ev), appendEntry() {} });
  process.stdout.write(JSON.stringify(seen.sort()));
}, () => process.exit(4));
`, join(bg, "index.ts")], { encoding: "utf8", env: { PATH: BASE_PATH } });
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout), ["session_shutdown", "session_start", "turn_start"]);
    // idempotent: a second run replaces all of our dirs and nothing else
    put(join(bg, "stale.ts"), "x");
    ok(s.run());
    assert.equal(existsSync(join(bg, "stale.ts")), false, "the second run replaces the whole dir");
    assert.match(String(s.run().stdout), /installed the budget guard/);
  } finally { s.cleanup(); }
});

test("the installed model switch registers its handlers, and its failing load_check leaves the other stages untouched", () => {
  const s = setup(true);
  try {
    ok(s.run());
    const probe = spawnSync(process.execPath, ["--no-warnings", "-e", `
const { pathToFileURL } = require("url");
import(pathToFileURL(process.argv[1]).href).then((m) => {
  const seen = [];
  m.default({ on: (ev) => seen.push(ev) });
  process.stdout.write(JSON.stringify(seen.sort()));
}, () => process.exit(4));
`, join(s.ext, "model-switch", "index.ts")], { encoding: "utf8", env: { PATH: BASE_PATH } });
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout), ["agent_settled", "agent_start", "model_select", "session_compact", "session_compact_failed", "session_shutdown", "session_start"]);
    const before = snapshot(s.home);
    const real = process.execPath;
    const stub = stubDir(s.root, "node", `#!/bin/sh
if [ "$1" = "--version" ]; then exec '${real}' --version; fi
case "$4" in *stage*m/index.ts) exit 4 ;; esac
exec '${real}' "$@"
`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /does not load/);
    assert.deepEqual(snapshot(s.home), before, "the previous installation was kept");
  } finally { s.cleanup(); }
});

test("the installed team-member registers its handlers, and its failing load_check leaves the previous install untouched", () => {
  const s = setup(true);
  try {
    ok(s.run());
    const probe = spawnSync(process.execPath, ["--no-warnings", "-e", `
const { pathToFileURL } = require("url");
import(pathToFileURL(process.argv[1]).href).then((m) => {
  const seen = [];
  m.default({ on: (ev) => seen.push(ev) });
  process.stdout.write(JSON.stringify(seen.sort()));
}, () => process.exit(4));
`, join(s.ext, "team-member", "index.ts")], { encoding: "utf8", env: { PATH: BASE_PATH } });
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout), ["agent_start", "before_agent_start", "session_start", "tool_call"], "lc94-s2fix P1-2: tool_call gate is installed too");
    assert.match(String(s.run().stdout), /installed the team member/);
    const before = snapshot(s.home);
    const real = process.execPath;
    const stub = stubDir(s.root, "node", `#!/bin/sh
if [ "$1" = "--version" ]; then exec '${real}' --version; fi
case "$4" in *stage*t/index.ts) exit 4 ;; esac
exec '${real}' "$@"
`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /does not load/);
    assert.deepEqual(snapshot(s.home), before, "the previous installation was kept");
  } finally { s.cleanup(); }
});

test("a failing budget-guard load_check leaves the other two stages untouched (a PATH stub node that fails only on stage b)", () => {
  const s = setup(true);
  try {
    ok(s.run()); // all three stages installed
    const before = snapshot(s.home);
    const real = process.execPath;
    // the pre-swap load_check is `node --no-warnings -e <script> <stage>/b/index.ts turn_start`:
    // the stub refuses exactly that entry (arg 4), passes everything else to the real node
    const stub = stubDir(s.root, "node", `#!/bin/sh
if [ "$1" = "--version" ]; then exec '${real}' --version; fi
case "$4" in *stage*b/index.ts) exit 4 ;; esac
exec '${real}' "$@"
`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /does not load/);
    assert.deepEqual(snapshot(s.home), before, "the previous (three-stage) installation was put back");
  } finally { s.cleanup(); }
});

test("a failing load check aborts and keeps the old install (a PATH stub node that fails on -e)", () => {
  const s = setup(true);
  try {
    ok(s.run());
    const before = snapshot(s.home);
    const real = process.execPath;
    const stub = stubDir(s.root, "node", `#!/bin/sh\nif [ "$1" = "--version" ]; then exec '${real}' --version; fi\nexit 1\n`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /does not load/);
    assert.match(String(r.stderr), /nothing was changed/);
    assert.deepEqual(snapshot(s.home), before);
  } finally { s.cleanup(); }
});

test("a node older than 22.18 refuses", () => {
  const s = setup(true);
  try {
    const stub = stubDir(s.root, "node", "#!/bin/sh\necho v20.11.0\n");
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1);
    assert.match(String(r.stderr), /Node >= 22\.18/);
    assert.equal(existsSync(join(s.ext, "quota-guard")), false);
  } finally { s.cleanup(); }
});

test("a failing move rolls back to the old install (a PATH stub mv that fails on its 4th call)", () => {
  const s = setup(true);
  try {
    put(join(s.ext, "mine.ts"), "x");
    ok(s.run());
    const before = snapshot(s.home);
    const counter = join(s.root, "mv-count");
    writeFileSync(counter, "0");
    const stub = stubDir(s.root, "mv", `#!/bin/sh\nn=$(cat '${counter}'); n=$((n+1)); echo $n > '${counter}'\nif [ "$n" = 4 ]; then echo "stub mv: refusing" >&2; exit 1; fi\nexec /bin/mv "$@"\n`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1, String(r.stderr));
    assert.match(String(r.stderr), /previous installation was put back/);
    const after = snapshot(s.home).filter((l) => !l.includes(".herdr-webui-stage"));
    assert.deepEqual(after, before.filter((l) => !l.includes(".herdr-webui-stage")), "the old install is back, byte for byte");
    assert.deepEqual(readdirSync(s.agent).filter((n) => STAGE_RE.test(n)), [], "no stage dir left");
  } finally { s.cleanup(); }
});

test("a load check that only fails AFTER the swap (at the final place) rolls back to the old install", () => {
  const s = setup(true);
  try {
    put(join(s.ext, "mine.ts"), "x");
    ok(s.run());
    const before = snapshot(s.home);
    // passes for the staged path (.herdr-webui-stage.*/q/index.ts), fails for .../extensions/<dir>/index.ts
    const stub = stubDir(s.root, "node", `#!/bin/sh\nfor a in "$@"; do case "$a" in */extensions/*/index.ts) exit 1 ;; esac; done\nexec '${process.execPath}' "$@"\n`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1, String(r.stderr));
    assert.match(String(r.stderr), /previous installation was put back/);
    assert.deepEqual(snapshot(s.home), before, "the old install is back byte for byte, no stage dir left");
  } finally { s.cleanup(); }
});

test("a SIGTERM in the middle of the swap puts the old install back (nothing lost)", () => {
  const s = setup(true);
  try {
    put(join(s.ext, "mine.ts"), "x");
    ok(s.run());
    const before = snapshot(s.home);
    const counter = join(s.root, "mv-count");
    writeFileSync(counter, "0");
    // the 4th mv (the exporter moving in) kills the installer, as Ctrl-C / a service stop would, then lets it carry on
    const stub = stubDir(s.root, "mv", `#!/bin/sh\nn=$(cat '${counter}'); n=$((n+1)); echo $n > '${counter}'\nif [ "$n" = 4 ]; then kill -TERM $PPID; sleep 1; exit 0; fi\nexec /bin/mv "$@"\n`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 130, String(r.stderr));
    assert.deepEqual(snapshot(s.home), before, "old guard AND old exporter are back, no stage dir left");
  } finally { s.cleanup(); }
  // the same on a FIRST install: nothing half-installed is left
  const f = setup(true);
  try {
    const counter = join(f.root, "mv-count");
    writeFileSync(counter, "0");
    const stub = stubDir(f.root, "mv", `#!/bin/sh\nn=$(cat '${counter}'); n=$((n+1)); echo $n > '${counter}'\nif [ "$n" = 2 ]; then kill -TERM $PPID; sleep 1; exit 0; fi\nexec /bin/mv "$@"\n`);
    const r = f.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 130, String(r.stderr));
    assert.deepEqual(readdirSync(f.ext), [], "no guard, no exporter dir");
    assert.deepEqual(readdirSync(f.agent).filter((n) => STAGE_RE.test(n)), []);
  } finally { f.cleanup(); }
});

test("refuses when the staging area and extensions/ are on different filesystems (a cross-device mv is copy + delete)", () => {
  const s = setup(true);
  try {
    const before = snapshot(s.home);
    const stub = stubDir(s.root, "stat", `#!/bin/sh\ncase "$*" in *%d*/.) echo 4242 ;; *) exec /usr/bin/stat "$@" ;; esac\n`);
    const r = s.run({ path: `${stub}:${BASE_PATH}` });
    assert.equal(r.status, 1, String(r.stderr));
    assert.match(String(r.stderr), /different filesystems/);
    assert.deepEqual(snapshot(s.home), before, "nothing changed, no stage dir left");
  } finally { s.cleanup(); }
  const src = readFileSync(INSTALL, "utf8");
  assert.match(src, /stat -c %d "\$stage"/);
  assert.match(src, /stat -c %d "\$ext\/\."/);
});

test("it never writes outside the temp HOME", () => {
  const s = setup();
  try {
    const before = snapshot(s.outside);
    const top = readdirSync(s.root).sort();
    ok(s.run());
    assert.deepEqual(snapshot(s.outside), before);
    assert.deepEqual(readdirSync(s.root).sort(), top);
  } finally { s.cleanup(); }
});

test("the script: bash -n, no ln -s, no sed, no sudo, the symlink removal re-checks and never uses -r, config path only as argv", () => {
  assert.equal(spawnSync("bash", ["-n", INSTALL]).status, 0);
  const src = readFileSync(INSTALL, "utf8");
  const code = src.replace(/^\s*#.*$/gm, "");
  assert.ok(!/\bln\s+-s/.test(code), "no ln -s");
  assert.ok(!/\bsed\b/.test(code), "no sed");
  assert.ok(!/\bsudo\b/.test(code), "no sudo");
  assert.ok(statSync(INSTALL).mode & 0o100, "executable");
  // the only thing removed outside our dirs: the symlink, after a [ -L ] and realpath re-check, with rm -f -- (never -r)
  assert.match(code, /\[ -L "\$oldlink" \]/);
  assert.match(code, /readlink -f -- "\$oldlink"\)" = "\$repo_exp" \] \|\| abort/);
  assert.match(code, /rm -f -- "\$oldlink"/);
  assert.ok(!/rm -[a-z]*r[a-z]* [^\n]*\$oldlink/.test(code), "never rm -r on the symlink");
  // stage and move-aside live outside extensions/
  assert.match(code, /mktemp -d "\$home\/\.pi\/agent\/\.herdr-webui-stage\.XXXXXX"/);
  // the config path reaches node as an argv value, never inside the script text
  for (const m of code.matchAll(/-e '([^']*)'/gs)) assert.ok(!/\$\{?cfg|\$\{?claude|"\$/.test(m[1]!), "no shell variable inside a node -e text");
  assert.ok((code.match(/process\.argv\[1\]/g) ?? []).length >= 3);
});
