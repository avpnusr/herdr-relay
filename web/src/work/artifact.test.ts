// lc98-f1w: the URL of a handed-in file and the capped read of a text one (design 3.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TEXT_CAP, artifactUrl, fetchText } from "./artifact.ts";

const answer = (body: string | null, status = 200): typeof fetch => (async () => new Response(body, { status })) as typeof fetch;

test("the URL carries ids and numbers only", () => {
  assert.equal(artifactUrl("shop", "aaaaaaaa", 2, 1), "/api/artifact?s=shop&a=aaaaaaaa&r=2&f=1");
  assert.equal(artifactUrl("a b&c", "aaaaaaaa", 1, 0, true), "/api/artifact?s=a%20b%26c&a=aaaaaaaa&r=1&f=0&dl=1");
});

test("text: read with the login cookie, cut at the cap", async () => {
  let init: RequestInit | undefined;
  assert.deepEqual(await fetchText("/x", (async (_u: unknown, i?: RequestInit) => { init = i; return new Response("hi"); }) as typeof fetch), { state: "ready", text: "hi" });
  assert.equal(init?.credentials, "same-origin");
  const long = await fetchText("/x", answer("a".repeat(TEXT_CAP + 10)));
  assert.equal(long.state === "ready" && long.text!.length, TEXT_CAP);
  assert.equal(long.state === "ready" && long.shortened, true);
  const exact = await fetchText("/x", answer("a".repeat(TEXT_CAP)));
  assert.equal(exact.state === "ready" && exact.shortened, undefined);
});

test("gone, refused and broken", async () => {
  for (const status of [404, 410]) assert.deepEqual(await fetchText("/x", answer("", status)), { state: "missing" });
  for (const status of [401, 429, 500]) assert.deepEqual(await fetchText("/x", answer("", status)), { state: "error" });
  assert.deepEqual(await fetchText("/x", (async () => { throw new Error("net"); }) as typeof fetch), { state: "error" });
  assert.deepEqual(await fetchText("/x", answer(null)), { state: "ready", text: "" });
});
