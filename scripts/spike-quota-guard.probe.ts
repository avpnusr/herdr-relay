// THROWAWAY probe for docs/spike-quota-guard.md. Loaded ONLY with `pi -e <this file>` (never installed).
// Env: PROBE_LOG (jsonl file), PROBE_SLEEP_HOOK (before_agent_start|turn_start|before_provider_request|none),
// PROBE_SLEEP_MS (default 5000), PROBE_SLEEP_TURN (only sleep in this turn index; default: every turn).
// Logs only timestamps, event names and model ids: no prompts, no headers, no keys.
import { appendFileSync } from "node:fs";

const LOG = process.env.PROBE_LOG ?? "/dev/null";
const HOOK = process.env.PROBE_SLEEP_HOOK ?? "none";
const MS = Number(process.env.PROBE_SLEEP_MS ?? 5000);
const ONLY_TURN = process.env.PROBE_SLEEP_TURN === undefined ? undefined : Number(process.env.PROBE_SLEEP_TURN);
const t0 = Date.now();
const log = (o: Record<string, unknown>) => appendFileSync(LOG, JSON.stringify({ t: Date.now() - t0, ...o }) + "\n");

// only the anthropic-ratelimit-unified-* values (numbers, a status word, epoch seconds): nothing else is ever logged
const unified = (h: Record<string, unknown> | undefined) => {
  if (!h) return undefined;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase().startsWith("anthropic-ratelimit-unified")) o[k.toLowerCase().slice(28)] = v;
  return Object.keys(o).length ? o : undefined;
};

export default function (pi: any) {
  let turn = -1;
  const ctxInfo = (ctx: any) => ({
    model: ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
    sigDefined: ctx?.signal !== undefined,
    sigAborted: ctx?.signal?.aborted ?? null,
    idle: ctx?.isIdle?.() ?? null,
    mode: ctx?.mode,
    hasUI: ctx?.hasUI,
  });
  // sleeps like a guard would: wakes early (and says so) when ctx.signal aborts
  const guardSleep = (hook: string, ctx: any) =>
    new Promise<void>((resolve) => {
      const s = Date.now();
      const done = (why: string) => { log({ ev: `${hook}:wake`, why, slept: Date.now() - s }); resolve(); };
      const sig: AbortSignal | undefined = ctx?.signal;
      if (sig?.aborted) return done("already-aborted");
      const timer = setTimeout(() => done("timer"), MS);
      sig?.addEventListener("abort", () => { clearTimeout(timer); done("abort"); }, { once: true });
    });
  const hook = (name: string) => async (event: any, ctx: any) => {
    if (name === "turn_start") turn = event?.turnIndex ?? turn + 1;
    log({ ev: `${name}:enter`, turn, ...ctxInfo(ctx), status: event?.status, unified: unified(event?.headers), payloadModel: typeof event?.payload?.model === "string" ? event.payload.model : undefined });
    if (name === HOOK && (ONLY_TURN === undefined || ONLY_TURN === turn)) {
      ctx.ui?.setStatus?.("quota-guard", `waiting ${MS} ms`);
      await guardSleep(name, ctx);
      ctx.ui?.setStatus?.("quota-guard", undefined);
    }
    log({ ev: `${name}:exit`, turn });
  };
  for (const n of ["before_agent_start", "agent_start", "turn_start", "context", "before_provider_request", "after_provider_response",
    "message_start", "tool_execution_start", "turn_end", "agent_end", "agent_settled", "model_select", "session_start"]) {
    pi.on(n, hook(n));
  }
  pi.registerTool({
    name: "ping",
    label: "ping",
    description: "Returns pong. Call it exactly once when asked.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "pong" }], details: {} }; },
  });
}
