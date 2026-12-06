// web-push 4 ships no types and @types/web-push describes 3.x (CJS default export).
// We use exactly one function: RFC 8291 encryption + RFC 8292 VAPID headers, no network.
declare module "web-push" {
  export interface RequestDetails {
    method: string;
    headers: Record<string, string | number>;
    body: Buffer | null;
    endpoint: string;
  }
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string | Buffer,
    options: {
      TTL: number;
      urgency: "very-low" | "low" | "normal" | "high";
      contentEncoding: "aes128gcm";
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
    },
  ): RequestDetails;
}
