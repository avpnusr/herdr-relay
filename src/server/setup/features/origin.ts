// [lc41] T4: the origin feature - phone access behind a TLS proxy (+ push). The https
// origin is validated through the app's own validator (a probe build
// validateConfig({allowedOrigins:[url]})); "other-machine" asks the proxy host and
// needs the lan-bind consent (host + allowExternalBind: true ONLY on that answer,
// never otherwise); cookieSecure stays true; one optional pushSubject; NO proxy is
// installed - the guidance text is printed.
import { validateConfig } from "../../config.ts";
import { join } from "node:path";
import type { Answers, Check, Ctx, Detected, Feature, Fingerprint, Question, Step } from "../types.ts";

export const LAN_BIND_RISK = "allowExternalBind makes the app listen on another interface: the proxy machine (and everything that can reach it) can connect - put TLS in front";

const originOk = (url: string): string | undefined => {
  // the wizard asks for an HTTPS origin (the app's validator would accept plain http,
  // but the wizard never writes a cookie-unsafe origin itself)
  if (!url.startsWith("https://")) return "the origin must start with https:// (put TLS in front)";
  try {
    validateConfig({ allowedOrigins: [url] });
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
};

const pushOk = (v: string): string | undefined => {
  try {
    validateConfig({ pushSubject: v });
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
};

/** [debugger B12] The guidance names the REAL configured host:port (the answers/config
 *  value, default 8787) - a hard-coded 127.0.0.1:8787 lies when port 18787 is set. */
export const guidanceFor = (port: number, host = "127.0.0.1"): string => [
  "phone access needs a TLS proxy in front of the app (on the SAME machine for same-host):",
  `  - point a reverse proxy at ${host}:${port} with a certificate for your origin`,
  "  - the app is reachable at the https origin you configured; no proxy is installed by the wizard",
].join("\n");

export const feature: Feature = {
  id: "origin",
  title: "phone access behind a TLS proxy (+ push)",
  needs: [],
  defaultOn: () => false,
  check: async (): Promise<Check[]> => [],
  // the host question (and its lan-bind consent) exists ONLY for other-machine: the
  // questions are asked in rounds (buildPlan re-calls questions() as answers land), so
  // same-host never asks it and never needs the token
  questions: (ctx: Ctx): Question[] => {
    const out: Question[] = [
    {
      id: "origin.url",
      text: "the public https origin phones reach (e.g. https://hw.example.org - no path, no trailing slash)",
      kind: "text",
      default: "",
      validate: (v) => (typeof v === "string" && v !== "" ? originOk(v) : "an https origin is required"),
    },
    {
      id: "origin.proxy",
      text: "where does the TLS proxy run?",
      kind: "choice",
      default: "same-host",
      choices: ["same-host", "other-machine"],
      validate: (v) => (v === "same-host" || v === "other-machine" ? undefined : "same-host or other-machine"),
    },
    ];
    if (ctx.answers["origin.proxy"] === "other-machine") {
      out.push({
        id: "origin.host",
        text: "the host name or address the proxy machine reaches the app on",
        risk: LAN_BIND_RISK,
        kind: "text",
        default: "",
        consent: "lan-bind",
        validate: (v) => (typeof v === "string" && (v === "" || !/\s/.test(v)) ? undefined : "a host name or address is required"),
      });
    }
    out.push({
      id: "origin.pushSubject",
      text: "a push subject (an https:// URL or a mailto: address; Enter skips)",
      kind: "text",
      default: "",
      validate: (v) => (typeof v !== "string" || v === "" ? undefined : pushOk(v)),
    });
    return out;
  },
  plan: async (a: Answers, ctx: Ctx): Promise<Step[]> => {
    const url = String(a["origin.url"] ?? "");
    const proxy = a["origin.proxy"] === "other-machine" ? "other-machine" : "same-host";
    const host = proxy === "other-machine" ? String(a["origin.host"] ?? "") : undefined;
    if (host !== undefined && host === "") throw new Error("origin.host is required when the proxy runs on another machine");
    const set: Record<string, unknown> = { cookieSecure: true, ...(host !== undefined ? { host, allowExternalBind: true } : {}) };
    const pushSubject = typeof a["origin.pushSubject"] === "string" && a["origin.pushSubject"] !== "" ? a["origin.pushSubject"] : undefined;
    if (pushSubject !== undefined) set.pushSubject = pushSubject;
    // [B12] the answers port, else the config's, else the default
    let port = 8787;
    if (typeof a.port === "number") port = a.port;
    else {
      try {
        const cfg = JSON.parse(await ctx.fs.readFile(join(ctx.configDir, "config.json"))) as { port?: unknown };
        if (typeof cfg.port === "number") port = cfg.port;
      } catch { /* the default */ }
    }
    ctx.io.err(guidanceFor(port)); // the guidance prints with the plan, no proxy is installed
    return [{ id: "origin", feature: "origin", phase: "config", kind: "config", label: "write the origin config", patch: { set, append: { allowedOrigins: [url] } } }];
  },
  detect: async (ctx: Ctx): Promise<Detected> => {
    let has = false;
    try {
      const raw = JSON.parse(await ctx.fs.readFile(joinConfig(ctx))) as { allowedOrigins?: unknown };
      has = Array.isArray(raw.allowedOrigins) && raw.allowedOrigins.length > 0;
    } catch { /* no config */ }
    return { present: has, markerOk: has };
  },
  fingerprint: async (): Promise<Fingerprint> => ({}),
};

const joinConfig = (ctx: Ctx): string => `${ctx.configDir}/config.json`;
