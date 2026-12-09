# Spike: the service worker's badge path in headless Chromium (lc30, T5; informational, never a gate)

Run from a throwaway build copy (a build-copy script (copies the checkout and builds it there)), never from the main checkout. Playwright chromium, harness-owned state, `context.grantPermissions(["notifications"])`, a CDP session with `ServiceWorker.enable`.

- **Registration:** the production build registers `sw.js` in the harness page (`navigator.serviceWorker.ready` resolves, active worker, scope = the harness origin); CDP reports one registration id.
- **(1) `ServiceWorker.deliverPushMessage`:** the call is accepted (no error), but `registration.getNotifications()` stayed EMPTY 1.5 s later for a valid blocked payload with `seq: 3`. INCONCLUSIVE: either headless Chromium does not surface the notification to `getNotifications()` or the push event did not reach the handler. The e2e therefore keeps no worker row; the worker is covered by the `node:vm` tests (`web/src/sw.test.ts`: order, count, contract with the page module, parity, every failure mode).
- **(2) `navigator.setAppBadge` in the worker:** NOT measured (no way found to evaluate inside the worker from here). In the PAGE `typeof navigator.setAppBadge` is `"function"` in this Chromium.
- **(3) the page can open the worker's IndexedDB:** the page created / opened DB `hw-activity` v1 with the `cursors` store without error (same name and version the worker uses); the contract tests on the fake IndexedDB cover page writes -> worker reads, and worker-created DB -> page reads (the worker itself writes nothing).
- **Not checked:** WebKit/Safari, a real iPhone (the badge appearing on a push, clearing on open, the per-app Badges switch in iOS Settings), Android (no Badging API: feature detection covers it).
