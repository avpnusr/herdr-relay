import { tmpDir } from "./testtmp.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { accessLists, configWarnings, defaultSessionPath, loadConfig, resolvePushSubject, validateConfig } from "./config.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const bad = (raw: unknown, re: RegExp) => assert.throws(() => validateConfig(raw, "/home/u"), re, JSON.stringify(raw));

const pathDefault = () => (process.env.PATH ?? "").split(":").filter(Boolean).join(":");
const pick = (c: ReturnType<typeof validateConfig>) => ({
  sessionNamePrefix: c.sessionNamePrefix, sessionPath: c.sessionPath,
  systemdRunBin: c.systemdRunBin, systemctlBin: c.systemctlBin,
});

test("config: defaults", () => {
  assert.deepEqual(validateConfig({}, "/home/u"), {
    port: 8787, host: "127.0.0.1", allowExternalBind: false, allowedOrigins: [], allowedHosts: [],
    herdrBin: "/home/u/.local/bin/herdr", cookieSecure: true,
    sessionNamePrefix: "", alertIgnoreSessions: ["webui-test-"], hideSessions: ["webui-test-"], sessionPath: pathDefault(),
    systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
    ollamaKeyFile: undefined, claudeUsageFile: "/home/u/.cache/herdr-webui/claude-usage.json",
    claudeCredentialsFile: undefined,
    radiusKeyFile: undefined,
    openaiAuthFile: undefined,
    pushSubject: undefined,
    teamSetupDir: undefined, teamAgentCap: 30,
  });
});

test("config: every field", () => {
  const raw = { port: 9000, host: "::1", allowedOrigins: ["https://hw.example.org"], allowedHosts: ["hw.example.org", "[::1]:9000"], herdrBin: "/opt/herdr", cookieSecure: false, allowExternalBind: false,
    sessionNamePrefix: "webui-test-", alertIgnoreSessions: ["demo-"], hideSessions: ["webui-test-"], sessionPath: "/usr/bin:/bin", systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
    ollamaKeyFile: "/home/u/ollama.key", claudeUsageFile: "/home/u/claude.json", claudeCredentialsFile: "/home/u/.claude/.credentials.json", radiusKeyFile: "/home/u/radius.key", openaiAuthFile: "/home/u/.pi/agent/auth.json", pushSubject: "mailto:me@example.org", teamSetupDir: "/opt/team", teamAgentCap: 12 };
  assert.deepEqual(validateConfig(raw, "/home/u"), raw);
});

test("config: rejects unknown keys", () => {
  bad(undefined, /object/);
  bad(null, /object/);
  bad([], /object/);
  bad("port", /object/);
  bad({ extra: 1 }, /unknown.*extra/i);
  bad(JSON.parse('{"port":80,"__proto__":{"x":1}}'), /unknown.*__proto__/i);
  bad({ roots: ["/a"] }, /unknown.*roots/i); // the pi-command-center keys are gone
  bad({ piBin: "/opt/pi" }, /unknown.*piBin/i);
  bad({ claudeCredentialFile: "/home/u/.claude/.credentials.json" }, /unknown.*claudeCredentialFile/i);
  bad({ secretNames: ["A"] }, /unknown.*secretNames/i);
  bad({ maxSessions: 3 }, /unknown.*maxSessions/i);
});

test("config: wrong shapes and bad values are rejected", () => {
  for (const port of ["80", 0, 65536, 1.5, -1, null, NaN]) bad({ port }, /port/);
  bad({ host: "" }, /host/);
  bad({ host: 5 }, /host/);
  bad({ allowedOrigins: "https://x" }, /allowedOrigins/);
  for (const o of ["hw.example.org", "https://hw.example.org/", "https://hw.example.org/path", "ftp://x", "https://", "javascript:alert(1)", "https://u:p@x", "*", 5]) bad({ allowedOrigins: [o] }, /allowedOrigins/);
  for (const h of ["", "a/b", "a b", "https://x", "x:99999", "x:", 5]) bad({ allowedHosts: [h] }, /allowedHosts/);
  bad({ cookieSecure: "no" }, /cookieSecure/);
  bad({ allowExternalBind: "yes" }, /allowExternalBind/);
});

test("config: herdrBin must be absolute", () => {
  bad({ herdrBin: "herdr" }, /herdrBin/);
  bad({ herdrBin: "./bin/herdr" }, /herdrBin/);
  bad({ herdrBin: "" }, /herdrBin/);
  bad({ herdrBin: 5 }, /herdrBin/);
  assert.equal(validateConfig({ herdrBin: "/usr/bin/herdr" }, "/home/u").herdrBin, "/usr/bin/herdr");
});

test("config: herdrBin defaults to ~/.local/bin/herdr", () => {
  assert.equal(validateConfig({}, "/home/u").herdrBin, "/home/u/.local/bin/herdr");
  assert.equal(validateConfig({ herdrBin: "/usr/bin/herdr" }, "/home/u").herdrBin, "/usr/bin/herdr");
});

test("pushSubject: https or mailto, at most 256 chars; resolvePushSubject picks explicit, then the first https origin", () => {
  assert.equal(validateConfig({ pushSubject: "mailto:a@b.example" }, "/home/u").pushSubject, "mailto:a@b.example");
  assert.equal(validateConfig({ pushSubject: "https://hw.example" }, "/home/u").pushSubject, "https://hw.example");
  assert.equal(validateConfig({ pushSubject: "https://hw.example:8443/sub" }, "/home/u").pushSubject, "https://hw.example:8443/sub");
  for (const v of ["http://x", "mailto:", "mailto:a@b", "mailto:a b@c.d", "https://u:p@x", "https://", "a@b.example", 42, null]) bad({ pushSubject: v }, /pushSubject/);
  bad({ pushSubject: "https://" + "a".repeat(250) }, /pushSubject/); // 257 chars

  assert.equal(resolvePushSubject({ pushSubject: "mailto:a@b.example", allowedOrigins: ["https://hw.example"] }), "mailto:a@b.example");
  assert.equal(resolvePushSubject({ allowedOrigins: ["http://dev:5173", "https://hw.example", "https://other.example"] }), "https://hw.example");
  assert.equal(resolvePushSubject({ allowedOrigins: ["http://only.http"] }), undefined);
  assert.equal(resolvePushSubject({ allowedOrigins: [] }), undefined);
});

test("config: a non-loopback bind host needs allowExternalBind: true", () => {
  for (const host of ["0.0.0.0", "::", "192.168.1.5", "example.org", "10.0.0.1", "127.0.0.1.evil.org", "::ffff:10.0.0.1"]) {
    bad({ host }, /allowExternalBind/);
    assert.equal(validateConfig({ host, allowExternalBind: true }, "/h").host, host);
  }
  for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "::1"]) assert.equal(validateConfig({ host }, "/h").host, host);
});

test("accessLists: loopback defaults plus configured hosts/origins, hosts derived from origins", () => {
  const plain = accessLists(validateConfig({ port: 8787 }, "/h"));
  assert.deepEqual(plain.allowedHosts, ["127.0.0.1:8787", "localhost:8787", "[::1]:8787"]);
  assert.deepEqual(plain.allowedOrigins, ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"]);
  const proxied = accessLists(validateConfig({ allowedOrigins: ["https://hw.example.org", "https://other.example.org:8443"], allowedHosts: ["extra.example.org"] }, "/h"));
  assert.deepEqual(proxied.allowedOrigins, ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787", "https://hw.example.org", "https://other.example.org:8443"]);
  assert.deepEqual(proxied.allowedHosts, ["127.0.0.1:8787", "localhost:8787", "[::1]:8787", "extra.example.org", "hw.example.org", "other.example.org:8443"]);
});

test("accessLists: the configured bind address is a host and an origin too (IPv6 bracketed, wildcards never)", () => {
  const lan = accessLists(validateConfig({ host: "192.168.1.5", allowExternalBind: true, port: 9000 }, "/h"));
  assert.ok(lan.allowedHosts.includes("192.168.1.5:9000") && lan.allowedOrigins.includes("http://192.168.1.5:9000"));
  const v6 = accessLists(validateConfig({ host: "fd00::5", allowExternalBind: true }, "/h"));
  assert.ok(v6.allowedHosts.includes("[fd00::5]:8787") && v6.allowedOrigins.includes("http://[fd00::5]:8787"));
  const any = accessLists(validateConfig({ host: "0.0.0.0", allowExternalBind: true }, "/h"));
  assert.ok(!any.allowedHosts.some((h) => h.startsWith("0.0.0.0")) && !any.allowedOrigins.some((o) => o.includes("0.0.0.0")));
});

test("configWarnings: warns when cookieSecure is false behind a remote origin or an external bind", () => {
  const w = (raw: object) => configWarnings(validateConfig(raw, "/h"));
  assert.deepEqual(w({}), []);
  assert.deepEqual(w({ cookieSecure: false }), []); // plain loopback development
  assert.deepEqual(w({ cookieSecure: false, allowedOrigins: ["http://localhost:5173", "http://[::1]:8787"] }), []);
  assert.deepEqual(w({ allowExternalBind: true, host: "10.0.0.2" }), []);
  assert.match(w({ cookieSecure: false, allowExternalBind: true, host: "10.0.0.2" })[0], /listens on 10\.0\.0\.2.*without TLS/);
  assert.match(w({ cookieSecure: false, allowedOrigins: ["http://hw.example.org"] })[0], /http:\/\/hw\.example\.org/);
  assert.equal(w({ cookieSecure: false, allowExternalBind: true, host: "10.0.0.2", allowedOrigins: ["http://hw.example.org"] }).length, 2);
});

test("config: the LAN setup behind a Caddy proxy on another machine", () => {
  // host = the LAN address of the app machine, the origin = the proxy's hostname the browser uses
  const cfg = validateConfig({ host: "192.168.1.10", allowExternalBind: true, allowedOrigins: ["https://hw.example.lan"], herdrBin: "/usr/bin/herdr", port: 8787, cookieSecure: true }, "/h");
  assert.equal(cfg.host, "192.168.1.10");
  const lists = accessLists(cfg);
  assert.ok(lists.allowedHosts.includes("192.168.1.10:8787"), "the app's own LAN address");
  assert.ok(lists.allowedHosts.includes("hw.example.lan"), "the proxy hostname, derived from the origin");
  assert.ok(lists.allowedOrigins.includes("https://hw.example.lan"));
  assert.deepEqual(configWarnings(cfg), []); // cookieSecure true and an https origin: nothing to warn about
  // the same setup without allowExternalBind is refused
  bad({ host: "192.168.1.10", allowedOrigins: ["https://hw.example.lan"] }, /allowExternalBind/);
});

test("loadConfig: reads a file; missing or invalid files give a clear error without echoing content", () => {
  const dir = tmpDir("hw-config-");
  dirs.push(dir);
  const file = join(dir, "config.json");
  assert.throws(() => loadConfig(file, "/h"), /config file .*config\.json/);
  writeFileSync(file, '{"port": 9001}');
  assert.equal(loadConfig(file, "/h").port, 9001);
  writeFileSync(file, "{ not json SECRET-IN-FILE");
  assert.throws(() => loadConfig(file, "/h"), (e: Error) => /not valid JSON/.test(e.message) && !e.message.includes("SECRET-IN-FILE"));
  writeFileSync(file, '{"port": 9001, "bogus": 1}');
  assert.throws(() => loadConfig(file, "/h"), /bogus/);
});

// --- lifecycle config keys (session lifecycle spec) -------------------------------------------

test("accepts and defaults the four new keys", () => {
  const full = {
    sessionNamePrefix: "webui-test-", sessionPath: "/usr/local/bin:/usr/bin",
    systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl",
  };
  assert.deepEqual(pick(validateConfig(full, "/home/u", () => false)), full);
  const d = validateConfig({}, "/home/u", () => false);
  assert.equal(d.sessionNamePrefix, "");
  assert.equal(d.sessionPath, pathDefault());
  assert.equal(d.systemdRunBin, "/usr/bin/systemd-run");
  assert.equal(d.systemctlBin, "/usr/bin/systemctl");
});

test("sessionNamePrefix rejects slashes, spaces and over 41 chars", () => {
  for (const p of ["a/b", "a b", "-x", "a".repeat(42), 5]) bad({ sessionNamePrefix: p }, /sessionNamePrefix/);
  assert.equal(validateConfig({ sessionNamePrefix: "webui-test-" }, "/home/u").sessionNamePrefix, "webui-test-");
  assert.equal(validateConfig({ sessionNamePrefix: "a".repeat(41) }, "/home/u", () => false).sessionNamePrefix, "a".repeat(41));
});

test("systemdRunBin and systemctlBin must be absolute", () => {
  for (const k of ["systemdRunBin", "systemctlBin"]) {
    for (const v of ["systemd-run", "./bin/x", "", 5]) bad({ [k]: v }, new RegExp(k));
  }
  const c = validateConfig({ systemdRunBin: "/usr/bin/systemd-run", systemctlBin: "/usr/bin/systemctl" }, "/home/u");
  assert.equal(c.systemdRunBin, "/usr/bin/systemd-run");
  assert.equal(c.systemctlBin, "/usr/bin/systemctl");
});

test("sessionPath must be absolute dirs joined by colons and at most 2048 chars", () => {
  for (const v of ["relative/bin", "/usr/bin:relative", "/usr/bin::/bin", "/usr/bin:", "", "/" + "a".repeat(2048), 5]) {
    bad({ sessionPath: v }, /sessionPath/);
  }
  assert.equal(validateConfig({ sessionPath: "/usr/local/bin:/usr/bin:/home/u/.local/bin" }, "/home/u").sessionPath,
    "/usr/local/bin:/usr/bin:/home/u/.local/bin");
  const long = "/" + "a".repeat(2040); // 2041 chars: under the cap, still one absolute dir
  assert.equal(validateConfig({ sessionPath: long }, "/home/u").sessionPath, long);
});

test("default sessionPath is the app PATH plus ~/.linuxbrew/bin only when that directory exists", () => {
  const brew = "/home/u/.linuxbrew/bin";
  assert.equal(validateConfig({}, "/home/u", () => false).sessionPath, pathDefault());
  assert.equal(validateConfig({}, "/home/u", (p) => p === brew).sessionPath, `${pathDefault()}:${brew}`);
  assert.equal(validateConfig({}, "/home/u", () => true).sessionPath, `${pathDefault()}:${brew}`);
});

test("unknown keys are still errors", () => {
  for (const k of ["sessionPrefix", "path", "systemdBin", "systemdRun", "sessionpath"]) {
    bad({ [k]: "x" }, new RegExp(`unknown.*${k}`, "i"));
  }
});

test("default sessionPath drops non-absolute PATH entries and caps at 2048", () => {
  const old = process.env.PATH;
  try {
    process.env.PATH = "/usr/bin:relative/bin:/bin";
    assert.equal(defaultSessionPath("/home/u", () => false), "/usr/bin:/bin", "relative entries never reach a session's PATH");
    process.env.PATH = "/usr/bin:/" + "a".repeat(1000) + ":/bin:/" + "b".repeat(1500);
    const got = defaultSessionPath("/home/u", () => false);
    assert.ok(got.length <= 2048, `an odd PATH cannot fail startup (${got.length} chars)`);
    assert.ok(got.startsWith("/usr/bin"), "the least important entries are dropped from the end");
  } finally {
    process.env.PATH = old;
  }
});

test("the default sessionPath contains ~/.linuxbrew/bin when that directory exists", () => {
  const brew = join(homedir(), ".linuxbrew", "bin");
  if (!existsSync(brew)) return; // no linuxbrew on this machine: nothing to pin
  assert.ok(defaultSessionPath(homedir()).split(":").includes(brew),
    "a web-started pane with a bare shell must find the tools of an agent launcher that lives in linuxbrew");
});

// --- usage meters (SPIKE) ----------------------------------------------------------------------

test("config: usage keys - ollamaKeyFile unset by default, claudeUsageFile defaults into the cache", () => {
  const cfg = validateConfig({}, "/home/u");
  assert.equal(cfg.ollamaKeyFile, undefined);
  assert.equal(cfg.claudeUsageFile, "/home/u/.cache/herdr-webui/claude-usage.json");
  const set = validateConfig({ ollamaKeyFile: "/home/u/.config/herdr-webui/ollama.key", claudeUsageFile: "/tmp/u.json" }, "/home/u");
  assert.equal(set.ollamaKeyFile, "/home/u/.config/herdr-webui/ollama.key");
  assert.equal(set.claudeUsageFile, "/tmp/u.json");
});

test("config: claudeCredentialsFile and radiusKeyFile are optional, absolute only", () => {
  const set = validateConfig({ claudeCredentialsFile: "/home/u/.claude/.credentials.json" }, "/home/u");
  assert.equal(set.claudeCredentialsFile, "/home/u/.claude/.credentials.json", "set: returned verbatim");
  assert.equal(validateConfig({}, "/home/u").claudeCredentialsFile, undefined, "unset: undefined, the poll is off");
  bad({ claudeCredentialsFile: "rel/c.json" }, /claudeCredentialsFile must be an absolute path/);
  bad({ claudeCredentialsFile: 5 }, /claudeCredentialsFile must be an absolute path/);
  bad({ claudeCredentialsFile: null }, /claudeCredentialsFile must be an absolute path/);
  bad({ claudeCredentialsFile: "" }, /claudeCredentialsFile must be an absolute path/);
  // [lc42] the radius key file: the key ONLY, never auth.json
  assert.equal(validateConfig({ radiusKeyFile: "/home/u/.config/herdr-webui/radius.key" }, "/home/u").radiusKeyFile, "/home/u/.config/herdr-webui/radius.key");
  assert.equal(validateConfig({}, "/home/u").radiusKeyFile, undefined, "unset: the radius poll is off");
  bad({ radiusKeyFile: "relative/r.key" }, /radiusKeyFile must be an absolute path/);
  bad({ radiusKeyFile: 5 }, /radiusKeyFile must be an absolute path/);
  bad({ radiusKeyFile: null }, /radiusKeyFile must be an absolute path/);
  bad({ radiusKeyFile: "" }, /radiusKeyFile must be an absolute path/);
});

test("config: usage keys must be absolute strings", () => {
  assert.throws(() => validateConfig({ ollamaKeyFile: "relative/key" }, "/home/u"), /ollamaKeyFile must be an absolute path/);
  assert.throws(() => validateConfig({ ollamaKeyFile: 5 }, "/home/u"), /ollamaKeyFile must be an absolute path/);
  assert.throws(() => validateConfig({ claudeUsageFile: "u.json" }, "/home/u"), /claudeUsageFile must be an absolute path/);
  assert.throws(() => validateConfig({ claudeUsageFile: true }, "/home/u"), /claudeUsageFile must be an absolute path/);
});

test("config: openaiAuthFile is optional, absolute only; openaiUrl is not a key", () => {
  assert.equal(validateConfig({ openaiAuthFile: "/home/u/.pi/agent/auth.json" }, "/home/u").openaiAuthFile, "/home/u/.pi/agent/auth.json", "set: returned verbatim");
  assert.equal(validateConfig({}, "/home/u").openaiAuthFile, undefined, "unset: the OpenAI poll is off");
  bad({ openaiAuthFile: "rel/auth.json" }, /openaiAuthFile must be an absolute path/);
  bad({ openaiAuthFile: 5 }, /openaiAuthFile must be an absolute path/);
  bad({ openaiAuthFile: null }, /openaiAuthFile must be an absolute path/);
  bad({ openaiAuthFile: "" }, /openaiAuthFile must be an absolute path/);
  bad({ openaiUrl: "https://example.invalid/usage" }, /unknown.*openaiUrl/i);
});

test("[lc68 F1] openaiAuthFile must not equal ollamaKeyFile, radiusKeyFile or claudeCredentialsFile", () => {
  const auth = "/home/u/.pi/agent/auth.json";
  for (const key of ["ollamaKeyFile", "radiusKeyFile", "claudeCredentialsFile"] as const) {
    for (const raw of [{ openaiAuthFile: auth, [key]: auth }, { [key]: auth, openaiAuthFile: auth }]) {
      bad(raw, /openaiAuthFile names the OpenAI auth file/);
    }
    const ok = validateConfig({ openaiAuthFile: auth, [key]: "/home/u/other/file" }, "/home/u");
    assert.equal(ok.openaiAuthFile, auth, `${key}: a different path still passes`);
  }
  assert.equal(validateConfig({ openaiAuthFile: auth }, "/home/u").openaiAuthFile, auth, "no other key set: passes");
});

test("[lc68 F4] openaiAuthFile must be a normalised absolute path", () => {
  assert.equal(validateConfig({ openaiAuthFile: "/home/u/.pi/agent/auth.json" }, "/home/u").openaiAuthFile, "/home/u/.pi/agent/auth.json");
  for (const p of ["/a/../b/auth.json", "/a/./auth.json", "/a//auth.json", "/a/auth.json/"]) {
    assert.throws(() => validateConfig({ openaiAuthFile: p }, "/home/u"), /openaiAuthFile must be a normalised path/, p);
  }
});

// --- team start config (start team spec, B3) ------------------------------------------------------

test("teamSetupDir: absolute and normalised, or absent; teamAgentCap 0..200 (default 30)", () => {
  assert.equal(validateConfig({}, "/home/u").teamSetupDir, undefined, "absent: the feature is off");
  assert.equal(validateConfig({ teamSetupDir: "/opt/team" }, "/home/u").teamSetupDir, "/opt/team");
  assert.throws(() => validateConfig({ teamSetupDir: "/opt/team/" }, "/home/u"), /teamSetupDir must be an absolute, normalised path/, "resolve(x) === x: a trailing slash is not normalised");
  for (const bad of ["relative/x", "/a/../b", "/a/./b", "/a//b", "x".repeat(1025), 5, null, "/a\nb", "/a\u0000b", ""]) {
    assert.throws(() => validateConfig({ teamSetupDir: bad }, "/home/u"), /teamSetupDir must be an absolute, normalised path/, JSON.stringify(bad));
  }
  assert.equal(validateConfig({ teamSetupDir: "/a b" }, "/home/u").teamSetupDir, "/a b", "the PATH-chars rule is a pre-flight rule, not a config rule (resolve keeps a space)");
  assert.equal(validateConfig({ teamAgentCap: 0 }, "/home/u").teamAgentCap, 0, "0 = no cap (the resource guard is disabled)");
  assert.equal(validateConfig({ teamAgentCap: 200 }, "/home/u").teamAgentCap, 200);
  assert.equal(validateConfig({}, "/home/u").teamAgentCap, 30, "the default");
  for (const bad of [-1, 201, 1.5, "30", null]) {
    assert.throws(() => validateConfig({ teamAgentCap: bad }, "/home/u"), /teamAgentCap must be an integer from 0 to 200/, JSON.stringify(bad));
  }
  assert.throws(() => validateConfig({ extra: 1 }, "/home/u"), /unknown.*extra/i, "unknown keys still throw");
});

// --- alertIgnoreSessions [lc30-fix]: alert prefixes for throwaway test sessions --------------------

test("alertIgnoreSessions: defaults to webui-test-, [] watches everything, prefixes are validated", () => {
  assert.deepEqual(validateConfig({}, "/home/u").alertIgnoreSessions, ["webui-test-"], "the default ignores the e2e throwaway sessions");
  assert.deepEqual(validateConfig({ alertIgnoreSessions: [] }, "/home/u").alertIgnoreSessions, [], "[] = watch everything");
  assert.deepEqual(validateConfig({ alertIgnoreSessions: ["webui-test-", "demo-"] }, "/home/u").alertIgnoreSessions, ["webui-test-", "demo-"]);
  assert.deepEqual(validateConfig({ alertIgnoreSessions: ["a"] }, "/home/u").alertIgnoreSessions, ["a"], "a 1-char prefix is fine");
  assert.equal(validateConfig({ alertIgnoreSessions: Array.from({ length: 20 }, (_, i) => `p${i}-`) }, "/home/u").alertIgnoreSessions!.length, 20, "20 entries ok");
  for (const bad of [
    ["../x"], // not a name prefix
    [""], // empty
    ["webui test-"], // a space
    ["-lead"], // must start alphanumeric
    ["a".repeat(42)], // over the 41-char prefix bound
    [5],
    "webui-test-", // not an array
    Array.from({ length: 21 }, (_, i) => `p${i}-`), // 21 entries
  ]) {
    assert.throws(() => validateConfig({ alertIgnoreSessions: bad }, "/home/u"), /alertIgnoreSessions/, JSON.stringify(bad).slice(0, 60));
  }
});

test("hideSessions: defaults to webui-test-, [] lists everything, prefixes are validated", () => {
  assert.deepEqual(validateConfig({}, "/home/u").hideSessions, ["webui-test-"]);
  assert.deepEqual(validateConfig({ hideSessions: [] }, "/home/u").hideSessions, []);
  assert.deepEqual(validateConfig({ hideSessions: ["a-", "b."] }, "/home/u").hideSessions, ["a-", "b."]);
  for (const bad of ["x", [""], ["../x"], [1], Array.from({ length: 21 }, (_, i) => `p${i}-`)]) {
    assert.throws(() => validateConfig({ hideSessions: bad }, "/home/u"), /hideSessions/, JSON.stringify(bad).slice(0, 60));
  }
});

test("the e2e harness writes alertIgnoreSessions: [] so its throwaway sessions still alert (source pin)", () => {
  const src = readFileSync(new URL("../../tests/e2e/harness.ts", import.meta.url), "utf8");
  assert.ok(/alertIgnoreSessions:\s*opts\.config\?\.alertIgnoreSessions\s*\?\?\s*\[\]/.test(src), "the harness default is [] with an override kept");
});

test("main.ts hands the notifier the ignore list (source pin): an ignored session is never watched", () => {
  const src = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  // the notifier's `watch` decides which sessions it subscribes to: without it the ignore list would only be a config value
  const line = src.split("\n").find((l) => l.includes("watch:") && l.includes("cfg.alertIgnoreSessions"));
  assert.ok(line !== undefined, "main.ts does not build the notifier's watch from cfg.alertIgnoreSessions");
});

// --- [lc35] containers (GUARD: the key is absent in every existing row; nothing changes for them) ---

test("GUARD: absent containers leaves Config.containers undefined and the rest unchanged", () => {
  const cfg = validateConfig({}, "/home/u");
  assert.equal(cfg.containers, undefined, "no own key: the existing literal rows stay byte-identical");
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.sessionNamePrefix, "");
  const withKey = validateConfig({ containers: { enabled: true } }, "/home/u");
  assert.ok(withKey.containers?.enabled, "the nested validator runs through validateConfig");
  assert.equal(withKey.port, 8787, "the other keys are untouched");
});
