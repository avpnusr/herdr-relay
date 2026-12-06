import { test } from "node:test";
import assert from "node:assert/strict";
import { childEnv } from "./env.ts";

test("childEnv drops everything not on the allowlist (incl. HERDR_* and *_TOKEN)", () => {
  const env = {
    PATH: "/usr/bin", HOME: "/home/u", USER: "u", LANG: "en_US.UTF-8", LC_ALL: "C", LC_CTYPE: "UTF-8",
    TERM: "xterm-256color", XDG_RUNTIME_DIR: "/run/user/1000", XDG_CONFIG_HOME: "/home/u/.config",
    HERDR_SESSION: "default", HERDR_SOCKET_PATH: "/tmp/x.sock", SOME_API_TOKEN: "secret", OTHER_TOKEN: "secret",
    SECRET_ENV: "secret", SHLVL: "2", PWD: "/somewhere", COLOR: "1",
  };
  assert.deepEqual(childEnv(env), {
    PATH: "/usr/bin", HOME: "/home/u", USER: "u", LANG: "en_US.UTF-8", LC_ALL: "C", LC_CTYPE: "UTF-8",
    TERM: "xterm-256color", XDG_RUNTIME_DIR: "/run/user/1000", XDG_CONFIG_HOME: "/home/u/.config",
  });
});

test("childEnv keeps undefined keys out and copies nothing extra", () => {
  assert.deepEqual(childEnv({}), {});
  assert.deepEqual(childEnv({ HOME: "/h", LC_FOO: "1", LCX: "no" }), { HOME: "/h", LC_FOO: "1" });
});
