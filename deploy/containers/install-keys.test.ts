// deploy/containers/make-keys.sh and install-keys.sh against a TEMP root only ([lc35] T14). The owner's real home, ~/.ssh and the real
// systemctl are never reachable: PATH holds ONLY a stub dir (a stub systemctl that logs its argv, plus symlinks to the few real tools the
// scripts need), HOME and every directory lie inside the temp dir. Keys are throwaway (ssh-keygen into the temp dir).
import { tmpDir } from "../../src/server/testtmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)));
const MAKE = join(DIR, "make-keys.sh");
const INSTALL = join(DIR, "install-keys.sh");
const TOOLS = ["bash", "cat", "chmod", "cut", "dirname", "id", "mkdir", "mktemp", "mv", "realpath", "rm", "stat", "ssh-keygen", "ssh-agent", "ssh-add"];
const which = (n: string): string => {
  for (const d of ["/usr/bin", "/bin", "/usr/local/bin"]) if (existsSync(join(d, n))) return join(d, n);
  throw new Error(`${n} not found`);
};

interface Setup {
  root: string; home: string; keyDir: string; agentDir: string; unitDir: string; stub: string; log: string;
  run(args?: string[], o?: { script?: string; env?: Record<string, string> }): ReturnType<typeof spawnSync>;
  cleanup(): void;
}
function setup(): Setup {
  const root = tmpDir("hw-keys-");
  const home = join(root, "home");
  mkdirSync(home);
  const stub = join(root, "stub");
  mkdirSync(stub);
  const log = join(root, "systemctl.log");
  for (const t of TOOLS) symlinkSync(which(t), join(stub, t));
  writeFileSync(join(stub, "systemctl"), `#!/bin/sh\necho "$*" >> "${log}"\n`);
  chmodSync(join(stub, "systemctl"), 0o755);
  const run: Setup["run"] = (args = [], o = {}) =>
    spawnSync("bash", [o.script ?? INSTALL, ...args], { env: { HOME: home, PATH: stub, ...o.env }, cwd: root, encoding: "utf8" });
  return { root, home, keyDir: join(home, ".config", "herdr-webui", "container-keys"), agentDir: join(home, ".local", "share", "herdr-webui", "signing-agent"), unitDir: join(home, ".config", "systemd", "user"), stub, log, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Every path under `dir` (except the stub dir and the log) with type and mode: proves "nothing was written". */
function snapshot(dir: string, skip: string[]): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (skip.includes(p)) continue;
      const st = lstatSync(p);
      out.push(`${st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : "f"} ${p} ${(st.mode & 0o777).toString(8)}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}
const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);

const UNIT = (sock: string, key: string, agent: string, add: string, agentDir: string): string => `# systemd --user unit template: ONE host-wide ssh-agent that holds ONLY the dedicated container key pair
# (git signing + a deploy key). install-keys.sh substitutes the five upper-case placeholders below (plain characters only).
# The agent's socket DIRECTORY is bind-mounted read-only into every container session (never the socket file:
# an agent restart re-creates the socket and a file mount would keep the dead inode). The agent is a signing
# oracle for the containers by design; the private key never enters one. Optional hardening: \`ssh-add -c\` in
# ExecStartPost makes every use ask for a confirmation (no use in a headless unit, so it is off by default).
[Unit]
Description=herdr-webui container signing agent (dedicated key only)

[Service]
Type=simple
UMask=0077
Environment=SSH_AUTH_SOCK=${sock}
ExecStartPre=/bin/rm -f ${sock}
ExecStart=${agent} -D -a ${sock}
# Type=simple: ssh-agent is forked but not yet listening when ExecStartPost runs, so wait up to 2 s for the socket
ExecStartPost=/bin/sh -c 'i=0; while [ ! -S ${sock} ] && [ $$i -lt 20 ]; do sleep 0.1; i=$$((i+1)); done; exec ${add} ${key}'
Restart=on-failure
RestartSec=2
# sandbox: the agent only needs to read the key, write its socket in its own directory and speak AF_UNIX
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=${agentDir}
RestrictAddressFamilies=AF_UNIX
LockPersonality=yes
RestrictRealtime=yes
SystemCallArchitectures=native

[Install]
WantedBy=default.target
`;

test("first run: key dir 0700, private key 0600, public key printed, the unit is the recorded text, systemctl = daemon-reload then enable --now", () => {
  const s = setup();
  try {
    const r = s.run();
    assert.equal(r.status, 0, String(r.stderr));
    const key = join(s.keyDir, "container-signing");
    assert.equal(mode(s.keyDir), "700");
    assert.equal(mode(key), "600");
    assert.equal(mode(`${key}.pub`), "644");
    assert.equal(mode(s.agentDir), "700");
    const pub = readFileSync(`${key}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ");
    assert.match(pub, /^ssh-ed25519 AAAA/);
    assert.ok(String(r.stdout).includes(pub), "the PUBLIC key is printed");
    assert.ok(!String(r.stdout).includes("BEGIN OPENSSH PRIVATE KEY"), "no private key material is printed");
    const unit = join(s.unitDir, "herdr-webui-signing-agent.service");
    assert.equal(mode(unit), "644");
    assert.equal(readFileSync(unit, "utf8"), UNIT(join(s.agentDir, "agent.sock"), key, join(s.stub, "ssh-agent"), join(s.stub, "ssh-add"), s.agentDir));
    assert.deepEqual(readdirSync(s.unitDir), ["herdr-webui-signing-agent.service"], "no temp file is left in the unit dir (random mktemp name, renamed)");
    assert.deepEqual(readFileSync(s.log, "utf8").trim().split("\n"), ["--user daemon-reload", "--user enable --now herdr-webui-signing-agent.service"]);
    // the instructions: placeholder host only, the owner's key is not used, ssh-add -c mentioned as optional
    const out = String(r.stdout);
    assert.match(out, /git\.example\.internal/);
    assert.match(out, /The owner's own key is never used/);
    assert.match(out, /ssh-add -c/);
    assert.match(out, /ssh-keygen -Y verify/);
    assert.ok(!new RegExp(["kh", "mls"].join(""), "i").test(out), "no real host name"); // [secrev final] the pattern built from parts
    // the plain statements the owner must read before registering the key
    assert.match(out, /EVERY container session/);
    assert.match(out, /authenticate as this\s+key, sign any data with it, and push to EVERY repository/);
    assert.match(out, /read-only deploy key where pushes are not needed/);
    assert.match(out, /unencrypted 0600 file, readable by EVERY process of your user/);
    assert.ok(!out.includes("/tmp/allowed_signers"), "no fixed /tmp path in the verify flow");
    assert.match(out, /allowed="\$\(mktemp\)"/);
  } finally { s.cleanup(); }
});

test("second run: the key is NOT regenerated (same fingerprint) and the unit is rewritten identically", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const key = join(s.keyDir, "container-signing");
    const priv1 = readFileSync(key, "utf8");
    const unit = join(s.unitDir, "herdr-webui-signing-agent.service");
    const unit1 = readFileSync(unit, "utf8");
    const r = s.run();
    assert.equal(r.status, 0, String(r.stderr));
    assert.equal(readFileSync(key, "utf8"), priv1);
    assert.equal(readFileSync(unit, "utf8"), unit1);
    assert.match(String(r.stdout), /kept \(an existing key is never overwritten\)/);
    assert.equal(readFileSync(s.log, "utf8").trim().split("\n").length, 4, "two more systemctl calls, no others");
  } finally { s.cleanup(); }
});

test("the unit never holds key material or a passphrase; ssh-add gets the PRIVATE key path only", () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    const unit = readFileSync(join(s.unitDir, "herdr-webui-signing-agent.service"), "utf8");
    const pubBody = readFileSync(join(s.keyDir, "container-signing.pub"), "utf8").split(" ")[1]!;
    assert.ok(!unit.includes(pubBody) && !/BEGIN|PRIVATE|passphrase|-P /.test(unit.replace(/#.*$/gm, "")));
    assert.match(unit, /exec \S*ssh-add \S+\/container-signing'$/m);
    assert.ok(!/ssh-add \S+\.pub/.test(unit));
    for (const l of ["NoNewPrivileges=yes", "PrivateTmp=yes", "ProtectSystem=strict", "ProtectHome=read-only", "RestrictAddressFamilies=AF_UNIX", "LockPersonality=yes", "RestrictRealtime=yes", "SystemCallArchitectures=native"]) assert.ok(unit.split("\n").includes(l), l);
    assert.match(unit, new RegExp(`^ReadWritePaths=${s.agentDir}$`, "m"));
    assert.match(unit, /^ExecStartPre=\/bin\/rm -f \S+\/agent\.sock$/m);
    assert.match(unit, /^Environment=SSH_AUTH_SOCK=\S+\/agent\.sock$/m);
    assert.match(unit, /^ExecStart=\S*ssh-agent -D -a \S+\/agent\.sock$/m);
  } finally { s.cleanup(); }
});

test("refusals write nothing: key dir 0755, key path symlink, key dir symlink, space, relative path, no HOME, ~/.ssh", () => {
  const rows: { name: string; prep(s: Setup): { args?: string[]; env?: Record<string, string> }; re: RegExp }[] = [
    { name: "an existing key dir with mode 0755", prep: (s) => { mkdirSync(s.keyDir, { recursive: true, mode: 0o755 }); chmodSync(s.keyDir, 0o755); return {}; }, re: /mode 755, expected 700/ },
    { name: "a key path that is a symlink", prep: (s) => { mkdirSync(s.keyDir, { recursive: true, mode: 0o700 }); chmodSync(s.keyDir, 0o700); symlinkSync(join(s.root, "elsewhere"), join(s.keyDir, "container-signing")); return {}; }, re: /symlink/ },
    { name: "a key dir that is a symlink", prep: (s) => { mkdirSync(join(s.home, ".config", "herdr-webui"), { recursive: true }); symlinkSync(s.root, s.keyDir); return {}; }, re: /symlink/ },
    { name: "an --agent-dir containing a space", prep: (s) => ({ args: ["--agent-dir", join(s.home, "a b")] }), re: /no spaces/ },
    { name: "a relative --agent-dir", prep: () => ({ args: ["--agent-dir", "rel/dir"] }), re: /not an absolute path/ },
    { name: "a relative --key-dir", prep: () => ({ args: ["--key-dir", "keys"] }), re: /not an absolute path/ },
    { name: "a --unit-dir with ..", prep: (s) => ({ args: ["--unit-dir", `${s.home}/x/../y`] }), re: /not a normalised path/ },
    { name: "a key dir whose PARENT is a symlink", prep: (s) => { mkdirSync(join(s.root, "real"), { recursive: true }); symlinkSync(join(s.root, "real"), join(s.home, "linked")); return { args: ["--key-dir", join(s.home, "linked", "keys")] }; }, re: /is or contains a symlink/ },
    { name: "an agent dir whose parent is a symlink", prep: (s) => { mkdirSync(join(s.root, "real"), { recursive: true }); symlinkSync(join(s.root, "real"), join(s.home, "linked")); return { args: ["--agent-dir", join(s.home, "linked", "agent")] }; }, re: /is or contains a symlink/ },
    { name: "a unit dir whose parent is a symlink", prep: (s) => { mkdirSync(join(s.root, "real"), { recursive: true }); symlinkSync(join(s.root, "real"), join(s.home, "linked")); return { args: ["--unit-dir", join(s.home, "linked", "units")] }; }, re: /is or contains a symlink/ },
    { name: "a key dir inside ~/.ssh", prep: (s) => ({ args: ["--key-dir", join(s.home, ".ssh", "keys")] }), re: /~\/\.ssh is never used/ },
    { name: "HOME unset", prep: () => ({ env: { HOME: "" } }), re: /HOME is not set/ },
    { name: "a relative HOME", prep: () => ({ env: { HOME: "rel" } }), re: /not an absolute path/ },
  ];
  for (const row of rows) {
    const s = setup();
    try {
      const p = row.prep(s);
      const skip = [s.stub, s.log];
      const before = snapshot(s.root, skip);
      const r = s.run(p.args ?? [], { env: p.env });
      assert.notEqual(r.status, 0, `${row.name}: must fail`);
      assert.match(String(r.stderr), row.re, `${row.name}: ${r.stderr}`);
      assert.deepEqual(snapshot(s.root, skip), before, `${row.name}: nothing may be written`);
      assert.ok(!existsSync(s.log), `${row.name}: systemctl must not be called`);
    } finally { s.cleanup(); }
  }
});

test("make-keys.sh alone: never overwrites, rebuilds a missing .pub from the private key, refuses a private key with mode 0644", () => {
  const s = setup();
  try {
    const r1 = s.run([], { script: MAKE });
    assert.equal(r1.status, 0, String(r1.stderr));
    assert.match(String(r1.stdout), /container key pair: created/);
    const key = join(s.keyDir, "container-signing");
    const priv = readFileSync(key, "utf8");
    rmSync(`${key}.pub`);
    const r2 = s.run([], { script: MAKE });
    assert.equal(r2.status, 0, String(r2.stderr));
    assert.equal(readFileSync(key, "utf8"), priv);
    assert.ok(existsSync(`${key}.pub`));
    chmodSync(key, 0o644);
    const r3 = s.run([], { script: MAKE });
    assert.notEqual(r3.status, 0);
    assert.match(String(r3.stderr), /expected 600/);
    assert.ok(!existsSync(s.log), "make-keys never calls systemctl");
  } finally { s.cleanup(); }
});

test("make-keys.sh alone refuses a key dir below a symlinked PARENT and writes nothing", () => {
  const s = setup();
  try {
    mkdirSync(join(s.root, "real"));
    symlinkSync(join(s.root, "real"), join(s.home, "linked"));
    const r = s.run(["--key-dir", join(s.home, "linked", "a", "b")], { script: MAKE });
    assert.notEqual(r.status, 0);
    assert.match(String(r.stderr), /is or contains a symlink/);
    assert.deepEqual(readdirSync(join(s.root, "real")), [], "nothing was created through the link");
  } finally { s.cleanup(); }
});

test("a container-made signature verifies on the host with the printed flow (ssh-keygen -Y sign/verify, throwaway key)", () => {
  const s = setup();
  try {
    assert.equal(s.run([], { script: MAKE }).status, 0);
    const key = join(s.keyDir, "container-signing");
    const msg = join(s.root, "payload.txt");
    writeFileSync(msg, "payload\n");
    const sign = spawnSync(which("ssh-keygen"), ["-Y", "sign", "-f", key, "-n", "git", msg], { encoding: "utf8" });
    assert.equal(sign.status, 0, sign.stderr);
    const pub = readFileSync(`${key}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ");
    const allowed = join(s.root, "allowed_signers");
    writeFileSync(allowed, `container@example.invalid ${pub}\n`);
    const v = spawnSync(which("ssh-keygen"), ["-Y", "verify", "-f", allowed, "-I", "container@example.invalid", "-n", "git", "-s", `${msg}.sig`], { input: "payload\n", encoding: "utf8" });
    assert.equal(v.status, 0, v.stderr);
    assert.match(v.stdout + v.stderr, /Good "git" signature/);
  } finally { s.cleanup(); }
});

test("the rendered unit parses (systemd-analyze verify, skipped when unavailable)", { skip: !existsSync("/usr/bin/systemd-analyze") }, () => {
  const s = setup();
  try {
    assert.equal(s.run().status, 0);
    // the stub paths do not exist as real binaries for systemd's check of ExecStart: render with the real ones for the parse
    const real = readFileSync(join(s.unitDir, "herdr-webui-signing-agent.service"), "utf8").replaceAll(s.stub, "/usr/bin");
    const f = join(s.root, "herdr-webui-signing-agent.service");
    writeFileSync(f, real);
    const r = spawnSync("/usr/bin/systemd-analyze", ["--user", "verify", f], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: s.home, XDG_RUNTIME_DIR: s.root } });
    // verify prints nothing for a clean unit; warnings about the sandbox dirs are not errors for this check
    assert.ok(!/Failed to parse|Invalid|Unknown (key|lvalue|section)|Unknown assignment/.test(String(r.stderr) + String(r.stdout)), String(r.stderr) + String(r.stdout));
  } finally { s.cleanup(); }
});
