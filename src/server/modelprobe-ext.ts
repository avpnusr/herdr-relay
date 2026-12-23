// lc90 model probe: print the available models and exit before any later extension's session_start runs.
import { writeSync } from "node:fs";

function emit(line: string): void {
  const buf = Buffer.from(line);
  const end = Date.now() + 2000; // bounded: a reader that stopped reading must not hang the probe
  for (let off = 0; off < buf.length && Date.now() < end; ) {
    try { off += writeSync(1, buf, off); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EAGAIN") return; }
  }
}

export default function (pi: any): void {
  pi.on("session_start", async (_event: unknown, ctx: any) => {
    try {
      const reg = ctx.modelRegistry;
      if (process.env.HERDR_MODELS_REFRESH === "1") await reg.refresh({ allowNetwork: true, force: true }); // no abort signal
      const models = reg.getAvailable().map((m: any) => ({
        p: m.provider, id: m.id, name: m.name,
        ...(m.contextWindow ? { ctx: m.contextWindow } : {}),
        ...(m.reasoning === true ? { reasoning: true } : {}),
        ...(m.input?.includes("image") ? { image: true } : {}),
      }));
      const providers = [...new Set<string>(models.map((m: any) => m.p))].map((p) => ({
        p, name: reg.getProviderDisplayName(p), n: models.filter((m: any) => m.p === p).length,
      }));
      const def = ctx.model ? { default: { p: ctx.model.provider, id: ctx.model.id } } : {};
      emit(`HERDR-MODELS ${JSON.stringify({ ...def, providers, models })}\n`);
    } finally {
      process.exit(0); // in finally: pi catches handler errors and would run the next extension
    }
  });
}
