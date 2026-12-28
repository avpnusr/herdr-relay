// [lc41] T2: the CLI skeleton. The frozen contract: exit 0/1/2/3/130, the lock rule,
// the non-TTY refusal, --help, the not-implemented stubs, the ConsentRefused and SIGINT
// mappings - and the real spawn proving `status` runs on a fresh clone (no node_modules)
// and writes nothing.
import { tmpDir } from "../testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type Deps } from "./cli.ts";
import { ConsentRefused } from "./prompt.ts";
import { fakeFs, fakeRunner, copyClosure } from "./testkit.ts";
import type { Prompt, Question } from "./types.ts";

const UID = 1000;
const mkDeps = (o: { isTty?: boolean; lockHeld?: boolean; handlers?: Deps["handlers"]; runner?: ReturnType<typeof fakeRunner>; answers?: Deps["answers"] } = {}): Deps => ({
  env: { PATH: "/usr/bin:/bin", HOME: "/home/u" },
  io: { out: () => {}, err: () => {}, isTty: o.isTty ?? false },
  input: process.stdin,
  fs: fakeFs({ "/home/u": { kind: "dir", mode: 0o755, uid: UID } }, UID),
  runner: (o.runner ?? fakeRunner(() => ({ stdout: "running\n" }))).runner,
  now: () => 1_000_000,
  fetch: (async () => { throw new Error("no fetch in these rows"); }) as typeof fetch,
  uid: UID,
  euid: UID,
  platform: "linux",
  lockHeld: o.lockHeld,
  handlers: o.handlers,
  answers: o.answers,
});

test("exit 2 and usage on a non-TTY without --yes", async () => {
  let err = "";
  const deps = mkDeps();
  deps.io = { out: () => {}, err: (s) => { err += s + "\n"; }, isTty: false };
  const code = await main(["install"], deps);
  assert.equal(code, 2);
  assert.ok(err.includes("usage"), "the usage text is printed");
  // with --yes the flag parsing itself refuses without the feature selection
  assert.equal(await main(["install", "--yes"], mkDeps()), 2);
});

test("--help prints usage, exit 0", async () => {
  let out = "";
  const deps = mkDeps();
  deps.io = { out: (s) => { out += s + "\n"; }, err: () => {}, isTty: false };
  const code = await main(["--help"], deps);
  assert.equal(code, 0);
  assert.ok(out.includes("install"), "the usage names the commands");
  assert.ok(out.includes("--accept-risk"), "and the consent flags");
});

test("[secrev m2] ctx.lockHeld carries the REAL verdict (a held lock reaches the handler)", async () => {
  // the handler seam records ctx.lockHeld; main computes it via lockHeld(fs, env, configDir)
  let seen: boolean | undefined;
  const deps = mkDeps({
    isTty: true,
    handlers: { install: async (ctx) => { seen = ctx.lockHeld; return 0; } },
  });
  // the fake fs has no /proc/self/fd/9 -> the real check says NOT held -> exit 1 before the handler
  assert.equal(await main(["install", "--yes", "--no-features"], deps), 1, "the real check refuses");
  // with the lock held (injected): the handler SEES true (never a constant false)
  const deps2 = mkDeps({ isTty: true, lockHeld: true, handlers: { install: async (ctx) => { seen = ctx.lockHeld; return 0; } } });
  assert.equal(await main(["install", "--yes", "--no-features"], deps2), 0);
  assert.equal(seen, true, "the handler received the real held verdict");
});

test("install/update/adopt refuse without the lock (exit 1)", async () => {
  for (const command of ["install", "update", "adopt"] as const) {
    const argv = [command, "--yes", ...(command !== "update" ? ["--no-features"] as const : [] as const)];
    const deps = mkDeps({ isTty: true });
    let err = "";
    deps.io = { out: () => {}, err: (s: string) => { err += s; }, isTty: true };
    const code = await main(argv, deps);
    assert.equal(code, 1, `${command} without the lock`);
    assert.ok(/lock/.test(err), `${command}: the refusal explains the lock`);
    // with the lock held (injected, decision 5) the command RUNS (T4+: the real
    // handlers): whatever the handler itself decides, the LOCK refusal is gone
    let err2 = "";
    const deps2 = mkDeps({ isTty: true, lockHeld: true });
    deps2.io = { out: () => {}, err: (s: string) => { err2 += s; }, isTty: true };
    const code2 = await main(argv, deps2);
    assert.ok(!/lock/.test(err2), `${command}: no lock refusal once held (got exit ${code2}: ${err2.slice(0, 80)})`);
    // T4+ (T7): install/update/adopt all run their real handlers now; whatever each
    // decides, the LOCK refusal is gone and no usage error fires
    assert.notEqual(code2, 2, `${command}: the real handler ran (no usage error)`);
  }
});

test("a thrown ConsentRefused maps to exit 2", async () => {
  const question: Question = { id: "x.risky", text: "do it?", risk: "RISK: the text", kind: "confirm", default: false, consent: "claude", validate: () => undefined };
  const deps = mkDeps({
    isTty: true,
    lockHeld: true,
    handlers: {
      install: async (ctx) => {
        const a = await ctx.prompt.ask(question);
        void a;
        return 0;
      },
    },
  });
  // under --yes the prompt is the scripted one: the RISKY answer (true) without the
  // token refuses [secrev N1 - the safe default false would pass]
  (deps as { answers: unknown }).answers = { "x.risky": true };
  let err = "";
  deps.io = { out: () => {}, err: (s: string) => { err += s; }, isTty: true };
  const code = await main(["install", "--yes", "--no-features"], deps);
  assert.equal(code, 2, "ConsentRefused maps to exit 2");
  assert.ok(err.includes("RISK: the text"), "the risk text reached stderr");
  // with the token the risky answer passes; and the SAFE default passes without it
  const deps2 = mkDeps({ isTty: true, lockHeld: true, handlers: deps.handlers, answers: { "x.risky": true } });
  const code2 = await main(["install", "--yes", "--no-features", "--accept-risk", "claude"], deps2);
  assert.equal(code2, 0, "the token unblocks the risky answer");
  const deps3 = mkDeps({ isTty: true, lockHeld: true, handlers: deps.handlers });
  const code3 = await main(["install", "--yes", "--no-features"], deps3);
  assert.equal(code3, 0, "[secrev N1] the safe default passes without the token");
  void ConsentRefused;
});

test("SIGINT maps to 130", async () => {
  const deps = mkDeps({
    isTty: true,
    lockHeld: true,
    handlers: { install: () => new Promise<number>(() => { /* hangs like a real install */ }) },
  });
  const p = main(["install", "--yes", "--no-features"], deps);
  setTimeout(() => process.emit("SIGINT", "SIGINT", process), 20);
  assert.equal(await p, 130);
  // a second main run works cleanly (no leftover listener wedges the process)
  assert.equal(await main(["--help"], mkDeps()), 0);
});

test("[af2-host A3-5] SIGINT is ignored while the release critical section is active", async () => {
  let critical = true;
  let finished = false;
  const deps = mkDeps({
    isTty: true,
    lockHeld: true,
    handlers: { install: async () => { await new Promise((r) => setTimeout(r, 60)); finished = true; critical = false; return 0; } },
  });
  (deps as { inCritical?: () => boolean }).inCritical = () => critical;
  const p = main(["install", "--yes", "--no-features"], deps);
  setTimeout(() => process.emit("SIGINT", "SIGINT", process), 15);
  assert.equal(await p, 0, "the SIGINT during the critical section did not resolve as 130");
  assert.equal(finished, true, "the handler ran to completion");
});

test("[af2-host-r signals] SIGINT, SIGTERM and SIGHUP map to 130 and are ignored in the critical section", async () => {
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const deps = mkDeps({
      isTty: true,
      lockHeld: true,
      handlers: { install: () => new Promise<number>(() => { /* hangs */ }) },
    });
    const p = main(["install", "--yes", "--no-features"], deps);
    setTimeout(() => process.emit(sig, sig, process), 20);
    assert.equal(await p, 130, `${sig} maps to 130`);
    let critical = true;
    let finished = false;
    const deps2 = mkDeps({
      isTty: true,
      lockHeld: true,
      handlers: { install: async () => { await new Promise((r) => setTimeout(r, 60)); finished = true; critical = false; return 0; } },
    });
    (deps2 as { inCritical?: () => boolean }).inCritical = () => critical;
    const p2 = main(["install", "--yes", "--no-features"], deps2);
    setTimeout(() => process.emit(sig, sig, process), 15);
    assert.equal(await p2, 0, `${sig} ignored in the critical section`);
    assert.equal(finished, true, `${sig}: the handler ran to completion`);
  }
});

test("status runs with no node_modules", { timeout: 30_000 }, () => {
  const home = tmpDir("hw-cli-status-home-");
  const tree = tmpDir("hw-cli-status-tree-");
  try {
    // the copied tree = the full import closure, NO node_modules
    copyClosure(join("src", "server", "setup", "cli.ts"), tree);
    assert.ok(!exists(tree, "node_modules"), "no node_modules in the copy");
    const hashOf = (dir: string): string => {
      const parts: string[] = [];
      const walk = (d: string): void => {
        for (const e of readdirSync(d)) {
          const p = join(d, e);
          const st = statSync(p);
          parts.push(e + (st.isDirectory() ? "/" : ""));
          if (st.isDirectory()) walk(p);
        }
      };
      walk(dir);
      return createHash("sha256").update(parts.join("\n")).digest("hex");
    };
    const before = hashOf(home);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: undefined };
    for (const k of Object.keys(env)) if (k.startsWith("HERDR_")) delete env[k];
    delete env.XDG_CONFIG_HOME;
    const r = spawnSync(process.execPath, [join(tree, "src", "server", "setup", "cli.ts"), "status"], { env, timeout: 25_000, encoding: "utf8" });
    assert.equal(r.status, 0, `status exits 0 (stderr tail: ${(r.stderr ?? "").slice(-400)})`);
    assert.equal(hashOf(home), before, "status writes NOTHING into HOME");
    assert.ok((r.stdout ?? "").length > 0, "the preflight was printed");
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
  }
});

const exists = (dir: string, name: string): boolean => readdirSync(dir).includes(name);
void writeFileSync; void readFileSync;

test("[wizard bug 5] --dry-run takes no lock (a lock refusal never fires for a dry run)", async () => {
  for (const command of ["install", "update", "adopt"] as const) {
    let err = "";
    const deps = mkDeps({ isTty: true, lockHeld: false });
    deps.env = { ...deps.env, XDG_RUNTIME_DIR: "/run/user/1000" };
    deps.io = { out: () => {}, err: (s: string) => { err += s; }, isTty: true };
    const code = await main([command, "--yes", "--dry-run", ...(command !== "update" ? ["--no-features"] as const : [] as const)], deps);
    assert.ok(!/lock is not held|the setup lock/.test(err), `${command} --dry-run: no lock refusal printed (the handler's own preflight may still refuse - but never the lock)`);
  }
});

test("[review 13] HERDR_WEBUI_CONFIG elsewhere refuses install/update/adopt (exit 2); status and --dry-run stay allowed", async () => {
  for (const command of ["install", "update", "adopt"] as const) {
    let err = "";
    const deps = mkDeps({ isTty: true });
    deps.env = { ...deps.env, HERDR_WEBUI_CONFIG: "/tmp/elsewhere/config.json" };
    deps.io = { out: () => {}, err: (s: string) => { err += s; }, isTty: true };
    const code = await main([command, "--yes", ...(command !== "update" ? ["--no-features"] as const : [] as const)], deps);
    assert.equal(code, 2, `${command} with a foreign HERDR_WEBUI_CONFIG refuses with 2`);
    assert.ok(/the service only ever reads/.test(err), `${command}: the text explains the unit's pinned path`);
  }
  // status and a dry run are read-only: no refusal
  {
    const deps = mkDeps({ isTty: true });
    deps.env = { ...deps.env, HERDR_WEBUI_CONFIG: "/tmp/elsewhere/config.json" };
    deps.io = { out: () => {}, err: () => {}, isTty: true };
    const code = await main(["install", "--yes", "--no-features", "--dry-run"], deps);
    assert.ok(code !== 2, "a dry run is not refused for the config dir");
  }
});


test("[w99197bf0-b2] web needs a terminal and the lock; --help lists the web command", async () => {
  let out = "";
  const hd = mkDeps();
  hd.io = { out: (s) => { out += s + "\n"; }, err: () => {}, isTty: false };
  assert.equal(await main(["--help"], hd), 0);
  assert.match(out, /web \[--local \| --origin/);
  assert.match(out, /setup\.sh \[install\|update\|status\|adopt\|web\]/);
  let err = "";
  const d2 = mkDeps();
  d2.io = { out: () => {}, err: (s) => { err += s + "\n"; }, isTty: false };
  assert.equal(await main(["web"], d2), 2);
  assert.match(err, /terminal/);
  let ran = false;
  const d3 = mkDeps({ isTty: false, lockHeld: true, handlers: { web: async () => { ran = true; return 0; } } });
  assert.equal(await main(["web"], d3), 2, "no terminal refuses before any handler");
  assert.equal(ran, false);
  const d4 = mkDeps({ isTty: true });
  assert.equal(await main(["web"], d4), 1, "the lock is required like install");
  let seen = false;
  const d5 = mkDeps({ isTty: true, lockHeld: true, handlers: { web: async () => { seen = true; return 0; } } });
  assert.equal(await main(["web"], d5), 0);
  assert.equal(seen, true, "the web handler runs with the lock held");
});
