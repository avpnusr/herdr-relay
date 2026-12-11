// The containers config validator ([lc35] T1): one strict nested `containers` object,
// every path absolute and normalised, the allowlist grammar (exact hosts, wildcards with
// >= 2 labels in the suffix, the user-hosting denylist, no IPs, no punycode), the O3
// defaults. The validator's ONLY disk access is the injected `exists` (for podmanBin,
// roots[i], piInstallDir - a missing one is NOT an error here: the pre-flight reports it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ALLOW, USER_HOSTING_ZONES, teamRamWarning, validateContainers, type AllowEntry, type ContainersConfig } from "./containersconfig.ts";
import { CONTAINER_WHY, type ContainerWhy, type ContainersStatus } from "../shared/containers.ts";
import { readFileSync } from "node:fs";
import { validateConfig } from "./config.ts";

const HOME = "/home/u";
const existsYes = (): boolean => true;

test("absent containers: undefined and the rest of the config is today's (GUARD)", () => {
  assert.equal(validateContainers(undefined, HOME), undefined);
  assert.equal(validateConfig({}, "/home/u").containers, undefined);
  // the existing defaults row keeps passing with the new key present-but-unset
  const cfg = validateConfig({ port: 9000 }, "/home/u");
  assert.equal(cfg.port, 9000);
  assert.equal(cfg.containers, undefined);
});

test("a minimal {enabled:false} object fills every default", () => {
  const c = validateContainers({ enabled: false }, HOME)!;
  assert.equal(c.enabled, false);
  assert.equal(c.podmanBin, "/usr/bin/podman");
  assert.equal(c.podmanHome, undefined);
  assert.equal(c.image, "localhost/herdr-webui-agent");
  assert.deepEqual(c.roots, []);
  assert.deepEqual(c.limits, { memory: "2g", cpus: 2, pids: 4096 });
  assert.equal(c.maxSessions, 2);
  assert.deepEqual(c.teamLimits, { memory: "8g", cpus: 4, pids: 4096 });
  assert.equal(c.maxTeamSessions, 1);
  assert.deepEqual(c.credentials, {
    piAgentFrom: `${HOME}/.pi/agent`,
    piInstallDir: `${HOME}/.pi/agent/install`,
    nodeDir: `${HOME}/.local/share/pi-node`,
    bridgeDir: `${HOME}/.local/share/herdr-webui/container-assets/bridge`,
    claudeTokenFile: `${HOME}/.config/herdr-webui/container-claude-token`,
    keyDir: `${HOME}/.config/herdr-webui/container-keys`,
  });
  assert.equal(c.credentials.claudeCli, undefined, "claudeCli stays unset when not configured");
  assert.equal(c.signingAgentDir, `${HOME}/.local/share/herdr-webui/signing-agent`);
  assert.deepEqual(c.allow, DEFAULT_ALLOW);
});

test("every refusal throws with the containers.<key> message", () => {
  const bad = (raw: unknown, re: RegExp, note: string): void => {
    assert.throws(() => validateContainers(raw, HOME), re, note);
  };
  bad("x", /config: containers must be an object/, "not an object");
  bad([1], /config: containers must be an object/, "an array");
  bad({ nope: 1 }, /config: containers\.nope/, "an unknown key");
  bad({ enabled: "true" }, /config: containers\.enabled/, "enabled not a boolean");
  bad({ enabled: true, podmanBin: "podman" }, /config: containers\.podmanBin/, "relative");
  bad({ enabled: true, podmanBin: "/usr/bin/../podman" }, /config: containers\.podmanBin/, "not normalised");
  bad({ enabled: true, podmanHome: "/home/u x" }, /config: containers\.podmanHome/, "a space");
  for (const image of ["Image", "with space", "a".repeat(129), ""]) bad({ enabled: true, image }, /config: containers\.image/, `image ${JSON.stringify(image)}`);
  for (const roots of [
    [HOME], // a root may not equal home
    ["rel/x"], // relative
    ["/a/../b"], // not normalised
    ["/has space"], // a space
    ["/has:colon"], // a colon
    Array.from({ length: 11 }, (_, i) => `/r${i}`), // 11 entries
    ["x"], // not a string
  ]) bad({ enabled: true, roots: roots as string[] }, /config: containers\.roots/, `roots ${JSON.stringify(roots).slice(0, 40)}`);
  for (const memory of ["2", "2gb", "2G", "g", "999999m", "0m", "32m", "99999g", "257g", 2]) bad({ enabled: true, limits: { memory } }, /config: containers\.limits\.memory/, `memory ${JSON.stringify(memory)}`);
  for (const cpus of [0.4, 65, 0, -1, "2", NaN]) bad({ enabled: true, limits: { cpus } }, /config: containers\.limits\.cpus/, `cpus ${String(cpus)}`);
  for (const pids of [63, 40000, 100.5, "4096", -1]) bad({ enabled: true, limits: { pids } }, /config: containers\.limits\.pids/, `pids ${String(pids)}`);
  bad({ enabled: true, limits: { extra: 1 } }, /config: containers\.limits\.extra/, "an unknown limits key");
  for (const maxSessions of [0, 17, 1.5, "2"]) bad({ enabled: true, maxSessions }, /config: containers\.maxSessions/, `maxSessions ${String(maxSessions)}`);
  // [lc40] T3: teamLimits (ONE shared limits validator) and maxTeamSessions
  bad({ enabled: true, teamLimits: { memory: "2" } }, /config: containers\.teamLimits\.memory/, "teamLimits memory grammar");
  bad({ enabled: true, teamLimits: { memory: "32m" } }, /config: containers\.teamLimits\.memory/, "teamLimits memory bounds");
  bad({ enabled: true, teamLimits: { cpus: 0.4 } }, /config: containers\.teamLimits\.cpus/, "teamLimits cpus");
  bad({ enabled: true, teamLimits: { pids: 63 } }, /config: containers\.teamLimits\.pids/, "teamLimits pids");
  bad({ enabled: true, teamLimits: { extra: 1 } }, /config: containers\.teamLimits\.extra/, "an unknown teamLimits key");
  bad({ enabled: true, teamLimits: "8g" }, /config: containers\.teamLimits/, "teamLimits not an object");
  bad({ enabled: true, teamLimits: [] }, /config: containers\.teamLimits/, "teamLimits an array");
  for (const maxTeamSessions of [17, -1, 1.5, "1", NaN]) bad({ enabled: true, maxTeamSessions }, /config: containers\.maxTeamSessions/, `maxTeamSessions ${String(maxTeamSessions)}`);
  for (const host of [
    "10.0.0.1", // an IPv4 literal
    "[::1]", // brackets
    "Example.COM", // uppercase
    "example.com.", // a trailing dot
    "xn--x.com", // punycode
    "*.com", // a one-label suffix
    "*.github.io", // a user-hosting zone
    "*.amazonaws.com", // a user-hosting zone
    "*.a.workers.dev", // a subdomain of a hosting zone
    "a b.com", // a space
    "*", // a bare star
    "example", // no dot
    "-example.com", // starts with a dash
    "example-.com", // ends a label with a dash
    "127.1", // a short IP form
    "0177.0.0.1", // an octal IP form
    "0x7f.1", // a hex IP form
    "1.2.3", // a numeric TLD
    "10.0.0.1.443", // digits as the TLD
    "*.co.uk", // a public suffix
    "*.com.au", // a public suffix
    "*.co.jp", // a public suffix
    "*.github.com", // a write-capable code host (wildcards only; EXACT entries stay allowed)
  ]) bad({ enabled: true, allow: [{ host }] }, /config: containers\.allow/, `host ${host}`);
  for (const ports of [[0], [70000], ["443"], [443, 443.5], 443, Array.from({ length: 17 }, (_, i) => i + 1)]) bad({ enabled: true, allow: [{ host: "example.com", ports: ports as number[] }] }, /config: containers\.allow/, `ports ${JSON.stringify(ports)}`);
  bad({ enabled: true, allow: [{ host: "*.example.com", allowPrivate: true }] }, /config: containers\.allow/, "allowPrivate on a wildcard");
  bad({ enabled: true, allow: [{ host: "example.com", allowPrivate: true }] }, /config: containers\.allow/, "allowPrivate without explicit ports");
  bad({ enabled: true, allow: [{ host: "example.com", proto: "http" }] }, /config: containers\.allow/, "a bad proto");
  bad({ enabled: true, allow: [{ host: "example.com", proto: "ssh" }] }, /config: containers\.allow/, "proto ssh needs explicit ports");
  bad({ enabled: true, allow: [{ host: "example.com", extra: 1 }] }, /config: containers\.allow/, "an unknown entry key");
  bad({ enabled: true, allow: Array.from({ length: 65 }, (_, i) => ({ host: `h${i}.example.com` })) }, /config: containers\.allow/, "65 entries");
  bad({ enabled: true, allow: "x" }, /config: containers\.allow/, "not an array");
  bad({ enabled: true, credentials: { claudeCli: "relative" } }, /config: containers\.credentials\.claudeCli/, "claudeCli relative");
  bad({ enabled: true, credentials: { bridgeDir: "relative" } }, /config: containers\.credentials\.bridgeDir/, "bridgeDir relative (the mountPath rule)");
  bad({ enabled: true, credentials: { keyDir: "/k/../x" } }, /config: containers\.credentials\.keyDir/, "keyDir not normalised");
  bad({ enabled: true, credentials: { nope: "/x" } }, /config: containers\.credentials\.nope/, "an unknown credentials key");
});

test("accepted: a wildcard with two labels, a replacing list, the Gitea placeholder, proto", () => {
  const c = validateContainers({ enabled: true, allow: [{ host: "*.example.com" }] }, HOME)!;
  assert.deepEqual(c.allow, [{ host: "*.example.com", ports: [443], allowPrivate: false, proto: "tls" }], "the list REPLACES the defaults");
  const gitea: AllowEntry = { host: "git.example.internal", ports: [2222], allowPrivate: true, proto: "ssh" };
  const c2 = validateContainers({ enabled: true, allow: [gitea] }, HOME)!;
  assert.deepEqual(c2.allow, [gitea], "the placeholder with allowPrivate on an exact host with explicit ports");
  // allowPrivate needs explicit ports: {host, allowPrivate:true} alone is refused (in the refusal table)
  // an EXACT entry inside a hosting zone stays allowed (the owner's explicit choice): the zone rule is for WILDCARDS only
  const zonesOk = validateContainers({ enabled: true, allow: [{ host: "github.com" }, { host: "api.github.com" }] }, HOME)!;
  assert.equal(zonesOk.allow.length, 2, "exact entries inside the zones stay allowed");
  // ports are deduped
  const deduped = validateContainers({ enabled: true, allow: [{ host: "example.com", ports: [443, 443, 8443] }] }, HOME)!;
  assert.deepEqual(deduped.allow[0]!.ports, [443, 8443], "deduped");
  // memory bounds: 64m and 256g are accepted
  const memOk = validateContainers({ enabled: true, limits: { memory: "64m" } }, HOME)!;
  assert.equal(memOk.limits.memory, "64m");
  const memOk2 = validateContainers({ enabled: true, limits: { memory: "256g" } }, HOME)!;
  assert.equal(memOk2.limits.memory, "256g");
  // [lc40] T3: teamLimits fills partial shapes, maxTeamSessions 0 and 16 are accepted
  const team = validateContainers({ enabled: true, teamLimits: { memory: "4g" }, maxTeamSessions: 16 }, HOME)!;
  assert.deepEqual(team.teamLimits, { memory: "4g", cpus: 4, pids: 4096 }, "the shared validator fills the defaults");
  assert.equal(team.maxTeamSessions, 16);
  const team0 = validateContainers({ enabled: true, maxTeamSessions: 0 }, HOME)!;
  assert.equal(team0.maxTeamSessions, 0, "0 = no team containers, a legal value");
  // a host of 253 chars with 63-char labels is fine; a 64-char label is refused
  const longOk = validateContainers({ enabled: true, allow: [{ host: "a".repeat(63) + "." + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(61) }] }, HOME);
  assert.ok(longOk, "253 chars of 63-char labels is fine");
  assert.throws(() => validateContainers({ enabled: true, allow: [{ host: "a".repeat(64) + ".example.com" }] }, HOME), /config: containers\.allow/, "a 64-char label");
  assert.throws(() => validateContainers({ enabled: true, allow: [{ host: "a".repeat(63) + "." + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(62) }] }, HOME), /config: containers\.allow/, "a 254-char host");
});

test("DEFAULT_ALLOW is the four O3 entries; the hosting zones and the why tokens are pinned", () => {
  assert.deepEqual(DEFAULT_ALLOW, [
    { host: "api.anthropic.com", ports: [443], allowPrivate: false, proto: "tls" },
    { host: "ollama.com", ports: [443], allowPrivate: false, proto: "tls" },
    { host: "github.com", ports: [443], allowPrivate: false, proto: "tls" },
    { host: "ssh.github.com", ports: [443], allowPrivate: false, proto: "ssh" },
  ]);
  assert.deepEqual(USER_HOSTING_ZONES, [
    "amazonaws.com", "cloudfront.net", "workers.dev", "pages.dev", "vercel.app", "github.io",
    "githubusercontent.com", "ngrok.io", "ngrok-free.app", "herokuapp.com", "netlify.app",
    "azurewebsites.net", "web.app", "firebaseapp.com",
    "googleapis.com", "appspot.com", "cloudfunctions.net", "run.app", "blob.core.windows.net",
    "windows.net", "azureedge.net", "r2.dev", "fly.dev", "onrender.com", "deno.dev",
    "glitch.me", "replit.dev", "trycloudflare.com", "loca.lt", "ngrok.app",
    "digitaloceanspaces.com", "gitlab.io", "surge.sh", "supabase.co",
    "github.com", "gitlab.com", "npmjs.org", "npmjs.com",
  ]);
  assert.deepEqual(CONTAINER_WHY, [
    "off", "podman", "rootless", "image", "cgroup", "uidmap", "root", "git", "cap", "mode",
    "net", "busy", "attach", "name",
  ], "[lc40] T6] the fixed-token pin: the two team tokens are RETIRED; 'git' is the tamper refusal, 'name' the BUG #6 reach-path bound");
  const status: ContainersStatus = { enabled: true, ok: true, containerSessions: [] };
  assert.equal(status.ok, true);
  const why: ContainerWhy = "net";
  assert.equal(CONTAINER_WHY.includes(why), true);
});

test("[T3-fix] the validator touches NO disk: no exists seam; defaults checked only when enabled", () => {
  // a home with a space: {enabled:false} must not become a config error (the derived
  // defaults are only charset-checked when the feature is on)
  const off = validateContainers({ enabled: false }, "/home/has space",)!;
  assert.equal(off.enabled, false, "disabled with an odd home: ok");
  assert.equal(off.credentials.piInstallDir, "/home/has space/.pi/agent/install", "the defaults are still derived");
  assert.throws(() => validateContainers({ enabled: true }, "/home/has space"), /config: containers\.credentials/, "enabled checks the derived paths");
  assert.throws(() => validateContainers({ enabled: false, credentials: { keyDir: "/home/has space/k" } }, HOME), /config: containers\.credentials\.keyDir/, "an EXPLICIT odd path fails even when disabled");
  // the numeric-label rule catches the exotic IP forms
  for (const host of ["1.123456", "x.0x7fffffff", "9999999999999999999999"]) {
    assert.throws(() => validateContainers({ enabled: true, allow: [{ host }] }, HOME), /config: containers\.allow/, `host ${host}`);
  }
  // MOUNT_PATH_RE now includes the no-.. lookahead (the shared constant): a .. in a path fails
  assert.throws(() => validateContainers({ enabled: true, podmanBin: "/usr/bin/pod..man" }, HOME), /config: containers\.podmanBin/, "the shared charset refuses ..");
});

test("validateConfig integrates the key: accepted and refused, unknown nested keys throw", () => {
  const cfg = validateConfig({ containers: { enabled: true, roots: ["/home/u/dev"] } }, HOME, existsYes);
  assert.ok(cfg.containers);
  assert.equal(cfg.containers!.enabled, true);
  assert.deepEqual(cfg.containers!.roots, ["/home/u/dev"]);
  assert.throws(() => validateConfig({ containers: { nope: 1 } }, HOME, existsYes), /config: containers\.nope/, "the message keeps the config: prefix");
  assert.throws(() => validateConfig({ containers: [] }, HOME, existsYes), /config: containers must be an object/);
});

test("no committed default or fixture mentions the real host or the wg network (source pin)", () => {
  for (const f of ["./containersconfig.ts", "../shared/containers.ts"]) {
    const text = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.ok(!new RegExp(["kh", "mls"].join(""), "i").test(text), `${f}: never the real host`); // [secrev final] the pattern built from parts: no literal fragment in a committed file
    assert.ok(!text.includes("git.example.internal"), `${f}: the placeholder lives in docs, not code`);
  }
});

test("type-level sanity: the config interface compiles with every field", () => {
  const c: ContainersConfig = {
    enabled: true, podmanBin: "/usr/bin/podman", image: "localhost/herdr-webui-agent", roots: ["/r"],
    limits: { memory: "2g", cpus: 2, pids: 4096 }, maxSessions: 2,
    teamLimits: { memory: "8g", cpus: 4, pids: 4096 }, maxTeamSessions: 1,
    credentials: { piAgentFrom: "/h/.pi/agent", piInstallDir: "/h/.pi/agent/install", nodeDir: "/h/n", bridgeDir: "/h/b", claudeTokenFile: "/h/t", keyDir: "/h/k" },
    signingAgentDir: "/h/s", allow: [...DEFAULT_ALLOW],
  };
  assert.equal(c.enabled, true);
});

test("[lc40] T6-FIX 3: teamRamWarning - min(maxSessions, maxTeamSessions) x teamLimits.memory + the rest x limits.memory against the host RAM", () => {
  // the DEFAULT config (maxSessions 2, maxTeamSessions 1, teamLimits 8g, limits 2g):
  // t = 1 -> 8g + 1 x 2g = 10 GiB: fits a 15 GiB host (the old naive 2 x 8g = 16 GiB warned)
  const c = validateContainers({ enabled: true, maxSessions: 2 }, HOME)!;
  assert.equal(teamRamWarning(c, 15 * 1024 ** 3), undefined, "10 GiB on a 15 GiB host: silent");
  assert.ok(teamRamWarning(c, 9 * 1024 ** 3) !== undefined, "10 GiB on a 9 GiB host: warns");
  assert.equal(teamRamWarning(c, 10 * 1024 ** 3), undefined, "exactly 10 GiB fits");
  assert.ok(teamRamWarning(c, 10 * 1024 ** 3 - 1) !== undefined, "one byte under warns");
  // maxTeamSessions 0: no team containers -> the warning is ONLY about the solo limits
  const none = validateContainers({ enabled: true, maxSessions: 2, maxTeamSessions: 0 }, HOME)!;
  assert.equal(teamRamWarning(none, 5 * 1024 ** 3), undefined, "t=0: 2 x 2g = 4 GiB on a 5 GiB host: silent even though the team limit is 8g");
  const noneBig = validateContainers({ enabled: true, maxSessions: 16, maxTeamSessions: 0, limits: { memory: "8g" } }, HOME)!;
  assert.ok(teamRamWarning(noneBig, 100 * 1024 ** 3) !== undefined, "16 x 8g solo still warns");
  // maxTeamSessions > maxSessions: the smaller binds (t = maxSessions)
  const both = validateContainers({ enabled: true, maxSessions: 2, maxTeamSessions: 5 }, HOME)!;
  assert.equal(teamRamWarning(both, 16 * 1024 ** 3), undefined, "t = 2: 16 GiB exactly fits");
  assert.ok(teamRamWarning(both, 15 * 1024 ** 3) !== undefined, "under 16 GiB warns");
  assert.equal(teamRamWarning(both, 64 * 1024 ** 3), undefined, "16 GiB on a 64 GiB host: silent");
});
