// App-shell service worker.
//
// THE BADGE CONTRACT (activity feed spec rev 2): the worker and the page share NO code, only this storage layout. IndexedDB database "hw-activity", version 1, object store "cursors"
// (out-of-line keys, created in onupgradeneeded by whoever opens first), keys "badgeSeq" and "feedSeq" hold plain numbers. The worker only READS "badgeSeq"; the page (web/src/cursors.ts)
// writes both. The push payload may carry an integer `seq`; the worker never puts it in the notification, it only turns it into an app icon badge (see badgeTask).
// Navigations and index.html are NETWORK-FIRST (a deploy is live on the next load; the
// cache is only the offline fallback), hashed /assets/* are cache-first. Never /api, /ws
// or any non-GET request. The cache name comes from the ?v= build id of the registration
// URL (see main.tsx), so every deploy installs a fresh worker and activate deletes the
// old caches — no manual version bump.
const VERSION = new URLSearchParams(self.location.search).get("v") ?? "dev";
const CACHE = `hw-shell-${VERSION}`;
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png"];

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

const cacheable = (res) => res.status === 200 && res.type === "basic" && !res.redirected; // not 206, opaque or redirected

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws") return;

  const fetchAndCache = () => fetch(req).then((res) => {
    if (cacheable(res)) {
      const copy = res.clone(); // now: the page takes the body as soon as it has the answer
      e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {})); // a full cache must not fail the request
    }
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
// notification's data names only the meter (fixed map), so a click lands on that provider's card. An old cached worker has no such branch and shows the generic notification (no harm).
const WINDOW_LABELS = { claude5h: "Claude 5-hour limit", claude7d: "Claude 7-day limit", ollamaSession: "Ollama session limit", ollamaWeek: "Ollama weekly limit", ollamaCredits: "Ollama credits" };
const METERS = { claude5h: "claude", claude7d: "claude", ollamaSession: "ollama", ollamaWeek: "ollama", ollamaCredits: "ollama" };
const okId = (s) => typeof s === "string" && s.length >= 1 && s.length <= 80;
// Decision alerts [lc113-a4]: two fixed bodies; `a` (the result's root) must be 8 hex.
const DECISIONS = { asked: "The lead has a question for you", result: "A result is ready for your approval" };
const okRoot = (s) => typeof s === "string" && /^[0-9a-f]{8}$/.test(s);

// A valid `seq` (integer 0 < seq < 2^31) or undefined. It is NEVER placed in the title, body, tag or data.
const seqOf = (d) => (Number.isInteger(d.seq) && d.seq > 0 && d.seq < 2 ** 31 ? d.seq : undefined);

function pushContent(event) {
  let d = null;
  try { d = event.data ? event.data.json() : null; } catch { /* generic */ }
  const generic = { title: "herdr", options: { body: "herdr: attention needed", tag: "hw-generic", renotify: true } };
  if (d === null || typeof d !== "object" || Array.isArray(d) || d.v !== 1) return generic;
  if (d.kind === "usage") {
    const ok = typeof d.window === "string" && Object.hasOwn(WINDOW_LABELS, d.window) && typeof d.pct === "number" && Number.isInteger(d.pct) && d.pct >= 0 && d.pct <= 100;
    if (!ok) return generic;
    return { title: "herdr", options: { body: `${WINDOW_LABELS[d.window]}: ${d.pct} % used`, tag: `hw-usage-${d.window}`, renotify: true, icon: "./icon-192.png", data: { to: "meter", meter: METERS[d.window] } }, seq: seqOf(d) };
  }
  // Budget alerts (spend limits spec): the session name appears in the body as text, and in `data`
  // only to land on its limit; no `seq` (the icon badge is never bumped).
  if (d.kind === "budget") {
    const ok = (d.state === "warn" || d.state === "reached") && okId(d.session) && Number.isInteger(d.limit) && d.limit >= 1 && d.limit <= 10_000_000;
    if (!ok) return generic;
    const body = d.state === "warn"
      ? `${d.session}: 80 % of the monthly limit used (estimate)`
      : `${d.session}: monthly limit of ${(d.limit / 100).toFixed(2)} USD reached (estimate), its agents wait. Tap to open its limit.`;
    return { title: "herdr", options: { body, tag: `hw-budget-${d.session}`, renotify: true, icon: "./icon-192.png", data: { to: "limit", session: d.session } } };
  }
  // A connected assistant waits [w114e39fb, design 11.3]: one fixed text; nothing of the payload is read beyond the kind.
  if (d.kind === "agent") return { title: "herdr", options: { body: "An assistant is waiting for your approval.", tag: "hw-agent", renotify: true, icon: "./icon-192.png", data: { to: "integrations" } } };
  if (d.kind === "asked" || d.kind === "result") {
    if (!okId(d.session) || (d.kind === "result" && !okRoot(d.a))) return generic;
    const data = d.kind === "asked" ? { to: "decisions", session: d.session } : { to: "result", session: d.session, a: d.a };
    return { title: d.session, options: { body: DECISIONS[d.kind], tag: `hw-${d.kind}-${d.session}`, renotify: true, icon: "./icon-192.png", data } };
  }
  if (typeof d.kind !== "string" || !Object.hasOwn(KINDS, d.kind)) return generic;
  const base = { body: KINDS[d.kind], renotify: true, icon: "./icon-192.png" };
  if (d.kind === "test") return { title: "herdr", options: { ...base, tag: "hw-test" } };
  if (!okId(d.session) || !okId(d.tab) || !okId(d.pane)) return generic;
  return { title: d.session, options: { ...base, tag: `hw-${d.session}-${d.pane}`, data: { session: d.session, tab: d.tab, pane: d.pane } }, seq: seqOf(d) };
}

// --- App icon badge (activity feed spec rev 2) -------------------------------
// The badge is a SECOND promise next to the notification: it can never delay or cancel it. Everything the badge touches is reached as self.<name> inside an async function, so a
// missing or hostile global (no indexedDB, a throwing navigator getter, no setTimeout) is a rejected promise that the handler swallows, never a throw before waitUntil.
const BADGE_TIMEOUT_MS = 3000;
const BADGE_MAX = 500;

// The same table as badgeFor in src/shared/activity.ts (a parity test pins them): a result under 1 means "nothing new": leave the badge alone.
function badgeFor(seq, badgeSeq) {
  if (!Number.isInteger(seq) || seq < 1 || seq >= 2 ** 31) return undefined;
  if (!Number.isInteger(badgeSeq) || badgeSeq < 0) return undefined;
  const n = seq < badgeSeq ? seq : seq - badgeSeq; // seq below the cursor: the log restarted, all of it is new
  return n < 1 ? undefined : Math.min(n, BADGE_MAX);
}

function readBadgeSeq() {
  return new Promise((resolve, reject) => {
    const req = self.indexedDB.open("hw-activity", 1); // a synchronous throw rejects this promise
    req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains("cursors")) db.createObjectStore("cursors"); };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      try {
        const get = db.transaction("cursors", "readonly").objectStore("cursors").get("badgeSeq");
        get.onsuccess = () => { db.close(); resolve(get.result); };
        get.onerror = () => { db.close(); reject(get.error); };
      } catch (err) {
        try { db.close(); } catch { /* already closed */ }
        reject(err);
      }
    };
  });
}

async function badgeTask(seq) {
  if (seq === undefined) return; // no seq: no IndexedDB access at all
  const nav = self.navigator;
  if (!nav || typeof nav.setAppBadge !== "function" || !self.indexedDB || typeof self.setTimeout !== "function") return; // no timer = no way to bound the read: skip the badge
  let timer;
  let late = false; // after the timeout a slow open must not set the badge any more
  const timeout = new Promise((resolve) => { timer = self.setTimeout(() => { late = true; resolve(); }, BADGE_TIMEOUT_MS); });
  try {
    await Promise.race([
      readBadgeSeq().then((b) => { const n = late ? undefined : badgeFor(seq, b); return n === undefined ? undefined : nav.setAppBadge(n); }).catch(() => undefined), // a late rejection is not unhandled
      timeout,
    ]);
  } finally { self.clearTimeout(timer); }
}

self.addEventListener("push", (event) => {
  const { title, options, seq } = pushContent(event);
  let shown;
  try { shown = Promise.resolve(self.registration.showNotification(title, options)); } catch (err) { shown = Promise.reject(err); }
  let badge;
  try { badge = badgeTask(seq); } catch { badge = Promise.resolve(); }
  // ONE waitUntil, called synchronously after showNotification: a failing show must not be retried (a second call would break the one-notification rule), a failing badge is ignored
  event.waitUntil(Promise.all([shown.catch(() => {}), badge.catch(() => {})]));
});

// Every hash is a fixed template filled with validated parts; "" = only focus or open the app.
function hashOf(d) {
  if (!d || typeof d !== "object") return "";
  if (d.to === "limit") return okId(d.session) ? `#/usage?limit=${encodeURIComponent(d.session)}` : "";
  if (d.to === "meter") return d.meter === "claude" || d.meter === "ollama" ? `#/usage?meter=${d.meter}` : "";
  if (d.to === "integrations") return "#/agents";
  if (d.to === "decisions") return okId(d.session) ? `#/s/${encodeURIComponent(d.session)}/room/decisions` : "";
  if (d.to === "result") return okId(d.session) && okRoot(d.a) ? `#/s/${encodeURIComponent(d.session)}/deliverables/${d.a}` : "";
  if (d.to !== undefined || !okId(d.session) || !okId(d.tab)) return "";
  return `#/s/${encodeURIComponent(d.session)}/t/${encodeURIComponent(d.tab)}${okId(d.pane) ? `?reply=${encodeURIComponent(d.pane)}` : ""}`; // a bad or missing pane: today's plain hash
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const hash = hashOf(event.notification.data);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      if (wins.length === 0) return self.clients.openWindow("./" + hash);
      const w = wins[0];
      return Promise.resolve(w.focus()).then(() => { if (hash) w.postMessage({ type: "hw-open", hash }); });
    }),
  );
});
