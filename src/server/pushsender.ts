// Web Push delivery (push spec: How Web Push is sent, approach 1). The `web-push` package does
// ONLY the RFC 8291 encryption and the RFC 8292 VAPID headers (generateRequestDetails, no
// network); the POST is our own node:https request: no agent keep-alive, no redirects, an
// overall deadline, and the response body is never read. Callers pass only endpoints that came
// out of PushStore: the host allowlist in pushendpoint.ts is the SSRF gate, not this module.
import { request as httpsRequest } from "node:https";
import { generateRequestDetails } from "web-push";

export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export interface SendOptions { ttl: number; urgency: "normal" | "high" }
/** gone = HTTP 404/410; rejected = 400/403/413; ok = 2xx; failed = everything else (429, 5xx, 3xx, network error, timeout, encryption exception) */
export type SendOutcome = "ok" | "gone" | "rejected" | "failed";
export interface PushSender { send(t: PushTarget, payload: string, o: SendOptions): Promise<SendOutcome> }

export function outcomeOf(status: number): SendOutcome {
  if (status >= 200 && status <= 299) return "ok";
  if (status === 404 || status === 410) return "gone";
  if (status === 400 || status === 403 || status === 413) return "rejected";
  return "failed";
}

export function createPushSender(o: {
  subject: string;
  publicKey: string;
  privateKey: string;
  transport?: typeof httpsRequest;
  timeoutMs?: number;
}): PushSender {
  const transport = o.transport ?? httpsRequest;
  const timeoutMs = o.timeoutMs ?? 10_000;

  const post = (endpoint: string, headers: Record<string, string | number>, body: Buffer | null): Promise<SendOutcome> =>
    new Promise<SendOutcome>((resolve) => {
      let done = false;
      let timer: NodeJS.Timeout | undefined;
      let req: ReturnType<typeof httpsRequest> | undefined;
      const finish = (r: SendOutcome): void => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve(r);
      };
      try {
        const h: Record<string, string> = {};
        for (const [k, v] of Object.entries(headers)) h[k] = String(v);
        req = transport(new URL(endpoint), { method: "POST", headers: h, agent: false, timeout: timeoutMs }, (res) => {
          const status = res.statusCode ?? 0;
          res.destroy(); // headers are all we need: never read (or buffer) the body
          finish(outcomeOf(status));
        });
        const r = req;
        // the socket timeout alone does not bound a peer that drips bytes: add an overall deadline
        timer = setTimeout(() => { finish("failed"); r.destroy(); }, timeoutMs);
        r.on("timeout", () => { finish("failed"); r.destroy(); });
        r.on("error", () => finish("failed"));
        r.end(body ?? undefined);
      } catch {
        finish("failed");
        try { req?.destroy(); } catch { /* already gone */ }
      }
    });

  return {
    async send(t, payload, opt) {
      try {
        const d = generateRequestDetails(
          { endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
          payload,
          {
            TTL: opt.ttl,
            urgency: opt.urgency,
            contentEncoding: "aes128gcm",
            vapidDetails: { subject: o.subject, publicKey: o.publicKey, privateKey: o.privateKey },
          },
        );
        return await post(t.endpoint, d.headers, d.body);
      } catch {
        return "failed"; // bad key, bad subject, anything else: never a rejection
      }
    },
  };
}
