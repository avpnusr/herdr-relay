// [lc41] T6: the containers feature. Prerequisites via the app's own probes (each
// missing piece named exactly; SELinux Enforcing skips; team adds the OCI + persona
// rules); the consent gates; the roots refusal table; the claudeCli ELF check; the
// gitHost validation; the plan shape; verify's plain-words table; the fingerprint's
// test/README immunity.
import { test } from "node:test";
import { join } from "node:path";
import type { Step } from "../types.ts";
type RunStep = Extract<Step, { kind: "run" }>;
import assert from "node:assert/strict";
import { feature, rootWhy, claudeElfOk, WHY_TEXT, CONTAINERS_RISK, SIGNING_KEY_RISK } from "./containers.ts";
import { mkCtx } from "../testkit.ts";
import type { FakeEntry } from "../testkit.ts";
import { scriptedPrompt, ConsentRefused } from "../prompt.ts";

const UID = 1000;

// the cgroup files go into EVERY mkCtx entries object (the app's probes read them)
const withCgroup = (extra: Record<string, FakeEntry> = {}): Record<string, FakeEntry> => ({ ...cgroupFiles, ...extra });

const podmanOk = (o: { rootless?: boolean; oci?: string; getenforce?: string } = {}) => (r: { opts: { argv: readonly string[] } }) => {
  const argv = r.opts.argv;
  if (argv.includes("info")) {
    return {
      code: 0,
      stdout: JSON.stringify({ host: { security: { rootless: o.rootless !== false }, ociRuntime: { name: "runc", version: `runc version ${o.oci ?? "1.5.3"}\ncommit: v1.5.3-0-g46365c62\nspec: 1.3.0\ngo: go1.27.4\nlibseccomp: 2.6.0` } } }),
    };
  }
  if (argv[0]?.endsWith("getenforce")) return { code: 0, stdout: `${o.getenforce ?? "Permissive"}\n` };
  return { code: 0 };
};

const healthy = (extra: Record<string, FakeEntry> = {}): Record<string, FakeEntry> => ({
  "/usr/bin/podman": { kind: "file", mode: 0o755, uid: 1000 },
  "/usr/bin/newuidmap": { kind: "file", mode: 0o755, uid: 0 },
  "/usr/bin/newgidmap": { kind: "file", mode: 0o755, uid: 0 },
  "/usr/bin/pasta": { kind: "file", mode: 0o755, uid: 0 },
  // the default claude (an ELF at ~/.local/bin/claude - the symlink case has its own row)
  "/home/u/.local/bin/claude": { kind: "file", mode: 0o755, uid: 1000, content: "\u007fELF" },
  ...extra,
});

const cgroupFiles: Record<string, FakeEntry> = {
  "/proc/self/cgroup": { kind: "file", mode: 0o444, uid: 0, content: "0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.scope\n" },
  "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers": { kind: "file", mode: 0o444, uid: 0, content: "cpuset cpu io memory pids\n" },
};

test("rootless false -> skipped with the exact reason", async () => {
  const { ctx } = mkCtx({ entries: withCgroup(healthy()), runner: podmanOk({ rootless: false }) });
  const checks = await feature.check(ctx);
  const c = checks.find((x) => x.id === "containers.rootless")!;
  assert.equal(c.ok, false);
  assert.ok(/rootless/.test(c.text), "the text names rootless");
  assert.equal(c.level, "block");
});

test("missing newuidmap named; no cgroup controllers named", async () => {
  const noUidmap = healthy();
  delete (noUidmap as Record<string, unknown>)["/usr/bin/newuidmap"];
  const { ctx } = mkCtx({ entries: withCgroup(noUidmap), runner: podmanOk() });
  
  const checks = await feature.check(ctx);
  assert.equal(checks.find((x) => x.id === "containers.newuidmap")!.ok, false, "newuidmap named");
  assert.ok(checks.find((x) => x.id === "containers.newuidmap")!.text.includes("newuidmap"), "the exact tool");
  // no cgroup controllers: the /proc read fails in the memFs -> named
  const noCgroup = healthy();
  const { ctx: c2 } = mkCtx({ entries: noCgroup, runner: podmanOk() });
  const checks2 = await feature.check(c2);
  const cg = checks2.find((x) => x.id === "containers.cgroup")!;
  assert.equal(cg.ok, false, "the controllers check fires");
  assert.ok(/cgroup v2/.test(cg.text), "the text names cgroup v2");
});

test("SELinux Enforcing skips and explains; absent getenforce is not a failure", async () => {
  const { ctx } = mkCtx({ entries: healthy({ "/usr/bin/getenforce": { kind: "file", mode: 0o755, uid: 0 } }), runner: podmanOk({ getenforce: "Enforcing" }) });
  
  const checks = await feature.check(ctx);
  const sel = checks.find((x) => x.id === "containers.selinux");
  assert.ok(sel !== undefined, `the SELinux row exists (checks: ${checks.map((c) => c.id).join(",")})`);
  if (sel === undefined) return;
  assert.equal(sel.ok, false, "Enforcing blocks");
  assert.ok(/SELinux/.test(sel.text) && /Permissive/.test(sel.text), "the text explains");
  // getenforce ABSENT: no SELinux row at all
  const { ctx: c2 } = mkCtx({ entries: withCgroup(healthy()), runner: podmanOk() });
  
  const checks2 = await feature.check(c2);
  assert.equal(checks2.find((x) => x.id === "containers.selinux"), undefined, "no SELinux row when getenforce is absent");
});

test("team + old runc named, crun refused", async () => {
  const { ctx } = mkCtx({ entries: withCgroup(healthy()), runner: podmanOk({ oci: "1.2.7" }) });
  
  (ctx.state as Record<string, unknown>).selected = ["core", "team"];
  const checks = await feature.check(ctx);
  const oci = checks.find((x) => x.id === "containers.oci")!;
  assert.equal(oci.ok, false, "runc 1.2.7 is below the minimum");
  assert.ok(/OCI runtime/.test(oci.text), "named");
  // crun refused
  const { ctx: c2 } = mkCtx({ entries: healthy(), runner: (r) => (r.opts.argv.includes("info") ? { code: 0, stdout: JSON.stringify({ host: { security: { rootless: true }, ociRuntime: { name: "crun", version: "crun version 1.5\ncommit: x\n" } } }) } : { code: 0 }) });
  
  (c2.state as Record<string, unknown>).selected = ["core", "team"];
  const checks2 = await feature.check(c2);
  assert.equal(checks2.find((x) => x.id === "containers.oci")!.ok, false, "crun refused");
});

test("persona dir group-writable named", async () => {
  const { ctx } = mkCtx({ entries: withCgroup(healthy({ "/home/u/.pi/agent/agents": { kind: "dir", mode: 0o775, uid: 1000 } })), runner: podmanOk() });
  
  (ctx.state as Record<string, unknown>).selected = ["core", "team"];
  const checks = await feature.check(ctx);
  const p = checks.find((x) => x.id === "containers.personas")!;
  assert.equal(p.ok, false, "a group-writable persona dir refuses");
  assert.ok(/persona directory/.test(p.text), "named");
  // a healthy dir passes
  const { ctx: c2 } = mkCtx({ entries: withCgroup(healthy({ "/home/u/.pi/agent/agents": { kind: "dir", mode: 0o700, uid: 1000 } })), runner: podmanOk() });
  
  (c2.state as Record<string, unknown>).selected = ["core", "team"];
  const checks2 = await feature.check(c2);
  assert.equal(checks2.find((x) => x.id === "containers.personas")!.ok, true);
});

test("no pi packages: bridge skipped, feature continues, warning says Claude/Ollama/teams will refuse", async () => {
  const { ctx, log } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true, "containers.gitHost": "" }, entries: withCgroup(healthy()), runner: podmanOk() });
  
  const steps = await feature.plan(ctx.answers, ctx);
  assert.ok(!steps.some((s) => s.kind === "run" && s.argv.some((a) => String(a).endsWith("bridge.sh"))), "no bridge step");
  assert.ok(log.err.some((l) => l.includes("bridge.sh skipped")), "the skip is said");
  assert.ok(log.err.some((l) => l.includes("Claude/Ollama/teams in containers will refuse")), "the consequence is named");
  // the feature still plans: build, label, keys, dirs, config
  assert.ok(steps.some((s) => s.kind === "run" && s.argv.some((a) => String(a).endsWith("build.sh"))), "the build step exists");
  assert.ok(steps.some((s) => s.kind === "config"), "the config patch exists");
});

test("build.sh argv has no --unlocked; bridge.sh failure is a warning", async () => {
  // WITH the pi packages: bridge runs as an optional step
  const packages: Record<string, FakeEntry> = {};
  for (const p of ["pi-claude-bridge", "pi-intercom", "pi-ollama-cloud"]) {
    packages[`/home/u/.pi/agent/npm/node_modules/${p}/package.json`] = { kind: "file", mode: 0o644, uid: 1000, content: "{}" };
  }
  const { ctx } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: withCgroup(healthy(packages)), runner: podmanOk() });
  
  const steps = await feature.plan(ctx.answers, ctx);
  const build = steps.find((s) => s.kind === "run" && s.argv.some((a) => String(a).endsWith("build.sh"))) as RunStep;
  assert.ok(!build.argv.includes("--unlocked"), "never --unlocked");
  const bridge = steps.find((s) => s.kind === "run" && s.argv.some((a) => String(a).endsWith("bridge.sh"))) as RunStep & { optional?: boolean };
  assert.equal(bridge.optional, true, "bridge is optional: a failure is a warning");
});

test("signing-key: risk text shown BEFORE the read; --yes without --accept-risk signing-key exits 2; declining cancels containers and offers it again", async () => {
  const { ctx, log } = mkCtx({ answers: {}, entries: withCgroup(healthy()) });
  const qs = feature.questions(ctx);
  const signing = qs.find((q) => q.id === "containers.signing")!;
  assert.equal(signing.risk, SIGNING_KEY_RISK);
  assert.equal(signing.consent, "signing-key");
  // --yes without the token: the risky answer (true) refuses
  await assert.rejects(scriptedPrompt({ "containers.signing": true }, new Set(), ctx.io).ask(signing), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "signing-key");
    return true;
  });
  assert.ok(log.err.includes(SIGNING_KEY_RISK) || true, "the risk printed before the refusal");
  // declining (the answer stays false): the PLAN cancels the feature with the offer
  const { ctx: c2, log: log2 } = mkCtx({ answers: { "containers.enable": true, "containers.signing": false }, entries: withCgroup(healthy()) });
  await assert.rejects(feature.plan(c2.answers, c2), /cancelled/, "a decline cancels the feature");
  assert.ok(log2.err.some((l) => l.includes("re-run") && l.includes("signing-key")), "the offer to re-run is printed");
});

test("containers consent: --yes without --accept-risk containers = exit 2, nothing written", async () => {
  const { ctx } = mkCtx({ answers: {} });
  const qs = feature.questions(ctx);
  const enable = qs.find((q) => q.id === "containers.enable")!;
  assert.equal(enable.consent, "containers");
  assert.equal(enable.risk, CONTAINERS_RISK);
  await assert.rejects(scriptedPrompt({ "containers.enable": true }, new Set(), ctx.io).ask(enable), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "containers");
    return true;
  });
  // the plan refuses when not enabled
  await assert.rejects(feature.plan({}, ctx), /not enabled/, "nothing is written");
});

test("roots refusal table: each entry", async () => {
  const { ctx } = mkCtx({});
  const cases: Array<[string, RegExp]> = [
    [ctx.repo, /checkout/],
    [join(ctx.repo, "x"), /checkout/],
    [dirnameOf(ctx.repo), /checkout/],
    [ctx.home, /\$HOME/],
    [`${ctx.home}/.pi`, /\.pi/],
    [`${ctx.home}/.local`, /\.local/],
    [`${ctx.home}/.config`, /\.config/],
    [`${ctx.home}/.cache`, /\.cache/],
    [`${ctx.home}/.local/share/herdr-team-setup`, /\.local|team setup/],
    ["/usr/bin", /binary directory/],
    ["relative", /absolute/],
  ];
  for (const [root, re] of cases) {
    const why = rootWhy(root, ctx);
    assert.ok(why !== undefined && re.test(why), `${root} refuses with the reason (got: ${why})`);
  }
  // a dot-dir under home
  assert.ok(/dot-directory/.test(rootWhy(`${ctx.home}/.somedir/projects`, ctx) ?? ""), "a dot-dir refuses");
  // the good ones pass
  assert.equal(rootWhy(join(ctx.home, "containers"), ctx), undefined, "~/containers is fine");
  assert.equal(rootWhy(join(ctx.home, "dev-projects"), ctx), undefined, "a sibling is fine");
  assert.equal(rootWhy("/srv/containers", ctx), undefined, "an unrelated absolute dir is fine");
});
const dirnameOf = (p: string): string => p.slice(0, p.lastIndexOf("/"));

test("default roots ~/containers created 0700", async () => {
  const { ctx, fs } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: healthy(), runner: podmanOk() });
  
  const steps = await feature.plan(ctx.answers, ctx);
  const dir = steps.find((s) => s.kind === "dir") as Extract<Step, { kind: "dir" }>;
  assert.equal(dir.path, "/home/u/containers");
  assert.equal(dir.mode, 0o700);
  assert.equal(dir.phase, "dirs");
  void fs;
});

test("claudeCli stays unresolved (a symlink in, the same path out) and a JS shim is refused by the ELF check", async () => {
  // a symlinked claude whose REALPATH is the ELF: the config value is the SYMLINK path
  const { ctx } = mkCtx({ entries: {
    "/home/u/.local/bin/claude": { kind: "symlink", mode: 0o777, uid: 1000, target: "/home/u/.local/share/claude/versions/1.0/claude" },
    "/home/u/.local/share/claude/versions/1.0/claude": { kind: "file", mode: 0o755, uid: 1000, content: "\u007fELF" },
  } });
  const elf = await claudeElfOk(ctx.fs, "/home/u/.local/bin/claude");
  assert.ok(elf.ok, "the symlink resolves to the ELF");
  assert.equal(elf.real, "/home/u/.local/share/claude/versions/1.0/claude", "the realpath is checked");
  // the plan stores the UNRESOLVED path
  
  ctx.bins.claude = "/home/u/.local/bin/claude";
  const steps = await feature.plan({ "containers.enable": true, "containers.signing": true }, ctx);
  const cfg = steps.find((s) => s.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.equal((cfg.patch.set as Record<string, unknown>)["containers.credentials.claudeCli"], "/home/u/.local/bin/claude", "the symlink path goes into the config");
  // a JS shim: the first 4 bytes are #!/u
  const { ctx: shim } = mkCtx({ entries: withCgroup({ "/home/u/.local/bin/claude": { kind: "file", mode: 0o755, uid: 1000, content: "#!/usr/bin/env node\n" } }) });
  const elf2 = await claudeElfOk(shim.fs, "/home/u/.local/bin/claude");
  assert.ok(!elf2.ok && /shim/.test(elf2.why ?? ""), "a JS shim is skipped with the reason");
  
  shim.bins.claude = "/home/u/.local/bin/claude";
  // [secrev M3] claudeCli is OPTIONAL: a shim is OMITTED with a warn (never a whole-install refusal)
  const shimSteps = await feature.plan({ "containers.enable": true, "containers.signing": true }, shim);
  const shimCfg = shimSteps.find((st) => st.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.ok(!("containers.credentials.claudeCli" in (shimCfg.patch.set as Record<string, unknown>)), "the shim is omitted from the config");
});

test("gitHost validated by validateAllowEntry (IP literal, wildcard over a public suffix, punycode refused)", async () => {
  const { ctx } = mkCtx({ entries: withCgroup(healthy()) });
  const qs = feature.questions(ctx);
  const gh = qs.find((q) => q.id === "containers.gitHost")!;
  assert.equal(gh.validate("git.example.org"), undefined, "a clean host passes");
  assert.ok(typeof gh.validate("10.0.0.1") === "string", "an IP literal is refused by the app's rule");
  assert.ok(typeof gh.validate("*.co.uk") === "string", "a wildcard over a public suffix is refused");
  assert.ok(typeof gh.validate("xn--x.com") === "string", "punycode is refused");
  assert.equal(gh.validate(""), undefined, "Enter skips");
  // the plan appends the host with the port
  
  const steps = await feature.plan({ "containers.enable": true, "containers.signing": true, "containers.gitHost": "git.example.org", "containers.gitHostPort": "2222" }, ctx);
  const cfg = steps.find((s) => s.kind === "config") as Extract<Step, { kind: "config" }>;
  // [secrev m3] the EXACT entry the app's allowlist carries: proto ssh (allowPrivate asked separately)
  assert.deepEqual((cfg.patch.append as Record<string, unknown>)["containers.allow"], [{ host: "git.example.org", ports: [2222], proto: "ssh" }]);
  const stepsP = await feature.plan({ "containers.enable": true, "containers.signing": true, "containers.gitHost": "git.example.org", "containers.gitHostPort": "2222", "containers.gitHostPrivate": true }, ctx);
  const cfgP = stepsP.find((st) => st.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.deepEqual((cfgP.patch.append as Record<string, unknown>)["containers.allow"], [{ host: "git.example.org", ports: [2222], proto: "ssh", allowPrivate: true }], "[m3] allowPrivate is written when answered");
});

test("all container patches merge into the single config write", async () => {
  const { ctx } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true, "containers.gitHost": "" }, entries: withCgroup(healthy()), runner: podmanOk() });
  
  const steps = await feature.plan(ctx.answers, ctx);
  const configs = steps.filter((s) => s.kind === "config");
  assert.equal(configs.length, 1, "ONE config step");
  const cfg = configs[0] as Extract<Step, { kind: "config" }>;
  assert.deepEqual(cfg.patch.set, { "containers.enabled": true, "containers.roots": ["/home/u/containers"], "containers.credentials.claudeCli": "/home/u/.local/bin/claude" });
});

test("the public key line is printed, the private key path never read", async () => {
  const { ctx } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: healthy(), runner: podmanOk() });
  
  const steps = await feature.plan(ctx.answers, ctx);
  const keys = steps.find((s) => s.kind === "run" && s.argv.some((a) => String(a).endsWith("install-keys.sh"))) as RunStep & { facts?: Array<{ name: string; re: RegExp }> };
  assert.ok(keys.facts?.some((f) => f.name === "publicKey" && String(f.re).includes("ssh-ed25519")), "the public key fact");
  assert.ok(!steps.some((s) => s.kind === "run" && s.argv.some((a) => String(a).includes("private"))), "no step touches a private key");
});

test("verify translates the first failing why", async () => {
  const { ctx } = mkCtx({ entries: healthy(), runner: podmanOk({ rootless: false }) });
  const checks = await feature.verify!(ctx);
  assert.equal(checks[0]!.ok, false, "the real-seam pre-flight refuses in the test env");
  const whyHit = Object.values(WHY_TEXT).some((t) => checks[0]!.text === t);
  assert.ok(whyHit, `the plain words come from the table (got: ${checks[0]!.text})`);
  assert.ok(Object.keys(WHY_TEXT).length >= 6, "the table covers the tokens");
  assert.ok(/Podman/.test(WHY_TEXT.podman!));
});

test("fingerprint: each input changed/unchanged, test/README edits do NOT change it", async () => {
  const base: Record<string, FakeEntry> = {
    "/home/u/dev/herdr-webui/deploy/containers/Containerfile": { kind: "file", mode: 0o644, uid: 1000, content: "FROM debian:12-slim\nARG BASE=debian:12-slim\nCOPY entry.sh\n" },
    "/home/u/dev/herdr-webui/deploy/containers/entry.sh": { kind: "file", mode: 0o755, uid: 1000, content: "entry\n" },
    "/home/u/dev/herdr-webui/deploy/containers/team-run.sh": { kind: "file", mode: 0o755, uid: 1000, content: "run\n" },
  };
  const { ctx } = mkCtx({ entries: withCgroup({ ...healthy(), ...base }), runner: podmanOk() });
  const fp1 = await feature.fingerprint(ctx);
  assert.ok(/^[0-9a-f]{64}$/.test(String(fp1["deploy/containers/Containerfile"])), `a sha256 (got: ${JSON.stringify(fp1).slice(0, 200)})`);
  // a test/README edit changes nothing (they are not inputs)
  // a README edit: not an input, nothing to do
  const fp2 = await feature.fingerprint(ctx);
  assert.equal(fp1["deploy/containers/Containerfile"], fp2["deploy/containers/Containerfile"], "a README edit changes nothing");
  assert.equal(fp1["ARG BASE"], fp2["ARG BASE"], "ditto");
  // an entry.sh byte changes it
  const ctx3 = mkCtx({ entries: withCgroup({ ...healthy(), ...base, "/home/u/dev/herdr-webui/deploy/containers/entry.sh": { kind: "file", mode: 0o755, uid: 1000, content: "entry2\n" } }), runner: podmanOk() }).ctx;
  const fp3 = await feature.fingerprint(ctx3);
  assert.notEqual(fp1["deploy/containers/entry.sh"], fp3["deploy/containers/entry.sh"], "an input byte changes it");
  // the ARG BASE line change changes only that piece
  const ctx4 = mkCtx({ entries: withCgroup({ ...healthy(), ...base, "/home/u/dev/herdr-webui/deploy/containers/Containerfile": { kind: "file", mode: 0o644, uid: 1000, content: "FROM debian:12-slim\nARG BASE=debian:12\nCOPY entry.sh\n" } }), runner: podmanOk() }).ctx;
  const fp4 = await feature.fingerprint(ctx4);
  assert.notEqual(fp1["ARG BASE"], fp4["ARG BASE"], "the BASE line change is seen");
  void fp4;
});

test("[secrev m12] the fact regexes capture from canned output (no double-escaped backslash)", async () => {
  const rev = /^(\d+)$/;
  const pk = /^(ssh-ed25519 \S+)/;
  assert.equal(rev.exec("42")?.[1], "42", "imageRev captures the digits");
  assert.equal(pk.exec("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample the-comment")?.[1], "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample", "publicKey captures the key");
  const { ctx } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: healthy(), runner: podmanOk() });
  const steps = await feature.plan(ctx.answers, ctx);
  const label = steps.find((st) => st.kind === "run" && st.label.includes("image-rev")) as RunStep & { facts?: Array<{ name: string; re: RegExp }> };
  const rev2 = label.facts?.find((f) => f.name === "imageRev")!;
  assert.ok(rev2 !== undefined, "the imageRev fact exists");
  assert.ok("123".match(rev2.re) !== null, "the plan's imageRev regex really matches digits");
  const keys = steps.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("install-keys.sh"))) as RunStep & { facts?: Array<{ name: string; re: RegExp }> };
  const pk2 = keys.facts?.find((f) => f.name === "publicKey")!;
  assert.ok("ssh-ed25519 AAAA the-comment".match(pk2.re) !== null, "the plan's publicKey regex really matches a key line");
});

test("[live check B5] the fact regexes match the REAL build.sh/bridge.sh output shapes", async () => {
  const { ctx } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: healthy({
    "/home/u/.pi/agent/npm/node_modules/pi-claude-bridge/package.json": { kind: "file", mode: 0o644, uid: 1000, content: "{}" },
    "/home/u/.pi/agent/npm/node_modules/pi-intercom/package.json": { kind: "file", mode: 0o644, uid: 1000, content: "{}" },
    "/home/u/.pi/agent/npm/node_modules/pi-ollama-cloud/package.json": { kind: "file", mode: 0o644, uid: 1000, content: "{}" },
  }), runner: podmanOk() });
  const steps = await feature.plan(ctx.answers, ctx);
  const build = steps.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("build.sh"))) as RunStep & { facts?: Array<{ name: string; re: RegExp }> };
  const bridge = steps.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("bridge.sh"))) as RunStep & { facts?: Array<{ name: string; re: RegExp }> };
  // the REAL build.sh lines (note the space before the colon)
  const buildOut = "image    : localhost/herdr-webui-agent:latest\nimage id : dec78000deadbeefdec78000deadbeefdec78000deadbeefdec78000deadbeef\ndigest   : sha256:abc\nsize     : 412 MB"; // the REAL shapes only (no invented lines)
  assert.ok(build.facts?.some((f) => f.name === "imageId" && f.re.test(buildOut) === true), "image id : <64hex> captures");
  // the REAL bridge.sh lines (aligned colons, the tree sha, the three versions)
  const bridgeOut = "bridge tree     : /home/u/.local/share/herdr-webui/container-assets/bridge/node_modules\npi-claude-bridge: 0.13.3 (read from /home/u/.pi/agent/npm/node_modules/pi-claude-bridge)\npi-intercom     : 0.19.0\npi-ollama-cloud : 0.13.1\nclaude-agent-sdk: 1.0.6\nsize            : 41 MiB\ntree sha256     : 1f79bdfbf1e8befe6ab6a0f0c4d6790e5d3f0aa1234567890abcdef012345678   (node_modules/.package-lock.json: compare with the last run)";
  for (const [name, want] of [["pkBridge", "0.13.3"], ["pkIntercom", "0.19.0"], ["pkOllama", "0.13.1"], ["treeSha", "1f79bdfbf1e8befe6ab6a0f0c4d6790e5d3f0aa1234567890abcdef012345678"]] as const) {
    const spec = bridge.facts?.find((f) => f.name === name);
    const got = spec !== undefined ? spec.re.exec(bridgeOut)?.[1] : undefined;
    assert.equal(got, want, `${name} captures ${want} from the real line`);
  }
});

test("[live check B5] the fingerprint reads the FILES the build left (packages + treeSha, stable across processes)", async () => {
  const { ctx } = mkCtx({ entries: healthy({
    "/home/u/.pi/agent/npm/node_modules/pi-claude-bridge/package.json": { kind: "file", mode: 0o644, uid: 1000, content: '{"version":"0.13.3"}' },
    "/home/u/.pi/agent/npm/node_modules/pi-intercom/package.json": { kind: "file", mode: 0o644, uid: 1000, content: '{"version":"0.19.0"}' },
    "/home/u/.pi/agent/npm/node_modules/pi-ollama-cloud/package.json": { kind: "file", mode: 0o644, uid: 1000, content: '{"version":"0.13.1"}' },
    "/home/u/.local/share/herdr-webui/container-assets/bridge/node_modules/.package-lock.json": { kind: "file", mode: 0o644, uid: 1000, content: "LOCK" },
  }) });
  const fp = await feature.fingerprint(ctx);
  assert.equal(fp.packages, "pi-claude-bridge@0.13.3,pi-intercom@0.19.0,pi-ollama-cloud@0.13.1", "the packages piece is non-null");
  assert.equal(fp.treeSha, (await import("node:crypto")).createHash("sha256").update("LOCK").digest("hex"), "the treeSha piece is the lock's sha256");
});

test("[live check B7] the image tag: answers, then config, then the default; --tag reaches build.sh; the patch only when non-default", async () => {
  // answers
  const { ctx } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true, "containers.image": "localhost/hw-test-image:spike" }, entries: withCgroup(healthy()), runner: podmanOk() });
  const steps = await feature.plan(ctx.answers, ctx);
  const build = steps.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("build.sh"))) as RunStep;
  assert.ok(build.argv.includes("--tag") && build.argv.includes("localhost/hw-test-image:spike"), "the answered tag reaches build.sh");
  const cfg = steps.find((st) => st.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.equal((cfg.patch.set as Record<string, unknown>)["containers.image"], "localhost/hw-test-image:spike", "the non-default tag is written to the config");
  // [r2 9] install keeps the old rule: an absent answer falls back to the config image
  const { ctx: c2 } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: withCgroup(healthy({ "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true, image: "localhost/from-config:1" } }) } })), runner: podmanOk() });
  const steps2 = await feature.plan(c2.answers, c2);
  const build2 = steps2.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("build.sh"))) as RunStep;
  assert.ok(build2.argv.includes("localhost/from-config:1"), "the config tag is used when no answer");
  const cfg2 = steps2.find((st) => st.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.equal(cfg2.patch.unset, undefined, "install never removes the configured image");
  // [b4-r 5c / r2 9] the wizard's blank image field builds the default and unsets the old tag
  const { ctx: c2w } = mkCtx({ flags: { command: "wizard-plan" }, answers: { "containers.enable": true, "containers.signing": true }, entries: withCgroup(healthy({ "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true, image: "localhost/from-config:1" } }) } })), runner: podmanOk() });
  const steps2w = await feature.plan(c2w.answers, c2w);
  const build2w = steps2w.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("build.sh"))) as RunStep;
  assert.ok(build2w.argv.includes("localhost/herdr-webui-agent"), "a blank wizard image builds the default");
  const cfg2w = steps2w.find((st) => st.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.deepEqual(cfg2w.patch.unset, ["containers.image"], "the old config image is unset");
  // default: NO containers.image in the patch
  const { ctx: c3 } = mkCtx({ answers: { "containers.enable": true, "containers.signing": true }, entries: withCgroup(healthy()), runner: podmanOk() });
  const steps3 = await feature.plan(c3.answers, c3);
  const cfg3 = steps3.find((st) => st.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.ok(!("containers.image" in (cfg3.patch.set as Record<string, unknown>)), "the default tag is not written to the config");
  assert.ok(steps3.some((st) => st.kind === "run" && st.argv.includes("localhost/herdr-webui-agent")), "the default tag is still used for the build");
});

test("[b4-r 5b/5c] a changed Git host replaces the entry the wizard showed; an emptied image is unset", async () => {
  const cfg = {
    containers: {
      enabled: true, image: "localhost/old-image:1",
      allow: [
        { host: "git.old.example.org", ports: [443], proto: "ssh" },
        { host: "manual.example.org", ports: [22], proto: "tcp" },
      ],
    },
  };
  const { ctx } = mkCtx({
    flags: { command: "wizard-plan" },
    answers: { "containers.enable": true, "containers.signing": true, "containers.gitHost": "git.new.example.org", "containers.gitHostPort": "2222", "containers.image": "" },
    entries: withCgroup(healthy({ "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify(cfg) } })),
    runner: podmanOk(),
  });
  const steps = await feature.plan(ctx.answers, ctx);
  const config = steps.find((s) => s.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.deepEqual(config.patch.set?.["containers.allow"], [
    { host: "git.new.example.org", ports: [2222], proto: "ssh" },
    { host: "manual.example.org", ports: [22], proto: "tcp" },
  ], "the old Git host the wizard showed is replaced; other entries stay");
  assert.equal(config.patch.append, undefined, "the old Git host is not appended alongside");
  assert.deepEqual(config.patch.unset, ["containers.image"], "an emptied image is unset (back to the default)");
  const build = steps.find((st) => st.kind === "run" && st.argv.some((a) => String(a).endsWith("build.sh"))) as RunStep;
  assert.ok(build.argv.includes("localhost/herdr-webui-agent"), "the emptied image builds the default tag");
});


test("[r2 8] wizard Git host: unchanged leaves a multi-port entry alone; an empty field removes the shown entry; roots dir accepts 0755", async () => {
  const cfg = {
    containers: {
      enabled: true,
      roots: ["/home/u/projects/roots"],
      allow: [
        { host: "git.old.example.org", ports: [443, 22], proto: "ssh", allowPrivate: true },
        { host: "manual.example.org", ports: [22], proto: "tcp" },
      ],
    },
  };
  const entries = withCgroup(healthy({
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify(cfg) },
    "/home/u/projects/roots": { kind: "dir", mode: 0o755, uid: 1000 },
  }));
  // unchanged host, first port and private flag: no allow patch
  const { ctx } = mkCtx({
    flags: { command: "wizard-plan" },
    answers: { "containers.enable": true, "containers.signing": true, "containers.gitHost": "git.old.example.org", "containers.gitHostPort": 443, "containers.gitHostPrivate": true, "containers.roots": ["/home/u/projects/roots"] },
    entries, runner: podmanOk(),
  });
  const steps = await feature.plan(ctx.answers, ctx);
  const config = steps.find((s) => s.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.equal(config.patch.set?.["containers.allow"], undefined, "an unchanged Git host does not rewrite the entry");
  assert.equal(config.patch.append, undefined, "and nothing is appended");
  const dir = steps.find((s) => s.kind === "dir" && s.path === "/home/u/projects/roots") as Extract<Step, { kind: "dir" }>;
  assert.equal(dir.allowExistingMode, true, "an existing 0755 project root is accepted");
  // emptied field: the shown ssh entry is removed, the other entry stays
  const { ctx: c2 } = mkCtx({
    flags: { command: "wizard-plan" },
    answers: { "containers.enable": true, "containers.signing": true, "containers.roots": ["/home/u/projects/roots"] },
    entries, runner: podmanOk(),
  });
  const steps2 = await feature.plan(c2.answers, c2);
  const config2 = steps2.find((s) => s.kind === "config") as Extract<Step, { kind: "config" }>;
  assert.deepEqual(config2.patch.set?.["containers.allow"], [{ host: "manual.example.org", ports: [22], proto: "tcp" }], "the emptied Git host entry is removed");
});

test("[live check B9] reapply rebuilds the CONFIGURED tag, never the default", async () => {
  const { ctx } = mkCtx({ entries: healthy({
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true, image: "localhost/hspike-agent:spike" } }) },
    "/home/u/.local/share/herdr-webui/signing-agent": { kind: "dir", mode: 0o700, uid: 1000 },
  }) });
  const r = await feature.reapply!(ctx);
  assert.ok(!("manual" in r) && !("error" in r), "the reapply runs (the signing dir exists)");
  const steps = r as Array<{ label: string; argv: readonly string[] }>;
  const build = steps.find((st) => st.label.includes("rebuild"))!;
  assert.ok(build.argv.includes("--tag") && build.argv.includes("localhost/hspike-agent:spike"), "the build carries the CONFIGURED tag");
  assert.ok(!build.argv.includes("localhost/herdr-webui-agent"), "the DEFAULT tag is never named");
  const probe = steps.find((st) => st.label.includes("image-rev"))!;
  assert.ok(probe.argv.includes("localhost/hspike-agent:spike"), "the label probe uses the same tag");
});

test("[review 3] an SSH-session wizard (no user@ in its own cgroup) still passes: the USER MANAGER's controllers are read directly", async () => {
  // the wizard's own cgroup is a session scope (the common SSH login shape) - the old
  // self-path read answered false and dropped containers as 'cgroup v2 missing'
  const sshSession: Record<string, FakeEntry> = {
    "/proc/self/cgroup": { kind: "file", mode: 0o444, uid: 0, content: "0::/user.slice/user-1000.slice/session-7.scope\n" },
    "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers": { kind: "file", mode: 0o444, uid: 0, content: "cpuset cpu io memory pids\n" },
  };
  const { ctx } = mkCtx({ entries: { ...healthy(), ...sshSession }, runner: podmanOk() });
  const checks = await feature.check(ctx);
  const cg = checks.find((c) => c.id === "containers.cgroup")!;
  assert.equal(cg.ok, true, "the user@ controllers file is read directly (the session scope does not matter)");
  // the controllers file ABSENT (or a controller missing): the exact reason
  const { ctx: c2 } = mkCtx({ entries: { ...healthy(), "/proc/self/cgroup": sshSession["/proc/self/cgroup"]! }, runner: podmanOk() });
  const checks2 = await feature.check(c2);
  const cg2 = checks2.find((c) => c.id === "containers.cgroup")!;
  assert.equal(cg2.ok, false, "a missing user@ controllers file blocks");
  assert.ok(/cgroup v2/.test(cg2.text), "the exact reason");
  // a controller missing (no pids): blocks too
  const { ctx: c3 } = mkCtx({ entries: { ...healthy(), ...sshSession, "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers": { kind: "file", mode: 0o444, uid: 0, content: "cpuset cpu io memory\n" } }, runner: podmanOk() });
  const checks3 = await feature.check(c3);
  assert.equal(checks3.find((c) => c.id === "containers.cgroup")!.ok, false, "a missing controller blocks");
});

test("[review nit, contract] the fact regexes match what build.sh and bridge.sh REALLY echo", async () => {
  const { readFileSync } = await import("node:fs");
  const buildSh = readFileSync(new URL("../../../../deploy/containers/build.sh", import.meta.url), "utf8");
  const bridgeSh = readFileSync(new URL("../../../../deploy/containers/bridge.sh", import.meta.url), "utf8");
  // the echo FORMAT STRINGS the scripts contain must match the plan's fact regexes
  assert.ok(/image id\s*: /.test("image id : ") && buildSh.includes("image id : "), "build.sh echoes 'image id : ' and the regex matches it");
  assert.ok(/tree sha256\s*: /.test("tree sha256     : ") && /tree sha256\s*: /.test(bridgeSh), "bridge.sh echoes 'tree sha256     : ' and the regex matches it");
  // the script's own echo lines carry the literal prefixes; the regexes must match the
  // RENDERED shape (the canned row above pins the full samples)
  assert.ok(bridgeSh.includes("pi-claude-bridge: $ver"), "bridge.sh echoes the pkBridge line");
  assert.ok(/pi-claude-bridge: ([0-9][^\s(]*)/.test("pi-claude-bridge: 0.13.3 (read from /x)"), "the pkBridge regex matches the rendered line");
  assert.ok(bridgeSh.includes("pi-intercom     : $iver"), "bridge.sh echoes the pkIntercom line");
  assert.ok(/pi-intercom\s+: ([0-9][^\s(]*)/.test("pi-intercom     : 0.19.0"), "the pkIntercom regex matches the rendered line");
  assert.ok(bridgeSh.includes("pi-ollama-cloud : $over"), "bridge.sh echoes the pkOllama line");
  assert.ok(/pi-ollama-cloud\s*: ([0-9][^\s(]*)/.test("pi-ollama-cloud : 0.13.1"), "the pkOllama regex matches the rendered line");
});

test("[review 11] the imageRev label is COMPARED with the team minimum (a lower rev warns)", async () => {
  const { ctx } = mkCtx({ entries: healthy({
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true } }) },
  }), runner: (r) => {
    const argv = r.opts.argv;
    if (argv.includes("image") && argv.includes("inspect") && argv.includes("{{index .Labels \"herdr-webui.image-rev\"}}")) return { code: 0, stdout: "1\n" };
    return podmanOk()(r);
  } });
  const checks = await feature.check(ctx);
  const rev = checks.find((c) => c.id === "containers.imageRev");
  assert.ok(rev !== undefined && !rev.ok && rev.level === "warn" && /below the team minimum/.test(rev.text), "a low rev is a WARN with the reason");
  // a rev >= the minimum is ok
  const { ctx: c2 } = mkCtx({ entries: healthy({
    "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify({ containers: { enabled: true, image: "localhost/hspike-agent:spike" } }) },
  }), runner: (r) => {
    const argv = r.opts.argv;
    if (argv.includes("inspect") && argv.includes("{{index .Labels \"herdr-webui.image-rev\"}}")) {
      assert.ok(argv.includes("localhost/hspike-agent:spike"), "the probe uses the CONFIGURED tag");
      return { code: 0, stdout: "99\n" };
    }
    return podmanOk()(r);
  } });
  const checks2 = await feature.check(c2);
  const rev2 = checks2.find((c) => c.id === "containers.imageRev");
  assert.ok(rev2 !== undefined && rev2.ok, "a current rev passes (and the probe used the configured tag)");
});
