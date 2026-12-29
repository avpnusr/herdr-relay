// The rules of steps 1-4 that need no screen: which checks a step shows, what blocks Next, what a provider row may say and offer, and the texts to copy.
import {
  SETUP_BLOCKING_CHECK_IDS, SETUP_HOST_RE, validSetupAnswers,
  type SetupAccessMode, type SetupAnswers, type SetupCheckItem, type SetupErrorCode, type SetupFeatureId, type SetupPlanConfigChange, type SetupProviderRow, type SetupStep, type SetupTestResult,
} from "../../../src/shared/setup.ts";
import type { SetupChange } from "./setupstore.ts";

/** herdr's version this build is made for (the page names it; the engine checks it). */
export const HERDR_PINNED = "0.9.5";

// "Next is blocked only by systemd or HOME problems"
const BLOCKING: readonly string[] = SETUP_BLOCKING_CHECK_IDS;
export const blockers = (items: SetupCheckItem[] | undefined): SetupCheckItem[] => (items ?? []).filter((i) => i.state === "attention" && BLOCKING.includes(i.id));

const fixId = (i: SetupCheckItem): string => (i.fix?.kind === "fix" ? i.fix.id : "");
export const isPiRow = (i: SetupCheckItem): boolean => i.id === "pi" || fixId(i) === "install-pi" || fixId(i) === "herdr-integration-pi" || i.id === "herdr-integration-pi";

/** The step a check belongs to; a fix says it where the engine did not. */
const stepOf = (i: SetupCheckItem): SetupStep | undefined =>
  i.step ?? (isPiRow(i) || i.fix?.kind === "permissions" ? 2 : fixId(i).startsWith("install-pi-") ? 4 : undefined);

/** Step 1 is the overview (system, herdr, pi); the others show their own. */
export const itemsFor = (step: SetupStep, items: SetupCheckItem[]): SetupCheckItem[] =>
  items.filter((i) => { const s = stepOf(i); return step === 1 ? s === undefined || s <= 2 : s === step; });

export function providerStatus(r: SetupProviderRow): string {
  if (r.kind === "extension") return r.status === "models_available" ? "Models available" : r.status === "could_not_check" ? "Could not check" : "No models listed";
  return r.status === "signed_in" ? "Login saved" : r.status === "not_signed_in" ? "No login saved" : "Could not check"; // the check refreshes no token: saved is all it knows
}

const PACKAGES: Record<string, string> = { "claude-bridge": "pi-claude-bridge", "ollama-cloud": "pi-ollama-cloud" };
export const packageOf = (provider: string): string | undefined => PACKAGES[provider];

/** `/login <id>` only for a provider pi knows: an unknown id opens a list of OTHER providers. */
export function canSignIn(r: SetupProviderRow, items: SetupCheckItem[]): boolean {
  if (r.signInProgram !== undefined) return false; // that program's own login
  // Relay's endpoint: pi lists no model until its key is saved, and a refused test needs a new one; `/login <id>` finds it [lc130-u2f]
  if (r.kind === "endpoint") return r.status === "no_models" || r.reply?.word === "login" || r.tools?.word === "login";
  if (r.kind === "custom") return false; // the owner's own models.json entry
  if (r.kind === "builtin") return r.status !== "could_not_check";
  const pkg = packageOf(r.id);
  return r.status === "models_available" || (pkg !== undefined && items.some((i) => i.id === pkg && i.state === "ok"));
}

export const testText = (result: SetupTestResult, ms?: number): string =>
  result === "answered" ? `Answered${ms === undefined ? "" : ` in ${(ms / 1000).toFixed(1)} s`}` : result === "no_answer" ? "No answer in 60 s" : result === "failed" ? "Failed" : "Not tested";

const ERRORS: Record<SetupErrorCode, string> = {
  bad_request: "The server did not accept the request.",
  not_found: "The server does not know that any more.",
  busy: "Another setup run is going on. Try again when it is finished.",
  rev: "Setup was changed in another browser.",
  changed: "Something changed. Review again.",
  consent: "A consent is missing.",
  confirm: "The confirmation is missing.",
  limit: "Too soon. Wait a moment and try again.",
  model: "That model is not in the list.",
  failed: "It failed on the server.",
};
export const errorText = (code: SetupErrorCode | "lost", why?: string): string =>
  code === "lost" ? "Not connected. Try again when the page has reconnected." : why === undefined ? ERRORS[code] : `${ERRORS[code]} ${why}`;

export function parsePort(text: string): number | undefined {
  if (!/^[0-9]{1,5}$/.test(text)) return undefined;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : undefined;
}

export const ACCESS: { value: SetupAccessMode; label: string }[] = [
  { value: "local", label: "This computer, or through an SSH tunnel" },
  { value: "tailscale", label: "Tailscale" },
  { value: "same-host", label: "A reverse proxy on this computer" },
  { value: "other-machine", label: "A reverse proxy on another computer" },
];

export function accessChange(mode: SetupAccessMode, features: SetupFeatureId[]): SetupChange {
  const rest = features.filter((f) => f !== "origin");
  if (mode === "local") {
    return { features: rest, answers: { "access.mode": mode, "origin.url": undefined, "origin.proxy": undefined, "origin.host": undefined, "origin.pushSubject": undefined } };
  }
  return {
    features: [...rest, "origin"],
    answers: { "access.mode": mode, ...(mode === "other-machine" ? { "origin.proxy": "other-machine" } : { "origin.proxy": "same-host", "origin.host": undefined }) },
  };
}

export interface ProxyText { title: string; text: string }

/** The texts of Install.md section 6 with the real host and port. Nothing is shown before every value passed the server's own validator. */
export function proxyTexts(mode: SetupAccessMode, url: string | undefined, host: string | undefined, port: number): ProxyText[] {
  if (mode === "local" || url === undefined || validSetupAnswers({ "origin.url": url, port }) === undefined) return [];
  if (mode === "tailscale") return [{ title: "Tailscale", text: `tailscale serve --bg ${port}` }];
  if (mode === "other-machine" && (host === undefined || validSetupAnswers({ "origin.host": host }) === undefined)) return [];
  const target = `${mode === "other-machine" ? host : "127.0.0.1"}:${port}`;
  const site = url.slice("https://".length).split("/")[0]!;
  const [name, listen = "443"] = site.split(":");
  return [
    { title: "Caddy", text: `${site} {\n    tls internal\n    reverse_proxy ${target}\n}` },
    {
      title: "nginx",
      text: [
        "map $http_upgrade $connection_upgrade { default upgrade; '' close; }",
        "server {",
        `    listen ${listen} ssl;`,
        "    http2 on;",
        `    server_name ${name};`,
        "    # ssl_certificate / ssl_certificate_key here",
        "    location / {",
        `        proxy_pass http://${target};`,
        "        proxy_http_version 1.1;",
        `        proxy_set_header Host ${listen === "443" ? "$host" : "$http_host"};`, // the Host check includes a non-default port
        "        proxy_set_header Upgrade $http_upgrade;",
        "        proxy_set_header Connection $connection_upgrade;",
        "        proxy_buffering off;",
        "        proxy_read_timeout 1h;",
        "    }",
        "}",
      ].join("\n"),
    },
  ];
}

export interface Move { from: string; to: string; ssh?: string }

/** Where the service goes when a plan changes its port or listen address: the page then cannot follow by itself. */
export function moveOf(config: SetupPlanConfigChange[], a: SetupAnswers, knownPort?: number): Move | undefined {
  const port = config.find((c) => c.key === "port");
  const host = config.find((c) => c.key === "host");
  if (port === undefined && host === undefined) return undefined;
  const listens = a["access.mode"] === "other-machine" ? a["origin.host"] : undefined;
  const oldPort = port === undefined ? String(a.port ?? knownPort ?? 8787) : (port.old ?? "8787");
  const newPort = port === undefined ? oldPort : port.new;
  const oldHost = host === undefined ? (listens ?? "127.0.0.1") : (host.old ?? "127.0.0.1");
  const newHost = host === undefined ? oldHost : host.new;
  // a command to copy only from values of the server's own shapes
  const safe = parsePort(newPort) !== undefined && SETUP_HOST_RE.test(newHost);
  return { from: `${oldHost}:${oldPort}`, to: `${newHost}:${newPort}`, ...(safe ? { ssh: `ssh -L ${newPort}:${newHost}:${newPort} user@server` } : {}) };
}

export interface Access { added: string[]; removed: string[]; cookie: boolean }

const origins = (shown: string | null | undefined): string[] => {
  try {
    const v: unknown = JSON.parse(shown ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; } // a removed list is shown as ""
};

/** What a plan changes about who reaches the app and whether the login cookie changes. Unset cookieSecure is true. */
export function accessOf(config: SetupPlanConfigChange[]): Access | undefined {
  const list = config.find((c) => c.key === "allowedOrigins");
  const secure = config.find((c) => c.key === "cookieSecure");
  const cookie = secure !== undefined && (secure.old ?? "true") !== (secure.new || "true");
  const was = origins(list?.old);
  const now = origins(list?.new);
  const added = now.filter((x) => !was.includes(x));
  const removed = was.filter((x) => !now.includes(x));
  return cookie || added.length > 0 || removed.length > 0 ? { added, removed, cookie } : undefined;
}
