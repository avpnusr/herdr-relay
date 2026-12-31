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
  assert.match(main, /setAfter\(await logout\(all, undefined, agentsOff\)\)/);
  assert.match(main, /<Login after=\{after\} alertsOff=\{alertsOff\} agentsAsked=\{agentsAsked\} onLogin=\{\(\) => \{ setAfter\(undefined\); setAlertsOff\(false\); setAuthed\(true\); \}\} \/>/);
});

test("[w114e39fb-f6] log out all with Integrations: a body only when asked, and the server's word on it", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: string): typeof fetch => (async (url: unknown, init?: RequestInit) => { calls.push({ url: String(url), init: init! }); return new Response(body, { status }); }) as typeof fetch;
  await logout(true, reply(200, '{"ok":true}'));
  await logout(false, reply(200, '{"ok":true}'), true);
  assert.deepEqual(calls.map((c) => [c.url, c.init.body, c.init.headers]), [["/api/logout-all", undefined, undefined], ["/api/logout", undefined, undefined]]);
  calls.length = 0;
  assert.equal(await logout(true, reply(200, '{"ok":true}'), true), "agents_on", "no word about Integrations is not a yes");
  assert.deepEqual([calls[0]!.init.method, calls[0]!.init.body, calls[0]!.init.headers, calls[0]!.init.credentials], ["POST", '{"agentsOff":true}', { "Content-Type": "application/json" }, "same-origin"]);
  assert.equal(await logout(true, reply(200, '{"ok":true,"agentsOff":true}'), true), "saved");
  for (const body of ['{"ok":true,"agentsOff":"true"}', "null", "1"]) assert.equal(await logout(true, reply(200, body), true), "agents_on", body);
  assert.equal(await logout(true, reply(200, '{"ok":true,"agentsOff":false}'), true), "agents_on");
  assert.equal(await logout(true, reply(200, "<html>"), true), "agents_on", "no readable word is not a yes");
  assert.equal(await logout(true, reply(500, ""), true), "unsaved");
  assert.equal(await logout(true, reply(401, ""), true), "expired");
});
