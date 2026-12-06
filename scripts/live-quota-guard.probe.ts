// THROWAWAY probe of docs/live-quota-guard.md. Loaded ONLY with `pi -e <this file>`, AFTER the installed guard
// (extension order = -e order), so its own turn_start fires when the guard has returned. It logs event names,
// timestamps (ms since start), turnIndex, Object.keys of the turn_start event and HTTP status numbers: no prompts,
// no headers, no keys. Its `ping` tool returns "pong"; in mode B it first writes the over-quota Claude file the
// guard reads (5h at 99 %, reset in PROBE_RESET_S seconds), so the guard waits at turn 1 of the tool loop.
import { appendFileSync, chmodSync, writeFileSync } from "node:fs";

const LOG = process.env.PROBE_LOG ?? "/dev/null";
const CLAUDE = process.env.PROBE_CLAUDE_FILE ?? "";
const RESET_S = Number(process.env.PROBE_RESET_S ?? 360);
const MODE = process.env.PROBE_MODE ?? "A";
const t0 = Date.now();
const log = (o: Record<string, unknown>) => appendFileSync(LOG, JSON.stringify({ t: Date.now() - t0, ...o }) + "\n");

export default function (pi: any) {
  for (const n of ["session_start", "before_agent_start", "agent_start", "turn_start", "after_provider_response", "tool_execution_start", "tool_execution_end", "turn_end", "agent_end", "agent_settled"]) {
    pi.on(n, (event: any) => {
      const o: Record<string, unknown> = { ev: n };
      if (n === "turn_start") { o.turnIndex = event?.turnIndex; o.keys = Object.keys(event ?? {}); }
      if (n === "after_provider_response" && typeof event?.status === "number") o.status = event.status;
      log(o);
    });
  }
  pi.registerTool({
    name: "ping",
    label: "ping",
    description: "Returns pong. Call it exactly once when asked.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      if (MODE === "B" && CLAUDE) {
        const now = Math.floor(Date.now() / 1000);
        writeFileSync(CLAUDE, `${JSON.stringify({ updatedAt: now, windows: { "5h": { utilization: 0.99, resetsAt: now + RESET_S, readAt: now } } })}\n`);
        chmodSync(CLAUDE, 0o600);
        log({ ev: "probe:over-file-written", resetInS: RESET_S });
      }
      return { content: [{ type: "text", text: "pong" }], details: {} };
    },
  });
}
