// [af2 A6-1] The service worker's fetch handler, in a node:vm context: what it serves from the network is kept for the next time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const settle = () => new Promise((r) => setTimeout(r, 5));

async function fetchThrough(url: string, mode = "cors", answer: { status?: number; method?: string; redirected?: boolean } = {}) {
  const put: [string, string][] = [];
  const waits: Promise<unknown>[] = [];
  const handlers = new Map<string, (e: unknown) => void>();
  const caches = {
    match: async () => undefined,
    open: async () => { await settle(); return { put: async (req: { url: string }, res: Response) => { put.push([req.url, await res.text()]); } }; }, // a real open is not done before the page has the answer
  };
  const fetch = async () => Object.defineProperties(new Response("body", { status: answer.status ?? 200 }), { type: { value: "basic" }, redirected: { value: answer.redirected ?? false } });
  const self = { location: { search: "?v=t", origin: "https://x.example" }, addEventListener: (t: string, h: (e: unknown) => void) => { handlers.set(t, h); } };
  vm.runInContext(source, vm.createContext({ self, caches, fetch, URL, URLSearchParams }));
  let responded: Promise<Response> | undefined;
  handlers.get("fetch")!({ request: { url, method: answer.method ?? "GET", mode }, respondWith: (p: Promise<Response>) => { responded = p; }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
  const body = responded === undefined ? undefined : await (await responded).text(); // the browser takes the body
  await Promise.all(waits);
  await settle(); await settle();
  return { body, put, waits: waits.length };
}

test("[af2 A6-1] an asset and a navigation are kept although the page has already read the body; the worker stays alive for it", async () => {
  for (const [url, mode] of [["https://x.example/assets/index-1.js", "cors"], ["https://x.example/", "navigate"]] as const) {
    const r = await fetchThrough(url, mode);
    assert.deepEqual([r.body, r.put, r.waits], ["body", [[url, "body"]], 1], url);
  }
});

test("guard: /api, /ws, another origin, a non-GET, an error and a redirected answer are never kept", async () => {
  for (const url of ["https://x.example/api/me", "https://x.example/ws", "https://y.example/a.js"]) assert.equal((await fetchThrough(url)).body, undefined, url);
  assert.equal((await fetchThrough("https://x.example/a.js", "cors", { method: "POST" })).body, undefined);
  assert.deepEqual((await fetchThrough("https://x.example/assets/a.js", "cors", { status: 404 })).put, []);
  assert.deepEqual((await fetchThrough("https://x.example/assets/a.js", "cors", { redirected: true })).put, [], "[af2-web-r P2-2] a login page behind a proxy is not the asset");
});
