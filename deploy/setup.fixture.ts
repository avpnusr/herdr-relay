// [lc41] T8: the checkout fixture of the setup door tests (a helper, NOT a test file). Everything lives under one /tmp mkdtemp root (0700):
//   <root>/repo        a copy of the checkout WITHOUT node_modules (proves the fresh-clone path), a local git repo whose origin is a bare clone
//   <root>/remote.git  the bare remote, served by `git daemon` on 127.0.0.1 (lazy: startDaemon(); false when git-daemon is not installed)
//   <root>/bin         stub binaries first on PATH (0755, ours): systemctl loginctl journalctl npm podman claude jq pi herdr; node is per test
//   <root>/home        the HOME of every run (never the owner's), <root>/stub.log the argv log of the stubs
// Nothing here touches the owner's HOME, config, units or ports.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, connect } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = join(dirname(fileURLToPath(import.meta.url)), ".."); // the real checkout the fixture copies from

export interface CheckoutOpts {
  /** a real git repo + bare remote (default true); false = a tarball-style checkout without .git */
  git?: boolean;
  /** copy the whole src/ tree (default false: only the door files and a placeholder cli.ts; the door tests exec a stub node) */
  fullSrc?: boolean;
  /** literal replacements in the COPIED deploy/setup.sh (e.g. "/usr/bin/uname" -> a stub), applied before the first commit so the tree stays clean */
  subs?: Record<string, string>;
}

export interface Checkout {
  root: string; repo: string; remote: string; home: string; bin: string; stubLog: string; port: number;
  /** PATH for a door run: the stub dir first, then the system dirs */
  path: string;
  /** set/clear a behaviour flag the stubs read: ci-fails, build-fails, inactive, restart-fails */
  flag(name: string, on?: boolean): void;
  /** write an executable file (mode 0755) and return its path */
  stub(name: string, body: string, dir?: string): string;
  /** git against the checkout with an isolated, hook-free, unsigned config (the fixture's own use, not the door's) */
  git(args: string[], cwd?: string): { status: number | null; stdout: string; stderr: string };
  /** commit a file change in a scratch clone and push it to the bare remote (the checkout stays behind until it pulls) */
  pushCommit(file: string, content: string, message: string): string;
  /** start `git daemon` for the bare remote; false (and nothing started) when git-daemon is not installed */
  startDaemon(): Promise<boolean>;
  /** a tiny HTTP server on an ephemeral port serving <repo>/dist/web (index.html and /assets/*) the way the app does; `body` answers every request with that text, `rewrite` mimics the app rewriting index.html on serve */
  startHttp(opts?: { body?: string; rewrite?: boolean; hang?: boolean }): Promise<{ port: number; close(): void }>;
  cleanup(): void;
}

const GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const NO_TESTS = (src: string): boolean => !/\.test\.ts$|\.fixture\.ts$/.test(src);

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createNetServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});

const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => {
  const c = connect(port, "127.0.0.1");
  c.once("connect", () => { c.destroy(); resolve(true); });
  c.once("error", () => resolve(false));
});

export const gitDaemonAvailable = (): boolean => {
  const r = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  return r.status === 0 && existsSync(join(r.stdout.trim(), "git-daemon"));
};

const STUBS: Record<string, string> = {
  systemctl: `echo "systemctl $*" >> "$STUB_LOG"
case "$2 $3" in
  "is-system-running "*) echo running ;;
  "is-active herdr-webui") [ -e "$STUB_FLAGS/inactive" ] && echo inactive || echo active ;;
  "show -p") echo "ActiveState=active"; echo "SubState=running"; [ -e "$STUB_FLAGS/mainpid" ] && echo "MainPID=$(cat "$STUB_FLAGS/mainpid")" ;;
esac
[ "$2" = restart ] && [ -e "$STUB_FLAGS/restart-fails" ] && exit 1
exit 0`,
  loginctl: `echo "loginctl $*" >> "$STUB_LOG"; echo "Linger=no"`,
  journalctl: `echo "journalctl $*" >> "$STUB_LOG"`,
  // `ci` gives the two runtime packages (the release's `main.ts check` loads them); `run build` writes where the real vite config does (dist/web)
  npm: `echo "npm $*" >> "$STUB_LOG"
case "$1" in
  ci) [ -e "$STUB_FLAGS/ci-fails" ] && exit 1; mkdir -p node_modules && : > node_modules/.stub
    cp package-lock.json node_modules/.package-lock.json # npm's record of what it installed; the release compares it with the lock file
    for p in ws web-push; do ln -sfn "${join(SRC, "node_modules")}/$p" "node_modules/$p"; done ;;
  run) [ -e "$STUB_FLAGS/build-fails" ] && exit 1; mkdir -p dist/web/assets; id="stub-$(date +%s%N)"; echo "console.log('$id');" > "dist/web/assets/index-$id.js"; echo "<html><head><script type=\\"module\\" src=\\"./assets/index-$id.js\\"></script></head><body>stub</body></html>" > dist/web/index.html ;;
esac`,
  podman: `echo "podman $*" >> "$STUB_LOG"
case "$1 $2" in
  "info --format") echo '{"host":{"security":{"rootless":true},"ociRuntime":{"name":"runc","version":"runc version 1.5.3"},"cgroupManager":"systemd"},"version":{"Version":"5.4.2"}}' ;;
  "image inspect") echo '2' ;;
esac`,
  claude: `echo "claude $*" >> "$STUB_LOG"; echo "2.1.332 (stub)"`,
  jq: `echo "jq $*" >> "$STUB_LOG"`,
  pi: `echo "pi $*" >> "$STUB_LOG"; echo "pi stub"`,
  herdr: `echo "herdr $*" >> "$STUB_LOG"; echo "herdr 0.9.5"`,
};

export async function makeCheckout(opts: CheckoutOpts = {}): Promise<Checkout> {
  const useGit = opts.git !== false;
  const root = mkdtempSync(join(tmpdir(), "hw-setup-")); // 0700, ours
  const repo = join(root, "repo");
  const remote = join(root, "remote.git");
  const home = join(root, "home");
  const bin = join(root, "bin");
  const stubLog = join(root, "stub.log");
  const port = await freePort();
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(bin); chmodSync(bin, 0o755);
  writeFileSync(stubLog, "");

  // --- the checkout copy: no node_modules, no dist
  mkdirSync(join(repo, "deploy"), { recursive: true });
  for (const f of ["setup.sh", "setup-pull.sh", "install.sh", "herdr-webui.service"]) if (existsSync(join(SRC, "deploy", f))) cpSync(join(SRC, "deploy", f), join(repo, "deploy", f));
  if (opts.fullSrc === true) {
    cpSync(join(SRC, "src"), join(repo, "src"), { recursive: true, filter: NO_TESTS });
    cpSync(join(SRC, "deploy"), join(repo, "deploy"), { recursive: true, filter: NO_TESTS });
    for (const f of ["package.json", "package-lock.json"]) cpSync(join(SRC, f), join(repo, f));
    mkdirSync(join(repo, "web"), { recursive: true });
    cpSync(join(SRC, "web", "vite.config.ts"), join(repo, "web", "vite.config.ts"));
    mkdirSync(join(repo, "scripts"), { recursive: true });
    cpSync(join(SRC, "scripts", "deploy-team-setup.sh"), join(repo, "scripts", "deploy-team-setup.sh"));
    cpSync(join(SRC, "team-setup"), join(repo, "team-setup"), { recursive: true });
  } else {
    mkdirSync(join(repo, "src", "server", "setup"), { recursive: true });
    writeFileSync(join(repo, "src", "server", "setup", "cli.ts"), "// placeholder: the door tests exec a stub node\n");
    writeFileSync(join(repo, "package.json"), '{"name":"fixture","private":true}\n');
  }
  if (opts.subs !== undefined) {
    let text = readFileSync(join(repo, "deploy", "setup.sh"), "utf8");
    for (const [from, to] of Object.entries(opts.subs)) {
      if (!text.includes(from)) throw new Error(`fixture: ${from} is not in deploy/setup.sh`);
      text = text.replaceAll(from, to);
    }
    writeFileSync(join(repo, "deploy", "setup.sh"), text);
  }
  chmodSync(join(repo, "deploy", "setup.sh"), 0o755);

  const stub = (name: string, body: string, dir = bin): string => {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const flags = join(root, "flags");
  mkdirSync(flags);
  for (const [n, b] of Object.entries(STUBS)) stub(n, `export STUB_LOG="${stubLog}" STUB_FLAGS="${flags}"\n${b}`);

  const git: Checkout["git"] = (args, cwd = repo) => {
    const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...GIT_ENV }, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const mustGit = (args: string[], cwd?: string): string => {
    const r = git(args, cwd);
    if (r.status !== 0) throw new Error(`fixture git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  if (useGit) {
    writeFileSync(join(repo, ".gitignore"), "node_modules\ndist\n");
    mustGit(["init", "-q", "-b", "main"]);
    mustGit(["add", "-A"]);
    mustGit(["commit", "-q", "-m", "fixture"]);
    mustGit(["clone", "-q", "--bare", repo, remote], root);
    mustGit(["remote", "add", "origin", `git://127.0.0.1:${port}/remote.git`]);
    mustGit(["config", "branch.main.remote", "origin"]);
    mustGit(["config", "branch.main.merge", "refs/heads/main"]);
  }

  let daemon: ChildProcess | undefined;
  const servers: Array<{ close(): void }> = [];
  return {
    root, repo, remote, home, bin, stubLog, port, path: `${bin}:/usr/bin:/bin`, stub, git,
    flag(name, on = true) { if (on) writeFileSync(join(flags, name), ""); else rmSync(join(flags, name), { force: true }); },
    pushCommit(file, content, message) {
      const scratch = mkdtempSync(join(root, "push-"));
      mustGit(["clone", "-q", remote, scratch], root);
      mkdirSync(dirname(join(scratch, file)), { recursive: true });
      writeFileSync(join(scratch, file), content);
      mustGit(["add", "-A"], scratch);
      mustGit(["commit", "-q", "-m", message], scratch);
      mustGit(["push", "-q", "origin", "main"], scratch);
      return mustGit(["rev-parse", "HEAD"], scratch);
    },
    async startDaemon() {
      if (!useGit || !gitDaemonAvailable()) return false;
      daemon = spawn("git", ["daemon", "--export-all", `--base-path=${root}`, "--listen=127.0.0.1", `--port=${port}`, "--reuseaddr", root], { stdio: "ignore", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...GIT_ENV }, detached: true }); // own process group: `git daemon` runs git-daemon as a child, cleanup() kills the group
      for (let i = 0; i < 100; i++) { if (await portOpen(port)) return true; await new Promise((r) => setTimeout(r, 50)); }
      return false;
    },
    startHttp(opts) {
      // a CHILD process: the tests call the wizard with spawnSync, which blocks this event loop, so an in-process server could never answer it
      return new Promise((resolve, reject) => {
        const code = `
          const http = require("http"), fs = require("fs"), path = require("path");
          const [checkoutWeb, releaseWeb, body, rewrite] = process.argv.slice(1);
          http.createServer((req, res) => {
            try {
              const p = new URL(req.url || "/", "http://x").pathname;
              const web = fs.existsSync(releaseWeb) ? releaseWeb : checkoutWeb; // what the installed unit would run: app/current once deployed
              if (body === "__HANG__") return; // accept, never answer
              if (body !== "") { res.end(body); return; }
              if (p === "/" || p === "/index.html") {
                const html = fs.readFileSync(path.join(web, "index.html"), "utf8");
                res.end(rewrite === "1" ? html.replace("<html>", '<html data-palette="dark">').replace("</head>", '<meta name="theme-color" content="#000000"></head>') : html);
                return;
              }
              if (!/^\\/assets\\/[A-Za-z0-9._-]+$/.test(p)) { res.statusCode = 404; res.end(); return; }
              res.end(fs.readFileSync(path.join(web, p)));
            } catch { res.statusCode = 404; res.end(); }
          }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });`;
        const child = spawn(process.execPath, ["-e", code, join(repo, "dist", "web"), join(home, ".local", "share", "herdr-webui", "app", "current", "dist", "web"), opts?.hang === true ? "__HANG__" : (opts?.body ?? ""), opts?.rewrite === true ? "1" : "0"], { stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        child.stdout!.on("data", (d: Buffer) => {
          out += d.toString();
          const m = /^(\d+)\n/.exec(out);
          if (m !== null) {
            const handle = { port: Number(m[1]), close: () => { child.kill("SIGKILL"); } };
            servers.push(handle);
            child.stdout!.removeAllListeners("data");
            child.stdout!.resume();
            resolve(handle);
          }
        });
        child.once("error", reject);
      });
    },
    cleanup() {
      if (daemon?.pid !== undefined) { try { process.kill(-daemon.pid, "SIGKILL"); } catch { /* already gone */ } }
      for (const s of servers) s.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** sha256 over the sorted tree: relative path, type, mode and bytes of every entry (a read-only snapshot to prove "nothing changed"). */
export function homeHash(home: string): string {
  const h = createHash("sha256");
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      h.update(`${relative(home, p)}\0${st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : "f"}\0${(st.mode & 0o7777).toString(8)}\0`);
      if (st.isDirectory()) walk(p); else if (st.isFile()) h.update(readFileSync(p));
    }
  };
  walk(home);
  return h.digest("hex");
}
