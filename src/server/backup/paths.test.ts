import { tmpDir } from "../testtmp.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-paths-");
  dirs.push(d);
  return d;
};
import { after } from "node:test";
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
import { test } from "node:test";
import { isAllowedEntry, keyPathProblem, rewriteConfig, safeText, keyTargetProblem, type Change } from "./paths.ts";

const CFG = (home: string): string => join(home, ".config", "herdr-webui");

test("isAllowedEntry accepts every allowlisted name with its class and refuses others", () => {
  // the allowlist itself, with its class
  for (const [name, cls] of [
    ["config/config.json", "config"],
    ["config/settings.json", "config"],
    ["config/token.hash", "identity"],
    ["config/vapid.json", "identity"],
    ["config/push.json", "identity"],
    ["data/activity/events.jsonl", "data"],
    ["key/ollamaKeyFile", "key"],
    ["key/radiusKeyFile", "key"],
    ["keydir/ollama.key", "key"],
    ["keydir/radiusKeyFile", "key"],
    ["keydir/a.b-c_d0", "key"],
  ] as const) {
    assert.equal(isAllowedEntry(name, cls), true, name);
  }
  // ideas: a real session name
  assert.equal(isAllowedEntry("data/ideas/w1pM.jsonl", "data"), true);
  assert.equal(isAllowedEntry("data/ideas/my-session_1.jsonl", "data"), true);

  // [lc68] the OpenAI auth file is never a backup key target
  assert.equal(isAllowedEntry("key/openaiAuthFile", "key"), false);
  assert.equal(isAllowedEntry("key/openaiAuthFile", "config"), false);

  // traversal, leading /, NUL, backslash, empty or extra segments
  assert.equal(isAllowedEntry("data/ideas/../x.jsonl", "data"), false);
  assert.equal(isAllowedEntry("config/../config.json", "config"), false);
  assert.equal(isAllowedEntry("/config/config.json", "config"), false);
  assert.equal(isAllowedEntry("config/\0config.json", "config"), false);
  assert.equal(isAllowedEntry("config\\config.json", "config"), false);
  assert.equal(isAllowedEntry("config/config.json/extra", "config"), false);
  assert.equal(isAllowedEntry("keydir/a/b", "key"), false);
  assert.equal(isAllowedEntry("data/ideas//x.jsonl", "data"), false);

  // unknown directories and names
  assert.equal(isAllowedEntry("data/uploads/x", "data"), false);
  assert.equal(isAllowedEntry("config/other.json", "config"), false);
  assert.equal(isAllowedEntry("data/ideas/x.txt", "data"), false);
  assert.equal(isAllowedEntry("data/ideas/", "data"), false);

  // a right name with the wrong class
  assert.equal(isAllowedEntry("config/config.json", "identity"), false);
  assert.equal(isAllowedEntry("config/token.hash", "config"), false);
  assert.equal(isAllowedEntry("key/ollamaKeyFile", "config"), false);
  assert.equal(isAllowedEntry("keydir/ollama.key", "config"), false);
  assert.equal(isAllowedEntry("data/activity/events.jsonl", "identity"), false);

  // backgrounds: exactly 16 lowercase hex + .jpg
  assert.equal(isAllowedEntry("data/backgrounds/0123456789abcdef.jpg", "data"), true);
  assert.equal(isAllowedEntry("data/backgrounds/zz.jpg", "data"), false);
  assert.equal(isAllowedEntry("data/backgrounds/0123456789abcde.jpg", "data"), false); // 15 hex
  assert.equal(isAllowedEntry("data/backgrounds/0123456789ABCDEF.jpg", "data"), false); // uppercase

  // ideas names that are not session names
  assert.equal(isAllowedEntry("data/ideas/.hidden.jsonl", "data"), false);
  assert.equal(isAllowedEntry("data/ideas/-lead.jsonl", "data"), false);
  assert.equal(isAllowedEntry("data/ideas/a..b.jsonl", "data"), false);
  assert.equal(isAllowedEntry(`data/ideas/${"a".repeat(65)}.jsonl`, "data"), false); // too long

  // keydir plain-name rules
  assert.equal(isAllowedEntry("keydir/.hidden", "key"), false);
  assert.equal(isAllowedEntry("keydir/.", "key"), false);
  assert.equal(isAllowedEntry("keydir/..", "key"), false);
  assert.equal(isAllowedEntry("keydir/a b", "key"), false);
  assert.equal(isAllowedEntry(`keydir/${"a".repeat(129)}`, "key"), false); // too long
  assert.equal(isAllowedEntry(`keydir/${"a".repeat(128)}`, "key"), true);
});

test("rewriteConfig replaces the old home prefix at every depth", () => {
  const raw = {
    port: 3000,
    ollamaKeyFile: "/oldhome/.config/secrets/ollama",
    containers: {
      credentials: { keyDir: "/oldhome/.config/container-keys" },
      list: [{ home: "/oldhome", dir: "/oldhome/data/x" }, { home: "/other/place" }],
    },
    nested: { deep: { deeper: { path: "/oldhome/exactly" } } },
  };
  const { config, changes, outside } = rewriteConfig(raw, ["/oldhome"], "/newhome");
  assert.deepEqual(changes, [
    { key: "ollamaKeyFile", from: "/oldhome/.config/secrets/ollama", to: "/newhome/.config/secrets/ollama" },
    { key: "containers.credentials.keyDir", from: "/oldhome/.config/container-keys", to: "/newhome/.config/container-keys" },
    { key: "containers.list[0].home", from: "/oldhome", to: "/newhome" },
    { key: "containers.list[0].dir", from: "/oldhome/data/x", to: "/newhome/data/x" },
    { key: "nested.deep.deeper.path", from: "/oldhome/exactly", to: "/newhome/exactly" },
  ] satisfies Change[]);
  assert.equal(config.ollamaKeyFile, "/newhome/.config/secrets/ollama");
  const c = config.containers as typeof raw.containers;
  assert.equal(c.credentials.keyDir, "/newhome/.config/container-keys");
  assert.equal(c.list[0].home, "/newhome");
  assert.equal(c.list[0].dir, "/newhome/data/x");
  assert.equal(c.list[1].home, "/other/place");
  const n = config.nested as typeof raw.nested;
  assert.equal(n.deep.deeper.path, "/newhome/exactly");
  assert.deepEqual(outside, [{ key: "containers.list[1].home", value: "/other/place" }]);
  // untouched sibling values survive
  assert.equal(config.port, 3000);
});

test("rewriteConfig handles both the raw and the real old home", () => {
  const raw = {
    a: "/home/old/config.json",
    b: "/mnt/real-old/config.json",
    c: "/elsewhere",
  };
  const { config, changes, outside } = rewriteConfig(raw, ["/home/old", "/mnt/real-old"], "/home/new");
  assert.equal(config.a, "/home/new/config.json");
  assert.equal(config.b, "/home/new/config.json");
  assert.deepEqual(changes.map((ch) => ch.key), ["a", "b"]);
  assert.deepEqual(outside, [{ key: "c", value: "/elsewhere" }]);
});

test("rewriteConfig splits sessionPath at colons and rewrites each element", () => {
  const raw = {
    sessionPath: "/oldhome/.local/bin/hd:/usr/bin/hd:/oldhome/bin/hd",
  };
  const { config, changes, outside } = rewriteConfig(raw, ["/oldhome"], "/newhome");
  assert.equal(config.sessionPath, "/newhome/.local/bin/hd:/usr/bin/hd:/newhome/bin/hd");
  // one Change for the whole value
  assert.deepEqual(changes, [
    { key: "sessionPath", from: "/oldhome/.local/bin/hd:/usr/bin/hd:/oldhome/bin/hd", to: "/newhome/.local/bin/hd:/usr/bin/hd:/newhome/bin/hd" },
  ]);
  // elements not under a home are listed per element
  const { outside: out2 } = rewriteConfig({ sessionPath: "/oldhome/x:/etc/hd" }, ["/oldhome"], "/newhome");
  assert.deepEqual(out2, [{ key: "sessionPath", value: "/etc/hd" }]);
});

test("rewriteConfig lists absolute paths outside the old home and leaves them unchanged", () => {
  const raw = {
    systemdUnit: "/usr/bin/systemctl",
    opt: "/opt/hw/tool",
    home: "/oldhome",
  };
  const { config, changes, outside } = rewriteConfig(raw, ["/oldhome"], "/newhome");
  assert.equal(config.systemdUnit, "/usr/bin/systemctl");
  assert.equal(config.opt, "/opt/hw/tool");
  assert.equal(config.home, "/newhome");
  assert.deepEqual(changes, [{ key: "home", from: "/oldhome", to: "/newhome" }]);
  assert.deepEqual(outside, [
    { key: "systemdUnit", value: "/usr/bin/systemctl" },
    { key: "opt", value: "/opt/hw/tool" },
  ]);
});

test("rewriteConfig leaves allowedOrigins, host, URLs and other strings alone", () => {
  const raw = {
    host: "0.0.0.0",
    allowedOrigins: ["http://localhost:3000", "https://example.com"],
    webhook: "https://oldhome.example.com/hook",
    label: "oldhome",
    empty: "",
    num: 5,
    flag: true,
    nil: null,
  };
  const { config, changes, outside } = rewriteConfig(raw, ["/oldhome"], "/newhome");
  assert.deepEqual(config.allowedOrigins, ["http://localhost:3000", "https://example.com"]);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.webhook, "https://oldhome.example.com/hook");
  assert.equal(config.label, "oldhome");
  assert.equal(config.empty, "");
  assert.deepEqual(changes, []);
  assert.deepEqual(outside, []);
});

test("rewriteConfig does not mutate its input", () => {
  const raw = {
    ollamaKeyFile: "/oldhome/key",
    containers: { credentials: { keyDir: "/oldhome/keys" } },
    list: ["/oldhome/a"],
  };
  const snapshot = JSON.parse(JSON.stringify(raw));
  rewriteConfig(raw, ["/oldhome"], "/newhome");
  assert.deepEqual(raw, snapshot);
});

test("rewriteConfig with equal old and new home changes nothing", () => {
  const raw = {
    a: "/home/old",
    b: "/home/old/sub",
    c: "/etc/x",
  };
  const { config, changes, outside } = rewriteConfig(raw, ["/home/old"], "/home/old");
  assert.equal(config.a, "/home/old");
  assert.equal(config.b, "/home/old/sub");
  assert.equal(config.c, "/etc/x");
  assert.deepEqual(changes, []);
  // no change, but /etc/x is still an absolute path outside the old home and stays listed
  assert.deepEqual(outside, [{ key: "c", value: "/etc/x" }]);
});

test("longest old home wins when two homes overlap", () => {
  const raw = { a: "/oldhome/special/x" };
  const { config, changes } = rewriteConfig(raw, ["/oldhome", "/oldhome/special"], "/new");
  assert.equal(config.a, "/new/x");
  assert.deepEqual(changes, [{ key: "a", from: "/oldhome/special/x", to: "/new/x" }]);
});

test("missing segments are refused in every branch (the bare root name included)", () => {
  // keydir used to accept the bare name: RegExp.test(undefined) tests the string "undefined"
  assert.equal(isAllowedEntry("keydir", "key"), false);
  assert.equal(isAllowedEntry("keydir/", "key"), false);
  assert.equal(isAllowedEntry("config", "config"), false);
  assert.equal(isAllowedEntry("config", "identity"), false);
  assert.equal(isAllowedEntry("key", "key"), false);
  assert.equal(isAllowedEntry("data", "data"), false);
  assert.equal(isAllowedEntry("data/ideas", "data"), false);
  assert.equal(isAllowedEntry("data/activity", "data"), false);
  assert.equal(isAllowedEntry("data/backgrounds", "data"), false);
});

test("an own __proto__ key of a parsed config object is kept as an own key", () => {
  // Object.fromEntries (CreateDataProperty) keeps "__proto__" as an own key so
  // validateConfig can refuse it; a plain out[k] = ... assignment would call the setter.
  const raw = JSON.parse('{"__proto__":{"a":"/oldhome/x"},"nested":{"b":"/oldhome/y"}}');
  const { config, changes } = rewriteConfig(raw, ["/oldhome"], "/newhome");
  assert.ok(Object.getOwnPropertyNames(config).includes("__proto__"), "__proto__ must stay an own key");
  assert.equal((config as Record<string, unknown>).a, undefined);
  assert.equal((config.nested as Record<string, unknown>).b, "/newhome/y");
  assert.ok(changes.some((ch) => ch.key === "nested.b" && ch.to === "/newhome/y"));
});

test("keyPathProblem refuses bad key paths and accepts a fine one", () => {
  const H = "/home/real";
  assert.equal(keyPathProblem("relative/key", H), "not an absolute path");
  assert.equal(keyPathProblem("key", H), "not an absolute path");
  assert.equal(keyPathProblem("/h/a/../b", H), "path is not normalised");
  assert.equal(keyPathProblem("/h//a", H), "path is not normalised");
  assert.equal(keyPathProblem("/h/a/./b", H), "path is not normalised");
  assert.equal(keyPathProblem("/h/a/", H), "path is not normalised");
  assert.equal(keyPathProblem("/etc/x", H), "outside the home");
  assert.equal(keyPathProblem("/home/realparent/x", H), "outside the home");
  assert.equal(keyPathProblem(H, H), "outside the home");
  assert.equal(keyPathProblem(`${H}/keys/ollama`, H), undefined);
});

test("keyTargetProblem: hidden or login-time paths are refused unless under allowUnder", () => {
  const home = tmp();
  const cfg = CFG(home);
  const allow = [cfg];
  assert.equal(keyTargetProblem(join(home, ".zshenv"), home, []), "names a hidden or login-time path");
  assert.equal(keyTargetProblem(join(home, ".ssh", "authorized_keys"), home, []), "names a hidden or login-time path");
  assert.equal(keyTargetProblem(join(home, ".config", "fish", "conf.d", "x.fish"), home, []), "names a hidden or login-time path");
  assert.equal(keyTargetProblem(join(home, ".config", "systemd", "user", "x.service"), home, []), "names a hidden or login-time path");
  assert.equal(keyTargetProblem(join(home, ".ssh"), home, []), "names a hidden or login-time path"); // as a keyDir
  assert.equal(keyTargetProblem(join(home, ".local", "share", "applications", "x.desktop"), home, []), "names a hidden or login-time path");
  assert.equal(keyTargetProblem(join(home, ".secrets", "ollama.key"), home, []), "names a hidden or login-time path");
  // under the config root (mapped form) hidden components are fine
  assert.equal(keyTargetProblem(join(cfg, "ollama.key"), home, allow), undefined);
  assert.equal(keyTargetProblem(join(cfg, "container-keys", "k.key"), home, allow), undefined);
  // a non-hidden path is fine with or without allowUnder
  assert.equal(keyTargetProblem(join(home, "keys", "k.key"), home, allow), undefined);
  // hidden but under a DIFFERENT hidden directory: still refused
  assert.equal(keyTargetProblem(join(home, ".config", "other", "k.key"), home, allow), "names a hidden or login-time path");
  assert.equal(keyTargetProblem("/etc/passwd", home, allow), undefined); // not our walk; keyPathProblem handles it
});

test("keyTargetProblem: the PARENT of an allowUnder root is not unlocked by the root itself (r === '..' is outside)", () => {
  const home = tmp();
  const cfg = CFG(home);
  const parent = join(home, ".config");
  assert.equal(keyTargetProblem(parent, home, [cfg]), "names a hidden or login-time path");
  assert.equal(keyTargetProblem(join(parent, "other.key"), home, [cfg]), "names a hidden or login-time path");
  // the root itself and everything under it stay allowed
  assert.equal(keyTargetProblem(join(cfg, "k.key"), home, [cfg]), undefined);
});

test("safeText replaces control and invisible-directional characters and caps length", () => {
  assert.equal(safeText("a\u001bb"), "a?b");
  assert.equal(safeText("x\u2028y\u202ez"), "x?y?z");
  assert.equal(safeText("k\u2066ey\ufeff"), "k?ey?");
  // soft hyphen, Arabic letter mark, Mongolian vowel separator, invisible operators,
  // interlinear annotation, tag characters
  assert.equal(safeText("a\u00adb\u061cc\u180Ed\u2060e\u2063f\ufff9g\ufffbh\u{e0041}i"), "a?b?c?d?e?f?g?h?i");
  assert.equal(safeText("clean"), "clean");
  assert.equal(safeText("s".repeat(301)), `${"s".repeat(300)}…`);
  assert.equal(safeText("s".repeat(300)), "s".repeat(300));
});

test("lc98-w7: the work records are allowed, and only in their exact shape", () => {
  for (const n of ["data/queue/shop.jsonl", "data/queue/archive.jsonl", "data/queue/archive/shop/000001.jsonl", "data/queue/archive/shop/1234567.jsonl", "data/work/shop/log.jsonl"]) {
    assert.equal(isAllowedEntry(n, "data"), true, n);
    for (const cls of ["config", "identity", "key"] as const) assert.equal(isAllowedEntry(n, cls), false, `${n} ${cls}`);
  }
  for (const n of [
    "data/queue/shop.jsonl/x", "data/queue/.shop.rotate.tmp", "data/queue/shop.txt", "data/queue/archive/shop", "data/queue/archive/shop/1.jsonl",
    "data/queue/archive/shop/000001.jsonl/x", "data/queue/archive/shop/live.jsonl", "data/queue/other/shop/000001.jsonl",
    "data/work/shop/blobs/x", "data/work/shop/log.jsonl/x", "data/work/log.jsonl", "data/work/shop/other.jsonl", "data/teams/shop/record.json",
    "data/ideas/x.jsonl/y", "data/activity/events.jsonl/y", "data/backgrounds/0123456789abcdef.jpg/y",
  ]) assert.equal(isAllowedEntry(n, "data"), false, n);
});
