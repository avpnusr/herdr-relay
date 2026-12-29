// [w99197bf0-f2] The rules of steps 1-4 that need no screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SetupCheckItem, SetupProviderRow } from "../../../src/shared/setup.ts";
import { accessChange, blockers, canSignIn, itemsFor, moveOf, parsePort, providerStatus, proxyTexts, testText } from "./steplogic.ts";

const item = (id: string, o: Partial<SetupCheckItem> = {}): SetupCheckItem => ({ id, state: "attention", text: id, ...o });
const row = (o: Partial<SetupProviderRow>): SetupProviderRow => ({ id: "anthropic", name: "Anthropic", kind: "builtin", status: "not_signed_in", models: [], test: "not_tested", ...o });

test("only systemd and HOME problems block Next on step 1; an unread check never does", () => {
  const items = ["systemd", "xdg", "home-dir", "home-path", "config-dir", "data-dir", "jq", "pi", "herdr-version", "node"].map((id) => item(id));
  assert.deepEqual(blockers(items).map((i) => i.id), ["systemd", "xdg", "home-dir", "home-path", "config-dir", "data-dir"]);
  assert.deepEqual(blockers([item("systemd", { state: "ok" }), item("home-dir", { state: "unknown" }), item("xdg", { state: "not_checked" })]), []);
  assert.deepEqual(blockers(undefined), []);
});

test("each step shows its own checks; step 1 is the overview of the system, herdr and pi; a fix finds its step without one", () => {
  const items = [item("os"), item("a", { step: 1 }), item("b", { step: 2 }), item("c", { step: 3 }), item("d", { step: 4 }), item("e", { fix: { kind: "fix", id: "herdr-integration-pi" } }), item("f", { fix: { kind: "fix", id: "install-pi-intercom" } })];
  const ids = (n: 1 | 2 | 3 | 4) => itemsFor(n, items).map((i) => i.id);
  assert.deepEqual(ids(1), ["os", "a", "b", "e"]);
  assert.deepEqual(ids(2), ["b", "e"]);
  assert.deepEqual(ids(3), ["c"]);
  assert.deepEqual(ids(4), ["d", "f"]);
});

test("provider status: a built-in says whether it is signed in, an extension only whether models are listed", () => {
  assert.equal(providerStatus(row({ status: "signed_in" })), "Login saved");
  assert.equal(providerStatus(row({ status: "not_signed_in" })), "No login saved");
  assert.equal(providerStatus(row({ status: "could_not_check" })), "Could not check");
  assert.equal(providerStatus(row({ kind: "extension", status: "models_available" })), "Models available");
  assert.equal(providerStatus(row({ kind: "extension", status: "no_models" })), "No models listed");
  assert.equal(providerStatus(row({ kind: "extension", status: "could_not_check" })), "Could not check");
  assert.equal(providerStatus(row({ kind: "extension", status: "signed_in" })), "No models listed", "never 'Signed in' for an extension");
});

test("Sign in only for a provider pi knows: a built-in that could be checked, an extension whose package is installed; claude-bridge uses its own program", () => {
  const bridge = row({ id: "claude-bridge", kind: "extension", status: "no_models" });
  const cloud = row({ id: "ollama-cloud", kind: "extension", status: "no_models" });
  assert.equal(canSignIn(row({}), []), true);
  assert.equal(canSignIn(row({ status: "could_not_check" }), []), false);
  assert.equal(canSignIn(cloud, []), false);
  assert.equal(canSignIn(cloud, [item("pi-ollama-cloud", { state: "attention" })]), false);
  assert.equal(canSignIn(cloud, [item("pi-ollama-cloud", { state: "ok" })]), true);
  assert.equal(canSignIn(row({ ...cloud, status: "models_available" }), []), true);
  assert.equal(canSignIn(row({ ...bridge, signInProgram: "claude", status: "models_available" }), []), false);
  assert.equal(canSignIn(row({ id: "other", kind: "extension", status: "no_models" }), [item("pi-other", { state: "ok" })]), false);
});

test("the proxy texts hold only values that passed the server's validators", () => {
  assert.deepEqual(proxyTexts("local", "https://hw.example.lan", undefined, 8787), []);
  assert.deepEqual(proxyTexts("same-host", undefined, undefined, 8787), []);
  assert.deepEqual(proxyTexts("same-host", "https://hw.example.lan; rm -rf /", undefined, 8787), []);
  assert.deepEqual(proxyTexts("other-machine", "https://hw.example.lan", "10.0.0.1 $(x)", 8787), []);
  assert.deepEqual(proxyTexts("other-machine", "https://hw.example.lan", undefined, 8787), []);
  assert.deepEqual(proxyTexts("tailscale", "https://box.tail.ts.net", undefined, 9000).map((t) => t.text), ["tailscale serve --bg 9000"]);
  const same = proxyTexts("same-host", "https://hw.example.lan:8443", undefined, 8787);
  assert.deepEqual(same.map((t) => t.title), ["Caddy", "nginx"]);
  assert.equal(same[0]!.text, "hw.example.lan:8443 {\n    tls internal\n    reverse_proxy 127.0.0.1:8787\n}");
  assert.match(same[1]!.text, /server_name hw\.example\.lan;[\s\S]*listen|listen 8443 ssl;[\s\S]*proxy_pass http:\/\/127\.0\.0\.1:8787;\n {8}proxy_http_version 1\.1;\n {8}proxy_set_header Host \$http_host;/);
  const other = proxyTexts("other-machine", "https://hw.example.lan", "192.168.1.10", 8787);
  assert.match(other[0]!.text, /reverse_proxy 192\.168\.1\.10:8787/);
  assert.doesNotMatch(other[0]!.text, /header_up/);
  assert.match(other[1]!.text, /proxy_pass http:\/\/192\.168\.1\.10:8787;/);
});

test("choosing where to open it sets the mode and the proxy, selects or drops `origin`, and clears what no longer applies", () => {
  assert.deepEqual(accessChange("local", ["core", "origin"]), { features: ["core"], answers: { "access.mode": "local", "origin.url": undefined, "origin.proxy": undefined, "origin.host": undefined, "origin.pushSubject": undefined } });
  assert.deepEqual(accessChange("tailscale", ["core"]), { features: ["core", "origin"], answers: { "access.mode": "tailscale", "origin.proxy": "same-host", "origin.host": undefined } });
  assert.deepEqual(accessChange("same-host", ["core", "origin"]), { features: ["core", "origin"], answers: { "access.mode": "same-host", "origin.proxy": "same-host", "origin.host": undefined } });
  assert.deepEqual(accessChange("other-machine", ["core"]), { features: ["core", "origin"], answers: { "access.mode": "other-machine", "origin.proxy": "other-machine" } });
});

test("a port is 1 to 65535, written in digits", () => {
  assert.equal(parsePort("8787"), 8787);
  for (const bad of ["0", "65536", "80a", "1e3", "-1", " ", "8 0"]) assert.equal(parsePort(bad), undefined, bad);
});

test("a test says what happened and nothing more", () => {
  assert.equal(testText("answered", 2140), "Answered in 2.1 s");
  assert.equal(testText("no_answer"), "No answer in 60 s");
  assert.equal(testText("failed"), "Failed");
  assert.equal(testText("not_tested"), "Not tested");
});

test("[r2 10] the move texts use the real configured port when the port answer is empty", () => {
  const host = [{ key: "host", old: "10.0.0.1", new: "127.0.0.1" }];
  const m = moveOf(host, { "access.mode": "other-machine", "origin.host": "10.0.0.1" }, 9000);
  assert.equal(m?.from, "10.0.0.1:9000", "the config port is used, not 8787");
  assert.equal(m?.ssh, "ssh -L 9000:127.0.0.1:9000 user@server");
  const port = [{ key: "port", old: "8787", new: "9000" }];
  assert.equal(moveOf(port, {}, 8787)?.from, "127.0.0.1:8787");
  assert.equal(moveOf(port, {}, 8787)?.to, "127.0.0.1:9000");
});
