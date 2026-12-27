// End-to-end ([lc109], fixed-copy releases): the REAL deploy/setup.sh and install.sh, REAL vite builds inside the release folders and the REAL server,
// in a temp HOME with a temp git checkout made from this working tree. A restart keeps the login and serves the new build; a release that does not
// start is switched back by itself; `back` goes one release back; the first upgrade of a checkout install, good and bad.
// Only systemctl and herdr are stand-ins: the systemctl one runs the installed unit's ExecStart itself. No user manager, no browser, no network,
// and it neither needs nor writes this checkout's dist/web. Needs node_modules (copied, about 150 MB per release). About two to three minutes.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const NODE_DIR = dirname(process.execPath);
const TIMEOUT = 240_000;

let root = "", home = "", repo = "", bin = "", app = "", port = 0, token = "", cookie = "";

// no XDG_RUNTIME_DIR and no bus address: should a real systemctl ever be picked, it cannot reach the user's manager (the live service)
const env = (): Record<string, string> => ({ HOME: home, PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` });
const run = (cmd: string, args: string[], cwd = repo): SpawnSyncReturns<string> => spawnSync(cmd, args, { cwd, env: env(), encoding: "utf8", timeout: TIMEOUT - 10_000 });
const must = (r: SpawnSyncReturns<string>, what: string): string => {
  assert.equal(r.status, 0, `${what}: exit ${r.status}\n${r.stdout}\n${r.stderr}\n${serverLog()}`);
  return r.stdout;
};
const git = (...args: string[]): string => must(run("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]), `git ${args[0]}`);
const commit = (file: string, edit: (text: string) => string, message: string): void => {
  writeFileSync(join(repo, file), edit(readFileSync(join(repo, file), "utf8")));
  git("commit", "-q", "-m", message, "--", file);
};
const door = (...args: string[]): SpawnSyncReturns<string> => run("bash", [join(repo, "deploy", "setup.sh"), ...args]);
const serverLog = (): string => (existsSync(join(root, "server.log")) ? readFileSync(join(root, "server.log"), "utf8").slice(-3000) : "");
const serverPid = (): number => Number(readFileSync(join(root, "server.pid"), "utf8"));
const linkOf = (name: "current" | "previous"): string => readlinkSync(join(app, name));

const http = (method: string, path: string, opts: { body?: string; cookie?: string } = {}): Promise<{ status: number; body: string; setCookie: string }> =>
  new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(opts.cookie !== undefined ? { cookie: opts.cookie } : {}) };
    if (opts.body !== undefined) Object.assign(headers, { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" });
    const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => { body += d; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, setCookie: res.headers["set-cookie"]?.[0]?.split(";")[0] ?? "" }));
    });
    req.on("error", reject);
    req.setTimeout(5_000, () => req.destroy(new Error("no answer")));
    req.end(opts.body);
  });
/** GET until the server listens (a start takes a moment). */
const get = async (path: string, opts: { cookie?: string } = {}): Promise<{ status: number; body: string }> => {
  for (let i = 0; ; i++) {
    try { return await http("GET", path, opts); } catch (e) {
      if (i >= 100) throw new Error(`${path}: ${(e as Error).message}\n${serverLog()}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
};
/** The JavaScript the running server serves (every asset the page names). */
const servedJs = async (): Promise<string> => {
  const html = (await get("/")).body;
  const refs = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
  assert.ok(refs.length > 0, html);
  let all = "";
  for (const ref of refs) all += (await get(`/${ref}`)).body;
  return all;
};
const loggedIn = async (): Promise<number> => (await get("/api/me", { cookie })).status;

/** Stand-in for `systemctl --user`: restart/enable run the installed unit's ExecStart as a detached process. */
const fakeSystemctl = (): string => `#!${process.execPath}
const fs = require("fs"), cp = require("child_process");
const root = ${JSON.stringify(root)}, home = ${JSON.stringify(home)};
const args = process.argv.slice(2).filter((a) => a !== "--user");
fs.appendFileSync(root + "/systemctl.log", args.join(" ") + "\\n");
const alive = () => {
  try { const pid = Number(fs.readFileSync(root + "/server.pid", "utf8")); return fs.readFileSync("/proc/" + pid + "/stat", "utf8").split(") ")[1][0] !== "Z" ? pid : 0; } catch { return 0; }
};
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const stop = () => {
  const pid = alive();
  if (!pid) return;
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 200 && alive(); i++) sleep(100);
  if (alive()) process.kill(pid, "SIGKILL");
};
const start = () => {
  const unit = fs.readFileSync(home + "/.config/systemd/user/herdr-webui.service", "utf8");
  const [node, script] = [.../^ExecStart=(.*)$/m.exec(unit)[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const log = fs.openSync(root + "/server.log", "a");
  const child = cp.spawn(node, [script], {
    cwd: /^WorkingDirectory=(.*)$/m.exec(unit)[1], detached: true, stdio: ["ignore", log, log],
    env: { HOME: home, PATH: ${JSON.stringify(`${bin}:/usr/bin:/bin`)}, HERDR_WEBUI_CONFIG: home + "/.config/herdr-webui/config.json" },
  });
  fs.writeFileSync(root + "/server.pid", String(child.pid));
  child.unref();
};
if (args[0] === "restart") { stop(); start(); }
else if (args[0] === "enable") { if (!alive()) start(); }
else if (args[0] === "stop") stop();
else if (args[0] === "is-active") { console.log(alive() ? "active" : "inactive"); process.exitCode = alive() ? 0 : 3; }
else if (args[0] === "show") { console.log("ActiveState=" + (alive() ? "active" : "failed")); console.log("ControlGroup="); }
else if (args[0] === "is-system-running") console.log("running");
`;

before(async () => {
  root = mkdtempSync(join(tmpdir(), "hw-release-e2e-"));
  home = join(root, "home"); repo = join(root, "repo"); bin = join(root, "bin");
  app = join(home, ".local", "share", "herdr-webui", "app");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(bin);
  chmodSync(bin, 0o755);
  // the checkout: what git knows of this working tree (committed or not), plus node_modules
  const files = spawnSync("git", ["-C", SRC, "ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  assert.equal(files.status, 0, files.stderr);
  for (const f of files.stdout.split("\0")) {
    if (f === "" || /^(docs|tests|task|team-setup\/tests)\/|^TASK\.md$|^\./.test(f) && f !== ".gitignore") continue;
    if (existsSync(join(SRC, f))) cpSync(join(SRC, f), join(repo, f));
  }
  // the gate worktree links node_modules: copy the folder, a release refuses a link
  cpSync(realpathSync(join(SRC, "node_modules")), join(repo, "node_modules"), { recursive: true, verbatimSymlinks: true });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "first");

  writeFileSync(join(bin, "systemctl"), fakeSystemctl());
  writeFileSync(join(bin, "herdr"), "#!/bin/sh\ncase \"$1 $2\" in 'session list') echo '{\"sessions\":[]}' ;; esac\n");
  for (const f of ["systemctl", "herdr"]) chmodSync(join(bin, f), 0o755);
  port = await new Promise<number>((resolve) => {
    const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
  mkdirSync(join(home, ".config", "herdr-webui"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".config", "herdr-webui", "config.json"), JSON.stringify({
    port, cookieSecure: false, herdrBin: join(bin, "herdr"), systemctlBin: join(bin, "systemctl"), systemdRunBin: "/bin/false",
  }), { mode: 0o600 });
});

after(() => {
  if (root === "") return; // before() failed: `${root}/` would be "/" and kill every process of this user
  // every process started from this run names a path under its root
  for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n) && Number(n) !== process.pid)) {
    try { if (readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(`${root}/`)) process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ }
  }
  rmSync(root, { recursive: true, force: true });
});

test("first deploy as the README does it: build into a release, init, install.sh, start; the unit runs app/current", { timeout: TIMEOUT }, async () => {
  const out = must(door("deploy", "--no-restart"), "deploy --no-restart");
  assert.match(out, /restart pending/);
  const init = must(run(process.execPath, [join(app, "current", "src", "server", "main.ts"), "init"]), "init");
  token = /^[A-Za-z0-9_-]{43}$/m.exec(init)![0];
  must(run("bash", [join(repo, "deploy", "install.sh")]), "install.sh");
  must(run(join(bin, "systemctl"), ["--user", "restart", "herdr-webui"]), "start");
  assert.equal(existsSync(join(repo, "dist")), false, "the checkout is never built into");
  await get("/");
  const login = await http("POST", "/api/login", { body: JSON.stringify({ token }) });
  assert.equal(login.status, 200, login.body);
  cookie = login.setCookie;
  assert.equal(await loggedIn(), 200);
  assert.ok(!(await servedJs()).includes("release-e2e-marker"));
});

let first = "";
test("a deploy restarts into the new build and the browser stays logged in", { timeout: TIMEOUT }, async () => {
  first = linkOf("current");
  const pid = serverPid();
  commit("web/src/main.tsx", (t) => `${t}\nconsole.info("release-e2e-marker-2");\n`, "second");
  must(door("deploy"), "deploy");
  assert.notEqual(linkOf("current"), first);
  assert.equal(linkOf("previous"), first);
  assert.notEqual(serverPid(), pid, "restarted");
  assert.match(readFileSync(join(root, "systemctl.log"), "utf8"), /^restart herdr-webui$/m, "the deploy restarted through the stand-in");
  assert.match((await servedJs()), /release-e2e-marker-2/);
  assert.equal(await loggedIn(), 200);
});

const BROKEN = '\n  if (import.meta.filename.includes("/releases/")) throw new Error("broken release");';
/** `main.ts check` passes (it never listens); starting the server from a release folder throws, from the checkout it runs */
const breakReleases = (): void => commit("src/server/http.ts", (t) => {
  const broken = t.replace(/^(export function createServer\(.*\{)$/m, `$1${BROKEN}`);
  assert.notEqual(broken, t);
  return broken;
}, "broken");
const repairReleases = (): void => commit("src/server/http.ts", (t) => t.replace(BROKEN, ""), "repaired");

test("a release that does not start is switched back by itself (exit 3); the old one serves and the login holds", { timeout: TIMEOUT }, async () => {
  const good = linkOf("current");
  breakReleases();
  const r = door("deploy");
  assert.equal(r.status, 3, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /switched back to release/);
  assert.equal(linkOf("current"), good);
  assert.equal(linkOf("previous"), first);
  appendFileSync(join(root, "server.log"), "-- after the rollback --\n");
  assert.match((await servedJs()), /release-e2e-marker-2/);
  assert.equal(await loggedIn(), 200);
});

test("back goes one release back and keeps the login", { timeout: TIMEOUT }, async () => {
  const good = linkOf("current");
  must(door("back"), "back");
  assert.equal(linkOf("current"), first);
  assert.equal(linkOf("previous"), good);
  assert.ok(!(await servedJs()).includes("release-e2e-marker"));
  assert.equal(await loggedIn(), 200);
});

const unitFile = (): string => join(home, ".config", "systemd", "user", "herdr-webui.service");
const runsIn = (): string => readlinkSync(`/proc/${serverPid()}/cwd`);
/** what every host has before its first deploy: built in the checkout, the unit on the checkout, the service running, no app/ folder */
const checkoutInstall = async (): Promise<string> => {
  must(run(join(bin, "systemctl"), ["--user", "stop", "herdr-webui"]), "stop");
  rmSync(app, { recursive: true, force: true });
  must(run("npm", ["run", "build"]), "npm run build in the checkout");
  must(run("bash", [join(repo, "deploy", "install.sh")]), "install.sh on the checkout");
  must(run(join(bin, "systemctl"), ["--user", "restart", "herdr-webui"]), "start");
  await get("/");
  assert.equal(runsIn(), repo);
  assert.equal(await loggedIn(), 200);
  return readFileSync(unitFile(), "utf8");
};

test("first upgrade, the release does not start: exit 3, the unit and the service are back on the checkout, the login holds", { timeout: TIMEOUT }, async () => {
  repairReleases();
  const unit = await checkoutInstall();
  breakReleases();
  const r = door("deploy");
  assert.equal(r.status, 3, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /switched back to the checkout/);
  assert.equal(existsSync(join(app, "current")), false, "no current link: install.sh goes back to the checkout");
  assert.equal(readFileSync(unitFile(), "utf8"), unit);
  await get("/");
  assert.equal(runsIn(), repo);
  assert.equal(await loggedIn(), 200);
});

test("first upgrade, good: the unit moves to app/current, the old unit is kept, the service runs the release and the login holds", { timeout: TIMEOUT }, async () => {
  repairReleases();
  const unit = await checkoutInstall();
  commit("web/src/main.tsx", (t) => `${t}\nconsole.info("release-e2e-marker-3");\n`, "third");
  must(door("deploy"), "the first deploy over a checkout install");
  assert.match(readFileSync(unitFile(), "utf8"), new RegExp(`^WorkingDirectory=${join(app, "current")}$`, "m"));
  assert.equal(readFileSync(`${unitFile()}.prev`, "utf8"), unit);
  assert.match(await servedJs(), /release-e2e-marker-3/);
  assert.equal(runsIn(), join(app, linkOf("current")));
  assert.equal(existsSync(join(app, "previous")), false, "there is no older release");
  assert.equal(await loggedIn(), 200);
});
