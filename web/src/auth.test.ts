import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { logout } from "./auth.ts";

const answer = (status: number, seen: string[] = []): typeof fetch =>
  (async (url: unknown, init?: { method?: string }) => { seen.push(`${init?.method} ${String(url)}`); return new Response("", { status }); }) as typeof fetch;

test("logout reports whether the server saved it [lc109]", async () => {
  const seen: string[] = [];
  assert.equal(await logout(false, answer(200, seen)), "saved");
  assert.equal(await logout(true, answer(500, seen)), "unsaved");
  assert.equal(await logout(false, answer(500)), "unsaved");
  assert.equal(await logout(false, answer(401)), "saved", "the login was already invalid");
  assert.equal(await logout(true, answer(401)), "expired", "nothing ended on the other browsers");
  // any other status did not come from a server that ended the login: the cookie is still there
  for (const status of [403, 429, 502, 503]) assert.equal(await logout(false, answer(status)), "unreached", String(status));
  assert.deepEqual(seen, ["POST /api/logout", "POST /api/logout-all"]);
  // no answer at all: the cookie is still there, so it is not "logged out here"
  assert.equal(await logout(false, (async () => { throw new TypeError("offline"); }) as typeof fetch), "unreached");
});

test("a logout that failed is said on the login page, and the next login takes it away [lc109]", () => {
  const read = (f: string): string => readFileSync(new URL(f, import.meta.url), "utf8");
  const login = read("./Login.tsx");
  assert.match(login, /unsaved: "Logged out here, but the server could not save it\. A restart may bring the login back\.",/);
  assert.match(login, /unreached: "Could not reach the server\. This browser is still logged in\.",/);
  assert.match(login, /expired: "Your login had expired, so other browsers were not logged out\. Sign in and try again\.",/);
  assert.match(login, /\{after !== undefined && after !== "saved" && <p class="error" role="alert">\{LOGOUT_TEXT\[after\]\}<\/p>\}/);
  const main = read("./main.tsx");
  assert.match(main, /setAfter\(await logout\(all\)\)/);
  assert.match(main, /<Login after=\{after\} alertsOff=\{alertsOff\} onLogin=\{\(\) => \{ setAfter\(undefined\); setAlertsOff\(false\); setAuthed\(true\); \}\} \/>/);
});
