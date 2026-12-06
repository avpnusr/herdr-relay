// App-shell service worker.
// Navigations and index.html are NETWORK-FIRST (a deploy is live on the next load; the
// cache is only the offline fallback), hashed /assets/* are cache-first. Never /api, /ws
// or any non-GET request. The cache name comes from the ?v= build id of the registration
// URL (see main.tsx), so every deploy installs a fresh worker and activate deletes the
// old caches — no manual version bump.
const VERSION = new URLSearchParams(self.location.search).get("v") ?? "dev";
const CACHE = `hw-shell-${VERSION}`;
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg", "./icon-maskable.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const cacheable = (res) => res.status === 200 && res.type === "basic"; // not 206, opaque or redirected

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws") return;

  const fetchAndCache = () => fetch(req).then((res) => {
    if (cacheable(res)) caches.open(CACHE).then((c) => c.put(req, res.clone()));
    return res;
  });

  if (req.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html") {
    e.respondWith(fetchAndCache().catch(() => caches.match(req).then((hit) => hit ?? caches.match("./index.html"))));
    return;
  }
  // static shell and hashed assets: cache-first; a failed JS/CSS request just fails (no HTML fallback)
  e.respondWith(caches.match(req).then((hit) => hit || fetchAndCache()));
});

// --- Web Push ---------------------------------------------------------------
// iOS deletes a subscription after a few pushes that show no notification, so EVERY push path
// ends in exactly one waitUntil(showNotification), called synchronously. The payload is only
// ever used through the fixed vocabulary below plus the 1-80 char ids; nothing else becomes text.
const KINDS = { blocked: "Needs your input", finished: "Finished, waiting for you", test: "Test notification" };
// Usage alerts (usage alerts spec): the window name is looked up in this FIXED map (never used as text or in a URL) and the percent must be an integer 0..100; the
// notification carries no data, so a click only focuses or opens the app. An old cached worker has no such branch and shows the generic notification (no harm).
const WINDOW_LABELS = { claude5h: "Claude 5-hour limit", claude7d: "Claude 7-day limit", ollamaSession: "Ollama session limit", ollamaWeek: "Ollama weekly limit", ollamaCredits: "Ollama credits" };
const okId = (s) => typeof s === "string" && s.length >= 1 && s.length <= 80;

function pushContent(event) {
  let d = null;
  try { d = event.data ? event.data.json() : null; } catch { /* generic */ }
  const generic = { title: "herdr", options: { body: "herdr: attention needed", tag: "hw-generic", renotify: true } };
  if (d === null || typeof d !== "object" || Array.isArray(d) || d.v !== 1) return generic;
  if (d.kind === "usage") {
    const ok = typeof d.window === "string" && Object.hasOwn(WINDOW_LABELS, d.window) && typeof d.pct === "number" && Number.isInteger(d.pct) && d.pct >= 0 && d.pct <= 100;
    if (!ok) return generic;
    return { title: "herdr", options: { body: `${WINDOW_LABELS[d.window]}: ${d.pct} % used`, tag: `hw-usage-${d.window}`, renotify: true, icon: "./icon-192.png" } }; // no `data`: nothing from the payload becomes a target
  }
  if (typeof d.kind !== "string" || !Object.hasOwn(KINDS, d.kind)) return generic;
  const base = { body: KINDS[d.kind], renotify: true, icon: "./icon-192.png" };
  if (d.kind === "test") return { title: "herdr", options: { ...base, tag: "hw-test" } };
  if (!okId(d.session) || !okId(d.tab) || !okId(d.pane)) return generic;
  return { title: d.session, options: { ...base, tag: `hw-${d.session}-${d.pane}`, data: { session: d.session, tab: d.tab } } };
}

self.addEventListener("push", (event) => {
  const { title, options } = pushContent(event);
  let shown;
  try { shown = Promise.resolve(self.registration.showNotification(title, options)); } catch (err) { shown = Promise.reject(err); }
  event.waitUntil(shown.catch(() => {})); // a failing show must not be retried (a second call would break the one-notification rule)
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const d = event.notification.data;
  const hash = d && typeof d === "object" && okId(d.session) && okId(d.tab)
    ? `#/s/${encodeURIComponent(d.session)}/t/${encodeURIComponent(d.tab)}`
    : "";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      if (wins.length === 0) return self.clients.openWindow("./" + hash);
      const w = wins[0];
      return Promise.resolve(w.focus()).then(() => { if (hash) w.postMessage({ type: "hw-open", hash }); });
    }),
  );
});
