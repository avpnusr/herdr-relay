// A fake OpenAI-compatible server for local-model e2e/unit fixtures. It binds ONLY 127.0.0.1 (ephemeral port by default),
// never calls a provider or the network, and never keeps or logs an Authorization header value: the request log records
// booleans and request fields only. Keys are synthetic sentinels like sk-SENTINEL-lc130.
//
// Endpoints:
//   GET  /v1/models             -> { object: "list", data: [{ id, object: "model", created, owned_by }] }
//   POST /v1/chat/completions   -> chat completion (JSON or SSE when body.stream === true)
//   the same paths without the /v1 prefix are accepted too.
// Chat completions return a tool call when the request carries `tools` (toolCalls: "auto", default; after a `tool` message
// it returns the text reply) or always/never. A configured `key` requires `Authorization: Bearer <key>` on every request;
// without `key` no Authorization is needed (discovery sends none). `status` forces an HTTP error status.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeModel { id: string; ownedBy?: string }
export type ToolCallMode = "auto" | "always" | "never";

export interface FakeServerOptions {
  models?: Array<string | FakeModel>;
  /** Synthetic key to require; never exposed in the request log or errors. */
  key?: string;
  reply?: string;
  toolCalls?: ToolCallMode;
  toolName?: string;
  delayMs?: number;
  /** When set, every request is answered with this HTTP status and a static OpenAI-style error. */
  status?: number;
}

export interface FakeRequest {
  method: string;
  path: string;
  at: number;
  /** true when no key is required, or the Authorization header matched the configured key. */
  authorized: boolean;
  model?: string;
  stream?: boolean;
  tools?: string[];
  messageCount?: number;
  toolResult?: boolean;
}

export interface FakeServer {
  /** http://127.0.0.1:<port>/v1 (stable across stop()/start()). */
  readonly url: string;
  readonly origin: string;
  readonly port: number;
  configure(opts: Partial<FakeServerOptions>): void;
  /** Stops listening (offline). The port and URL stay, so start()/restart() brings it back at the same address. */
  stop(): Promise<void>;
  start(): Promise<void>;
  restart(): Promise<void>;
  /** Final stop; the instance is not reused. */
  close(): Promise<void>;
  clear(): void;
  requests(): FakeRequest[];
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REQUESTS = 500;

const cloneModels = (models: Array<string | FakeModel>): FakeModel[] =>
  models.map((m) => (typeof m === "string" ? { id: m } : { ...m }));

function readBody(req: IncomingMessage): Promise<{ body: string; tooLarge: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (d: Buffer) => {
      size += d.length;
      if (size > MAX_BODY_BYTES) { tooLarge = true; return; }
      chunks.push(d);
    });
    req.on("end", () => resolve({ body: tooLarge ? "" : Buffer.concat(chunks).toString("utf8"), tooLarge }));
    req.on("error", () => resolve({ body: "", tooLarge: false }));
  });
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const json = (res: ServerResponse, status: number, value: unknown) => {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
  res.end(text);
};

export async function startFakeServer(options: FakeServerOptions = {}): Promise<FakeServer> {
  let cfg: FakeServerOptions = {
    models: cloneModels(options.models ?? ["local-model", "llama-3.1:8b"]),
    reply: options.reply ?? "fake local reply",
    toolCalls: options.toolCalls ?? "auto",
    toolName: options.toolName ?? "relay_check",
    delayMs: options.delayMs ?? 0,
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.status !== undefined ? { status: options.status } : {}),
  };
  let port = 0;
  let server: Server | undefined;
  let seq = 0;
  let log: FakeRequest[] = [];

  const record = (r: FakeRequest) => {
    if (log.length < MAX_REQUESTS) log.push(r);
  };

  const handleModels = (res: ServerResponse) => {
    const models = (cfg.models ?? []).map((m) => typeof m === "string" ? { id: m } : m);
    json(res, 200, {
      object: "list",
      data: models.map((m, i) => ({ id: m.id, object: "model", created: 1_700_000_000 + i, owned_by: m.ownedBy ?? "local" })),
    });
  };

  const handleChat = (res: ServerResponse, body: Record<string, unknown>) => {
    const id = `chatcmpl-fake-${++seq}`;
    const created = Math.floor(Date.now() / 1000);
    const first = (cfg.models ?? [])[0];
    const fallback = typeof first === "string" ? first : first?.id ?? "local-model";
    const model = typeof body.model === "string" && body.model !== "" ? body.model : fallback;
    const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
    const toolResult = messages.some((m) => m?.role === "tool");
    const rawTools = Array.isArray(body.tools) ? body.tools : [];
    const tools = rawTools.map((t) => {
      const f = (t as { function?: { name?: unknown } })?.function;
      return typeof f?.name === "string" ? f.name : undefined;
    }).filter((n): n is string => n !== undefined);
    const wantTool = tools.length > 0 && (cfg.toolCalls === "always" || (cfg.toolCalls === "auto" && !toolResult));
    const reply = cfg.reply ?? "fake local reply";
    const toolName = cfg.toolName ?? "relay_check";
    const callId = `call_fake_${seq}`;
    if (body.stream === true) {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const chunk = (delta: Record<string, unknown>, finish: string | null) => {
        res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      };
      if (wantTool) {
        chunk({ role: "assistant", tool_calls: [{ index: 0, id: callId, type: "function", function: { name: toolName, arguments: "{}" } }] }, null);
        chunk({}, "tool_calls");
      } else {
        chunk({ role: "assistant", content: reply }, null);
        chunk({}, "stop");
      }
      res.end("data: [DONE]\n\n");
      return;
    }
    const message = wantTool
      ? { role: "assistant", content: null, tool_calls: [{ id: callId, type: "function", function: { name: toolName, arguments: "{}" } }] }
      : { role: "assistant", content: reply };
    json(res, 200, {
      id, object: "chat.completion", created, model,
      choices: [{ index: 0, message, finish_reason: wantTool ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const method = (req.method ?? "GET").toUpperCase();
    const { body, tooLarge } = await readBody(req);
    const expected = cfg.key;
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const authorized = expected === undefined || authHeader === `Bearer ${expected}`;
    let parsed: Record<string, unknown> | undefined;
    if (body !== "") {
      try {
        const v = JSON.parse(body) as unknown;
        if (typeof v === "object" && v !== null && !Array.isArray(v)) parsed = v as Record<string, unknown>;
      } catch { /* treated as bad request below */ }
    }
    const messages = Array.isArray(parsed?.messages) ? parsed!.messages as Array<Record<string, unknown>> : undefined;
    const tools = Array.isArray(parsed?.tools) ? (parsed!.tools as Array<{ function?: { name?: unknown } }>).map((t) => t?.function?.name).filter((n): n is string => typeof n === "string") : undefined;
    record({
      method, path: pathname, at: Date.now(), authorized,
      ...(typeof parsed?.model === "string" ? { model: parsed.model } : {}),
      ...(typeof parsed?.stream === "boolean" ? { stream: parsed.stream } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(messages !== undefined ? { messageCount: messages.length, toolResult: messages.some((m) => m?.role === "tool") } : {}),
    });
    if (cfg.delayMs && cfg.delayMs > 0) await wait(cfg.delayMs);
    if (res.writableEnded || res.destroyed) return;
    if (tooLarge) { json(res, 413, { error: { message: "request body too large", type: "invalid_request_error" } }); return; }
    if (!authorized) { json(res, 401, { error: { message: "invalid api key", type: "invalid_request_error" } }); return; }
    if (cfg.status !== undefined) { json(res, cfg.status, { error: { message: "fake server error", type: "fake_error" } }); return; }
    const isModels = method === "GET" && /^\/(?:v1\/)?models\/?$/.test(pathname);
    const isChat = method === "POST" && /^\/(?:v1\/)?chat\/completions\/?$/.test(pathname);
    if (isModels) { handleModels(res); return; }
    if (isChat) {
      if (parsed === undefined) { json(res, 400, { error: { message: "invalid json", type: "invalid_request_error" } }); return; }
      handleChat(res, parsed);
      return;
    }
    json(res, 404, { error: { message: "not found", type: "invalid_request_error" } });
  };

  const start = async () => {
    if (server !== undefined) return;
    const s = createServer((req, res) => { void handler(req, res).catch(() => { if (!res.writableEnded) json(res, 500, { error: { message: "fake error", type: "fake_error" } }); }); });
    server = s;
    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => { server = undefined; reject(err); };
      s.once("error", onErr);
      s.listen(port, "127.0.0.1", () => {
        s.off("error", onErr);
        s.on("error", () => {}); // a client reset must not crash the fake server
        port = (s.address() as AddressInfo).port;
        resolve();
      });
    });
  };

  const stop = async () => {
    const s = server;
    server = undefined;
    if (s === undefined) return;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections();
    });
  };

  await start();
  return {
    get url() { return `http://127.0.0.1:${port}/v1`; },
    get origin() { return `http://127.0.0.1:${port}`; },
    get port() { return port; },
    configure(opts) {
      const next: FakeServerOptions = { ...cfg, ...opts };
      if (opts.models !== undefined) next.models = cloneModels(opts.models);
      if (opts.key === undefined && "key" in opts) delete next.key;
      if (opts.status === undefined && "status" in opts) delete next.status;
      cfg = next;
    },
    stop,
    start,
    async restart() { await stop(); await start(); },
    close: stop,
    clear() { log = []; },
    requests() { return log.map((r) => ({ ...r, ...(r.tools !== undefined ? { tools: [...r.tools] } : {}) })); },
  };
}
