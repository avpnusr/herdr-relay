// The podman argv builder ([lc35] T4): a CONSTANT template with the hardening flags, the
// denylist scan, --env-file only with the server-owned path, --mount only, inputs refused
// before an argv exists, and NO credential in argv (the env-file's CONTENT never rides
// a command line). A1: no netUnit input - the container unit has no dependency on the
// net unit; the net unit ordering lives in T13's begin.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ENV_CONSTANTS, assertSafeExecArgv, assertSafePodmanArgv, podmanExecArgv, podmanRunArgv, type RunInput } from "./podmanargv.ts";

const ENV_FILE = "/data/container-env/sess-a.env";
const base = (): RunInput & { podmanBin: string } => ({
  podmanBin: "/usr/bin/podman",
  name: "sess-a",
  unit: "herdr-webui-sess-a-0123abcd.service",
  uid: 1000,
  gid: 1000,
  instance: "abcd1234",
  image: "localhost/herdr-webui-agent",
  limits: { memory: "2g", cpus: 2, pids: 4096 },
  mounts: [
    { src: "/data/container-sessions/sess-a/cfg/herdr/sessions/sess-a", dst: "/cfg/herdr/sessions/sess-a", ro: false },
    { src: "/proj", dst: "/proj", ro: false },
    { src: "/proj/.git/hooks", dst: "/proj/.git/hooks", ro: true },
  ],
  envFile: ENV_FILE,
});

test("ENV_CONSTANTS: the ONLY --env entries, incl. the signing agent socket", () => {
  assert.deepEqual(ENV_CONSTANTS, [
    "HOME=/home/agent",
    "SHELL=/bin/bash",
    "XDG_CONFIG_HOME=/cfg",
    "HTTP_PROXY=http://127.0.0.1:3128",
    "HTTPS_PROXY=http://127.0.0.1:3128",
    "ALL_PROXY=http://127.0.0.1:3128",
    "NO_PROXY=127.0.0.1,localhost",
    "NODE_USE_ENV_PROXY=1",
    "NODE_OPTIONS=--disable-warning=UNDICI-EHPA",
    "SSH_AUTH_SOCK=/run/hw/agent/agent.sock",
    'GIT_SSH_COMMAND=ssh -o ProxyCommand="socat - PROXY:127.0.0.1:%h:%p,proxyport=3128"',
  ]);
  for (const e of ENV_CONSTANTS) assert.ok(/^[A-Za-z0-9_]+=./.test(e), `shaped: ${e}`);
});

test("the exact argv template, in order, with the mounts as --mount rows", () => {
  const spec = podmanRunArgv(base());
  assert.equal(spec.podmanBin, "/usr/bin/podman");
  assert.equal(spec.podmanHome, undefined);
  assert.deepEqual(spec.unitProps, ["--property=StandardError=journal", "--property=TimeoutStopSec=20"], "no netUnit (A1)");
  assert.deepEqual(spec.argv, [
    "run",
    "--rm",
    "--pull=never",
    "--init",
    "--name", "herdr-webui-sess-a-0123abcd",
    "--label", "herdr-webui.session=sess-a",
    "--label", "herdr-webui.instance=abcd1234",
    "--userns=keep-id",
    "--user", "1000:1000",
    "--network", "none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev",
    "--stop-timeout=10",
    "--memory", "2g",
    "--memory-swap", "2g", // [lc40] T3] pinned to memory on EVERY container (podman's default would add as much swap again)
    "--cpus", "2",
    "--pids-limit", "4096",
    "--ulimit", "nofile=4096:4096", // [T9-fix m3] bounds the fd walk the proof caps rely on
    "--env-file", ENV_FILE,
    ...ENV_CONSTANTS.flatMap((e) => ["--env", e]),
    "--mount", "type=bind,src=/data/container-sessions/sess-a/cfg/herdr/sessions/sess-a,dst=/cfg/herdr/sessions/sess-a",
    "--mount", "type=bind,src=/proj,dst=/proj",
    "--mount", "type=bind,src=/proj/.git/hooks,dst=/proj/.git/hooks,ro",
    "localhost/herdr-webui-agent",
    "/usr/local/bin/entry.sh",
    "sess-a",
  ]);
  // the builder's own output always passes the scan
  assertSafePodmanArgv(spec.argv, ENV_FILE);
  // with podmanHome the spec carries it (the caller's --setenv=HOME)
  const withHome = podmanRunArgv({ ...base(), podmanHome: "/home/u" });
  assert.equal(withHome.podmanHome, "/home/u");
  assert.deepEqual(withHome.argv, spec.argv, "the run argv is unchanged by podmanHome");
});

test("T17-fix4 G3: an UPPERCASE session name flows through the argv, the ctr name, the label and the unit (exactly what isSessionName accepts - no second charset)", () => {
  // [the G3 bug class] the name is legal everywhere (SESSION_RE), so the argv scan, the
  // ctr regex and the label reconstruction must accept it byte for byte
  const spec = podmanRunArgv({ ...base(), name: "Ab-1", unit: "herdr-webui-Ab-1-0123abcd.service" });
  assert.ok(spec.argv.includes("herdr-webui-Ab-1-0123abcd"), "the ctr name");
  assert.ok(spec.argv.includes("herdr-webui.session=Ab-1"), "the label");
  assert.ok(spec.argv.includes("Ab-1"), "the entry arg");
  assertSafePodmanArgv(spec.argv, ENV_FILE); // the scan accepts the uppercase unit/ctr
  // and the reconcile's CTR_RE accepts the same ctr
  assert.ok(/^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}$/.test("herdr-webui-Ab-1-0123abcd"), "the ctr regex");
  assert.ok(/^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}\.service$/.test("herdr-webui-Ab-1-0123abcd.service"), "the unit regex");
});

test("[lc40] T3 GUARD: --memory-swap sits right after --memory, equals it, and every mutation refuses", () => {
  const spec = podmanRunArgv(base());
  const mi = spec.argv.indexOf("--memory");
  assert.deepEqual(spec.argv.slice(mi, mi + 4), ["--memory", "2g", "--memory-swap", "2g"], "exactly one flag, right after, equal to memory");
  const bad = (mutate: (argv: string[]) => string[], note: string): void => {
    const argv = mutate([...spec.argv]);
    assert.throws(() => assertSafePodmanArgv(argv, ENV_FILE), /failed/, note);
  };
  bad((a) => { a.splice(a.indexOf("--memory-swap"), 2); return a; }, "swap missing");
  bad((a) => { a[a.indexOf("--memory-swap") + 1] = "3g"; return a; }, "swap != memory");
  bad((a) => { const i = a.indexOf("--memory-swap"); const pair = a.splice(i, 2); a.splice(a.indexOf("--ulimit"), 0, pair[0]!, pair[1]!); return a; }, "swap moved");
  bad((a) => { a[a.indexOf("--memory-swap")] = "--swap"; return a; }, "a different flag in the position");
  // teamLimits values flow through the same pinned positions
  const team = podmanRunArgv({ ...base(), limits: { memory: "8g", cpus: 4, pids: 4096 } });
  const ti = team.argv.indexOf("--memory");
  assert.deepEqual(team.argv.slice(ti, ti + 8), ["--memory", "8g", "--memory-swap", "8g", "--cpus", "4", "--pids-limit", "4096"], "the team limits in the template's order");
  assertSafePodmanArgv(team.argv, ENV_FILE);
});

test("inputs are refused before an argv exists", () => {
  const bad = (over: Record<string, unknown>, note: string): void => {
    assert.throws(() => podmanRunArgv({ ...base(), ...over } as never), /failed/, note);
  };
  bad({ name: "-x" }, "the session name");
  bad({ name: "a/b" }, "the session name charset");
  bad({ unit: "herdr-webui-other-1-0123abcd.service" }, "the unit belongs to THIS name");
  bad({ unit: "not-a-unit.service" }, "isUnitName");
  bad({ unit: "herdr-webui-sess-a-0123abcd.service " }, "a trailing space");
  bad({ uid: 1.5 }, "uid a float");
  bad({ uid: "1000" }, "uid a string");
  bad({ gid: -1 }, "gid negative");
  bad({ instance: "abcd123" }, "instance 7 hex");
  bad({ instance: "ABCD1234" }, "instance uppercase");
  bad({ image: "Bad Image" }, "the image grammar");
  bad({ limits: { memory: "2gb", cpus: 2, pids: 4096 } }, "the memory grammar");
  bad({ limits: { memory: "2g", cpus: 0.4, pids: 4096 } }, "cpus");
  bad({ limits: { memory: "2g", cpus: 2, pids: 10 } }, "pids");
  bad({ mounts: [{ src: "/has space", dst: "/x", ro: false }] }, "a mount src");
  bad({ mounts: [{ src: "/x", dst: "rel", ro: false }] }, "a mount dst");
  bad({ envFile: "relative" }, "the env file");
  bad({ podmanBin: "podman" }, "podmanBin absolute");
  bad({ podmanHome: "/x/../y" }, "podmanHome normalised");
});

test("the denylist scan refuses every weakening shape and every wrong mount or env", () => {
  const template = podmanRunArgv(base()).argv;
  const bad = (mutate: (argv: string[]) => string[], note: string): void => {
    const argv = mutate([...template]);
    assert.throws(() => assertSafePodmanArgv(argv, ENV_FILE), /failed/, note);
  };
  for (const flag of ["--privileged", "--pid=host", "--ipc=host", "--uts=host", "--cgroupns=host", "--userns=host", "--network=host", "--network=bridge", "--publish", "--cap-add=SYS_ADMIN", "--device=/dev/kvm", "--group-add=root", "--env-host", "--volumes-from=other", "-v", "--volume"]) {
    bad((a) => [...a, flag], flag);
  }
  bad((a) => [...a, "--pid", "host"], "--pid host (split form)");
  bad((a) => [...a, "-p", "80:80"], "-p (short publish)");
  for (const opt of ["label=disable", "seccomp=unconfined", "apparmor=unconfined"]) {
    bad((a) => [...a, "--security-opt", opt], `--security-opt ${opt}`);
  }
  // --network must be exactly none
  const idx = template.indexOf("none");
  assert.ok(idx > 0 && template[idx - 1] === "--network");
  bad((a) => { a[idx] = "none:..."; return a; }, "--network none is exact");
  bad((a) => { a.splice(idx - 1, 2); return a; }, "--network missing");
  // --env-file: only the exact server-owned path
  bad((a) => { a[a.indexOf(ENV_FILE)] = "/other/path.env"; return a; }, "a foreign env file");
  bad((a) => { a.splice(a.indexOf("--env-file"), 2); return a; }, "no env file");
  // --env: only the ENV_CONSTANTS keys
  bad((a) => [...a, "--env", `EVIL_TOKEN=${"x".repeat(40)}`], "an env key outside the constants");
  bad((a) => { a[a.indexOf("HOME=/home/agent")] = "HOME=/home/other"; return a; }, "a modified HOME value");
  // mounts: no XDG_RUNTIME_DIR / ~/.ssh / ~/.config / a socket
  bad((a) => [...a, "--mount", "type=bind,src=/run/user/1000/x,dst=/x"], "a mount under XDG_RUNTIME_DIR");
  bad((a) => [...a, "--mount", "type=bind,src=/home/u/.ssh,dst=/ssh"], "a mount of ~/.ssh");
  bad((a) => [...a, "--mount", "type=bind,src=/home/u/.config,dst=/cfg"], "a mount of ~/.config");
  bad((a) => [...a, "--mount", "type=bind,src=/run/podman/podman.sock,dst=/sock"], "the podman socket");
  bad((a) => [...a, "--mount", "type=bind,src=/var/run/docker.sock,dst=/sock"], "the docker socket");
  // malformed args
  bad((a) => [...a, ""], "an empty arg");
  bad((a) => [...a, "a\nb"], "a newline in an arg");
  bad((a) => [...a, "a\0b"], "a NUL in an arg");
});

test("no credential ever rides argv: the env-file's content appears nowhere", () => {
  const spec = podmanRunArgv(base());
  const argvText = spec.argv.join("\n");
  assert.ok(argvText.includes(ENV_FILE), "the PATH of the env file");
  assert.ok(!argvText.includes("fake-claude-token"), "never the token string");
  assert.ok(!argvText.includes("CLAUDE_CODE_OAUTH_TOKEN"), "not even the key name (it lives in the file)");
});

test("m1/m6d: the STRUCTURAL scan refuses shapes spliced BEFORE the image and mid-template", () => {
  const template = podmanRunArgv(base()).argv;
  const img = template.length - 3; // the image, entry.sh, name tail
  const badSplice = (shapes: string[], note: string, mid = false): void => {
    const argv = [...template];
    if (mid) argv.splice(argv.indexOf(ENV_FILE) + 2, 0, ...shapes); // right after the env-file value
    else argv.splice(img, 0, ...shapes); // before the image
    assert.throws(() => assertSafePodmanArgv(argv, ENV_FILE, "herdr-webui-sess-a-0123abcd.service"), /failed/, note);
  };
  for (const shapes of [
    ["-e", "K=V"], // the short --env
    ["--net=host"],
    ["--security-opt", "unmask=ALL"],
    ["--security-opt", "systempaths=unconfined"],
    ["--security-opt", "seccomp=/tmp/s.json"],
    ["--security-opt", "apparmor=/tmp/a"],
    ["--security-opt", "label=type:spc_t"],
    ["--rootfs", "/somewhere"],
    ["--entrypoint", "/bin/sh"],
    ["--init-path", "/tmp/init"],
    ["--hooks-dir", "/tmp/hooks"],
    ["--annotation", "x=y"],
    ["--uidmap", "0:0:1"],
    ["--gidmap", "0:0:1"],
    ["--sysctl", "net.ipv4.ip_forward=1"],
    ["--device-cgroup-rule", "b 7:* rmw"],
    ["--secret", "mysecret"],
    ["--systemd=always"],
    ["--cidfile", "/tmp/cid"],
    ["--pidfile", "/tmp/pid"],
    ["--conmon-pidfile", "/tmp/conmon"],
    ["--log-opt", "path=/tmp/log"],
    ["--privileged"],
    ["--pid", "host"],
    ["--publish", "80:80"],
    ["--cap-add=SYS_ADMIN"],
    ["--device", "/dev/kvm"],
    ["--group-add=root"],
    ["--env-host"],
    ["--volumes-from=other"],
    ["--volume", "/x:/y"],
  ]) badSplice(shapes, shapes.join(" "));
  // one mid-template variant: an unknown flag right after the env-file value
  badSplice(["--privileged"], "mid-template", true);
  // the wrong --name: refused by the exact-unit check (a PREFIX would accept sess-a's name for sess-a-b)
  const wrongName = [...template];
  wrongName[wrongName.indexOf("herdr-webui-sess-a-0123abcd")] = "herdr-webui-sess-a-b-0123abcd";
  assert.throws(() => assertSafePodmanArgv(wrongName, ENV_FILE, "herdr-webui-sess-a-0123abcd.service"), /failed/, "the --name must be the expected unit minus .service (exact, not a prefix)");
  assertSafePodmanArgv(template, ENV_FILE, "herdr-webui-sess-a-0123abcd.service"); // the right unit passes
  // --user 0:0 refused
  const zero = [...template];
  zero[zero.indexOf("1000:1000")] = "0:0";
  assert.throws(() => assertSafePodmanArgv(zero, ENV_FILE, "herdr-webui-sess-a-0123abcd.service"), /failed/, "--user 0:0");
});

test("m6d/mount rows: the bad --mount pairs among the mounts; the system dirs and their direct children refused", () => {
  const template = podmanRunArgv(base()).argv;
  const mountIdx = template.lastIndexOf("--mount");
  const badMount = (value: string, note: string): void => {
    const argv = [...template];
    argv.splice(mountIdx + 2, 0, "--mount", value); // among the real mounts
    assert.throws(() => assertSafePodmanArgv(argv, ENV_FILE, "herdr-webui-sess-a-0123abcd.service"), /failed/, note);
  };
  badMount("type=volume,src=x,dst=/x", "type=volume");
  badMount("type=image,src=x,dst=/x", "type=image");
  badMount("type=devpts,src=x,dst=/x", "type=devpts");
  badMount("type=bind,src=/,dst=/host", "src=/");
  badMount("type=bind,src=/home/u,dst=/u", "src=/home/<user>");
  badMount("type=bind,src=/x,dst=/x,rw", ",rw (only ,ro)");
  badMount("type=bind,src=/run/user/1000/x,dst=/x", "src under $XDG_RUNTIME_DIR");
  badMount("type=bind,src=/x/../y,dst=/y", "src=/x/../y (the .. lookahead)");
  badMount("type=bind,src=/home/u/.SSH,dst=/ssh", "src=/home/u/.SSH (refused by BAD_MOUNT_RE /i: .ssh is a protected tree)");
  for (const sys of ["/root", "/etc", "/proc", "/sys", "/dev", "/run", "/var", "/usr", "/boot"]) {
    badMount(`type=bind,src=${sys},dst=/x`, `src=${sys}`);
    badMount(`type=bind,src=${sys}/x,dst=/x`, `src=${sys}/x (a direct child)`);
  }
  // deeper paths stay legal: <dataDir>/container-sessions/... and /home/<user>/dev/... style project dirs
  const ok = podmanRunArgv({ ...base(), mounts: [...base().mounts, { src: "/home/u/dev/proj", dst: "/home/u/dev/proj", ro: true }, { src: "/data/container-sessions/s1/cfg", dst: "/cfg", ro: false }] });
  assertSafePodmanArgv(ok.argv, ENV_FILE, "herdr-webui-sess-a-0123abcd.service"); // the builder's own output passes
});


test("m1: the STRUCTURAL scan refuses everything a partial denylist missed", () => {
  const template = podmanRunArgv(base()).argv;
  const bad = (mutate: (argv: string[]) => string[], note: string): void => {
    const argv = mutate([...template]);
    assert.throws(() => assertSafePodmanArgv(argv, ENV_FILE), /failed/, note);
  };
  const insert = (flag: string): ((a: string[]) => string[]) => (a) => [...a, flag];
  for (const flag of [
    "-e", // the short --env: not in the template
    "--net=host", // a --network alias
    "--security-opt", "unmask=ALL", // a split weakening value
    "--security-opt", "systempaths=unconfined",
    "--security-opt", "seccomp=/tmp/s.json", // an arbitrary seccomp profile
    "--security-opt", "apparmor=/tmp/a",
    "--security-opt", "label=type:spc_t",
    "--rootfs", "/somewhere",
    "--entrypoint", "/bin/sh",
    "--init-path", "/tmp/init",
    "--hooks-dir", "/tmp/hooks",
    "--annotation", "x=y",
    "--uidmap", "0:0:1",
    "--gidmap", "0:0:1",
    "--sysctl", "net.ipv4.ip_forward=1",
    "--device-cgroup-rule", "b 7:* rmw",
    "--secret", "mysecret",
    "--systemd=always",
    "--cidfile", "/tmp/cid",
    "--pidfile", "/tmp/pid",
    "--conmon-pidfile", "/tmp/conmon",
    "--log-opt", "path=/tmp/log",
  ]) bad(insert(flag), flag);
  // mounts: wrong type, the root, a home src
  bad((a) => { const i = a.indexOf("--mount") + 1; a[i] = "type=volume,src=x,dst=/x"; return a; }, "type=volume");
  bad((a) => { const i = a.indexOf("--mount") + 1; a[i] = "type=image,src=x,dst=/x"; return a; }, "type=image");
  bad((a) => { const i = a.indexOf("--mount") + 1; a[i] = "type=devpts,src=x,dst=/x"; return a; }, "type=devpts");
  bad((a) => { const i = a.indexOf("--mount") + 1; a[i] = "type=bind,src=/,dst=/host"; return a; }, "src=/");
  bad((a) => { const i = a.indexOf("--mount") + 1; a[i] = "type=bind,src=/home/u,dst=/u"; return a; }, "src=/home/<user> is not refused by the charset but by the structure? it IS charset-clean: refuse by policy row");
  bad((a) => { const i = a.indexOf("--mount") + 1; a[i] = "type=bind,src=/x,dst=/x,rw"; return a; }, ",rw (only ,ro)");
  // structural order breaks
  bad((a) => { const i = a.indexOf("--read-only"); a.splice(i, 1); return a; }, "a missing template flag");
  bad((a) => { const i = a.indexOf("--cap-drop=ALL"); a[i] = "--cap-drop=NET_ADMIN"; return a; }, "cap-drop=ALL is exact");
  bad((a) => { const i = a.indexOf("--tmpfs"); a[i + 1] = "/tmp:rw"; return a; }, "the tmpfs opts are exact");
  bad((a) => { a.push("extra"); return a; }, "nothing after the name");
  bad((a) => { const i = a.indexOf("--env-file"); a.splice(i, 2); return a; }, "the env file is structural");
  bad((a) => { const i = a.indexOf("--env", a.indexOf("--env") + 1); a.splice(i, 2); return a; }, "a missing env constant");
});

// --- [lc40] T5: the exec argv template + the positional exec scan ---

const EX = { uid: 1000, gid: 1000, id: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", session: "sess-a", roles: ["backend", "tests"], deadlineS: 120, dir: "/home/u/dev/proj" };
const EX_ARGV = ["exec", "--user", "1000:1000", EX.id, "/usr/local/bin/team-run.sh", "sess-a", "backend,tests", "120", "/home/u/dev/proj"];

test("[lc40] T5: the exec argv is byte-exact the spec template, and the builder's own output passes the scan", () => {
  assert.deepEqual(podmanExecArgv(EX), EX_ARGV, "exec --user <uid>:<gid> <64-hex id> /usr/local/bin/team-run.sh <session> <roles-csv> <deadline-s> <project dir>");
  assertSafeExecArgv(podmanExecArgv(EX), { id: EX.id, dir: EX.dir });
  // 16 roles are legal, the csv joins in order
  const many = { ...EX, roles: Array.from({ length: 16 }, (_, i) => `r${i}`) };
  assert.deepEqual(podmanExecArgv(many).slice(6, 7), ["r0,r1,r2,r3,r4,r5,r6,r7,r8,r9,r10,r11,r12,r13,r14,r15"]);
  // deadline bounds 1 and 600
  assertSafeExecArgv(podmanExecArgv({ ...EX, deadlineS: 1 }), { id: EX.id, dir: EX.dir });
  assertSafeExecArgv(podmanExecArgv({ ...EX, deadlineS: 600 }), { id: EX.id, dir: EX.dir });
});

test("[lc40] T5: podmanExecArgv refuses every invalid input BEFORE an argv exists", () => {
  const bad = (over: Record<string, unknown>, note: string): void => {
    assert.throws(() => podmanExecArgv({ ...EX, ...over } as never), /failed/, note);
  };
  bad({ uid: 0 }, "uid 0");
  bad({ gid: 0 }, "gid 0");
  bad({ uid: 1.5 }, "uid a float");
  bad({ uid: "1000" }, "uid a string");
  bad({ id: "ABC" }, "not 64 hex");
  bad({ id: EX.id.slice(0, 63) }, "63 hex");
  bad({ id: EX.id.toUpperCase() }, "uppercase");
  bad({ session: "a..b" }, "the session charset");
  bad({ session: "-x" }, "the session name");
  bad({ session: "" }, "empty");
  bad({ roles: [] }, "no roles");
  bad({ roles: ["A"] }, "an uppercase role");
  bad({ roles: ["a b"] }, "a space in a role");
  bad({ roles: ["1a"] }, "a role starting with a digit");
  bad({ roles: Array.from({ length: 17 }, (_, i) => `r${i}`) }, "17 roles");
  bad({ deadlineS: 0 }, "deadline 0");
  bad({ deadlineS: 601 }, "deadline 601");
  bad({ deadlineS: 601.5 }, "deadline a float");
  bad({ deadlineS: Number.NaN }, "deadline NaN");
  bad({ deadlineS: "120" }, "deadline a string");
  bad({ dir: "relative" }, "dir relative");
  bad({ dir: "/a b" }, "dir with a space (TEAM_PATH_RE)");
  bad({ dir: "/x/../y" }, "dir with ..");
});

test("[lc40] T5: assertSafeExecArgv refuses every mutation: flags, extra/missing tokens, wrong id/dir, malformed args", () => {
  const good = podmanExecArgv(EX);
  const bad = (mutate: (argv: string[]) => string[], note: string): void => {
    assert.throws(() => assertSafeExecArgv(mutate([...good]), { id: EX.id, dir: EX.dir }), /failed/, note);
  };
  for (const flag of ["--env", "--env-file", "--privileged", "-d", "-i", "-t", "--workdir"]) {
    bad((a) => [...a.slice(0, 4), flag, ...a.slice(4)], `spliced ${flag}`);
  }
  for (const flag of ["--env", "--env-file", "--privileged", "-d", "-i", "-t", "--workdir", "--userns=host", "-p", "--detach"]) {
    bad((a) => [...a, flag], `appended ${flag}`);
  }
  bad((a) => { a.splice(4, 1); return a; }, "a missing token (short argv)");
  bad((a) => [...a, "extra"], "an extra token");
  bad((a) => { a[2] = "0:1000"; return a; }, "uid 0");
  bad((a) => { a[2] = "1000:0"; return a; }, "gid 0");
  bad((a) => { a[2] = "1000"; return a; }, "a malformed --user value");
  bad((a) => { a[3] = "b".repeat(64); return a; }, "a different id (byte-exact)");
  bad((a) => { a[8] = "/home/u/other"; return a; }, "a different dir (byte-exact)");
  bad((a) => { a[6] = "Backend"; return a; }, "an uppercase role in the csv");
  bad((a) => { a[7] = "0"; return a; }, "deadline 0");
  bad((a) => { a[7] = "601"; return a; }, "deadline 601");
  bad((a) => { a[7] = "120.0"; return a; }, "a non-integer deadline");
  bad((a) => { a[8] = "/a b"; return a; }, "a dir outside TEAM_PATH_RE");
  bad((a) => { a[5] = ""; return a; }, "an empty token");
  bad((a) => { a[5] = "a\nb"; return a; }, "a newline in a token");
  bad((a) => { a[5] = "a\0b"; return a; }, "a NUL in a token");
  // the expect mismatch: the scan pins id AND dir against the caller's values
  assert.throws(() => assertSafeExecArgv(good, { id: "b".repeat(64), dir: EX.dir }), /failed/, "the expected id");
  assert.throws(() => assertSafeExecArgv(good, { id: EX.id, dir: "/other" }), /failed/, "the expected dir");
  assertSafeExecArgv(good, { id: EX.id, dir: EX.dir }); // the right expect passes
});
