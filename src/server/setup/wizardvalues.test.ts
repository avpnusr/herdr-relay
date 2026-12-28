// [w99197bf0-b3c] wizardValues: pure config -> question-id mapping (rerun starts from
// current values); corrupt config answers undefined, never throws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wizardValues } from "./wizardvalues.ts";

test("[b3c] wizardValues maps the current config values to the setup question ids", () => {
  const v = wizardValues({
    herdrBin: "/home/u/.local/bin/herdr", port: 9123,
    sessionPath: "/home/u/.local/bin:/usr/bin",
    allowedOrigins: ["http://old.example", "https://hw.example.org"],
    host: "10.1.2.3", allowExternalBind: true, cookieSecure: true, pushSubject: "mailto:me@example.org",
    teamSetupDir: "/home/u/.local/share/herdr-team-setup",
    containers: { enabled: true, roots: ["/home/u/containers"], image: "localhost/herdr-webui-agent:dev" },
    ollamaKeyFile: "/home/u/.config/herdr-webui/ollama.key",
    claudeCredentialsFile: "/home/u/.claude/.credentials.json",
    allowedHosts: ["relay.example.org"], teamAgentCap: 12,
  });
  assert.deepEqual(v, {
    herdrBin: "/home/u/.local/bin/herdr",
    port: 9123,
    "core.sessionPath": ["/home/u/.local/bin", "/usr/bin"],
    "access.mode": "other-machine",
    "origin.url": "https://hw.example.org",
    "origin.proxy": "other-machine",
    "origin.host": "10.1.2.3",
    "origin.pushSubject": "mailto:me@example.org",
    "team.enable": true,
    "containers.enable": true,
    "containers.roots": ["/home/u/containers"],
    "containers.image": "localhost/herdr-webui-agent:dev",
    "containers.signing": true,
    "ollama.mode": "existing",
    "ollama.path": "/home/u/.config/herdr-webui/ollama.key",
    "claude.enable": true,
    "claude.path": "/home/u/.claude/.credentials.json",
  });
});

test("[b3c] wizardValues: local access when no https origin; same-host for a loopback origin; no secret/unknown values", () => {
  assert.deepEqual(wizardValues({}), { "access.mode": "local" });
  assert.deepEqual(wizardValues({ allowedOrigins: ["https://hw.example.org"], host: "127.0.0.1" }), {
    "access.mode": "same-host", "origin.url": "https://hw.example.org", "origin.proxy": "same-host",
  });
  assert.deepEqual(wizardValues({ allowedOrigins: ["http://plain.example.org"] }), { "access.mode": "local" });
  const withGit = wizardValues({ herdrBin: "/home/u/.local/bin/herdr", containers: { enabled: true, roots: ["/home/u/containers"], allow: [{ host: "git.example.org", ports: [2222], proto: "ssh", allowPrivate: true }] }, teamSetupDir: "/home/u/team" });
  assert.equal(withGit?.["containers.gitHost"], "git.example.org");
  assert.equal(withGit?.["containers.gitHostPort"], 2222);
  assert.equal(withGit?.["containers.gitHostPrivate"], true);
  assert.equal(withGit?.["containers.signing"], true);
  // hand-written keys (not setup question ids) never leak into answers
  const v = wizardValues({ radiusKeyFile: "/home/u/radius.key", openaiAuthFile: "/home/u/.pi/agent/auth.json", claudeUsageFile: "/tmp/c.json" });
  assert.deepEqual(v, { "access.mode": "local" });
});

test("[b3c] wizardValues returns undefined for a corrupt config and never throws", () => {
  for (const bad of [null, undefined, "x", [], 5, { port: 99999 }, { port: "8787" }, { unknownKey: true }, { allowedOrigins: "https://x" }, { herdrBin: "relative" }]) {
    assert.equal(wizardValues(bad), undefined, JSON.stringify(bad) ?? String(bad));
  }
});
